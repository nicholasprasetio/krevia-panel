/** Hosting area: /api/accounts/:accountId/php/… (MultiPHP Manager, INI editor, extensions, phpinfo-lite). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { hasPerm, isStaff, loadAccount, requirePerm, requireUser } from '../../core/auth.ts';
import { all, get, paginate, update } from '../../core/db.ts';
import { emit } from '../../core/events.ts';
import { accountLimits } from '../../core/features.ts';
import { httpError, likeTerm, listQuery, parse, type Msg } from '../../core/http.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { getAccount, getDomain, updateDomain } from '../../core/provision.ts';
import { phpSocketPath, phpVersionFor, rebuildAccount } from '../../core/webserver.ts';
import { zId } from '../../core/validators.ts';
import { VERSION_RE } from './catalog.ts';
import { validationError } from './errors.ts';
import { applyPools } from './host.ts';
import { crossCheck, iniDef, parseRawIni, POOL_BASE, resolvePool, validateIniValue, validatePoolPartial, type IniMap, type PoolPartial } from './ini.ts';
import {
  allowedVersions, ceilingOf, effectiveIni, getAccountPhp, getVersion, installedVersions, readyVersions, saveAccountPhp, versionInfo,
} from './state.ts';
import { accountIniView, extensionCatalog, moduleList, poolView } from './views.ts';

const zVersion = z.string().regex(VERSION_RE, { message: 'Versi PHP tidak valid. / Invalid PHP version.' });
const zVersionQuery = z.object({ version: zVersion.optional() });
const zInfoQuery = z.object({ version: zVersion.optional(), domain_id: zId.optional() });
const zDomainParams = z.object({ accountId: z.string(), domainId: zId });
const zIniKeyQuery = z.object({ key: z.string().regex(/^[A-Za-z0-9_.]{1,80}$/, { message: 'Direktif tidak valid. / Invalid directive.' }).optional() });

function accountId(req: FastifyRequest): string {
  return (req.params as { accountId: string }).accountId;
}

function bad(id: string, en: string): never {
  throw httpError.badRequest({ id, en });
}

/** version of the ?version= query (default: the account's default version); must be installed. */
function queryVersion(req: FastifyRequest, account: AccountRow): string {
  const raw = parse(zVersionQuery, req.query ?? {}, req).version;
  const version = raw ?? account.php_version;
  if (!installedVersions().includes(version)) bad(`PHP ${version} belum terpasang di server ini.`, `PHP ${version} is not installed on this server.`);
  return version;
}

function viewVersion(req: FastifyRequest, account: AccountRow): string {
  const v = (req.query as { version?: unknown } | undefined)?.version;
  return typeof v === 'string' && installedVersions().includes(v) ? v : account.php_version;
}

function assertSelectable(account: AccountRow, version: string) {
  if (!readyVersions().includes(version)) {
    bad(`PHP ${version} belum terpasang di server ini. Pilih versi lain atau hubungi penyedia hosting Anda.`, `PHP ${version} is not installed on this server. Pick another version or contact your hosting provider.`);
  }
  if (!allowedVersions(account).includes(version)) {
    bad(`PHP ${version} tidak termasuk dalam paket hosting Anda.`, `PHP ${version} is not included in your hosting package.`);
  }
}

