/**
 * ssl — SSL/TLS manager, AutoSSL (Let's Encrypt / ZeroSSL) and service certificates.
 * Hosting area : /api/accounts/:accountId/ssl/...
 * Admin area   : /api/admin/ssl/...
 * See docs/api/ssl.md.
 */
import { dirname } from 'node:path/posix';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, loadAccount, requirePerm, requireRole, requireUser } from '../../core/auth.ts';
import { all, get, insert, json, paginate, run, scalar, tx, update } from '../../core/db.ts';
import { accountHasFeature, registerUsageProvider } from '../../core/features.ts';
import { httpError, likeTerm, listQuery, localeOf, parse, pickMsg, sortColumn, type Msg } from '../../core/http.ts';
import { enqueue, getJob } from '../../core/jobs.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSearchProvider } from '../../core/search.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { addDays, sqlDate } from '../../core/util.ts';
import { normalizeDomain, zEmail, zId } from '../../core/validators.ts';
import { registerSslProvider, siteOf } from '../../core/webserver.ts';
import { checkDns, dnsProblemMsg, simulateIssue } from './acme.ts';
import {
  autosslBlockedReason,
  dailyTick,
  desiredNames,
  domainAutosslEnabled,
  issueForAccount,
  issueForSite,
  runCycle,
  accountAutosslEnabled,
} from './autossl.ts';
import {
  buildChain,
  certCoversHost,
  createCsr,
  createLeafCertificate,
  describeCert,
  generateRsaKeyPem,
  keyFingerprint,
  keyMatchesCert,
  normalizePrivateKey,
  splitPem,
} from './certs.ts';
import { rebuildMailSni, renderSni } from './mailsni.ts';
import {
  SERVICES,
  applyService,
  ensureAcmeWebroot,
  installCustomServiceCert,
  installServiceCert,
  issueServiceCert,
  removeServiceCert,
  selfSignedServiceCert,
  serviceOverview,
  type ServiceName,
} from './services.ts';
import {
  ACME_HOME,
  ACME_LOG,
  ACME_STAGE,
  KEY_ROOT,
  SSL_ROOT,
  KEY_TYPES,
  PROVIDERS,
  PROVIDER_INFO,
  patchSslSettings,
  patchSslState,
  registerSslSettings,
  sslSettings,
  sslState,
} from './settings.ts';
import {
  certDirOf,
  certFiles,
  certForDomain,
  certStatus,
  daysLeft,
  domainCertDir,
  installDomainCert,
  recordHistory,
  removeCertFiles,
  removeDomainCert,
  serializeCert,
  serializeHistory,
  sitesOf,
  type CertRow,
} from './store.ts';

registerSslSettings();

registerUsageProvider('ssl_certs', (a) => Number(get('SELECT COUNT(*) c FROM ssl_certs WHERE account_id = ?', a.id)?.c ?? 0));

const MAX_KEYS = 25;
const MAX_CSRS = 50;

// ------------------------------------------------------------------ helpers

const idOf = (req: { params: unknown }, key: string) => Number((req.params as Record<string, string>)[key]);

const zHost = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .transform((v, ctx) => {
    const wildcard = v.startsWith('*.');
    const norm = normalizeDomain(wildcard ? v.slice(2) : v);
    if (!norm) {
      ctx.addIssue({ code: 'custom', message: 'Nama domain tidak valid. / Invalid domain name.' });
      return z.NEVER;
    }
    return wildcard ? `*.${norm}` : norm;
  });

/** Service host names: a plain host name (no wildcard) — it ends up in acme.sh arguments and the Dovecot/Postfix SNI files. */
const zServiceHost = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .refine((v) => normalizeDomain(v) === v, 'Nama host tidak valid (tanpa wildcard). / Invalid host name (no wildcard).');

/** ZeroSSL EAB credentials are passed to acme.sh as arguments: restrict to the base64url/base64 alphabet, never a leading "-". */
const zEab = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^(?:[A-Za-z0-9_+/=][A-Za-z0-9_\-+/=]*)?$/, 'Format kredensial EAB tidak valid. / Invalid EAB credential format.');

const zPem = (max = 60_000) => z.string().min(20, 'Teks PEM terlalu pendek. / PEM text is too short.').max(max);

function siteOfAccount(account: AccountRow, domainId: number): DomainRow {
  const d = get<DomainRow>('SELECT * FROM domains WHERE id = ? AND account_id = ?', domainId, account.id);
  if (!d) throw httpError.notFound({ id: 'Domain tidak ditemukan.', en: 'Domain not found.' });
  if (d.type === 'alias') {
    throw httpError.badRequest({ id: 'Domain alias memakai sertifikat situs induknya. Pilih domain induknya.', en: 'Alias domains use the certificate of their parent site. Choose the parent domain.' });
  }
  return d;
}

function certOfAccount(account: AccountRow, certId: number): CertRow {
  const row = get<CertRow>(`SELECT * FROM ssl_certs WHERE id = ? AND account_id = ? AND scope = 'domain'`, certId, account.id);
  if (!row) throw httpError.notFound({ id: 'Sertifikat tidak ditemukan.', en: 'Certificate not found.' });
  return row;
}

const keyPath = (accountId: number, keyId: number) => `${KEY_ROOT}/${accountId}/${keyId}.pem`;

function activeAutosslJob(accountId: number) {
  return get<{ id: number }>(`SELECT id FROM jobs WHERE type = 'ssl.autossl' AND account_id = ? AND status IN ('queued', 'running') AND run_after <= ? ORDER BY id DESC LIMIT 1`, accountId, sqlDate());
}

function jobResponse(id: number) {
  return { job: getJob(id)! };
}

function warningsFor(req: Parameters<typeof localeOf>[0], msgs: Msg[]) {
  const locale = localeOf(req);
  return msgs.map((m) => pickMsg(m, locale));
}

/** Stored private key of the account by id (normalised). */
async function loadStoredKey(account: AccountRow, keyId: number) {
  const row = get<{ id: number }>('SELECT id FROM ssl_keys WHERE id = ? AND account_id = ?', keyId, account.id);
  if (!row) throw httpError.notFound({ id: 'Kunci privat tidak ditemukan.', en: 'Private key not found.' });
  const pem = await sys.readFile(keyPath(account.id, keyId));
  if (!pem) throw httpError.notFound({ id: 'File kunci privat tidak ditemukan di server.', en: 'The private key file is missing on the server.' });
  return normalizePrivateKey(pem);
}

async function findMatchingKey(account: AccountRow, leaf: string) {
  for (const k of all<{ id: number }>('SELECT id FROM ssl_keys WHERE account_id = ? ORDER BY id DESC', account.id)) {
    const pem = await sys.readFile(keyPath(account.id, k.id));
    if (!pem) continue;
    try {
      const key = normalizePrivateKey(pem);
      if (keyMatchesCert(leaf, key.key)) return key;
    } catch {
      /* ignore broken key */
    }
  }
  return null;
}

