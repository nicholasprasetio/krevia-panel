/** Hosting-area routes: /api/accounts/:accountId/domains|redirects (customers + staff in scope). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { isStaff, loadAccount, requireUser } from '../../core/auth.ts';
import { all, get, insert, json, paginate, run, scalar, update } from '../../core/db.ts';
import { accountHasFeature, accountLimits, assertLimit } from '../../core/features.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { countDomains, createDomain, defaultDocroot, deleteDomain, updateDomain } from '../../core/provision.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { zBool, zDomain, zId, zLabel, zPhpVersion, zRelPath } from '../../core/validators.ts';
import { presentSecurityHeaders, saveSecurityHeaderSettings, securityHeaderPatchSchema } from '../../core/security-headers.ts';
import { previewSite, rebuildPools, rebuildSite, siteConfPath } from '../../core/webserver.ts';
import { DEFAULT_MESSAGE, DEFAULT_TITLE, canonicalIp, maintenanceInput, readMaintenance, renderMaintenancePage, type MaintenanceSettings } from './maintenance.ts';
import { probeDomain } from './probe.ts';
import { assertNoLoop, matchRedirect, normalizeDestination, normalizeSourcePath, type RedirectRow } from './redirects.ts';
import { assertDomainAllowed, assertNotUnderForeignDomain, domainsSettings } from './security.ts';
import {
  DOMAIN_SELECT, FEATURE_OF_TYPE, LIMIT_OF_TYPE, assertSafeDocroot, availablePhpVersions, docrootConflicts, flag, loadDomain, msg,
  selectDomainRow, serializeDomain, serializeRedirect, setMaintenance, siteOf, warningsOf, withSiteRebuild, withSitesRebuild,
} from './service.ts';

const WWW_MODES = ['both', 'www', 'non-www'] as const;
const RESERVED_LABELS = new Set(['www', 'mail', 'webmail', 'autoconfig', 'autodiscover', 'ns1', 'ns2']);
const idOf = (req: FastifyRequest, key: string) => (req.params as Record<string, string>)[key];
const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const like = (s: string) => likeTerm(s);

/** Account access for the domains area: any of the three features must be on (staff bypass). */
function domainsAccount(req: FastifyRequest, write = false): AccountRow {
  const account = loadAccount(req, idOf(req, 'accountId'), { write });
  const user = requireUser(req);
  if (!isStaff(user) && !(['domains', 'subdomains', 'aliases'] as const).some((f) => accountHasFeature(account, f))) throw httpError.featureDisabled();
  return account;
}

const createSchema = z.object({
  type: z.enum(['addon', 'subdomain', 'alias']),
  name: zDomain.optional(),
  label: zLabel.optional(),
  parent_id: zId.optional(),
  document_root: zRelPath.optional(),
  php_version: zPhpVersion.nullish(),
  www_mode: z.enum(WWW_MODES).optional(),
  override_blocklist: zBool.optional(),
});

const patchSchema = z.object({
  document_root: zRelPath.optional(),
  php_version: zPhpVersion.nullable().optional(),
  force_https: zBool.optional(),
  www_mode: z.enum(WWW_MODES).optional(),
});

const redirectSchema = z.object({
  domain_id: zId,
  source_path: z.string().trim().max(512).default('/'),
  destination: z.string().trim().min(1).max(1024),
  status_code: z.coerce
    .number()
    .refine((v) => [301, 302, 307, 308].includes(v), { message: 'Jenis pengalihan harus 301, 302, 307 atau 308. / Redirect type must be 301, 302, 307 or 308.' })
    .default(301),
  wildcard: zBool.default(false),
  www_handling: z.enum(['both', 'only_www', 'no_www']).default('both'),
  enabled: zBool.default(true),
  note: z.string().trim().max(200).nullish(),
});

const redirectPatchSchema = z.object({
  domain_id: zId.optional(),
  source_path: z.string().trim().max(512).optional(),
  destination: z.string().trim().min(1).max(1024).optional(),
  status_code: z.coerce.number().refine((v) => [301, 302, 307, 308].includes(v), { message: 'Jenis pengalihan harus 301, 302, 307 atau 308. / Redirect type must be 301, 302, 307 or 308.' }).optional(),
  wildcard: zBool.optional(),
  www_handling: z.enum(['both', 'only_www', 'no_www']).optional(),
  enabled: zBool.optional(),
  note: z.string().trim().max(200).nullish(),
});

