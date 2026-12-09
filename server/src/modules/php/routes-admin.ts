/** Admin area: /api/admin/php/… (MultiPHP Manager / EasyApache-style version, extension and default management). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, isStaff, requirePerm, requireRole, requireUser } from '../../core/auth.ts';
import { paginate } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { enqueue, getJob } from '../../core/jobs.ts';
import { getSetting, patchSetting, type ServerSettings } from '../../core/settings.ts';
import { defaultExtensionKeys, extensionsFor, eolInfo, releaseOf, VERSION_RE } from './catalog.ts';
import { validationError } from './errors.ts';
import { adoptExternalVersions, applyGlobalIni, PPA, refreshVersion } from './host.ts';
import { iniDef, POOL_FIELDS, validateIniValue, validatePoolPartial, resolvePool, type IniMap, type PoolPartial } from './ini.ts';
import { getVersion, installedVersions, labelOf, readyVersions, recoverStuckVersions, syncServerSettings, upsertVersion, versionUsage } from './state.ts';
import { allVersionSummaries, extensionCatalog, iniItems, iniWarnings, moduleList, versionSummary } from './views.ts';

const zVersion = z.string().regex(VERSION_RE, { message: 'Versi PHP tidak valid. / Invalid PHP version.' });
const zExtKey = z.string().regex(/^[a-z0-9][a-z0-9-]{0,30}$/, { message: 'Kunci ekstensi tidak valid. / Invalid extension key.' });

function bad(id: string, en: string): never {
  throw httpError.badRequest({ id, en });
}

function versionParam(req: FastifyRequest): string {
  const { version } = parse(z.object({ version: zVersion }), req.params, req);
  recoverStuckVersions();
  return version;
}

function knownVersion(version: string) {
  if (!releaseOf(version) && !getVersion(version)) throw httpError.notFound({ id: `PHP ${version} tidak dikenal.`, en: `PHP ${version} is unknown.` });
}

function requireInstalled(version: string) {
  if (!installedVersions().includes(version)) {
    throw httpError.conflict({ id: `PHP ${version} belum terpasang.`, en: `PHP ${version} is not installed.` });
  }
}

/** installed AND not being removed right now (targets for defaults and migrations) */
function requireReady(version: string) {
  requireInstalled(version);
  if (!readyVersions().includes(version)) {
    throw httpError.conflict({ id: `PHP ${version} sedang dihapus dan tidak dapat dipilih.`, en: `PHP ${version} is being removed and cannot be selected.` });
  }
}

function jobResult(id: number) {
  const row = getJob(id);
  return row ?? { id };
}

function detail(version: string) {
  const state = getVersion(version);
  const s = getSetting<ServerSettings>('server');
  const fpmEffective = resolvePool(state?.fpm ?? {}).settings;
  return {
    ...versionSummary(state, version, s.default_php),
    extensions: extensionCatalog(version, state),
    modules: moduleList(state),
    ini: { items: iniItems('server', {}, state?.ini ?? {}, {}), warnings: iniWarnings({}, state?.ini ?? {}, {}).warnings, path: `/etc/php/${version}/fpm/conf.d/99-krevia.ini` },
    fpm: { defaults: state?.fpm ?? {}, effective: fpmEffective, fields: POOL_FIELDS },
  };
}