function statusItem(d: DomainRow, certs: Map<number, CertRow>, domains: Map<number, DomainRow>) {
  const site = d.type === 'alias' && d.parent_id ? (domains.get(d.parent_id) ?? d) : d;
  const cert = certs.get(site.id);
  return {
    domain_id: d.id,
    domain: d.name,
    type: d.type,
    site_domain: site.name,
    covered_by: d.id !== site.id ? site.name : null,
    ssl_enabled: !!site.ssl_enabled && !!cert,
    force_https: !!site.force_https,
    status: cert ? certStatus(cert) : 'none',
    certificate: cert ? serializeCert(cert) : null,
    autossl: { excluded: !domainAutosslEnabled(site.id), names: d.id === site.id && d.type !== 'alias' ? desiredNames(site).map((n) => n.name) : [] },
  };
}

// ------------------------------------------------------------------ module

export default defineModule({
  name: 'ssl',
  order: 240,
  schema: readSchema(import.meta.url),
  features: [
    { key: 'ssl', group: 'ssl', label: { id: 'SSL/TLS', en: 'SSL/TLS' }, description: { id: 'Kelola sertifikat SSL, kunci privat dan CSR.', en: 'Manage SSL certificates, private keys and CSRs.' } },
    { key: 'autossl', group: 'ssl', label: { id: 'AutoSSL (Let\'s Encrypt)', en: 'AutoSSL (Let\'s Encrypt)' }, description: { id: 'Sertifikat gratis yang diterbitkan dan diperpanjang otomatis.', en: 'Free certificates issued and renewed automatically.' } },
  ],
  permissions: [
    { key: 'ssl.manage', group: 'ssl', label: { id: 'Kelola SSL/TLS pelanggan', en: 'Manage customer SSL/TLS' }, description: { id: 'Melihat sertifikat, menjalankan AutoSSL dan mengatur AutoSSL per akun.', en: 'View certificates, run AutoSSL and toggle AutoSSL per account.' }, default: true },
  ],

  async init() {
    registerSslProvider((domain) => {
      const site = siteOf(domain);
      if (!certForDomain(site.id)) return null;
      const f = certFiles(domainCertDir(site.name));
      return { cert: f.fullchain, key: f.key };
    });
    registerSearchProvider('ssl', (user, q) => {
      const term = q.trim();
      if (term.length < 2) return [];
      const scope = accountScope(user, 'a');
      return all<{ name: string; account_id: number; kind: string; not_after: string }>(
        `SELECT c.name, c.account_id, c.kind, c.not_after FROM ssl_certs c JOIN accounts a ON a.id = c.account_id
         WHERE c.scope = 'domain' AND ${scope.where} AND c.name LIKE ? ESCAPE '\\' ORDER BY c.name LIMIT 8`,
        ...scope.params,
        `%${likeTerm(term)}%`,
      ).map((r) => ({
        type: 'ssl',
        title: r.name,
        subtitle: `Sertifikat SSL · ${r.kind} · berlaku sampai ${r.not_after.slice(0, 10)}`,
        url: `/hosting/${r.account_id}/ssl`,
      }));
    });
    if (sys.isLinux) {
      await sys.mkdir(ACME_HOME, { mode: 0o700 }).catch(() => undefined);
      await sys.mkdir(ACME_STAGE, { mode: 0o700 }).catch(() => undefined);
      // /var/log/krevia belongs to the installer (root:adm 0751, nginx writes its own files there): only create it when missing,
      // sys.mkdir would chmod an existing directory to 0750 and lock nginx out of modsec_audit.log / panel-access.log.
      if (!(await sys.exists(dirname(ACME_LOG)))) await sys.mkdir(dirname(ACME_LOG), { mode: 0o751 }).catch(() => undefined);
      await sys.mkdir(SSL_ROOT, { mode: 0o711 }).catch(() => undefined);
      await ensureAcmeWebroot().catch((err) => console.error('[ssl] ACME webroot setup failed:', err.message));
    }
  },

  async routes(app) {
    // ============================================================== hosting area

    /** SSL/TLS Status: every domain of the account with its certificate state. */
    app.get('/accounts/:accountId/ssl/status', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl' });
      const q = listQuery(req);
      const domains = all<DomainRow>(`SELECT * FROM domains WHERE account_id = ? ORDER BY type = 'primary' DESC, name`, account.id);
      const byId = new Map(domains.map((d) => [d.id, d]));
      const certs = new Map(all<CertRow>(`SELECT * FROM ssl_certs WHERE account_id = ? AND scope = 'domain'`, account.id).map((c) => [c.domain_id!, c]));
      let items = domains.map((d) => statusItem(d, certs, byId));
      const summary = { total: items.length, valid: 0, expiring: 0, expired: 0, selfsigned: 0, none: 0 };
      for (const i of items) summary[i.status as keyof typeof summary]++;
      if (q.search) items = items.filter((i) => i.domain.includes(q.search.toLowerCase()));
      if (q.status) items = items.filter((i) => i.status === q.status);
      const total = items.length;
      const start = (q.page - 1) * q.perPage;
      const s = sslSettings();
      return {
        items: items.slice(start, start + q.perPage),
        total,
        page: q.page,
        perPage: q.perPage,
        pages: Math.max(1, Math.ceil(total / q.perPage)),
        summary,
        autossl: {
          feature_enabled: accountHasFeature(account, 'autossl'),
          global_enabled: s.autossl_enabled,
          account_enabled: accountAutosslEnabled(account.id),
          blocked_reason: ((m) => (m ? pickMsg(m, localeOf(req)) : null))(autosslBlockedReason(account)),
          provider: s.provider,
          provider_label: PROVIDER_INFO[s.provider].label,
          provider_trusted: PROVIDER_INFO[s.provider].trusted,
          renew_days_before: s.renew_days_before,
          job: ((j) => (j ? getJob(j.id) : null))(activeAutosslJob(account.id)),
        },
      };
    });

    /** Installed certificates of the account (SSL Storage Manager for the customer). */
    app.get('/accounts/:accountId/ssl/certificates', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl' });
      const q = listQuery(req);
      const page = paginate<CertRow>(
        `SELECT * FROM ssl_certs WHERE account_id = ? AND scope = 'domain' ${q.search ? `AND (name LIKE ? ESCAPE '\\' OR names LIKE ? ESCAPE '\\')` : ''}`,
        [account.id, ...(q.search ? [`%${likeTerm(q.search)}%`, `%${likeTerm(q.search)}%`] : [])],
        { page: q.page, perPage: q.perPage, orderBy: `${sortColumn(q.sort, { domain: 'name', not_after: 'not_after', kind: 'kind' }, 'name')} ${q.order}` },
      );
      return { ...page, items: page.items.map((c) => serializeCert(c)) };
    });

    app.get('/accounts/:accountId/ssl/certificates/:certId', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl' });
      const row = certOfAccount(account, idOf(req, 'certId'));
      const f = certFiles(certDirOf(row));
      const [cert, chain, full] = [await sys.readFile(f.cert), await sys.readFile(f.chain), await sys.readFile(f.fullchain)];
      return { ...serializeCert(row), certificate_pem: cert ?? '', chain_pem: chain ?? '', fullchain_pem: full ?? '' };
    });

    app.patch('/accounts/:accountId/ssl/certificates/:certId', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl', write: true });
      const row = certOfAccount(account, idOf(req, 'certId'));
      const body = parse(z.object({ auto_renew: z.boolean() }), req.body, req);
      if (row.kind !== 'autossl') {
        throw httpError.badRequest({ id: 'Perpanjangan otomatis hanya berlaku untuk sertifikat AutoSSL.', en: 'Automatic renewal only applies to AutoSSL certificates.' });
      }
      update('ssl_certs', row.id, { auto_renew: body.auto_renew });
      audit(req, 'ssl.update', { accountId: account.id, target: row.name, details: { auto_renew: body.auto_renew } });
      return serializeCert(get<CertRow>('SELECT * FROM ssl_certs WHERE id = ?', row.id)!);
    });

    app.delete('/accounts/:accountId/ssl/certificates/:certId', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl', write: true });
      const row = certOfAccount(account, idOf(req, 'certId'));
      const site = get<DomainRow>('SELECT * FROM domains WHERE id = ?', row.domain_id)!;
      await removeDomainCert(site, account, { source: 'user', userId: requireUser(req).id });
      audit(req, 'ssl.delete', { accountId: account.id, target: row.name, details: { kind: row.kind } });
      return { ok: true };
    });

    /** DNS readiness for AutoSSL (does each name point to this server?). */
    app.get('/accounts/:accountId/ssl/domains/:domainId/dns-check', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl' });
      const site = siteOfAccount(account, idOf(req, 'domainId'));
      const names = desiredNames(site).map((n) => n.name);
      const checks = await checkDns(names, account);
      const locale = localeOf(req);
      return {
        domain: site.name,
        ready: checks[0]?.ok ?? false,
        items: checks.map((c) => ({ ...c, message: c.ok ? null : pickMsg(dnsProblemMsg(c), locale) })),
      };
    });

    /** Exclude / include one domain from AutoSSL. */
    app.put('/accounts/:accountId/ssl/domains/:domainId/autossl', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'autossl', write: true });
      const site = siteOfAccount(account, idOf(req, 'domainId'));
      const body = parse(z.object({ enabled: z.boolean() }), req.body, req);
      run(
        `INSERT INTO ssl_domain_prefs (domain_id, account_id, autossl) VALUES (?, ?, ?)
         ON CONFLICT(domain_id) DO UPDATE SET autossl = excluded.autossl, updated_at = datetime('now')`,
        site.id, account.id, body.enabled ? 1 : 0,
      );
      audit(req, 'ssl.autossl_domain', { accountId: account.id, target: site.name, details: { enabled: body.enabled } });
      return { domain_id: site.id, domain: site.name, enabled: body.enabled };
    });

    /** AutoSSL: issue / renew now (background job). */
    app.post('/accounts/:accountId/ssl/autossl', async (req, reply) => {
      loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl', write: true });
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'autossl', write: true });
      const user = requireUser(req);
      const body = parse(
        z.object({ domain_ids: z.array(zId).max(50).optional(), force: z.boolean().optional(), replace_custom: z.boolean().optional() }),
        req.body ?? {},
        req,
      );
      const blocked = autosslBlockedReason(account);
      if (blocked) throw httpError.conflict(blocked);
      for (const id of body.domain_ids ?? []) siteOfAccount(account, id);
      const running = activeAutosslJob(account.id);
      if (running) {
        reply.code(202);
        return { ...jobResponse(running.id), already_running: true };
      }
      const id = enqueue(
        'ssl.autossl',
        { accountId: account.id, domainIds: body.domain_ids ?? [], force: body.force ?? false, replaceCustom: body.replace_custom ?? false, source: user.id === account.owner_id ? 'user' : 'admin', userId: user.id },
        { title: `AutoSSL — ${account.primary_domain}`, accountId: account.id, userId: user.id },
      );
      audit(req, 'ssl.autossl_run', { accountId: account.id, target: account.primary_domain, details: { domain_ids: body.domain_ids ?? 'all', force: body.force ?? false, job: id } });
      reply.code(202);
      return jobResponse(id);
    });

    /** Install a custom certificate (cert + key + CA bundle). */
    app.post('/accounts/:accountId/ssl/install', async (req, reply) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl', write: true });
      const user = requireUser(req);
      const body = parse(
        z.object({
          domain_id: zId,
          certificate: zPem(),
          private_key: zPem(20_000).optional(),
          key_id: zId.optional(),
          ca_bundle: zPem().optional(),
          also_apply_to: z.array(zId).max(25).optional(),
        }),
        req.body,
        req,
      );
      const site = siteOfAccount(account, body.domain_id);
      const certs = splitPem(body.certificate);
      if (!certs.length) throw httpError.badRequest({ id: 'Sertifikat tidak ditemukan pada teks yang ditempel.', en: 'No certificate found in the pasted text.' });
      const leaf = certs[0];
      const info = describeCert(leaf);
      if (info.is_ca) throw httpError.badRequest({ id: 'Ini adalah sertifikat CA, bukan sertifikat domain. Tempel sertifikat domain Anda.', en: 'This is a CA certificate, not a domain certificate. Paste your domain certificate.' });
      if (daysLeft(info.not_after) < 0) throw httpError.badRequest({ id: `Sertifikat sudah kedaluwarsa pada ${info.not_after.slice(0, 10)}.`, en: `The certificate expired on ${info.not_after.slice(0, 10)}.` });
      if (!certCoversHost(leaf, site.name)) {
        throw httpError.badRequest({ id: `Sertifikat tidak mencakup ${site.name}. Nama pada sertifikat: ${info.names.join(', ') || '(kosong)'}.`, en: `The certificate does not cover ${site.name}. Names on the certificate: ${info.names.join(', ') || '(none)'}.` });
      }
      let key;
      if (body.private_key) key = normalizePrivateKey(body.private_key);
      else if (body.key_id) key = await loadStoredKey(account, body.key_id);
      else key = await findMatchingKey(account, leaf);
      if (!key) {
        throw httpError.badRequest({ id: 'Kunci privat belum diberikan dan tidak ada kunci tersimpan yang cocok dengan sertifikat ini.', en: 'No private key was provided and no stored key matches this certificate.' });
      }
      if (!keyMatchesCert(leaf, key.key)) throw httpError.badRequest({ id: 'Kunci privat tidak cocok dengan sertifikat.', en: 'The private key does not match the certificate.' });

      const warnings: Msg[] = [];
      if (new Date(info.not_before.replace(' ', 'T') + 'Z').getTime() > Date.now() + 86400_000) {
        warnings.push({ id: `Sertifikat baru berlaku mulai ${info.not_before.slice(0, 10)}; browser akan menolaknya sampai tanggal itu.`, en: `The certificate is only valid from ${info.not_before.slice(0, 10)}; browsers will reject it until then.` });
      }
      const chain = buildChain(leaf, [...certs.slice(1), ...splitPem(body.ca_bundle ?? '')]);
      if (!chain.complete && !info.self_signed) {
        warnings.push({ id: 'Rantai sertifikat (CA bundle) belum lengkap; sebagian browser/klien mungkin menampilkan peringatan.', en: 'The certificate chain (CA bundle) is incomplete; some browsers/clients may show a warning.' });
      }
      const kind = info.self_signed ? 'selfsigned' : 'custom';
      const targets = [site];
      for (const id of body.also_apply_to ?? []) {
        if (id === site.id) continue;
        const other = get<DomainRow>('SELECT * FROM domains WHERE id = ? AND account_id = ? AND type != ?', id, account.id, 'alias');
        if (!other) throw httpError.notFound({ id: 'Domain tidak ditemukan.', en: 'Domain not found.' });
        if (certCoversHost(leaf, other.name)) targets.push(other);
        else warnings.push({ id: `${other.name} dilewati karena tidak tercakup oleh sertifikat ini.`, en: `${other.name} was skipped because the certificate does not cover it.` });
      }
      const applied: CertRow[] = [];
      for (const t of targets) {
        applied.push(
          await installDomainCert({ account, site: t, certPem: leaf, chainPems: chain.chain, keyPem: key.pem, kind, provider: 'custom', autoRenew: false, chainComplete: chain.complete || info.self_signed, action: 'install', source: user.id === account.owner_id ? 'user' : 'admin', userId: user.id }),
        );
        audit(req, 'ssl.install', { accountId: account.id, target: t.name, details: { kind, issuer: info.issuer_cn, not_after: info.not_after } });
      }
      reply.code(201);
      return { ...serializeCert(applied[0]), applied_to: applied.map((c) => c.name), warnings: warningsFor(req, warnings) };
    });

    /** Self-signed certificate (immediate HTTPS for testing / staging). */
    app.post('/accounts/:accountId/ssl/selfsigned', async (req, reply) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl', write: true });
      const user = requireUser(req);
      const body = parse(
        z.object({
          domain_id: zId,
          names: z.array(zHost).min(1).max(20).optional(),
          days: z.coerce.number().int().min(1).max(3650).default(365),
          key_bits: z.union([z.literal(2048), z.literal(3072), z.literal(4096)]).default(2048),
          organization: z.string().trim().max(64).optional(),
          organization_unit: z.string().trim().max(64).optional(),
          city: z.string().trim().max(64).optional(),
          state: z.string().trim().max(64).optional(),
          country: z.string().trim().length(2).regex(/^[A-Za-z]{2}$/).optional(),
          email: zEmail.optional(),
        }),
        req.body,
        req,
      );
      const site = siteOfAccount(account, body.domain_id);
      const names = body.names ?? desiredNames(site).filter((n) => n.kind === 'site').map((n) => n.name);
      for (const n of names) {
        const base = n.startsWith('*.') ? n.slice(2) : n;
        if (base !== site.name && !base.endsWith(`.${site.name}`) && !(base === `www.${site.name}`)) {
          throw httpError.badRequest({ id: `${n} bukan bagian dari domain ${site.name}.`, en: `${n} is not part of ${site.name}.` });
        }
      }
      if (!names.includes(site.name)) names.unshift(site.name);
      const keyPem = await generateRsaKeyPem(body.key_bits);
      const certPem = createLeafCertificate({
        keyPem,
        names,
        days: body.days,
        subject: { o: body.organization, ou: body.organization_unit, l: body.city, st: body.state, c: body.country, email: body.email },
      });
      const row = await installDomainCert({ account, site, certPem, chainPems: [], keyPem, kind: 'selfsigned', provider: 'self', autoRenew: false, action: 'selfsigned', source: user.id === account.owner_id ? 'user' : 'admin', userId: user.id });
      audit(req, 'ssl.selfsigned', { accountId: account.id, target: site.name, details: { days: body.days, names } });
      reply.code(201);
      return serializeCert(row);
    });

    // ---- private keys

    app.get('/accounts/:accountId/ssl/keys', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl' });
      const items = all<Record<string, any>>(
        `SELECT k.*, (SELECT COUNT(*) FROM ssl_csrs c WHERE c.key_id = k.id) AS csr_count FROM ssl_keys k WHERE k.account_id = ? ORDER BY k.id DESC`,
        account.id,
      );
      return { items };
    });

    app.post('/accounts/:accountId/ssl/keys', async (req, reply) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl', write: true });
      const body = parse(
        z.object({ name: z.string().trim().min(1).max(60), bits: z.union([z.literal(2048), z.literal(3072), z.literal(4096)]).default(2048) }),
        req.body,
        req,
      );
      if (scalar<number>('SELECT COUNT(*) FROM ssl_keys WHERE account_id = ?', account.id) >= MAX_KEYS) {
        throw httpError.limit({ id: `Batas ${MAX_KEYS} kunci privat tercapai. Hapus kunci yang tidak dipakai.`, en: `The limit of ${MAX_KEYS} private keys was reached. Delete unused keys.` });
      }
      const pem = await generateRsaKeyPem(body.bits);
      const { key } = normalizePrivateKey(pem);
      const id = insert('ssl_keys', { account_id: account.id, name: body.name, key_type: 'rsa', key_bits: body.bits, fingerprint: keyFingerprint(key) });
      await sys.mkdir(`${KEY_ROOT}/${account.id}`, { mode: 0o700 });
      await sys.writeFile(keyPath(account.id, id), pem, { mode: 0o600 });
      audit(req, 'ssl.key_create', { accountId: account.id, target: body.name, details: { bits: body.bits } });
      reply.code(201);
      // The private key is revealed exactly once, here.
      return { ...get<Record<string, unknown>>("SELECT * FROM ssl_keys WHERE id = ?", id), csr_count: 0, private_key: pem };
    });

    app.delete('/accounts/:accountId/ssl/keys/:keyId', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl', write: true });
      const keyId = idOf(req, 'keyId');
      const row = get<{ id: number; name: string }>('SELECT * FROM ssl_keys WHERE id = ? AND account_id = ?', keyId, account.id);
      if (!row) throw httpError.notFound({ id: 'Kunci privat tidak ditemukan.', en: 'Private key not found.' });
      tx(() => {
        run('DELETE FROM ssl_csrs WHERE key_id = ?', keyId);
        run('DELETE FROM ssl_keys WHERE id = ?', keyId);
      });
      await sys.remove(keyPath(account.id, keyId)).catch(() => undefined);
      audit(req, 'ssl.key_delete', { accountId: account.id, target: row.name });
      return { ok: true };
    });

    // ---- CSRs

    app.get('/accounts/:accountId/ssl/csrs', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl' });
      const rows = all<Record<string, any>>(`SELECT id, key_id, common_name, names, organization, country, created_at FROM ssl_csrs WHERE account_id = ? ORDER BY id DESC`, account.id);
      return { items: rows.map((r) => ({ ...r, names: json<string[]>(r.names, []) })) };
    });

    app.get('/accounts/:accountId/ssl/csrs/:csrId', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl' });
      const row = get<Record<string, any>>('SELECT * FROM ssl_csrs WHERE id = ? AND account_id = ?', idOf(req, 'csrId'), account.id);
      if (!row) throw httpError.notFound({ id: 'CSR tidak ditemukan.', en: 'CSR not found.' });
      return { ...row, names: json<string[]>(row.names, []) };
    });

    app.post('/accounts/:accountId/ssl/csrs', async (req, reply) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl', write: true });
      const body = parse(
        z.object({
          common_name: zHost,
          names: z.array(zHost).max(20).optional(),
          key_id: zId.optional(),
          key_bits: z.union([z.literal(2048), z.literal(3072), z.literal(4096)]).default(2048),
          organization: z.string().trim().max(64).default(''),
          organization_unit: z.string().trim().max(64).default(''),
          city: z.string().trim().max(64).default(''),
          state: z.string().trim().max(64).default(''),
          country: z.string().trim().length(2).regex(/^[A-Za-z]{2}$/).transform((v) => v.toUpperCase()).optional(),
          email: zEmail.optional(),
        }),
        req.body,
        req,
      );
      if (scalar<number>('SELECT COUNT(*) FROM ssl_csrs WHERE account_id = ?', account.id) >= MAX_CSRS) {
        throw httpError.limit({ id: `Batas ${MAX_CSRS} CSR tercapai. Hapus CSR yang tidak dipakai.`, en: `The limit of ${MAX_CSRS} CSRs was reached. Delete unused CSRs.` });
      }
      const names = [...new Set([body.common_name, ...(body.names ?? [])])];
      let keyId = body.key_id;
      let revealed: string | undefined;
      let key;
      if (keyId) key = await loadStoredKey(account, keyId);
      else {
        if (scalar<number>('SELECT COUNT(*) FROM ssl_keys WHERE account_id = ?', account.id) >= MAX_KEYS) {
          throw httpError.limit({ id: `Batas ${MAX_KEYS} kunci privat tercapai. Hapus kunci yang tidak dipakai.`, en: `The limit of ${MAX_KEYS} private keys was reached. Delete unused keys.` });
        }
        const pem = await generateRsaKeyPem(body.key_bits);
        key = normalizePrivateKey(pem);
        keyId = insert('ssl_keys', { account_id: account.id, name: `csr-${body.common_name.replace(/^\*\./, 'wildcard-')}`.slice(0, 60), key_type: 'rsa', key_bits: body.key_bits, fingerprint: keyFingerprint(key.key) });
        await sys.mkdir(`${KEY_ROOT}/${account.id}`, { mode: 0o700 });
        await sys.writeFile(keyPath(account.id, keyId), pem, { mode: 0o600 });
        revealed = pem;
      }
      if (key.key.asymmetricKeyType !== 'rsa') throw httpError.badRequest({ id: 'CSR hanya dapat dibuat dari kunci RSA.', en: 'CSRs can only be created from RSA keys.' });
      const csrPem = createCsr({
        keyPem: key.pem,
        commonName: body.common_name,
        names,
        organization: body.organization,
        organizationUnit: body.organization_unit,
        city: body.city,
        state: body.state,
        country: body.country,
        email: body.email,
      });
      const id = insert('ssl_csrs', {
        account_id: account.id,
        key_id: keyId!,
        common_name: body.common_name,
        names,
        organization: body.organization,
        organization_unit: body.organization_unit,
        city: body.city,
        state: body.state,
        country: body.country ?? '',
        email: body.email ?? '',
        csr_pem: csrPem,
      });
      audit(req, 'ssl.csr_create', { accountId: account.id, target: body.common_name, details: { names, key_id: keyId } });
      reply.code(201);
      const row = get<Record<string, any>>('SELECT * FROM ssl_csrs WHERE id = ?', id)!;
      return { ...row, names, ...(revealed ? { private_key: revealed } : {}) };
    });

    app.delete('/accounts/:accountId/ssl/csrs/:csrId', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl', write: true });
      const row = get<{ id: number; common_name: string }>('SELECT * FROM ssl_csrs WHERE id = ? AND account_id = ?', idOf(req, 'csrId'), account.id);
      if (!row) throw httpError.notFound({ id: 'CSR tidak ditemukan.', en: 'CSR not found.' });
      run('DELETE FROM ssl_csrs WHERE id = ?', row.id);
      audit(req, 'ssl.csr_delete', { accountId: account.id, target: row.common_name });
      return { ok: true };
    });

    /** Issuance history of the account. */
    app.get('/accounts/:accountId/ssl/history', async (req) => {
      const account = loadAccount(req, idOf(req, 'accountId'), { feature: 'ssl' });
      const q = listQuery(req);
      const where = ['account_id = ?'];
      const params: (string | number)[] = [account.id];
      if (q.status) {
        where.push('status = ?');
        params.push(q.status);
      }
      if (q.search) {
        where.push(`domain_name LIKE ? ESCAPE '\\'`);
        params.push(`%${likeTerm(q.search)}%`);
      }
      const page = paginate(`SELECT * FROM ssl_history WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: 'id DESC' });
      return { ...page, items: page.items.map((r) => serializeHistory(r, localeOf(req))) };
    });

    // ============================================================== admin area

    /** Overview cards for the SSL admin page. */
    app.get('/admin/ssl/overview', async (req) => {
      const user = requirePerm(req, 'ssl.manage');
      const scope = accountScope(user, 'a');
      const s = sslSettings();
      const certs = all<{ kind: string; not_after: string; simulated: number }>(
        `SELECT c.kind, c.not_after, c.simulated FROM ssl_certs c JOIN accounts a ON a.id = c.account_id WHERE c.scope = 'domain' AND ${scope.where}`,
        ...scope.params,
      );
      const counts = { total: certs.length, valid: 0, expiring: 0, expired: 0, selfsigned: 0, autossl: 0, custom: 0, simulated: 0 };
      for (const c of certs) {
        counts[certStatus(c as any) as 'valid']++;
        counts[c.kind as 'autossl']++;
        if (c.simulated) counts.simulated++;
      }
      const sitesWithout = scalar<number>(
        `SELECT COUNT(*) FROM domains d JOIN accounts a ON a.id = d.account_id
         WHERE d.type != 'alias' AND ${scope.where} AND NOT EXISTS (SELECT 1 FROM ssl_certs c WHERE c.domain_id = d.id)`,
        ...scope.params,
      );
      const failed7d = scalar<number>(
        `SELECT COUNT(*) FROM ssl_history h JOIN accounts a ON a.id = h.account_id
         WHERE h.status = 'failed' AND h.created_at >= datetime('now', '-7 days') AND ${scope.where}`,
        ...scope.params,
      );
      const state = sslState();
      return {
        counts: { ...counts, sites_without_certificate: sitesWithout, failed_last_7_days: failed7d },
        autossl: {
          enabled: s.autossl_enabled,
          provider: s.provider,
          provider_label: PROVIDER_INFO[s.provider].label,
          acme_sh_installed: await sys.which('acme.sh'),
          last_run_at: state.last_run_at,
          last_run_summary: state.last_run_summary,
        },
      };
    });

    /** All certificates in the admin's scope (SSL Storage Manager + expiry alerts). */
    app.get('/admin/ssl/certificates', async (req) => {
      const user = requirePerm(req, 'ssl.manage');
      const q = listQuery(req);
      const qs = req.query as Record<string, string | undefined>;
      const scope = accountScope(user, 'a');
      const s = sslSettings();
      const where = [`c.scope = 'domain'`, scope.where];
      const params: (string | number)[] = [...scope.params];
      const status = q.status;
      if (status === 'expired') where.push(`c.not_after < datetime('now')`);
      else if (status === 'expiring') {
        where.push(`c.not_after >= datetime('now') AND c.not_after < datetime('now', ?)`);
        params.push(`+${s.expiring_days} days`);
      } else if (status === 'selfsigned') {
        where.push(`c.kind = 'selfsigned' AND c.not_after >= datetime('now', ?)`);
        params.push(`+${s.expiring_days} days`);
      } else if (status === 'valid') {
        where.push(`c.kind != 'selfsigned' AND c.not_after >= datetime('now', ?)`);
        params.push(`+${s.expiring_days} days`);
      }
      if (qs.kind && ['autossl', 'custom', 'selfsigned'].includes(qs.kind)) {
        where.push('c.kind = ?');
        params.push(qs.kind);
      }
      if (qs.accountId && Number(qs.accountId)) {
        where.push('c.account_id = ?');
        params.push(Number(qs.accountId));
      }
      if (qs.expires_within && Number(qs.expires_within) > 0) {
        where.push(`c.not_after < datetime('now', ?)`);
        params.push(`+${Math.min(3650, Number(qs.expires_within))} days`);
      }
      if (q.search) {
        const t = `%${likeTerm(q.search)}%`;
        where.push(`(c.name LIKE ? ESCAPE '\\' OR c.names LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')`);
        params.push(t, t, t, t);
      }
      const page = paginate<Record<string, any>>(
        `SELECT c.*, a.username AS account_username, a.primary_domain AS account_domain, u.username AS owner_username
         FROM ssl_certs c JOIN accounts a ON a.id = c.account_id JOIN users u ON u.id = a.owner_id WHERE ${where.join(' AND ')}`,
        params,
        { page: q.page, perPage: q.perPage, orderBy: `${sortColumn(q.sort, { domain: 'c.name', not_after: 'c.not_after', kind: 'c.kind', account: 'a.username', created: 'c.created_at' }, 'c.not_after')} ${q.sort ? q.order : 'ASC'}` },
      );
      return {
        ...page,
        items: page.items.map((r) => ({
          ...serializeCert(r as unknown as CertRow, { staff: true }),
          account: { id: r.account_id, username: r.account_username, primary_domain: r.account_domain, owner: r.owner_username },
        })),
      };
    });

    app.delete('/admin/ssl/certificates/:certId', async (req) => {
      const user = requirePerm(req, 'ssl.manage');
      const { account, row } = adminCert(req, user, idOf(req, 'certId'));
      const site = get<DomainRow>('SELECT * FROM domains WHERE id = ?', row.domain_id)!;
      await removeDomainCert(site, account, { source: 'admin', userId: user.id });
      audit(req, 'ssl.delete', { accountId: account.id, target: row.name, details: { kind: row.kind, by: 'admin' } });
      return { ok: true };
    });

    /** Re-issue one certificate now (AutoSSL). */
    app.post('/admin/ssl/certificates/:certId/renew', async (req, reply) => {
      const user = requirePerm(req, 'ssl.manage');
      const { account, row } = adminCert(req, user, idOf(req, 'certId'));
      if (row.kind === 'custom') {
        throw httpError.conflict({ id: 'Sertifikat kustom tidak diperpanjang otomatis. Hapus dulu atau minta pelanggan memasang sertifikat baru.', en: 'Custom certificates are not renewed automatically. Remove it first or ask the customer to install a new one.' });
      }
      const blocked = autosslBlockedReason(account);
      if (blocked) throw httpError.conflict(blocked);
      const id = enqueue('ssl.autossl', { accountId: account.id, domainIds: [row.domain_id], force: true, source: 'admin', userId: user.id }, { title: `AutoSSL — ${row.name}`, accountId: account.id, userId: user.id });
      audit(req, 'ssl.autossl_run', { accountId: account.id, target: row.name, details: { job: id, by: 'admin' } });
      reply.code(202);
      return jobResponse(id);
    });

    /** Run AutoSSL now: server-wide (super admin) or for the reseller's / the given account(s). */
    app.post('/admin/ssl/autossl/run', async (req, reply) => {
      const user = requirePerm(req, 'ssl.manage');
      const body = parse(z.object({ account_id: zId.optional() }), req.body ?? {}, req);
      let accountId: number | null = null;
      if (body.account_id) accountId = loadAccount(req, body.account_id).id;
      const payload = { accountId, resellerId: !accountId && user.role === 'admin' ? user.id : null, userId: user.id };
      const id = enqueue('ssl.cycle', payload, { title: accountId ? 'AutoSSL — akun' : 'AutoSSL — semua akun', accountId, userId: user.id });
      audit(req, 'ssl.autossl_run_all', { accountId, details: { job: id, scope: accountId ? 'account' : user.role === 'admin' ? 'reseller' : 'server' } });
      reply.code(202);
      return jobResponse(id);
    });

    /** Accounts with their AutoSSL state (enable/disable per account). */
    app.get('/admin/ssl/accounts', async (req) => {
      const user = requirePerm(req, 'ssl.manage');
      const q = listQuery(req);
      const scope = accountScope(user, 'a');
      const where = [scope.where];
      const params: (string | number)[] = [...scope.params];
      if (q.search) {
        const t = `%${likeTerm(q.search)}%`;
        where.push(`(a.username LIKE ? ESCAPE '\\' OR a.primary_domain LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')`);
        params.push(t, t, t);
      }
      if (q.status === 'enabled') where.push('COALESCE(p.autossl, 1) = 1');
      if (q.status === 'disabled') where.push('COALESCE(p.autossl, 1) = 0');
      const page = paginate<Record<string, any>>(
        `SELECT a.*, u.username AS owner_username,
           COALESCE(p.autossl, 1) AS autossl,
           (SELECT COUNT(*) FROM domains d WHERE d.account_id = a.id AND d.type != 'alias') AS sites,
           (SELECT COUNT(*) FROM ssl_certs c WHERE c.account_id = a.id) AS certificates
         FROM accounts a JOIN users u ON u.id = a.owner_id LEFT JOIN ssl_account_prefs p ON p.account_id = a.id WHERE ${where.join(' AND ')}`,
        params,
        { page: q.page, perPage: q.perPage, orderBy: `${sortColumn(q.sort, { username: 'a.username', domain: 'a.primary_domain', certificates: 'certificates' }, 'a.username')} ${q.order}` },
      );
      return {
        ...page,
        items: page.items.map((r) => ({
          id: r.id,
          username: r.username,
          primary_domain: r.primary_domain,
          status: r.status,
          owner: r.owner_username,
          sites: r.sites,
          certificates: r.certificates,
          autossl_enabled: !!r.autossl,
          autossl_feature: accountHasFeature(r as AccountRow, 'autossl'),
        })),
      };
    });

    app.put('/admin/ssl/accounts/:accountId/autossl', async (req) => {
      requirePerm(req, 'ssl.manage');
      const account = loadAccount(req, idOf(req, 'accountId'));
      const body = parse(z.object({ enabled: z.boolean() }), req.body, req);
      run(
        `INSERT INTO ssl_account_prefs (account_id, autossl) VALUES (?, ?)
         ON CONFLICT(account_id) DO UPDATE SET autossl = excluded.autossl, updated_at = datetime('now')`,
        account.id, body.enabled ? 1 : 0,
      );
      audit(req, 'ssl.autossl_account', { accountId: account.id, target: account.username, details: { enabled: body.enabled } });
      return { account_id: account.id, username: account.username, autossl_enabled: body.enabled };
    });

    /** SSL issuance history in the admin's scope. */
    app.get('/admin/ssl/history', async (req) => {
      const user = requirePerm(req, 'ssl.manage');
      const q = listQuery(req);
      const qs = req.query as Record<string, string | undefined>;
      const scope = accountScope(user, 'a');
      const where = [user.role === 'super_admin' ? '1=1' : `(h.account_id IS NOT NULL AND ${scope.where})`];
      const params: (string | number)[] = user.role === 'super_admin' ? [] : [...scope.params];
      if (q.status) {
        where.push('h.status = ?');
        params.push(q.status);
      }
      if (qs.action) {
        where.push('h.action = ?');
        params.push(qs.action);
      }
      if (qs.accountId && Number(qs.accountId)) {
        where.push('h.account_id = ?');
        params.push(Number(qs.accountId));
      }
      if (q.search) {
        where.push(`h.domain_name LIKE ? ESCAPE '\\'`);
        params.push(`%${likeTerm(q.search)}%`);
      }
      const page = paginate(
        `SELECT h.*, a.username AS account_username FROM ssl_history h LEFT JOIN accounts a ON a.id = h.account_id WHERE ${where.join(' AND ')}`,
        params,
        { page: q.page, perPage: q.perPage, orderBy: 'h.id DESC' },
      );
      return { ...page, items: page.items.map((r) => serializeHistory(r, localeOf(req))) };
    });

    // ---- settings (super admin)

    const settingsView = () => {
      const { zerossl_eab_hmac, ...rest } = sslSettings();
      return { ...rest, has_zerossl_eab_hmac: !!zerossl_eab_hmac, providers: PROVIDERS.map((p) => ({ key: p, ...PROVIDER_INFO[p] })), key_types: KEY_TYPES, state: sslState() };
    };

    app.get('/admin/ssl/settings', async (req) => {
      requireRole(req, 'super_admin');
      return settingsView();
    });

    app.put('/admin/ssl/settings', async (req) => {
      requireRole(req, 'super_admin');
      const hostname = z
        .string()
        .trim()
        .toLowerCase()
        .refine((v) => v === '' || normalizeDomain(v) !== null, 'Nama host tidak valid. / Invalid hostname.');
      const body = parse(
        z
          .object({
            provider: z.enum(PROVIDERS),
            account_email: z.union([zEmail, z.literal('')]),
            key_type: z.enum(KEY_TYPES),
            renew_days_before: z.coerce.number().int().min(7).max(60),
            expiring_days: z.coerce.number().int().min(1).max(60),
            notify_days: z.array(z.coerce.number().int().min(0).max(90)).max(8),
            autossl_enabled: z.boolean(),
            include_www: z.boolean(),
            include_mail: z.boolean(),
            issue_new_domains: z.boolean(),
            max_issue_per_run: z.coerce.number().int().min(1).max(500),
            zerossl_eab_kid: zEab(200),
            zerossl_eab_hmac: zEab(400),
            panel_hostname: hostname,
            mail_hostname: hostname,
          })
          .partial(),
        req.body,
        req,
      );
      const current = sslSettings();
      const next = { ...body } as Record<string, unknown>;
      if (body.notify_days) next.notify_days = [...new Set(body.notify_days)].sort((a, b) => b - a);
      if (body.provider === 'zerossl' || current.provider === 'zerossl') {
        const kid = body.zerossl_eab_kid ?? current.zerossl_eab_kid;
        const hmac = body.zerossl_eab_hmac ?? current.zerossl_eab_hmac;
        if (!!kid !== !!hmac) throw httpError.badRequest({ id: 'Isi EAB Key ID dan EAB HMAC key bersamaan, atau kosongkan keduanya.', en: 'Provide both the EAB Key ID and the EAB HMAC key, or leave both empty.' });
      }
      patchSslSettings(next);
      // new ACME account credentials -> register again with acme.sh on the next issuance
      if (['account_email', 'zerossl_eab_kid', 'zerossl_eab_hmac', 'provider'].some((k) => k in next && (next as Record<string, unknown>)[k] !== (current as unknown as Record<string, unknown>)[k])) {
        patchSslState({ registered: [] });
      }
      audit(req, 'ssl.settings', { details: { ...Object.fromEntries(Object.entries(next).filter(([k]) => k !== 'zerossl_eab_hmac')), eab_hmac_changed: 'zerossl_eab_hmac' in next } });
      return settingsView();
    });

    // ---- service certificates (super admin)

    app.get('/admin/ssl/services', async (req) => {
      requireRole(req, 'super_admin');
      return serviceOverview();
    });

    const zService = z.enum(SERVICES);
    const serviceParam = (req: { params: unknown }) => parse(zService, (req.params as { service: string }).service);

    app.post('/admin/ssl/services/:service/issue', async (req, reply) => {
      const user = requireRole(req, 'super_admin');
      const service = serviceParam(req) as ServiceName;
      const body = parse(z.object({ hostname: zServiceHost.optional() }), req.body ?? {}, req);
      const id = enqueue('ssl.service', { service, hostname: body.hostname ?? null, userId: user.id }, { title: `AutoSSL — layanan ${service}`, userId: user.id });
      audit(req, 'ssl.service_issue', { target: service, details: { hostname: body.hostname ?? null, job: id } });
      reply.code(202);
      return jobResponse(id);
    });

    app.post('/admin/ssl/services/:service/install', async (req, reply) => {
      const user = requireRole(req, 'super_admin');
      const service = serviceParam(req) as ServiceName;
      const body = parse(z.object({ certificate: zPem(), private_key: zPem(20_000), ca_bundle: zPem().optional(), hostname: zServiceHost.optional() }), req.body, req);
      const { row, warnings } = await installCustomServiceCert(service, body, { source: 'admin', userId: user.id });
      audit(req, 'ssl.service_install', { target: service, details: { hostname: row.name, not_after: row.not_after } });
      reply.code(201);
      return { ...serializeCert(row, { staff: true }), warnings: warningsFor(req, warnings) };
    });

    app.post('/admin/ssl/services/:service/selfsigned', async (req, reply) => {
      const user = requireRole(req, 'super_admin');
      const service = serviceParam(req) as ServiceName;
      const body = parse(z.object({ hostname: zServiceHost.optional(), days: z.coerce.number().int().min(1).max(3650).default(365) }), req.body ?? {}, req);
      const row = await selfSignedServiceCert(service, { hostname: body.hostname, days: body.days, source: 'admin', userId: user.id });
      audit(req, 'ssl.service_selfsigned', { target: service, details: { hostname: row.name } });
      reply.code(201);
      return serializeCert(row, { staff: true });
    });

    app.delete('/admin/ssl/services/:service', async (req) => {
      const user = requireRole(req, 'super_admin');
      const service = serviceParam(req) as ServiceName;
      if (!(await removeServiceCert(service, { source: 'admin', userId: user.id }))) throw httpError.notFound({ id: 'Sertifikat layanan belum dipasang.', en: 'No certificate is installed for this service.' });
      audit(req, 'ssl.service_delete', { target: service });
      return { ok: true };
    });

    /** Re-apply the service certificates (nginx reload / re-render Dovecot + Postfix SNI). */
    app.post('/admin/ssl/services/apply', async (req) => {
      requireRole(req, 'super_admin');
      await applyService('panel');
      const res = await rebuildMailSni();
      audit(req, 'ssl.service_apply', { details: { mail_hosts: res.hosts } });
      return { ok: true, mail_hosts: res.hosts, changed: res.changed };
    });

    /** Preview of the generated Dovecot / Postfix SNI files. */
    app.get('/admin/ssl/services/sni-preview', async (req) => {
      requireRole(req, 'super_admin');
      const r = renderSni();
      return { hosts: r.hosts, dovecot_conf: r.dovecot, postfix_sni_map: r.postfix };
    });

    function adminCert(req: Parameters<typeof loadAccount>[0], user: ReturnType<typeof requireUser>, certId: number) {
      const scope = accountScope(user, 'a');
      const row = get<CertRow>(
        `SELECT c.* FROM ssl_certs c JOIN accounts a ON a.id = c.account_id WHERE c.id = ? AND c.scope = 'domain' AND ${scope.where}`,
        certId,
        ...scope.params,
      );
      if (!row) throw httpError.notFound({ id: 'Sertifikat tidak ditemukan.', en: 'Certificate not found.' });
      return { row, account: loadAccount(req, row.account_id!) };
    }
  },

  hooks: {
    'domain.created': async ({ domain, account }) => {
      const s = sslSettings();
      if (!s.autossl_enabled || !s.issue_new_domains || autosslBlockedReason(account) || !accountHasFeature(account, 'ssl')) return;
      const site = siteOf(domain);
      if (!domainAutosslEnabled(site.id)) return;
      // DNS usually needs a few minutes to be reachable; AutoSSL checks it again before asking the CA.
      enqueue('ssl.autossl', { accountId: account.id, domainIds: [site.id], source: 'event', userId: null }, { title: `AutoSSL — ${site.name}`, accountId: account.id, runAfter: new Date(Date.now() + 3 * 60_000) });
    },
    'domain.deleting': async ({ domain, account }) => {
      if (domain.type !== 'alias') {
        await removeDomainCert(domain, account, { source: 'event', skipRebuild: true, quiet: true }).catch((err) => console.error('[ssl] cleanup on domain delete failed', err));
        run('DELETE FROM ssl_domain_prefs WHERE domain_id = ?', domain.id);
      }
    },
    'domain.deleted': async () => {
      await rebuildMailSni().catch((err) => console.error('[ssl] mail SNI rebuild failed', err));
    },
    'account.deleting': async ({ account }) => {
      for (const site of sitesOf(account.id)) {
        await removeDomainCert(site, account, { source: 'event', skipRebuild: true, quiet: true }).catch((err) => console.error('[ssl] cleanup on account delete failed', err));
      }
      await removeCertFiles(`${KEY_ROOT}/${account.id}`).catch(() => undefined);
      run('DELETE FROM ssl_csrs WHERE account_id = ?', account.id);
      run('DELETE FROM ssl_keys WHERE account_id = ?', account.id);
      run('DELETE FROM ssl_domain_prefs WHERE account_id = ?', account.id);
      run('DELETE FROM ssl_account_prefs WHERE account_id = ?', account.id);
      run('DELETE FROM ssl_certs WHERE account_id = ?', account.id);
    },
  },

  jobs: {
    'ssl.autossl': async (ctx) => {
      const p = ctx.payload as { accountId: number; domainIds?: number[]; force?: boolean; replaceCustom?: boolean; source?: 'user' | 'admin' | 'event'; userId?: number | null };
      const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', p.accountId);
      if (!account) {
        // the account was deleted after the job was queued (for example the smoke test's temporary account): nothing to do
        ctx.progress(100, 'Akun sudah dihapus, AutoSSL dilewati. / The account was deleted, AutoSSL skipped.');
        return { summary: { issued: 0, renewed: 0, skipped: 0, failed: 0 }, results: [], accountDeleted: true };
      }
      const blocked = autosslBlockedReason(account);
      if (blocked) throw new Error(pickMsg(blocked, 'id'));
      ctx.progress(2, 'Memeriksa DNS dan menghubungi penyedia sertifikat…');
      const results = await issueForAccount(account, {
        source: p.source ?? 'user',
        userId: p.userId ?? null,
        force: p.force,
        replaceCustom: p.replaceCustom,
        recordSkips: p.source !== 'event',
        domainIds: p.domainIds,
        onProgress: (done, total, last) => {
          ctx.progress(Math.round((done / total) * 100), `${last.domain}: ${last.status}`);
          ctx.log(`${last.domain}: ${last.status} — ${last.message}`);
        },
      });
      const summary = { issued: 0, renewed: 0, skipped: 0, failed: 0 };
      for (const r of results) summary[r.status]++;
      ctx.progress(100, `Selesai: ${summary.issued} diterbitkan, ${summary.renewed} diperbarui, ${summary.skipped} dilewati, ${summary.failed} gagal.`);
      return { summary, results };
    },
    'ssl.cycle': async (ctx) => {
      const p = ctx.payload as { accountId?: number | null; resellerId?: number | null; userId?: number | null };
      return runCycle({ source: 'admin', accountId: p.accountId, resellerId: p.resellerId, userId: p.userId, onProgress: (pct, msg) => ctx.progress(pct, msg) });
    },
    'ssl.service': async (ctx) => {
      const p = ctx.payload as { service: ServiceName; hostname?: string | null; userId?: number | null };
      ctx.progress(10, 'Memeriksa DNS dan menghubungi penyedia sertifikat…');
      const row = await issueServiceCert(p.service, { hostname: p.hostname ?? undefined, source: 'admin', userId: p.userId });
      ctx.progress(100, 'Sertifikat layanan berhasil dipasang.');
      return serializeCert(row, { staff: true });
    },
  },

  timers: [{ name: 'autossl-daily', everyMs: 3600_000, run: dailyTick }],

  async seed(ctx) {
    const { seedSsl } = await import('./seed.ts');
    await seedSsl(ctx);
  },
});