const domainListQuery = z.object({ type: z.enum(['primary', 'addon', 'subdomain', 'alias']).optional() });
const redirectListQuery = z.object({ domain_id: zId.optional(), enabled: z.enum(['0', '1']).optional() });
const deleteSchema = z.object({ delete_files: zBool.optional() });

const ORDER_BY_TYPE = `CASE d.type WHEN 'primary' THEN 0 WHEN 'addon' THEN 1 WHEN 'subdomain' THEN 2 ELSE 3 END`;

export function registerHostingRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ domains: list / summary
  app.get('/accounts/:accountId/domains', async (req) => {
    const account = domainsAccount(req);
    const q = listQuery(req);
    const { type } = parse(domainListQuery, req.query, req);
    const where = ['d.account_id = ?'];
    const params: (string | number)[] = [account.id];
    if (type) {
      where.push('d.type = ?');
      params.push(type);
    }
    if (q.search) {
      where.push(`(d.name LIKE ? ESCAPE '\\' OR d.document_root LIKE ? ESCAPE '\\')`);
      params.push(like(q.search), like(q.search));
    }
    if (q.status === 'maintenance') {
      where.push(`COALESCE(json_extract(CASE WHEN d.type = 'alias' THEN p.settings ELSE d.settings END, '$.maintenance.enabled'), 0) = 1`);
    }
    const sorts: Record<string, string> = { name: 'd.name', type: ORDER_BY_TYPE, created_at: 'd.created_at', redirects: 'redirect_count' };
    const order = q.sort && sorts[q.sort] ? `${sorts[q.sort]} ${q.order}` : ORDER_BY_TYPE;
    const page = paginate<any>(
      `SELECT ${DOMAIN_SELECT} FROM domains d LEFT JOIN domains p ON p.id = d.parent_id WHERE ${where.join(' AND ')}`,
      params,
      { page: q.page, perPage: q.perPage, orderBy: `${order}, d.name ASC` },
    );
    const limits = accountLimits(account);
    const server = getSetting<ServerSettings>('server');
    return {
      ...page,
      items: page.items.map((d) => serializeDomain(account, d)),
      summary: {
        primary_domain: account.primary_domain,
        used: { addon: countDomains(account.id, 'addon'), subdomain: countDomains(account.id, 'subdomain'), alias: countDomains(account.id, 'alias') },
        limits: { addon: limits.max_domains, subdomain: limits.max_subdomains, alias: limits.max_aliases },
        redirects: Number(scalar('SELECT COUNT(*) FROM domain_redirects WHERE account_id = ?', account.id)),
        php_versions: availablePhpVersions(account),
        account_php_version: account.php_version,
        server_ip: account.ip_address || server.ip_address,
        nameservers: [server.ns1, server.ns2].filter(Boolean),
      },
    };
  });

  /** Document root suggestion for the "add domain" form. */
  app.get('/accounts/:accountId/domains/suggest', async (req) => {
    const account = domainsAccount(req);
    const { type, name } = parse(z.object({ type: z.enum(['addon', 'subdomain']).default('addon'), name: zDomain }), req.query, req);
    const rel = defaultDocroot(type, name);
    return { document_root: rel, path: `${account.home_dir}/${rel}` };
  });

  app.get('/accounts/:accountId/domains/:domainId', async (req) => {
    const account = domainsAccount(req);
    const d = loadDomain(account, idOf(req, 'domainId'));
    const site = siteOf(d);
    const children = all<DomainRow>('SELECT * FROM domains WHERE parent_id = ? ORDER BY name', d.id);
    return {
      ...serializeDomain(account, selectDomainRow(d.id)!),
      subdomains: children.filter((c) => c.type === 'subdomain').map((c) => c.name),
      aliases: children.filter((c) => c.type === 'alias').map((c) => c.name),
      site_id: site.id,
      site_name: site.name,
      maintenance: d.type === 'alias' ? null : readMaintenance(json(d.settings, {})),
      nginx_conf: isStaff(requireUser(req)) ? siteConfPath(site.name) : undefined,
    };
  });

  // ------------------------------------------------------------------ domains: create
  app.post('/accounts/:accountId/domains', async (req, reply) => {
    const account = domainsAccount(req, true);
    const user = requireUser(req);
    const body = parse(createSchema, req.body, req);
    if (!isStaff(user) && !accountHasFeature(account, FEATURE_OF_TYPE[body.type])) throw httpError.featureDisabled();

    let name: string;
    let parent: DomainRow | undefined;
    if (body.type === 'addon') {
      if (!body.name) throw httpError.badRequest({ id: 'Nama domain wajib diisi.', en: 'Domain name is required.' });
      name = body.name;
    } else {
      parent = body.parent_id ? loadDomain(account, body.parent_id) : undefined;
      if (!parent) throw httpError.badRequest({ id: 'Pilih domain induk.', en: 'Choose a parent domain.' });
      if (body.type === 'alias') {
        if (!body.name) throw httpError.badRequest({ id: 'Nama domain alias wajib diisi.', en: 'Alias domain name is required.' });
        if (parent.type === 'alias') throw httpError.badRequest({ id: 'Alias harus mengarah ke situs, bukan alias lain.', en: 'An alias must point to a site, not another alias.' });
        name = body.name;
      } else {
        if (!['primary', 'addon'].includes(parent.type)) {
          throw httpError.badRequest({ id: 'Subdomain hanya bisa dibuat di bawah domain utama atau addon.', en: 'Subdomains can only be created under the primary or an addon domain.' });
        }
        name = body.name ?? (body.label ? `${body.label.toLowerCase()}.${parent.name}` : '');
        if (!name) throw httpError.badRequest({ id: 'Nama subdomain wajib diisi.', en: 'Subdomain name is required.' });
        if (!name.endsWith(`.${parent.name}`)) throw httpError.badRequest({ id: `Subdomain harus diakhiri .${parent.name}`, en: `Subdomain must end with .${parent.name}` });
        const first = name.slice(0, -parent.name.length - 1).split('.').pop()!;
        if (RESERVED_LABELS.has(first) && user.role !== 'super_admin') {
          throw httpError.badRequest({ id: `Nama "${first}" dicadangkan untuk layanan sistem. Gunakan nama lain.`, en: `The name "${first}" is reserved for system services. Choose another name.` });
        }
      }
    }
    name = name.toLowerCase();
    const override = user.role === 'super_admin' && truthy(body.override_blocklist);
    assertDomainAllowed(name, { override });
    if (body.type !== 'subdomain' && !override) assertNotUnderForeignDomain(account.id, name);
    if (user.role !== 'super_admin') assertLimit(account, LIMIT_OF_TYPE[body.type], countDomains(account.id, body.type));
    if (body.type === 'alias' && (body.document_root || body.php_version)) {
      throw httpError.badRequest({ id: 'Alias memakai folder dokumen dan versi PHP dari situs tujuan.', en: 'An alias uses the document root and PHP version of its target site.' });
    }
    const docroot = body.document_root ? assertSafeDocroot(account, body.document_root) : null;

    const created = await createDomain(account, { type: body.type, name, parentId: parent?.id ?? null, documentRoot: docroot, skipPolicy: override });
    let domain = created.domain;
    const warnings = [...created.warnings];
    const wwwMode = body.www_mode && body.type !== 'subdomain' && body.type !== 'alias' ? body.www_mode : undefined;
    if (body.php_version || wwwMode) {
      try {
        const r = await updateDomain(account, domain, { ...(body.php_version ? { php_version: body.php_version } : {}), ...(wwwMode ? { www_mode: wwwMode } : {}) });
        domain = r.domain;
        warnings.push(...r.warnings);
      } catch (err) {
        await deleteDomain(account, domain, { deleteFiles: true }).catch(() => {});
        throw err;
      }
    }
    audit(req, 'domains.create', { accountId: account.id, target: name, details: { type: body.type, parent: parent?.name ?? null, document_root: domain.document_root } });
    reply.code(201);
    return { ...serializeDomain(account, selectDomainRow(domain.id)!), warnings: warningsOf(req, warnings) };
  });

  // ------------------------------------------------------------------ domains: update
  app.patch('/accounts/:accountId/domains/:domainId', async (req) => {
    const account = domainsAccount(req, true);
    const d = loadDomain(account, idOf(req, 'domainId'));
    const body = parse(patchSchema, req.body, req);
    if (d.type === 'alias') {
      throw httpError.badRequest({ id: 'Alias mengikuti pengaturan situs tujuan. Ubah pengaturan pada domain induknya.', en: 'An alias follows its target site. Change the settings on the parent domain.' });
    }
    if (d.type === 'subdomain' && body.www_mode !== undefined) {
      throw httpError.badRequest({ id: 'Pengaturan www tidak berlaku untuk subdomain.', en: 'The www setting does not apply to subdomains.' });
    }
    const changes: Parameters<typeof updateDomain>[2] = {};
    if (body.document_root !== undefined) changes.document_root = assertSafeDocroot(account, body.document_root);
    if (body.php_version !== undefined) changes.php_version = body.php_version;
    if (body.force_https !== undefined) changes.force_https = truthy(body.force_https);
    if (body.www_mode !== undefined) changes.www_mode = body.www_mode;
    if (!Object.keys(changes).length) throw httpError.badRequest({ id: 'Tidak ada perubahan yang dikirim.', en: 'No changes were sent.' });

    const before = { document_root: d.document_root, php_version: d.php_version, force_https: d.force_https, www_mode: d.www_mode };
    let result;
    try {
      result = await updateDomain(account, d, changes);
    } catch (err) {
      update('domains', d.id, before);
      await rebuildPools(account).catch(() => {});
      await rebuildSite(d.id).catch(() => {});
      throw err;
    }
    const warnings = warningsOf(req, result.warnings);
    if (changes.force_https && !flag(result.domain.ssl_enabled)) {
      warnings.push(msg(req, { id: 'Paksa HTTPS disimpan, tetapi baru aktif setelah sertifikat SSL terpasang untuk domain ini.', en: 'Force HTTPS is saved but only takes effect once an SSL certificate is installed for this domain.' }));
    }
    audit(req, 'domains.update', { accountId: account.id, target: d.name, details: { changes, before } });
    return { ...serializeDomain(account, selectDomainRow(d.id)!), warnings };
  });

  // ------------------------------------------------------------------ domains: delete
  app.delete('/accounts/:accountId/domains/:domainId', async (req) => {
    const account = domainsAccount(req, true);
    const d = loadDomain(account, idOf(req, 'domainId'));
    const fromBody = req.body && typeof req.body === 'object' ? parse(deleteSchema, req.body, req) : {};
    const fromQuery = parse(deleteSchema, req.query ?? {}, req);
    const deleteFiles = truthy(fromBody.delete_files ?? fromQuery.delete_files);
    if (d.type === 'primary') {
      throw httpError.badRequest({ id: 'Domain utama tidak dapat dihapus. Hubungi penyedia hosting untuk mengganti domain utama.', en: 'The primary domain cannot be removed. Contact your hosting provider to change it.' });
    }
    const children = all<DomainRow>('SELECT * FROM domains WHERE parent_id = ?', d.id);
    if (deleteFiles) {
      const doomed = [d, ...children];
      for (const x of doomed) if (x.document_root) assertSafeDocroot(account, x.document_root);
      const shared = docrootConflicts(account.id, doomed);
      if (shared.length) {
        throw httpError.conflict({
          id: `Folder ${shared.join(', ')} masih dipakai domain lain, sehingga file tidak dapat dihapus. Hapus domain tanpa menghapus file, atau ubah folder dokumen domain lain terlebih dahulu.`,
          en: `The folder ${shared.join(', ')} is still used by another domain, so its files cannot be deleted. Remove the domain without deleting files, or change the other domain's document root first.`,
        });
      }
    }
    const warnings = await deleteDomain(account, d, { deleteFiles });
    audit(req, 'domains.delete', { accountId: account.id, target: d.name, details: { type: d.type, delete_files: deleteFiles, removed_children: children.map((c) => c.name) } });
    return { ok: true, removed: [d.name, ...children.map((c) => c.name)], warnings: warningsOf(req, warnings) };
  });

  // ------------------------------------------------------------------ domains: served check + config preview
  app.post('/accounts/:accountId/domains/:domainId/check', async (req) => {
    const account = domainsAccount(req);
    const d = loadDomain(account, idOf(req, 'domainId'));
    const siblings = all<DomainRow>('SELECT * FROM domains WHERE account_id = ?', account.id);
    const rules = all<RedirectRow>('SELECT * FROM domain_redirects WHERE account_id = ?', account.id);
    const result = await probeDomain(account, d, rules, siblings);
    return { ...result, issues: result.issues.map((i) => ({ level: i.level, code: i.code, message: msg(req, i.message) })) };
  });

  app.get('/accounts/:accountId/domains/:domainId/nginx', async (req) => {
    const account = domainsAccount(req);
    if (!isStaff(requireUser(req))) throw httpError.forbidden();
    const d = loadDomain(account, idOf(req, 'domainId'));
    const site = siteOf(d);
    return { domain: d.name, site: site.name, path: siteConfPath(site.name), config: previewSite(site.id) };
  });

  // ------------------------------------------------------------------ maintenance
  async function applyMaintenance(req: FastifyRequest, account: AccountRow, d: DomainRow, input: z.infer<typeof maintenanceInput>) {
    if (d.type === 'alias') {
      const parent = siteOf(d);
      throw httpError.badRequest({ id: `Alias mengikuti situs ${parent.name}. Atur mode pemeliharaan pada domain tersebut.`, en: `An alias follows the site ${parent.name}. Set maintenance mode on that domain.` });
    }
    const prevSettings = d.settings;
    const prev = readMaintenance(json(d.settings, {}));
    const next: MaintenanceSettings = {
      ...prev,
      enabled: input.enabled,
      title: input.title === undefined ? prev.title : input.title || null,
      message: input.message === undefined ? prev.message : input.message || null,
      allow_ips: input.allow_ips ? [...new Set(input.allow_ips.map(canonicalIp))] : prev.allow_ips,
      retry_after_minutes: input.retry_after_minutes ?? prev.retry_after_minutes,
      started_at: input.enabled ? (prev.enabled ? prev.started_at : now()) : null,
      started_by: input.enabled ? (prev.enabled ? prev.started_by : requireUser(req).username) : null,
    };
    await withSiteRebuild(d.id, () => setMaintenance(d, next), () => update('domains', d.id, { settings: prevSettings }));
    audit(req, next.enabled ? 'domains.maintenance_on' : 'domains.maintenance_off', {
      accountId: account.id,
      target: d.name,
      details: { allow_ips: next.allow_ips, retry_after_minutes: next.retry_after_minutes },
    });
    return next;
  }

  const maintenanceView = (req: FastifyRequest, d: DomainRow, m: MaintenanceSettings) => ({
    domain_id: d.id,
    domain: d.name,
    ...m,
    effective_title: m.title || DEFAULT_TITLE,
    effective_message: m.message || DEFAULT_MESSAGE,
    preview_html: renderMaintenancePage(m, d.name),
    client_ip: req.ip,
  });

  app.get('/accounts/:accountId/domains/:domainId/maintenance', async (req) => {
    const account = domainsAccount(req);
    const d = loadDomain(account, idOf(req, 'domainId'));
    if (d.type === 'alias') throw httpError.badRequest({ id: 'Alias mengikuti situs tujuan.', en: 'An alias follows its target site.' });
    return maintenanceView(req, d, readMaintenance(json(d.settings, {})));
  });

  app.put('/accounts/:accountId/domains/:domainId/maintenance', async (req) => {
    const account = domainsAccount(req, true);
    const d = loadDomain(account, idOf(req, 'domainId'));
    const input = parse(maintenanceInput, req.body, req);
    const next = await applyMaintenance(req, account, d, input);
    return maintenanceView(req, d, next);
  });

  /** Switch maintenance mode on/off for several sites (or all) at once. */
  app.put('/accounts/:accountId/domains/maintenance', async (req) => {
    const account = domainsAccount(req, true);
    const body = parse(maintenanceInput.extend({ domain_ids: z.array(zId).max(200).optional(), all: zBool.optional() }), req.body, req);
    const sites = all<DomainRow>(`SELECT * FROM domains WHERE account_id = ? AND type != 'alias' ORDER BY name`, account.id).filter(
      (s) => truthy(body.all) || body.domain_ids?.includes(s.id),
    );
    if (!sites.length) throw httpError.badRequest({ id: 'Pilih minimal satu domain.', en: 'Select at least one domain.' });
    const { domain_ids: _ids, all: _all, ...input } = body;
    const results: { id: number; name: string; ok: boolean; error?: string }[] = [];
    for (const site of sites) {
      try {
        await applyMaintenance(req, account, site, input);
        results.push({ id: site.id, name: site.name, ok: true });
      } catch (err: any) {
        results.push({ id: site.id, name: site.name, ok: false, error: err?.msg ? msg(req, err.msg) : msg(req, { id: 'Gagal menerapkan perubahan.', en: 'Failed to apply the change.' }) });
      }
    }
    return { enabled: body.enabled, results };
  });

  // ------------------------------------------------------------------ HTTPS security headers
  app.get('/accounts/:accountId/domains/:domainId/security-headers', async (req) => {
    const account = domainsAccount(req);
    const d = loadDomain(account, idOf(req, 'domainId'));
    if (d.type === 'alias') throw httpError.badRequest({ id: 'Alias mengikuti situs tujuan.', en: 'An alias follows its target site.' });
    return presentSecurityHeaders(d);
  });

  app.put('/accounts/:accountId/domains/:domainId/security-headers', async (req) => {
    const account = domainsAccount(req, true);
    const d = loadDomain(account, idOf(req, 'domainId'));
    if (d.type === 'alias') {
      const parent = siteOf(d);
      throw httpError.badRequest({
        id: `Alias mengikuti situs ${parent.name}. Atur header keamanan pada domain tersebut.`,
        en: `An alias follows the site ${parent.name}. Set security headers on that domain.`,
      });
    }
    const input = parse(securityHeaderPatchSchema, req.body, req);
    if (!Object.keys(input).length) throw httpError.badRequest({ id: 'Tidak ada perubahan yang dikirim.', en: 'No changes were sent.' });
    const prevSettings = d.settings;
    await withSiteRebuild(d.id, () => saveSecurityHeaderSettings(d, input), () => update('domains', d.id, { settings: prevSettings }));
    audit(req, 'domains.security_headers', { accountId: account.id, target: d.name, details: input });
    return presentSecurityHeaders(loadDomain(account, d.id));
  });

  // ------------------------------------------------------------------ redirects
  const redirectAccount = (req: FastifyRequest, write = false) => loadAccount(req, idOf(req, 'accountId'), { feature: 'redirects', write });

  const loadRedirect = (account: AccountRow, id: string | number): RedirectRow & { domain_name: string } => {
    const r = get<RedirectRow & { domain_name: string }>(
      `SELECT r.*, d.name AS domain_name FROM domain_redirects r JOIN domains d ON d.id = r.domain_id WHERE r.id = ? AND r.account_id = ?`,
      Number(id),
      account.id,
    );
    if (!r) throw httpError.notFound({ id: 'Pengalihan tidak ditemukan.', en: 'Redirect not found.' });
    return r;
  };
  const siteIdOfDomain = (domainId: number) => siteOf(get<DomainRow>('SELECT * FROM domains WHERE id = ?', domainId)!).id;
  const restoreRow = (r: RedirectRow) => {
    const { domain_name: _n, ...row } = r as RedirectRow & { domain_name?: string };
    insert('domain_redirects', row as any);
  };

  app.get('/accounts/:accountId/redirects', async (req) => {
    const account = redirectAccount(req);
    const q = listQuery(req);
    const qs = parse(redirectListQuery, req.query, req);
    const where = ['r.account_id = ?'];
    const params: (string | number)[] = [account.id];
    if (qs.domain_id) {
      where.push('r.domain_id = ?');
      params.push(qs.domain_id);
    }
    if (qs.enabled) {
      where.push('r.enabled = ?');
      params.push(Number(qs.enabled));
    }
    if (q.search) {
      where.push(`(d.name LIKE ? ESCAPE '\\' OR r.source_path LIKE ? ESCAPE '\\' OR r.destination LIKE ? ESCAPE '\\')`);
      params.push(like(q.search), like(q.search), like(q.search));
    }
    const sorts: Record<string, string> = { domain: 'd.name', source: 'r.source_path', destination: 'r.destination', status_code: 'r.status_code', created_at: 'r.created_at' };
    const page = paginate<RedirectRow & { domain_name: string }>(
      `SELECT r.*, d.name AS domain_name FROM domain_redirects r JOIN domains d ON d.id = r.domain_id WHERE ${where.join(' AND ')}`,
      params,
      { page: q.page, perPage: q.perPage, orderBy: `${sorts[q.sort] ?? 'd.name'} ${q.order}, r.source_path ASC, r.id ASC` },
    );
    return { ...page, items: page.items.map(serializeRedirect) };
  });

  app.post('/accounts/:accountId/redirects', async (req, reply) => {
    const account = redirectAccount(req, true);
    const body = parse(redirectSchema, req.body, req);
    const domain = loadDomain(account, body.domain_id);
    const wildcard = truthy(body.wildcard);
    const source = normalizeSourcePath(body.source_path);
    const dest = normalizeDestination(body.destination, wildcard);
    assertNoLoop(domain, { source_path: source, wildcard }, dest);
    const max = domainsSettings().max_redirects_per_domain;
    if (max > 0 && Number(scalar('SELECT COUNT(*) FROM domain_redirects WHERE domain_id = ?', domain.id)) >= max) {
      throw httpError.limit({ id: `Satu domain dapat memiliki maksimal ${max} pengalihan.`, en: `A domain can have at most ${max} redirects.` });
    }
    const dupSql = 'SELECT id FROM domain_redirects WHERE domain_id = ? AND source_path = ? AND www_handling = ? AND wildcard = ?';
    if (get(dupSql, domain.id, source, body.www_handling, wildcard ? 1 : 0)) {
      throw httpError.conflict({ id: `Sudah ada pengalihan untuk ${domain.name}${source}. Ubah pengalihan yang ada atau pilih path lain.`, en: `A redirect for ${domain.name}${source} already exists. Edit it or choose another path.` });
    }
    let id = 0;
    await withSiteRebuild(
      siteOf(domain).id,
      () => {
        id = insert('domain_redirects', {
          account_id: account.id, domain_id: domain.id, source_path: source, destination: dest.value, status_code: Number(body.status_code),
          wildcard: wildcard ? 1 : 0, www_handling: body.www_handling, enabled: truthy(body.enabled) ? 1 : 0, note: body.note || null,
        });
      },
      () => run('DELETE FROM domain_redirects WHERE id = ?', id),
    );
    audit(req, 'domains.redirect_create', { accountId: account.id, target: `${domain.name}${source}`, details: { destination: dest.value, status_code: Number(body.status_code), wildcard } });
    reply.code(201);
    return serializeRedirect(loadRedirect(account, id));
  });

  app.get('/accounts/:accountId/redirects/:redirectId', async (req) => serializeRedirect(loadRedirect(redirectAccount(req), idOf(req, 'redirectId'))));

  app.patch('/accounts/:accountId/redirects/:redirectId', async (req) => {
    const account = redirectAccount(req, true);
    const current = loadRedirect(account, idOf(req, 'redirectId'));
    const body = parse(redirectPatchSchema, req.body, req);
    const domain = loadDomain(account, body.domain_id ?? current.domain_id);
    const wildcard = body.wildcard !== undefined ? truthy(body.wildcard) : flag(current.wildcard);
    const source = body.source_path !== undefined ? normalizeSourcePath(body.source_path) : current.source_path;
    const dest = normalizeDestination(body.destination ?? current.destination, wildcard);
    const www = body.www_handling ?? current.www_handling;
    assertNoLoop(domain, { source_path: source, wildcard }, dest);
    const dup = get('SELECT id FROM domain_redirects WHERE domain_id = ? AND source_path = ? AND www_handling = ? AND wildcard = ? AND id != ?', domain.id, source, www, wildcard ? 1 : 0, current.id);
    if (dup) throw httpError.conflict({ id: `Sudah ada pengalihan untuk ${domain.name}${source}.`, en: `A redirect for ${domain.name}${source} already exists.` });
    const patch = {
      domain_id: domain.id, source_path: source, destination: dest.value, status_code: body.status_code !== undefined ? Number(body.status_code) : current.status_code,
      wildcard: wildcard ? 1 : 0, www_handling: www, enabled: body.enabled !== undefined ? (truthy(body.enabled) ? 1 : 0) : current.enabled,
      note: body.note !== undefined ? body.note || null : current.note, updated_at: now(),
    };
    const oldSite = siteIdOfDomain(current.domain_id);
    const newSite = siteOf(domain).id;
    await withSitesRebuild(
      [...new Set([newSite, oldSite])],
      () => update('domain_redirects', current.id, patch),
      () => update('domain_redirects', current.id, { domain_id: current.domain_id, source_path: current.source_path, destination: current.destination, status_code: current.status_code, wildcard: current.wildcard, www_handling: current.www_handling, enabled: current.enabled, note: current.note, updated_at: current.updated_at }),
    );
    audit(req, 'domains.redirect_update', { accountId: account.id, target: `${domain.name}${source}`, details: { destination: dest.value, enabled: !!patch.enabled } });
    return serializeRedirect(loadRedirect(account, current.id));
  });

  app.delete('/accounts/:accountId/redirects/:redirectId', async (req) => {
    const account = redirectAccount(req, true);
    const r = loadRedirect(account, idOf(req, 'redirectId'));
    await withSiteRebuild(siteIdOfDomain(r.domain_id), () => run('DELETE FROM domain_redirects WHERE id = ?', r.id), () => restoreRow(r));
    audit(req, 'domains.redirect_delete', { accountId: account.id, target: `${r.domain_name}${r.source_path}`, details: { destination: r.destination } });
    return { ok: true };
  });

  app.post('/accounts/:accountId/redirects/bulk', async (req) => {
    const account = redirectAccount(req, true);
    const { action, ids } = parse(z.object({ action: z.enum(['enable', 'disable', 'delete']), ids: z.array(zId).min(1).max(200) }), req.body, req);
    const rows = ids.map((id) => get<RedirectRow>('SELECT * FROM domain_redirects WHERE id = ? AND account_id = ?', id, account.id)).filter((r): r is RedirectRow => !!r);
    if (!rows.length) throw httpError.notFound({ id: 'Pengalihan tidak ditemukan.', en: 'Redirects not found.' });
    const sites = [...new Set(rows.map((r) => siteIdOfDomain(r.domain_id)))];
    const apply = () => rows.forEach((r) => (action === 'delete' ? run('DELETE FROM domain_redirects WHERE id = ?', r.id) : update('domain_redirects', r.id, { enabled: action === 'enable' ? 1 : 0 })));
    const undo = () => rows.forEach((r) => (action === 'delete' ? restoreRow(r) : update('domain_redirects', r.id, { enabled: r.enabled })));
    await withSitesRebuild(sites, apply, undo);
    audit(req, 'domains.redirect_bulk', { accountId: account.id, target: action, details: { ids: rows.map((r) => r.id) } });
    return { ok: true, affected: rows.length };
  });

  /** "What happens when a visitor opens this URL?" */
  app.post('/accounts/:accountId/redirects/test', async (req) => {
    const account = redirectAccount(req);
    const { url } = parse(z.object({ url: z.string().trim().min(3).max(2048) }), req.body, req);
    let u: URL;
    try {
      u = new URL(/^https?:\/\//i.test(url) ? url : `http://${url}`);
    } catch {
      throw httpError.badRequest({ id: 'URL tidak valid.', en: 'Invalid URL.' });
    }
    const domains = all<DomainRow>('SELECT * FROM domains WHERE account_id = ?', account.id);
    const host = u.hostname.toLowerCase();
    if (!domains.some((d) => host === d.name || (d.type !== 'subdomain' && host === `www.${d.name}`))) {
      throw httpError.badRequest({ id: 'Domain pada URL ini bukan milik akun Anda.', en: 'The domain in this URL does not belong to your account.' });
    }
    const rules = all<RedirectRow>('SELECT * FROM domain_redirects WHERE account_id = ?', account.id);
    const hit = matchRedirect(rules, domains, host, `${u.pathname}${u.search}`, u.protocol.replace(':', ''));
    return hit
      ? { matched: true, status_code: hit.rule.status_code, location: hit.location, redirect_id: hit.rule.id }
      : { matched: false, status_code: null, location: null, redirect_id: null };
  });
}