export function registerAdminRoutes(app: FastifyInstance) {
  const base = '/admin/php';

  // ---- registry ----------------------------------------------------------------------------------------------
  app.get(`${base}/versions`, async (req) => {
    const user = requireUser(req);
    if (!isStaff(user)) throw httpError.forbidden();
    recoverStuckVersions();
    const s = getSetting<ServerSettings>('server');
    return {
      items: allVersionSummaries(),
      default_php: s.default_php,
      server_versions: s.php_versions,
      ppa: PPA,
      can_manage: user.role === 'super_admin',
    };
  });

  app.get(`${base}/versions/:version`, async (req) => {
    if (!isStaff(requireUser(req))) throw httpError.forbidden();
    const version = versionParam(req);
    knownVersion(version);
    return detail(version);
  });

  app.post(`${base}/versions`, async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    const body = parse(
      z.object({ version: zVersion, extensions: z.array(zExtKey).max(60).optional(), confirm_eol: z.boolean().optional() }),
      req.body,
      req,
    );
    recoverStuckVersions();
    const release = releaseOf(body.version);
    if (!release) bad(`PHP ${body.version} tidak ada dalam katalog versi yang didukung panel.`, `PHP ${body.version} is not in the panel's supported version catalog.`);
    const state = getVersion(body.version);
    if (state?.row.status === 'installed') throw httpError.conflict({ id: `PHP ${body.version} sudah terpasang.`, en: `PHP ${body.version} is already installed.` });
    if (state?.row.status === 'installing' || state?.row.status === 'removing') {
      throw httpError.conflict({ id: `PHP ${body.version} sedang diproses. Tunggu hingga selesai.`, en: `PHP ${body.version} is being processed. Wait until it finishes.` });
    }
    if (eolInfo(release).eol && !body.confirm_eol) {
      throw httpError.conflict({
        id: `PHP ${body.version} sudah tidak mendapat pembaruan keamanan (EOL ${release.eol}). Kirim confirm_eol: true jika tetap ingin memasangnya.`,
        en: `PHP ${body.version} no longer receives security updates (EOL ${release.eol}). Send confirm_eol: true to install it anyway.`,
      });
    }
    const available = new Set(extensionsFor(body.version).map((e) => e.key));
    const unknown = (body.extensions ?? []).filter((k) => !available.has(k));
    if (unknown.length) {
      throw validationError(req, { extensions: { id: `Ekstensi tidak tersedia untuk PHP ${body.version}: ${unknown.join(', ')}.`, en: `Extensions not available for PHP ${body.version}: ${unknown.join(', ')}.` } });
    }
    const extensions = [...new Set([...defaultExtensionKeys(body.version), ...(body.extensions ?? [])])];
    upsertVersion(body.version, { status: 'installing', last_error: null });
    const id = enqueue('php.install', { version: body.version, extensions }, { title: `Pasang ${labelOf(body.version)}`, userId: user.id });
    upsertVersion(body.version, { job_id: id });
    audit(req, 'php.version_install', { target: body.version, details: { extensions } });
    reply.code(202);
    return { job: jobResult(id), version: body.version };
  });

  app.delete(`${base}/versions/:version`, async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    const version = versionParam(req);
    knownVersion(version);
    const body = parse(z.object({ migrate_to: zVersion.nullable().optional() }), req.body ?? {}, req);
    const state = getVersion(version);
    if (state?.row.status === 'installing' || state?.row.status === 'removing') {
      throw httpError.conflict({ id: `PHP ${version} sedang diproses. Tunggu hingga selesai.`, en: `PHP ${version} is being processed. Wait until it finishes.` });
    }
    if (state?.row.status !== 'installed') throw httpError.conflict({ id: `PHP ${version} tidak terpasang.`, en: `PHP ${version} is not installed.` });
    const installed = installedVersions();
    if (installed.length <= 1) throw httpError.conflict({ id: 'Tidak dapat menghapus satu-satunya versi PHP di server.', en: 'The only PHP version on the server cannot be removed.' });
    const s = getSetting<ServerSettings>('server');
    if (s.default_php === version) {
      throw httpError.conflict({ id: `PHP ${version} adalah versi bawaan untuk akun baru. Ubah versi bawaan terlebih dahulu.`, en: `PHP ${version} is the default for new accounts. Change the default version first.` });
    }
    const usage = versionUsage(version);
    const migrateTo = body.migrate_to ?? null;
    if (usage.accounts || usage.domains) {
      if (!migrateTo) {
        throw httpError.conflict(
          {
            id: `PHP ${version} masih dipakai ${usage.accounts} akun dan ${usage.domains} domain. Pilih versi tujuan (migrate_to) agar dipindahkan otomatis.`,
            en: `PHP ${version} is still used by ${usage.accounts} account(s) and ${usage.domains} domain(s). Choose a target version (migrate_to) to move them automatically.`,
          },
          { in_use: usage },
        );
      }
    }
    if (migrateTo) {
      if (migrateTo === version) bad('Versi tujuan harus berbeda.', 'The target version must be different.');
      if (!readyVersions().includes(migrateTo)) bad(`PHP ${migrateTo} belum terpasang atau sedang dihapus.`, `PHP ${migrateTo} is not installed or is being removed.`);
    }
    upsertVersion(version, { status: 'removing', last_error: null });
    const id = enqueue('php.remove', { version, migrateTo }, { title: `Hapus ${labelOf(version)}`, userId: user.id });
    upsertVersion(version, { job_id: id });
    audit(req, 'php.version_remove', { target: version, details: { migrate_to: migrateTo, usage } });
    reply.code(202);
    return { job: jobResult(id), version };
  });

  app.post(`${base}/versions/:version/extensions`, async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    const version = versionParam(req);
    knownVersion(version);
    requireInstalled(version);
    const body = parse(z.object({ install: z.array(zExtKey).max(60).optional(), remove: z.array(zExtKey).max(60).optional() }), req.body, req);
    const state = getVersion(version)!;
    if (state.row.job_id && ['installing', 'removing'].includes(state.row.status)) {
      throw httpError.conflict({ id: 'Versi ini sedang diproses.', en: 'This version is being processed.' });
    }
    const available = new Map(extensionsFor(version).map((e) => [e.key, e]));
    const have = new Set(state.packages);
    const install = [...new Set(body.install ?? [])].filter((k) => !have.has(k));
    const remove = [...new Set(body.remove ?? [])].filter((k) => have.has(k));
    const unknown = [...(body.install ?? []), ...(body.remove ?? [])].filter((k) => !available.has(k));
    if (unknown.length) {
      throw validationError(req, { extensions: { id: `Ekstensi tidak tersedia untuk PHP ${version}: ${[...new Set(unknown)].join(', ')}.`, en: `Extensions not available for PHP ${version}: ${[...new Set(unknown)].join(', ')}.` } });
    }
    if ((body.install ?? []).some((k) => (body.remove ?? []).includes(k))) bad('Ekstensi yang sama tidak boleh dipasang dan dihapus sekaligus.', 'The same extension cannot be installed and removed at once.');
    if (!install.length && !remove.length) {
      return { job: null, version, install, remove, message: { id: 'Tidak ada perubahan: semua ekstensi sudah sesuai.', en: 'Nothing to do: the extensions already match.' } };
    }
    const id = enqueue('php.extensions', { version, install, remove }, { title: `Ekstensi ${labelOf(version)}`, userId: user.id });
    audit(req, 'php.extensions', { target: version, details: { install, remove } });
    reply.code(202);
    return { job: jobResult(id), version, install, remove };
  });

  // ---- global php.ini defaults per version -----------------------------------------------------------------------
  app.get(`${base}/versions/:version/ini`, async (req) => {
    if (!isStaff(requireUser(req))) throw httpError.forbidden();
    const version = versionParam(req);
    knownVersion(version);
    const state = getVersion(version);
    return { version, items: iniItems('server', {}, state?.ini ?? {}, {}), warnings: iniWarnings({}, state?.ini ?? {}, {}).warnings, path: `/etc/php/${version}/fpm/conf.d/99-krevia.ini` };
  });

  app.put(`${base}/versions/:version/ini`, async (req) => {
    requireRole(req, 'super_admin');
    const version = versionParam(req);
    knownVersion(version);
    requireInstalled(version);
    const body = parse(z.object({ values: z.record(z.string().max(80), z.union([z.string().max(200), z.number(), z.boolean(), z.null()])) }), req.body, req);
    if (!Object.keys(body.values).length) bad('Tidak ada perubahan yang dikirim.', 'No changes were submitted.');
    const previous: IniMap = { ...(getVersion(version)?.ini ?? {}) };
    const next: IniMap = { ...previous };
    const errors: Record<string, { id: string; en: string }> = {};
    for (const [key, raw] of Object.entries(body.values)) {
      const def = iniDef(key);
      if (!def) {
        errors[key] = { id: `Direktif "${key}" tidak dikenal.`, en: `Unknown directive "${key}".` };
        continue;
      }
      if (raw === null || raw === '') {
        delete next[key];
        continue;
      }
      const res = validateIniValue(def, raw, 'server');
      if (!res.ok) errors[key] = res.message;
      else next[key] = res.value;
    }
    if (Object.keys(errors).length) throw validationError(req, errors);
    const check = iniWarnings(next, {}, {});
    if (Object.keys(check.errors).length) throw validationError(req, check.errors);
    await applyGlobalIni(version, next);
    upsertVersion(version, { ini: next });
    audit(req, 'php.global_ini', { target: version, details: { keys: Object.keys(body.values) } });
    return { version, items: iniItems('server', {}, next, {}), warnings: check.warnings, path: `/etc/php/${version}/fpm/conf.d/99-krevia.ini` };
  });

  // ---- FPM pool defaults per version -----------------------------------------------------------------------------
  app.get(`${base}/versions/:version/fpm`, async (req) => {
    if (!isStaff(requireUser(req))) throw httpError.forbidden();
    const version = versionParam(req);
    knownVersion(version);
    const state = getVersion(version);
    return { version, defaults: state?.fpm ?? {}, effective: resolvePool(state?.fpm ?? {}).settings, fields: POOL_FIELDS };
  });

  app.put(`${base}/versions/:version/fpm`, async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    const version = versionParam(req);
    knownVersion(version);
    requireInstalled(version);
    const body = parse(z.object({ values: z.record(z.string().max(40), z.union([z.string().max(20), z.number(), z.null()])) }), req.body, req);
    if (!Object.keys(body.values).length) bad('Tidak ada perubahan yang dikirim.', 'No changes were submitted.');
    const { values, errors } = validatePoolPartial(body.values);
    if (Object.keys(errors).length) throw validationError(req, errors);
    const next: PoolPartial = { ...(getVersion(version)?.fpm ?? {}), ...values };
    for (const [k, v] of Object.entries(body.values)) if (v === null) delete (next as any)[k];
    const res = resolvePool(next);
    if (Object.keys(res.errors).length) throw validationError(req, res.errors);
    upsertVersion(version, { fpm: next });
    audit(req, 'php.global_fpm', { target: version, details: { values: body.values } });
    const usage = versionUsage(version);
    const result = { version, defaults: next, effective: res.settings, fields: POOL_FIELDS, job: null as unknown };
    if (usage.accounts || usage.domains) {
      result.job = jobResult(enqueue('php.rebuild-pools', { version }, { title: `Terapkan pool ${labelOf(version)}`, userId: user.id }));
      reply.code(202);
    }
    return result;
  });

  // ---- default version + refresh -----------------------------------------------------------------------------------
  app.put(`${base}/default`, async (req) => {
    requireRole(req, 'super_admin');
    const { version } = parse(z.object({ version: zVersion }), req.body, req);
    recoverStuckVersions();
    requireReady(version);
    const s = getSetting<ServerSettings>('server');
    const previous = s.default_php;
    if (previous !== version) {
      patchSetting<ServerSettings>('server', { default_php: version });
      audit(req, 'php.default', { target: version, details: { previous } });
    }
    return { default_php: version, changed: previous !== version, eol: eolInfo(releaseOf(version)).eol };
  });

  /** Re-read versions, extensions and modules from the system (adopts versions installed outside the panel). */
  app.post(`${base}/refresh`, async (req) => {
    requireRole(req, 'super_admin');
    const adopted = await adoptExternalVersions();
    const refreshed: string[] = [];
    for (const v of installedVersions()) {
      try {
        await refreshVersion(v);
        refreshed.push(v);
      } catch {
        /* keep the previous data */
      }
    }
    const synced = syncServerSettings();
    audit(req, 'php.refresh', { details: { adopted, refreshed } });
    return { adopted, refreshed, ...synced, items: allVersionSummaries() };
  });

  // ---- per-account overview (staff, scoped) ---------------------------------------------------------------------------
  app.get(`${base}/accounts`, async (req) => {
    const user = requirePerm(req, 'php.fpm');
    const q = listQuery(req);
    const scope = accountScope(user, 'a');
    const where = [scope.where];
    const params: (string | number | boolean | null | undefined)[] = [...scope.params];
    if (q.search) {
      where.push(`(a.username LIKE ? ESCAPE '\\' OR a.primary_domain LIKE ? ESCAPE '\\')`);
      params.push(likeTerm(q.search), likeTerm(q.search));
    }
    const { version } = parse(z.object({ version: zVersion.optional() }), req.query ?? {}, req);
    if (version) {
      where.push('a.php_version = ?');
      params.push(version);
    }
    const sorts: Record<string, string> = { username: 'a.username', version: 'a.php_version', domain: 'a.primary_domain' };
    const page = paginate<any>(
      `SELECT a.id, a.username, a.primary_domain, a.php_version, a.status, a.package_id, p.name AS package_name,
              (SELECT COUNT(*) FROM domains d WHERE d.account_id = a.id AND d.php_version IS NOT NULL) AS domains_overridden,
              COALESCE(s.ini, '{}') AS ini, COALESCE(s.fpm, '{}') AS fpm
         FROM accounts a LEFT JOIN packages p ON p.id = a.package_id LEFT JOIN php_account_settings s ON s.account_id = a.id
        WHERE ${where.join(' AND ')}`,
      params as any[],
      { page: q.page, perPage: q.perPage, orderBy: `${sorts[q.sort] ?? 'a.username'} ${q.order}` },
    );
    return {
      ...page,
      items: page.items.map((r) => {
        const ini = JSON.parse(r.ini) as IniMap;
        const fpm = JSON.parse(r.fpm) as PoolPartial;
        return {
          id: r.id,
          username: r.username,
          primary_domain: r.primary_domain,
          status: r.status,
          package: r.package_id ? { id: r.package_id, name: r.package_name } : null,
          php_version: r.php_version,
          domains_overridden: r.domains_overridden,
          ini_overrides: Object.keys(ini).length,
          fpm_overrides: fpm,
          fpm_customised: Object.keys(fpm).length > 0,
          ...versionSummaryLite(r.php_version),
        };
      }),
    };
  });
}

function versionSummaryLite(version: string) {
  const e = eolInfo(releaseOf(version));
  return { eol: e.eol, eol_soon: e.eol_soon };
}