function accountVersionList(account: AccountRow) {
  const s = getSetting<ServerSettings>('server');
  const allowed = new Set(allowedVersions(account));
  const counts = new Map<string, number>();
  for (const d of all<DomainRow>(`SELECT * FROM domains WHERE account_id = ? AND type != 'alias'`, account.id)) {
    const v = phpVersionFor(account, d);
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return installedVersions().map((v) => ({
    ...versionInfo(v),
    full_version: getVersion(v)?.row.full_version ?? null,
    allowed: allowed.has(v),
    is_account_default: v === account.php_version,
    is_server_default: v === s.default_php,
    domains: counts.get(v) ?? 0,
  }));
}

function domainItem(account: AccountRow, d: DomainRow) {
  const effective = phpVersionFor(account, d);
  return {
    id: d.id,
    name: d.name,
    type: d.type,
    document_root: d.document_root,
    php_version: d.php_version,
    effective_version: effective,
    inherited: d.php_version === null,
    eol: versionInfo(effective).eol,
  };
}

async function applyDomainVersions(req: FastifyRequest, account: AccountRow, targets: DomainRow[], version: string | null) {
  if (version !== null) assertSelectable(account, version);
  for (const t of targets) {
    if (t.type === 'alias') bad(`${t.name} adalah alias; alias mengikuti versi PHP domain induknya.`, `${t.name} is an alias; aliases follow the PHP version of their parent domain.`);
  }
  const done: { id: number; previous: string | null; name: string }[] = [];
  const skipped: string[] = [];
  try {
    for (const t of targets) {
      const fresh = getDomain(t.id)!;
      if ((fresh.php_version ?? null) === version) {
        skipped.push(fresh.name);
        continue;
      }
      await updateDomain(account, fresh, { php_version: version });
      done.push({ id: fresh.id, previous: fresh.php_version ?? null, name: fresh.name });
    }
  } catch (err) {
    for (const d of done.reverse()) {
      try {
        await updateDomain(account, getDomain(d.id)!, { php_version: d.previous });
      } catch {
        /* best effort */
      }
    }
    throw err;
  }
  if (done.length) {
    audit(req, 'php.domain_version', { accountId: account.id, target: version ?? 'inherit', details: { domains: done.map((d) => d.name), version } });
  }
  const items = targets.map((t) => domainItem(account, getDomain(t.id)!));
  return { items, changed: done.length, unchanged: skipped.length };
}

export function registerHostingRoutes(app: FastifyInstance) {
  const base = '/accounts/:accountId/php';

  // ---- overview -------------------------------------------------------------------------------------------
  app.get(base, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php' });
    const s = getSetting<ServerSettings>('server');
    const acc = getAccountPhp(account.id);
    const limits = accountLimits(account);
    const domains = all<DomainRow>(`SELECT * FROM domains WHERE account_id = ? AND type != 'alias' ORDER BY id`, account.id);
    const pool = resolvePool(getVersion(account.php_version)?.fpm ?? {}, acc.fpm).settings;
    return {
      account: { id: account.id, username: account.username, php_version: account.php_version },
      server_default: s.default_php,
      versions: accountVersionList(account),
      domains_total: domains.length,
      domains_overridden: domains.filter((d) => d.php_version).length,
      ini_overridden: Object.keys(acc.ini).length,
      pool,
      pool_customised: Object.keys(acc.fpm).length > 0,
      limits: { memory_mb: limits.memory_mb, max_processes: limits.max_processes, php_versions: limits.php_versions },
      can_edit_pool: hasPerm(requireUser(req), 'php.fpm'),
    };
  });

  app.get(`${base}/versions`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php' });
    return { items: accountVersionList(account), account_default: account.php_version, server_default: getSetting<ServerSettings>('server').default_php };
  });

  // ---- versions per domain --------------------------------------------------------------------------------
  app.get(`${base}/domains`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php' });
    const q = listQuery(req);
    const { version } = parse(zVersionQuery, req.query ?? {}, req);
    const where = [`account_id = ?`, `type != 'alias'`];
    const params: (string | number)[] = [account.id];
    if (q.search) {
      where.push(`name LIKE ? ESCAPE '\\'`);
      params.push(likeTerm(q.search));
    }
    if (version) {
      where.push(`COALESCE(php_version, ?) = ?`);
      params.push(account.php_version, version);
    }
    const page = paginate<DomainRow>(`SELECT * FROM domains WHERE ${where.join(' AND ')}`, params, {
      page: q.page,
      perPage: q.perPage,
      orderBy: `${({ name: 'name', version: 'php_version', type: 'type' } as Record<string, string>)[q.sort] ?? 'name'} ${q.order}, name ASC`,
    });
    return { ...page, items: page.items.map((d) => domainItem(account, d)), account_default: account.php_version };
  });

  /** Bulk: { version: "8.3" | null (inherit), domain_ids: [..] | all: true } */
  app.put(`${base}/domains`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php', write: true });
    const body = parse(
      z
        .object({ version: zVersion.nullable(), domain_ids: z.array(zId).min(1).max(500).optional(), all: z.boolean().optional() })
        .refine((v) => v.all || v.domain_ids?.length, { message: 'Pilih domain atau gunakan all. / Choose domains or use all.', path: ['domain_ids'] }),
      req.body,
      req,
    );
    const sites = all<DomainRow>(`SELECT * FROM domains WHERE account_id = ? AND type != 'alias' ORDER BY id`, account.id);
    let targets = sites;
    if (!body.all) {
      const wanted = new Set(body.domain_ids);
      targets = sites.filter((d) => wanted.has(d.id));
      if (targets.length !== wanted.size) throw httpError.notFound({ id: 'Salah satu domain tidak ditemukan.', en: 'One of the domains was not found.' });
    }
    return applyDomainVersions(req, account, targets, body.version);
  });

  app.put(`${base}/domains/:domainId`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php', write: true });
    const { domainId } = parse(zDomainParams, req.params, req);
    const body = parse(z.object({ version: zVersion.nullable() }), req.body, req);
    const domain = get<DomainRow>('SELECT * FROM domains WHERE id = ? AND account_id = ?', domainId, account.id);
    if (!domain) throw httpError.notFound();
    const res = await applyDomainVersions(req, account, [domain], body.version);
    return { ...res.items[0], changed: res.changed > 0 };
  });

  // ---- account default version ----------------------------------------------------------------------------
  app.put(`${base}/default-version`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php', write: true });
    const { version } = parse(z.object({ version: zVersion }), req.body, req);
    assertSelectable(account, version);
    if (account.php_version !== version) {
      const previous = account.php_version;
      update('accounts', account.id, { php_version: version });
      try {
        await rebuildAccount(account.id);
      } catch (err) {
        update('accounts', account.id, { php_version: previous });
        try {
          await rebuildAccount(account.id);
        } catch {
          /* best effort */
        }
        throw err;
      }
      const fresh = getAccount(account.id)!;
      await emit('account.updated', { account: fresh, changes: { php_version: version } });
      audit(req, 'php.default_version', { accountId: account.id, target: version, details: { previous } });
    }
    return { php_version: version, changed: account.php_version !== version, versions: accountVersionList(getAccount(account.id)!) };
  });

  // ---- INI editor -----------------------------------------------------------------------------------------
  app.get(`${base}/ini`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php' });
    const version = queryVersion(req, account);
    return accountIniView(account, version, getAccountPhp(account.id).ini, ceilingOf(account));
  });

  async function saveIni(req: FastifyRequest, account: AccountRow, next: IniMap, action: string, details: Record<string, unknown>) {
    const previous = getAccountPhp(account.id);
    const version = account.php_version;
    const server = getVersion(version)?.ini ?? {};
    const eff = effectiveIni(server, next, ceilingOf(account));
    const check = crossCheck(Object.fromEntries(Object.entries(eff).map(([k, v]) => [k, v.value])));
    if (Object.keys(check.errors).length) throw validationError(req, check.errors);
    saveAccountPhp(account.id, { ini: next }, requireUser(req).id);
    try {
      await applyPools(account);
    } catch (err) {
      saveAccountPhp(account.id, { ini: previous.ini }, previous.updated_by);
      throw err;
    }
    audit(req, action, { accountId: account.id, details });
    return accountIniView(account, viewVersion(req, account), next, ceilingOf(account));
  }

  /** { values: { memory_limit: "512M", display_errors: false, "date.timezone": null (= reset) } } */
  app.put(`${base}/ini`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php', write: true });
    const body = parse(z.object({ values: z.record(z.string().max(80), z.union([z.string().max(200), z.number(), z.boolean(), z.null()])) }), req.body, req);
    const ceiling = ceilingOf(account);
    const next: IniMap = { ...getAccountPhp(account.id).ini };
    const errors: Record<string, { id: string; en: string }> = {};
    if (!Object.keys(body.values).length) bad('Tidak ada perubahan yang dikirim.', 'No changes were submitted.');
    for (const [key, raw] of Object.entries(body.values)) {
      const def = iniDef(key);
      if (!def || def.staff) {
        errors[key] = { id: `Direktif "${key}" tidak diizinkan.`, en: `Directive "${key}" is not allowed.` };
        continue;
      }
      if (raw === null || raw === '') {
        delete next[key];
        continue;
      }
      const res = validateIniValue(def, raw, 'account', ceiling);
      if (!res.ok) errors[key] = res.message;
      else next[key] = res.value;
    }
    if (Object.keys(errors).length) throw validationError(req, errors);
    return saveIni(req, account, next, 'php.ini_update', { keys: Object.keys(body.values) });
  });

  /** Editor mode: the whole override list as "directive = value" lines. */
  app.put(`${base}/ini/raw`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php', write: true });
    const { content } = parse(z.object({ content: z.string().max(20_000) }), req.body, req);
    const parsed = parseRawIni(content, 'account', ceilingOf(account));
    if (parsed.errors.length) {
      const errors: Record<string, { id: string; en: string }> = {};
      for (const e of parsed.errors) errors[`line_${e.line}`] = { id: `Baris ${e.line}: ${e.message.id}`, en: `Line ${e.line}: ${e.message.en}` };
      throw validationError(req, { content: { id: `Baris ${parsed.errors[0].line}: ${parsed.errors[0].message.id}`, en: `Line ${parsed.errors[0].line}: ${parsed.errors[0].message.en}` }, ...errors }, { lines: parsed.errors });
    }
    return saveIni(req, account, parsed.values, 'php.ini_update', { mode: 'raw', keys: Object.keys(parsed.values) });
  });

  /** Reset every override (or only ?key=…) back to the server defaults. */
  app.delete(`${base}/ini`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php', write: true });
    const { key } = parse(zIniKeyQuery, req.query ?? {}, req);
    const cur = getAccountPhp(account.id).ini;
    let next: IniMap = {};
    if (key) {
      if (!iniDef(key)) bad(`Direktif "${key}" tidak dikenal.`, `Unknown directive "${key}".`);
      next = { ...cur };
      delete next[key];
    }
    return saveIni(req, account, next, 'php.ini_reset', { key: key ?? 'all' });
  });

  // ---- extensions + phpinfo-lite ---------------------------------------------------------------------------
  app.get(`${base}/extensions`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php' });
    const version = queryVersion(req, account);
    const state = getVersion(version);
    const modules = moduleList(state);
    return {
      version,
      full_version: state?.row.full_version ?? null,
      sapi: 'fpm-fcgi',
      count: modules.length,
      items: modules,
      installable: extensionCatalog(version, state),
    };
  });

  app.get(`${base}/info`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php' });
    const q = parse(zInfoQuery, req.query ?? {}, req);
    let version: string;
    let domain: DomainRow | undefined;
    if (q.domain_id) {
      domain = get<DomainRow>('SELECT * FROM domains WHERE id = ? AND account_id = ?', q.domain_id, account.id);
      if (!domain) throw httpError.notFound();
      version = q.version ?? phpVersionFor(account, domain);
      if (!installedVersions().includes(version)) bad(`PHP ${version} belum terpasang di server ini.`, `PHP ${version} is not installed on this server.`);
    } else {
      version = queryVersion(req, account);
    }
    const state = getVersion(version);
    const acc = getAccountPhp(account.id);
    const eff = effectiveIni(state?.ini ?? {}, acc.ini, ceilingOf(account));
    const pool = resolvePool(state?.fpm ?? {}, acc.fpm).settings;
    const home = account.home_dir;
    return {
      full_version: state?.row.full_version ?? null,
      ...versionInfo(version),
      domain: domain ? { id: domain.id, name: domain.name } : null,
      sapi: 'fpm-fcgi',
      server_api: 'FPM/FastCGI',
      user: account.username,
      socket: phpSocketPath(account.username, version),
      php_ini: `/etc/php/${version}/fpm/php.ini`,
      scan_dir: `/etc/php/${version}/fpm/conf.d`,
      open_basedir: `${home}/:/tmp/:/usr/share/php/:/dev/urandom`,
      disable_functions: 'exec,passthru,shell_exec,system,proc_open,popen,show_source,pcntl_exec',
      extensions: moduleList(state),
      ini: Object.values(eff).filter((e) => !iniDef(e.key)?.staff || isStaff(requireUser(req))).map((e) => ({ key: e.key, value: e.value, source: e.source })),
      pool,
      pool_customised: Object.keys(acc.fpm).length > 0 || Object.keys(state?.fpm ?? {}).length > 0,
      pool_defaults: POOL_BASE,
    };
  });

  // ---- PHP-FPM pool (customers read, staff write) -----------------------------------------------------------
  app.get(`${base}/fpm`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php' });
    const version = queryVersion(req, account);
    const acc = getAccountPhp(account.id);
    const res = resolvePool(getVersion(version)?.fpm ?? {}, acc.fpm);
    const limits = accountLimits(account);
    const warnings: Msg[] = [];
    if (limits.max_processes > 0 && res.settings.max_children > limits.max_processes) {
      warnings.push({
        id: `pm.max_children (${res.settings.max_children}) lebih besar dari batas proses paket (${limits.max_processes}).`,
        en: `pm.max_children (${res.settings.max_children}) exceeds the package process limit (${limits.max_processes}).`,
      });
    }
    return poolView(version, acc.fpm, res.settings, { warnings, errors: res.errors, can_edit: hasPerm(requireUser(req), 'php.fpm') });
  });

  /** Staff only: { values: { pm: "dynamic", max_children: 20, max_requests: null (= reset) } } */
  app.put(`${base}/fpm`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php', write: true });
    const user = requirePerm(req, 'php.fpm');
    const body = parse(z.object({ values: z.record(z.string().max(40), z.union([z.string().max(20), z.number(), z.null()])) }), req.body, req);
    if (!Object.keys(body.values).length) bad('Tidak ada perubahan yang dikirim.', 'No changes were submitted.');
    const { values, errors } = validatePoolPartial(body.values);
    if (Object.keys(errors).length) throw validationError(req, errors);
    if (user.role !== 'super_admin' && (values.max_children ?? 0) > 50) {
      throw validationError(req, { max_children: { id: 'Reseller dapat mengatur maksimum 50 proses. Hubungi administrator server untuk nilai lebih besar.', en: 'Resellers may set at most 50 workers. Ask the server administrator for a larger value.' } });
    }
    const previous = getAccountPhp(account.id);
    const next: PoolPartial = { ...previous.fpm, ...values };
    for (const [k, v] of Object.entries(body.values)) if (v === null) delete (next as any)[k];
    const res = resolvePool(getVersion(account.php_version)?.fpm ?? {}, next);
    if (Object.keys(res.errors).length) throw validationError(req, res.errors);
    saveAccountPhp(account.id, { fpm: next }, user.id);
    try {
      await applyPools(account);
    } catch (err) {
      saveAccountPhp(account.id, { fpm: previous.fpm }, previous.updated_by);
      throw err;
    }
    audit(req, 'php.fpm_update', { accountId: account.id, details: { values: body.values } });
    return poolView(account.php_version, next, res.settings, { warnings: [], errors: {}, can_edit: true });
  });

  app.delete(`${base}/fpm`, async (req) => {
    const account = loadAccount(req, accountId(req), { feature: 'php', write: true });
    const user = requirePerm(req, 'php.fpm');
    const previous = getAccountPhp(account.id);
    saveAccountPhp(account.id, { fpm: {} }, user.id);
    try {
      await applyPools(account);
    } catch (err) {
      saveAccountPhp(account.id, { fpm: previous.fpm }, previous.updated_by);
      throw err;
    }
    audit(req, 'php.fpm_reset', { accountId: account.id });
    return { ok: true };
  });
}

