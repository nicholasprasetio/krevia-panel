/**
 * Module "server": server administration (WHM-like). Super admin only, except the dedicated-IP tools which a reseller
 * may use for their own accounts when granted the `server.ips` privilege. See docs/api/server.md.
 */
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { loadAccount, requirePerm, requireRole, requireUser } from '../../core/auth.ts';
import { get, insert, run, tx } from '../../core/db.ts';
import { badRequest, conflict, forbidden, listQuery, localeOf, notFound, parse } from '../../core/http.ts';
import { enqueue, getJob } from '../../core/jobs.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { getSetting, patchSetting, type ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { zBool, zDomain, zId, zIp } from '../../core/validators.ts';
import { sqlDate } from '../../core/util.ts';
import { findService, phpVersions } from './catalog.ts';
import { boolOf, fieldError, intIn, m } from './common.ts';
import {
  TIMEZONES, applyDueReboot, applyResolvers, applyTime, cancelReboot, changeHostname, listInterfaces, readResolvers, requestReboot,
  rebootRequired, serverInfo, syncTime, systemCron, timeInfo, validHostname, validNtpHost, validResolverIp,
} from './host.ts';
import {
  accountIpInfo, assertInterface, assignDedicated, bindToInterface, canonicalIp, defaultInterface, ensureMainIps, getIp, ipView,
  listIps, releaseDedicated, resolvePrefix, unbindFromInterface, unusableIp, syncNetplan,
} from './ips.ts';
import {
  MAX_LINES, applyLogrotate, listLogs, logOrThrow, logrotateState, openLogDownload, readLog, unitJournal,
} from './logs.ts';
import { applyNginx, nginxPatchSchema, nginxSettings, nginxState, renderCustom, renderGlobal, renderMain, testNginx } from './nginx.ts';
import { applyOlsSettings, engineActionSchema, flushLscache, olsPatchSchema, previewOlsConfigs, runActiveEngineAction, switchEngineSchema, switchWebserver, syncOlsVhosts, testOlsConfig, webserverState } from './openlitespeed.ts';
import { SERVICE_ACTIONS, listServices, runServiceAction, serviceStatus, watchServices, type ServiceAction } from './services.ts';
import { ensureAllSimLogs, simPatch } from './sim.ts';
import {
  PKG_NAME, assertInstallable, assertNoAptJob, assertRemovable, autoUpdatesEnabled, installedPackages, isProtected, jobHandlers,
  aptPlan, listUpgradable, setAutoUpdates, updateHistory, updatesOverview,
} from './updates.ts';
import type { FastifyRequest } from 'fastify';

/** Server-wide routes: super admin only, and never through an API token that is restricted to one hosting account. */
const superAdmin = (req: FastifyRequest) => {
  const user = requireRole(req, 'super_admin');
  if (req.apiToken?.account_id) throw forbidden(m('Token API ini hanya berlaku untuk satu akun hosting.', 'This API token is restricted to one hosting account.'));
  return user;
};
const idParam = (req: FastifyRequest, name = 'id') => parse(z.object({ [name]: zId }), req.params, req)[name] as number;
/** 1..2000 lines; bigger values are clamped rather than refused. */
const zLines = z.coerce.number().int().min(1).transform((v) => Math.min(v, MAX_LINES));
const linesQuery = z.object({ lines: zLines.optional() }).passthrough();
const logQuery = z.object({
  lines: zLines.optional(),
  search: z.string().max(200, 'Kata pencarian terlalu panjang. / The search text is too long.').refine((v) => !v.includes('\0')).optional(),
  case_sensitive: zBool.optional(),
  invert: zBool.optional(),
}).passthrough();
const packagesQuery = z.object({ upgradable: zBool.optional() }).passthrough();

function jobResponse(id: number) {
  return { job: getJob(id)! };
}

export default defineModule({
  name: 'server',
  order: 700,
  schema: readSchema(import.meta.url),
  permissions: [
    {
      key: 'server.ips',
      group: 'server',
      label: { id: 'Kelola IP khusus pelanggan', en: "Manage customers' dedicated IPs" },
      description: { id: 'Melihat IP khusus yang tersedia, menetapkan atau melepasnya dari akun pelanggan sendiri.', en: 'See free dedicated IPs and assign or release them for own customer accounts.' },
      default: false,
    },
  ],

  async init() {
    if (sys.isSim) await ensureAllSimLogs().catch(() => {});
  },

  async routes(app) {
    // ------------------------------------------------------------------ info
    app.get('/admin/server/info', async (req) => {
      superAdmin(req);
      return serverInfo();
    });

    // ------------------------------------------------------------------ services
    app.get('/admin/server/services', async (req) => {
      superAdmin(req);
      const items = await listServices();
      const installed = items.filter((s) => s.installed);
      return {
        items,
        summary: {
          total: items.length,
          running: installed.filter((s) => s.active).length,
          stopped: installed.filter((s) => !s.active && s.state !== 'failed').length,
          failed: installed.filter((s) => s.state === 'failed').length,
          not_installed: items.length - installed.length,
        },
        php_versions: phpVersions(),
      };
    });

    app.get('/admin/server/services/:key', async (req) => {
      superAdmin(req);
      const def = findService((req.params as any).key);
      if (!def) throw notFound(m('Layanan tidak dikenal.', 'Unknown service.'));
      return serviceStatus(def);
    });

    app.get('/admin/server/services/:key/log', async (req) => {
      superAdmin(req);
      const def = findService((req.params as any).key);
      if (!def) throw notFound(m('Layanan tidak dikenal.', 'Unknown service.'));
      const lines = parse(linesQuery, req.query ?? {}, req).lines ?? 100;
      return { key: def.key, lines: await unitJournal(def.unit, lines) };
    });

    app.post('/admin/server/services/:key/:action', async (req) => {
      superAdmin(req);
      const { key, action } = req.params as { key: string; action: string };
      const def = findService(key);
      if (!def) throw notFound(m('Layanan tidak dikenal.', 'Unknown service.'));
      if (!SERVICE_ACTIONS.includes(action as ServiceAction)) throw badRequest(m(`Aksi "${action}" tidak dikenal. Pilihan: ${SERVICE_ACTIONS.join(', ')}.`, `Unknown action "${action}". Options: ${SERVICE_ACTIONS.join(', ')}.`));
      const body = parse(z.object({ confirm: zBool.optional() }), req.body ?? {}, req);
      try {
        const status = await runServiceAction(def, action as ServiceAction, { confirm: boolOf(body.confirm) });
        audit(req, `server.service_${action}`, { target: def.key });
        return { service: status };
      } catch (err) {
        audit(req, `server.service_${action}_failed`, { target: def.key, details: { error: (err as Error).message } });
        throw err;
      }
    });

    // ------------------------------------------------------------------ hostname & nameservers
    app.get('/admin/server/hostname', async (req) => {
      superAdmin(req);
      const s = getSetting<ServerSettings>('server');
      const r = await sys.exec('hostnamectl', ['--static'], { allowFail: true, timeoutMs: 10_000, simulate: () => ({ stdout: s.hostname }) });
      return { hostname: s.hostname, system_hostname: r.stdout.trim() || s.hostname, ip_address: s.ip_address };
    });

    app.put('/admin/server/hostname', async (req) => {
      superAdmin(req);
      const body = parse(z.object({ hostname: z.string().trim().toLowerCase().max(253) }), req.body, req);
      if (!validHostname(body.hostname)) {
        fieldError(req, 'hostname', m('Nama host harus berupa nama domain lengkap, contoh server1.contoh.id (huruf kecil, angka, dan tanda hubung).', 'The hostname must be a fully qualified name such as server1.example.com (lowercase letters, digits and hyphens).'));
      }
      const current = getSetting<ServerSettings>('server').hostname;
      if (body.hostname === current) fieldError(req, 'hostname', m('Server sudah memakai nama host ini.', 'The server already uses this hostname.'));
      const result = await changeHostname(body.hostname);
      audit(req, 'server.hostname', { target: body.hostname, details: { previous: result.previous } });
      return result;
    });

    app.get('/admin/server/nameservers', async (req) => {
      superAdmin(req);
      const { ns1, ns2, ns1_ip, ns2_ip } = getSetting<ServerSettings>('server');
      return { ns1, ns2, ns1_ip, ns2_ip };
    });

    app.put('/admin/server/nameservers', async (req) => {
      superAdmin(req);
      const body = parse(
        z.object({
          ns1: z.string().trim().toLowerCase().max(253),
          ns2: z.string().trim().toLowerCase().max(253),
          ns1_ip: zIp.or(z.literal('')).optional(),
          ns2_ip: zIp.or(z.literal('')).optional(),
        }),
        req.body,
        req,
      );
      for (const f of ['ns1', 'ns2'] as const) {
        if (!validHostname(body[f])) fieldError(req, f, m('Nama nameserver tidak valid, contoh ns1.contoh.id.', 'Invalid nameserver name, e.g. ns1.example.com.'));
      }
      if (body.ns1 === body.ns2) fieldError(req, 'ns2', m('Nameserver kedua harus berbeda dari yang pertama.', 'The second nameserver must differ from the first.'));
      const patch: Partial<ServerSettings> = { ns1: body.ns1, ns2: body.ns2 };
      if (body.ns1_ip !== undefined) patch.ns1_ip = canonicalIp(body.ns1_ip) ?? '';
      if (body.ns2_ip !== undefined) patch.ns2_ip = canonicalIp(body.ns2_ip) ?? '';
      const before = getSetting<ServerSettings>('server');
      const next = patchSetting<ServerSettings>('server', patch);
      audit(req, 'server.nameservers', { details: { from: [before.ns1, before.ns2], to: [next.ns1, next.ns2] } });
      return {
        ns1: next.ns1, ns2: next.ns2, ns1_ip: next.ns1_ip, ns2_ip: next.ns2_ip,
        warnings: [m('Zona DNS yang sudah ada tidak diubah otomatis. Perbarui record NS dan glue record di registrar domain Anda.', 'Existing DNS zones are not changed automatically. Update the NS and glue records at your domain registrar.')],
      };
    });

    // ------------------------------------------------------------------ time
    app.get('/admin/server/time', async (req) => {
      superAdmin(req);
      return { ...(await timeInfo()), timezones: TIMEZONES };
    });

    app.put('/admin/server/time', async (req) => {
      superAdmin(req);
      const body = parse(
        z.object({
          timezone: z.string().trim().max(64).optional(),
          ntp_enabled: zBool.optional(),
          ntp_servers: z.array(z.string().trim().toLowerCase().max(253)).min(1, 'Isi minimal satu server NTP. / Enter at least one NTP server.').max(8, 'Paling banyak 8 server NTP. / At most 8 NTP servers.').optional(),
        }),
        req.body,
        req,
      );
      if (body.timezone !== undefined && !TIMEZONES.includes(body.timezone)) fieldError(req, 'timezone', m('Zona waktu tidak dikenal. Contoh: Asia/Jakarta.', 'Unknown time zone. Example: Asia/Jakarta.'));
      for (const h of body.ntp_servers ?? []) if (!validNtpHost(h)) fieldError(req, 'ntp_servers', m(`Server NTP tidak valid: ${h}`, `Invalid NTP server: ${h}`));
      if (body.timezone === undefined && body.ntp_enabled === undefined && !body.ntp_servers) throw badRequest(m('Tidak ada yang diubah.', 'Nothing to change.'));
      await applyTime({ timezone: body.timezone, ntp_enabled: body.ntp_enabled === undefined ? undefined : boolOf(body.ntp_enabled), ntp_servers: body.ntp_servers });
      audit(req, 'server.time', { details: { timezone: body.timezone, ntp_enabled: body.ntp_enabled, ntp_servers: body.ntp_servers } });
      return { ...(await timeInfo()), timezones: TIMEZONES };
    });

    app.post('/admin/server/time/sync', async (req) => {
      superAdmin(req);
      await syncTime();
      audit(req, 'server.time_sync');
      return { ok: true, ...(await timeInfo()) };
    });

    // ------------------------------------------------------------------ resolvers & interfaces
    app.get('/admin/server/resolvers', async (req) => {
      superAdmin(req);
      return readResolvers();
    });

    app.put('/admin/server/resolvers', async (req) => {
      superAdmin(req);
      const body = parse(
        z.object({
          nameservers: z.array(z.string().trim()).min(1).max(3),
          search: z.array(zDomain).max(6).optional(),
          verify: zBool.optional(),
        }),
        req.body,
        req,
      );
      const list = body.nameservers.map((n) => canonicalIp(n) ?? '');
      if (list.some((n) => !n || !validResolverIp(n))) fieldError(req, 'nameservers', m('Setiap resolver harus berupa alamat IPv4/IPv6 yang valid.', 'Each resolver must be a valid IPv4/IPv6 address.'));
      if (new Set(list).size !== list.length) fieldError(req, 'nameservers', m('Ada resolver yang diisi dua kali.', 'A resolver is listed twice.'));
      const result = await applyResolvers({ nameservers: list, search: body.search ?? [], verify: body.verify === undefined ? true : boolOf(body.verify) });
      audit(req, 'server.resolvers', { details: { nameservers: list, search: body.search ?? [] } });
      return { ...(await readResolvers()), verified: result.verified };
    });

    app.get('/admin/server/interfaces', async (req) => {
      superAdmin(req);
      return { items: await listInterfaces() };
    });

    // ------------------------------------------------------------------ IP addresses
    app.get('/admin/server/ips', async (req) => {
      const user = requirePerm(req, 'server.ips');
      const q = listQuery(req);
      return listIps({ user, page: q.page, perPage: q.perPage, search: q.search, status: q.status, sort: q.sort, order: q.order === 'DESC' ? 'DESC' : 'ASC' });
    });

    app.post('/admin/server/ips', async (req, reply) => {
      superAdmin(req);
      const body = parse(
        z.object({
          address: z.string().trim().max(45),
          is_shared: zBool.optional(),
          note: z.string().trim().max(200).nullish(),
          interface: z.string().trim().regex(/^[A-Za-z0-9_.:-]{1,15}$/).optional(),
          prefix: z.coerce.number().int().min(1).max(128).optional(),
          configure: zBool.optional(),
        }),
        req.body,
        req,
      );
      const address = canonicalIp(body.address);
      if (!address || unusableIp(address)) fieldError(req, 'address', m('Alamat IP tidak valid atau tidak bisa dipakai untuk hosting.', 'Invalid IP address, or it cannot be used for hosting.'));
      if (get('SELECT 1 FROM ip_addresses WHERE address = ?', address)) throw conflict(m('Alamat IP ini sudah ada di daftar.', 'This IP address is already in the pool.'));
      const version = address.includes(':') ? 6 : 4;
      const configure = boolOf(body.configure);
      let iface: string | undefined;
      let prefix: number | undefined;
      if (configure) {
        iface = body.interface ?? (await defaultInterface());
        await assertInterface(iface, localeOf(req));
        prefix = await resolvePrefix(iface, version, body.prefix);
        if (prefix > (version === 4 ? 32 : 128)) fieldError(req, 'prefix', m('Panjang prefix terlalu besar untuk versi IP ini.', 'Prefix length is too large for this IP version.'));
      }
      const id = insert('ip_addresses', { address, version, is_shared: body.is_shared === undefined ? 1 : boolOf(body.is_shared), note: body.note || null });
      if (configure) {
        try {
          await bindToInterface(getIp(id)!, iface!, prefix!);
        } catch (err) {
          run('DELETE FROM ip_addresses WHERE id = ?', id);
          throw err;
        }
      }
      audit(req, 'server.ip_create', { target: address, details: { shared: body.is_shared === undefined ? true : boolOf(body.is_shared), configure } });
      reply.code(201);
      return ipView(id);
    });

    app.patch('/admin/server/ips/:id', async (req) => {
      superAdmin(req);
      const ip = getIp(idParam(req));
      if (!ip) throw notFound(m('Alamat IP tidak ditemukan.', 'IP address not found.'));
      const body = parse(
        z.object({
          note: z.string().trim().max(200).nullish(),
          is_shared: zBool.optional(),
          configure: zBool.optional(),
          interface: z.string().trim().regex(/^[A-Za-z0-9_.:-]{1,15}$/).optional(),
          prefix: z.coerce.number().int().min(1).max(128).optional(),
        }),
        req.body,
        req,
      );
      const main = getSetting<ServerSettings>('server').ip_address;
      const usage = Number(get<{ c: number }>('SELECT COUNT(*) c FROM accounts WHERE ip_address = ?', ip.address)?.c ?? 0);
      if (body.is_shared !== undefined && boolOf(body.is_shared) !== !!ip.is_shared) {
        if (boolOf(body.is_shared)) {
          if (ip.account_id) throw conflict(m('IP ini sedang ditetapkan ke sebuah akun. Lepaskan dahulu sebelum menjadikannya IP bersama.', 'This IP is assigned to an account. Release it before making it shared.'));
        } else {
          if (ip.address === main) throw conflict(m('IP utama server tidak bisa dijadikan IP khusus.', 'The primary server IP cannot become a dedicated IP.'));
          if (usage > 0) throw conflict(m(`IP ini dipakai ${usage} akun. Pindahkan akun tersebut ke IP lain sebelum menjadikannya IP khusus.`, `${usage} account(s) use this IP. Move them to another IP before making it dedicated.`));
        }
      }
      if (body.configure !== undefined) {
        if (boolOf(body.configure)) {
          const iface = body.interface ?? (await defaultInterface());
          await assertInterface(iface, localeOf(req));
          await bindToInterface(ip, iface, await resolvePrefix(iface, ip.version, body.prefix));
        } else {
          if (ip.address === main) throw conflict(m('IP utama server dikelola oleh sistem dan tidak boleh dilepas dari antarmuka.', 'The primary server IP is managed by the system and cannot be removed from its interface.'));
          await unbindFromInterface(ip);
        }
      }
      const patch: string[] = [];
      const params: unknown[] = [];
      if (body.note !== undefined) { patch.push('note = ?'); params.push(body.note || null); }
      if (body.is_shared !== undefined) { patch.push('is_shared = ?'); params.push(boolOf(body.is_shared) ? 1 : 0); }
      if (patch.length) run(`UPDATE ip_addresses SET ${patch.join(', ')} WHERE id = ?`, ...(params as any[]), ip.id);
      audit(req, 'server.ip_update', { target: ip.address, details: body as Record<string, unknown> });
      return ipView(ip.id);
    });

    app.delete('/admin/server/ips/:id', async (req) => {
      superAdmin(req);
      const ip = getIp(idParam(req));
      if (!ip) throw notFound(m('Alamat IP tidak ditemukan.', 'IP address not found.'));
      if (ip.address === getSetting<ServerSettings>('server').ip_address) throw conflict(m('IP utama server tidak boleh dihapus dari daftar.', 'The primary server IP cannot be removed from the pool.'));
      const usage = Number(get<{ c: number }>('SELECT COUNT(*) c FROM accounts WHERE ip_address = ?', ip.address)?.c ?? 0);
      if (usage > 0 || ip.account_id) throw conflict(m(`IP ini masih dipakai ${usage || 1} akun. Pindahkan akun tersebut ke IP lain dahulu.`, `This IP is still used by ${usage || 1} account(s). Move them to another IP first.`));
      await unbindFromInterface(ip);
      run('DELETE FROM ip_addresses WHERE id = ?', ip.id);
      audit(req, 'server.ip_delete', { target: ip.address });
      return { ok: true };
    });

    app.post('/admin/server/ips/:id/assign', async (req) => {
      requirePerm(req, 'server.ips');
      const ip = getIp(idParam(req));
      if (!ip) throw notFound(m('Alamat IP tidak ditemukan.', 'IP address not found.'));
      const body = parse(z.object({ account_id: zId }), req.body, req);
      const account = loadAccount(req, body.account_id, { write: true });
      const user = requireUser(req);
      // a reseller may only hand out dedicated IPs that are free (or already theirs)
      if (user.role !== 'super_admin' && ip.account_id && ip.account_id !== account.id) throw notFound(m('Alamat IP tidak ditemukan.', 'IP address not found.'));
      const r = await assignDedicated(account, ip);
      audit(req, 'server.ip_assign', { accountId: account.id, target: ip.address, details: { previous: r.previous } });
      return { account: { id: r.account.id, username: r.account.username, ip_address: r.account.ip_address }, ip: await ipView(ip.id), warnings: r.warnings };
    });

    app.post('/admin/server/ips/:id/release', async (req) => {
      requirePerm(req, 'server.ips');
      const ip = getIp(idParam(req));
      if (!ip || !ip.account_id) throw notFound(m('Alamat IP tidak ditemukan atau belum ditetapkan ke akun.', 'IP address not found or not assigned to an account.'));
      const account = loadAccount(req, ip.account_id, { write: true });
      const r = await releaseDedicated(account);
      audit(req, 'server.ip_release', { accountId: account.id, target: ip.address, details: { now: r.account.ip_address } });
      return { account: { id: r.account.id, username: r.account.username, ip_address: r.account.ip_address }, ip: await ipView(ip.id), warnings: r.warnings };
    });

    // customer (cPanel "Server information"): which IP does my site use
    app.get('/accounts/:accountId/ip', async (req) => {
      const account = loadAccount(req, (req.params as any).accountId);
      return accountIpInfo(account);
    });

    // ------------------------------------------------------------------ updates & packages
    app.get('/admin/server/updates', async (req) => {
      superAdmin(req);
      return updatesOverview();
    });

    app.get('/admin/server/updates/history', async (req) => {
      superAdmin(req);
      return { items: updateHistory(30) };
    });

    app.post('/admin/server/updates/check', async (req, reply) => {
      const user = superAdmin(req);
      assertNoAptJob();
      const id = enqueue('server.apt_update', {}, { title: 'Periksa pembaruan sistem', userId: user.id });
      audit(req, 'server.updates_check', { details: { job: id } });
      reply.code(202);
      return jobResponse(id);
    });

    app.post('/admin/server/updates/upgrade', async (req, reply) => {
      const user = superAdmin(req);
      const body = parse(
        z.object({ security_only: zBool.optional(), packages: z.array(z.string().regex(PKG_NAME)).min(1).max(200).optional(), full: zBool.optional(), confirm_remove: z.array(z.string().regex(PKG_NAME)).max(500).optional() }),
        req.body ?? {},
        req,
      );
      assertNoAptJob();
      const plan = await aptPlan();
      const pending = plan.list;
      if (boolOf(body.full)) {
        // Full upgrade (dist-upgrade) may remove packages: only as an explicit, separate action with the removal list confirmed.
        if (body.packages || boolOf(body.security_only)) fieldError(req, 'full', m('Pembaruan penuh tidak bisa digabung dengan opsi lain.', 'A full upgrade cannot be combined with other options.'));
        if (!plan.full) throw conflict(m('Tidak ada paket tertahan, pembaruan penuh tidak diperlukan.', 'Nothing is kept back, a full upgrade is not needed.'));
        const blocked = plan.full.removes.filter(isProtected);
        if (blocked.length) {
          throw conflict(m(`Pembaruan penuh akan menghapus paket inti panel (${blocked.join(', ')}). Selesaikan lewat terminal server.`, `A full upgrade would remove core panel packages (${blocked.join(', ')}). Resolve it from the server terminal.`));
        }
        if (plan.full.removes.join(' ') !== [...(body.confirm_remove ?? [])].sort().join(' ')) {
          fieldError(req, 'confirm_remove', m(`Konfirmasi daftar paket yang akan dihapus: ${plan.full.removes.join(', ') || '(tidak ada)'}`, `Confirm the list of packages to be removed: ${plan.full.removes.join(', ') || '(none)'}`));
        }
      } else if (body.packages) {
        const names = new Set(pending.map((p) => p.name));
        const unknown = body.packages.filter((p) => !names.has(p));
        if (unknown.length) fieldError(req, 'packages', m(`Paket tidak punya pembaruan: ${unknown.join(', ')}`, `No update available for: ${unknown.join(', ')}`));
      } else if (!pending.some((p) => !p.new && (!boolOf(body.security_only) || p.security))) {
        throw conflict(m('Tidak ada pembaruan yang perlu dipasang. Jalankan "Periksa pembaruan" untuk menyegarkan daftar.', 'There is nothing to update. Run "Check for updates" to refresh the list.'));
      }
      assertNoAptJob(); // re-check: the awaits above may have let another apt job in
      const id = enqueue('server.apt_upgrade', { security_only: boolOf(body.security_only), packages: body.packages, full: boolOf(body.full), confirm_remove: body.confirm_remove }, { title: boolOf(body.full) ? 'Pembaruan penuh sistem' : boolOf(body.security_only) ? 'Pasang pembaruan keamanan' : body.packages ? 'Pasang pembaruan terpilih' : 'Pasang semua pembaruan sistem', userId: user.id });
      audit(req, 'server.updates_upgrade', { details: { job: id, security_only: boolOf(body.security_only), packages: body.packages, full: boolOf(body.full), confirm_remove: body.confirm_remove } });
      reply.code(202);
      return jobResponse(id);
    });

    app.put('/admin/server/updates/auto', async (req) => {
      superAdmin(req);
      const body = parse(z.object({ enabled: zBool }), req.body, req);
      await setAutoUpdates(boolOf(body.enabled));
      audit(req, 'server.updates_auto', { details: { enabled: boolOf(body.enabled) } });
      return { auto_security_updates: await autoUpdatesEnabled() };
    });

    app.get('/admin/server/packages', async (req) => {
      superAdmin(req);
      const q = listQuery(req);
      const query = parse(packagesQuery, req.query ?? {}, req);
      const upgrades = new Map((await listUpgradable()).map((p) => [p.name, p.candidate]));
      let rows = await installedPackages();
      if (q.search) {
        const t = q.search.toLowerCase();
        rows = rows.filter((p) => p.name.toLowerCase().includes(t) || p.summary.toLowerCase().includes(t));
      }
      if (query.upgradable) rows = rows.filter((p) => upgrades.has(p.name));
      const key = q.sort === 'version' ? 'version' : 'name';
      rows = [...rows].sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (q.order === 'DESC' ? -1 : 1));
      const total = rows.length;
      const pages = Math.max(1, Math.ceil(total / q.perPage));
      const page = Math.min(q.page, pages);
      const items = rows.slice((page - 1) * q.perPage, page * q.perPage).map((p) => ({ ...p, upgradable: upgrades.get(p.name) ?? null, protected: isProtected(p.name) }));
      return { items, total, page, perPage: q.perPage, pages };
    });

    const namesSchema = z.object({ names: z.array(z.string().trim().toLowerCase().regex(PKG_NAME, 'Nama paket tidak valid. / Invalid package name.')).min(1).max(10) });

    app.post('/admin/server/packages/install', async (req, reply) => {
      const user = superAdmin(req);
      const body = parse(namesSchema, req.body, req);
      const names = [...new Set(body.names)];
      assertNoAptJob();
      const plan = await assertInstallable(names, localeOf(req));
      assertNoAptJob();
      const id = enqueue('server.apt_packages', { action: 'install', names }, { title: `Pasang paket: ${names.join(', ')}`.slice(0, 120), userId: user.id });
      audit(req, 'server.package_install', { target: names.join(','), details: { job: id, plan } });
      reply.code(202);
      return { ...jobResponse(id), will_install: plan };
    });

    app.post('/admin/server/packages/remove', async (req, reply) => {
      const user = superAdmin(req);
      const body = parse(namesSchema.extend({ confirm: zBool }), req.body, req);
      if (!boolOf(body.confirm)) throw badRequest(m('Konfirmasi diperlukan untuk menghapus paket.', 'Confirmation is required to remove packages.'), { confirm_required: true });
      const names = [...new Set(body.names)];
      assertNoAptJob();
      const plan = await assertRemovable(names, localeOf(req));
      assertNoAptJob();
      const id = enqueue('server.apt_packages', { action: 'remove', names }, { title: `Hapus paket: ${names.join(', ')}`.slice(0, 120), userId: user.id });
      audit(req, 'server.package_remove', { target: names.join(','), details: { job: id, plan } });
      reply.code(202);
      return { ...jobResponse(id), will_remove: plan };
    });

    // ------------------------------------------------------------------ nginx
    app.get('/admin/server/nginx', async (req) => {
      superAdmin(req);
      return nginxState();
    });

    app.put('/admin/server/nginx', async (req) => {
      superAdmin(req);
      const body = parse(nginxPatchSchema, req.body, req);
      if (!Object.keys(body).length) throw badRequest(m('Tidak ada yang diubah.', 'Nothing to change.'));
      const before = nginxSettings();
      const next = await applyNginx(body, { locale: localeOf(req) });
      const changed = Object.fromEntries(Object.entries(body).filter(([k]) => (before as any)[k] !== (next as any)[k]).map(([k]) => [k, k === 'custom_http' ? '(diubah / changed)' : (next as any)[k]]));
      audit(req, 'server.nginx_update', { details: changed });
      return nginxState();
    });

    app.post('/admin/server/nginx/preview', async (req) => {
      superAdmin(req);
      const body = parse(nginxPatchSchema, req.body ?? {}, req);
      const next = { ...nginxSettings(), ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) } as ReturnType<typeof nginxSettings>;
      next.server_tokens = boolOf(next.server_tokens);
      next.gzip = boolOf(next.gzip);
      return { main: renderMain(next), global: renderGlobal(next), custom: renderCustom(next) };
    });

    app.post('/admin/server/nginx/test', async (req) => {
      superAdmin(req);
      const r = await testNginx();
      audit(req, 'server.nginx_test', { details: { ok: r.ok } });
      return r;
    });

    app.post('/admin/server/nginx/reset', async (req) => {
      superAdmin(req);
      const body = parse(z.object({ confirm: zBool }), req.body, req);
      if (!body.confirm) throw badRequest(m('Konfirmasi diperlukan untuk mengembalikan pengaturan Nginx ke bawaan.', 'Confirmation is required to reset the Nginx settings to defaults.'), { confirm_required: true });
      await applyNginx({}, { reset: true });
      audit(req, 'server.nginx_reset');
      return nginxState();
    });

    // ------------------------------------------------------------------ system cron
    app.get('/admin/server/cron', async (req) => {
      superAdmin(req);
      return systemCron();
    });

    // ------------------------------------------------------------------ webserver & OpenLiteSpeed
    app.get('/admin/server/webserver', async (req) => {
      superAdmin(req);
      return webserverState();
    });

    app.put('/admin/server/webserver/openlitespeed', async (req) => {
      superAdmin(req);
      const body = parse(olsPatchSchema, req.body, req);
      if (!Object.keys(body).length) throw badRequest(m('Tidak ada yang diubah.', 'Nothing to change.'));
      const next = await applyOlsSettings(body, { locale: localeOf(req) });
      audit(req, 'server.ols_update', { details: { ...next } });
      return webserverState();
    });

    app.post('/admin/server/webserver/openlitespeed/sync', async (req) => {
      superAdmin(req);
      const r = await syncOlsVhosts({ locale: localeOf(req) });
      audit(req, 'server.ols_sync', { details: { synced: r.synced, ok: r.test.ok } });
      return r;
    });

    app.post('/admin/server/webserver/openlitespeed/preview', async (req) => {
      superAdmin(req);
      const body = parse(olsPatchSchema, req.body ?? {}, req);
      return previewOlsConfigs(body);
    });

    app.post('/admin/server/webserver/openlitespeed/test', async (req) => {
      superAdmin(req);
      const r = await testOlsConfig();
      audit(req, 'server.ols_test', { details: { ok: r.ok } });
      return r;
    });

    app.post('/admin/server/webserver/openlitespeed/flush-cache', async (req) => {
      superAdmin(req);
      const r = await flushLscache();
      audit(req, 'server.ols_flush_cache', { details: { cleared: r.cleared } });
      return r;
    });

    app.post('/admin/server/webserver/switch', async (req) => {
      superAdmin(req);
      const body = parse(switchEngineSchema, req.body, req);
      if (!boolOf(body.confirm)) {
        throw badRequest(m('Konfirmasi diperlukan untuk mengganti server web.', 'Confirmation is required to switch the web server.'), { confirm_required: true });
      }
      const r = await switchWebserver(body.engine, { locale: localeOf(req) });
      audit(req, 'server.webserver_switch', { details: { engine: body.engine, active: r.active } });
      return { ...r, state: await webserverState() };
    });

    app.post('/admin/server/webserver/action', async (req) => {
      superAdmin(req);
      const body = parse(engineActionSchema, req.body, req);
      const r = await runActiveEngineAction(body.action);
      audit(req, 'server.webserver_action', { details: { engine: r.engine, action: r.action, ok: r.ok } });
      return r;
    });

    // ------------------------------------------------------------------ logs
    app.get('/admin/server/logs', async (req) => {
      superAdmin(req);
      return { items: await listLogs() };
    });

    app.get('/admin/server/logs/:key', async (req) => {
      superAdmin(req);
      const def = logOrThrow((req.params as any).key);
      const q = parse(logQuery, req.query ?? {}, req);
      const search = (q.search ?? '').trim();
      return readLog(def, { lines: q.lines ?? 200, search: search || undefined, case_sensitive: !!q.case_sensitive, invert: !!q.invert });
    });

    app.get('/admin/server/logs/:key/download', async (req, reply) => {
      superAdmin(req);
      const def = logOrThrow((req.params as any).key);
      const file = await openLogDownload(def);
      audit(req, 'server.log_download', { target: def.key });
      reply.header('content-type', 'text/plain; charset=utf-8');
      reply.header('content-length', String(file.size));
      reply.header('content-disposition', `attachment; filename="${file.filename}"`);
      reply.header('cache-control', 'no-store');
      return reply.send(file.stream);
    });

    app.get('/admin/server/logrotate', async (req) => {
      superAdmin(req);
      return logrotateState();
    });

    app.put('/admin/server/logrotate', async (req) => {
      superAdmin(req);
      const body = parse(
        z.object({
          frequency: z.enum(['daily', 'weekly', 'monthly']).optional(),
          rotate: intIn(1, 365).optional(),
          compress: zBool.optional(),
          maxsize_mb: intIn(0, 10240).optional(),
        }),
        req.body,
        req,
      );
      const cur = (await logrotateState()).settings;
      const next = {
        frequency: body.frequency ?? cur.frequency,
        rotate: body.rotate ?? cur.rotate,
        compress: body.compress === undefined ? cur.compress : boolOf(body.compress),
        maxsize_mb: body.maxsize_mb ?? cur.maxsize_mb,
      };
      await applyLogrotate(next);
      audit(req, 'server.logrotate', { details: next });
      return logrotateState();
    });

    // ------------------------------------------------------------------ reboot
    app.get('/admin/server/reboot', async (req) => {
      superAdmin(req);
      const info = await serverInfo();
      const r = await rebootRequired();
      return { hostname: info.hostname, reboot_required: r.required, reboot_packages: r.packages, scheduled_at: info.reboot_scheduled_at, uptime_seconds: info.uptime_seconds, boot_at: info.boot_at };
    });

    app.post('/admin/server/reboot', async (req) => {
      const user = superAdmin(req);
      const body = parse(z.object({ hostname: z.string().trim().toLowerCase().max(253), delay_minutes: intIn(0, 1440).optional() }), req.body, req);
      const current = getSetting<ServerSettings>('server').hostname.toLowerCase();
      if (body.hostname !== current) fieldError(req, 'hostname', m(`Ketik nama host server (${current}) persis untuk mengonfirmasi.`, `Type the server hostname (${current}) exactly to confirm.`));
      const busy = get<{ id: number }>(`SELECT id FROM jobs WHERE status IN ('queued', 'running') AND type LIKE 'server.apt_%' LIMIT 1`);
      if (busy) throw conflict(m('Pembaruan paket sedang berjalan. Tunggu selesai sebelum memulai ulang server.', 'A package job is running. Wait for it to finish before rebooting.'), { job_id: busy.id });
      const result = await requestReboot(user.username, body.delay_minutes ?? 0);
      audit(req, 'server.reboot', { target: current, details: { delay_minutes: body.delay_minutes ?? 0 } });
      return { ok: true, ...result, message: result.immediate ? m('Server akan dimulai ulang sekarang. Panel tidak bisa diakses selama beberapa menit.', 'The server is rebooting now. The panel will be unreachable for a few minutes.') : m(`Server dijadwalkan dimulai ulang pada ${result.scheduled_at} UTC.`, `The server is scheduled to reboot at ${result.scheduled_at} UTC.`) };
    });

    app.delete('/admin/server/reboot', async (req) => {
      superAdmin(req);
      const cancelled = await cancelReboot();
      if (!cancelled) throw conflict(m('Tidak ada jadwal restart yang bisa dibatalkan.', 'There is no scheduled reboot to cancel.'));
      audit(req, 'server.reboot_cancel');
      return { ok: true };
    });
  },

  jobs: jobHandlers,

  timers: [
    { name: 'service-watch', everyMs: 60_000, run: async () => { await watchServices(); } },
    { name: 'scheduled-reboot', everyMs: 15_000, run: async () => { await applyDueReboot(); } },
  ],

  async seed(ctx) {
    const s = getSetting<ServerSettings>('server');
    ensureMainIps();
    const base = s.ip_address.split('.').slice(0, 3).join('.');
    const last = Number(s.ip_address.split('.')[3] ?? 20);
    const pool: [string, number, string][] = [
      [`${base}.${last + 1}`, 1, 'IP bersama cadangan untuk situs baru'],
      [`${base}.${last + 2}`, 0, 'IP khusus - tersedia'],
      [`${base}.${last + 3}`, 0, 'IP khusus - tersedia'],
      [`${base}.${last + 4}`, 0, 'IP khusus - SSL toko online'],
    ];
    for (const [address, shared, note] of pool) run('INSERT OR IGNORE INTO ip_addresses (address, version, is_shared, note) VALUES (?, 4, ?, ?)', address, shared, note);
    const secondary = get<{ id: number }>('SELECT id FROM ip_addresses WHERE address = ?', pool[0][0]);
    if (secondary) run(`INSERT OR IGNORE INTO server_ip_config (ip_id, interface, prefix, bound) VALUES (?, 'eth0', 24, 1)`, secondary.id);
    const zeta = ctx.accounts.find((a) => a.username === 'kreviazeta');
    const shop = get<{ id: number }>('SELECT id FROM ip_addresses WHERE address = ?', pool[3][0]);
    if (zeta && shop) {
      tx(() => {
        const old = zeta.ip_address ?? s.ip_address;
        run('UPDATE accounts SET ip_address = ? WHERE id = ?', pool[3][0], zeta.id);
        run('UPDATE ip_addresses SET account_id = ? WHERE id = ?', zeta.id, shop.id);
        run(`UPDATE dns_records SET content = ? WHERE type = 'A' AND content = ? AND zone_id IN (SELECT id FROM dns_zones WHERE account_id = ?)`, pool[3][0], old, zeta.id);
      });
    }
    try {
      await syncNetplan();
    } catch (err) {
      ctx.log(`server: netplan seed skipped (${(err as Error).message})`);
    }

    // simulated host state: ClamAV off to save memory, a kernel update waiting for a reboot
    run(`INSERT OR REPLACE INTO server_services (name, active, failed, enabled, since, restarts) VALUES ('clamav-daemon', 0, 0, 0, NULL, 0)`);
    simPatch({ reboot_required: true, reboot_pkgs: ['linux-image-7.0.0-14-generic'] });

    for (const step of [
      () => applyNginx({ client_max_body_size: '256m', fastcgi_read_timeout: 180 }),
      () => applyLogrotate({ frequency: 'daily', rotate: 30, compress: true, maxsize_mb: 200 }),
      () => applyResolvers({ nameservers: ['1.1.1.1', '8.8.8.8'], search: [], verify: false }),
      () => setAutoUpdates(true),
      () => ensureAllSimLogs(),
    ]) {
      try {
        await step();
      } catch (err) {
        ctx.log(`server: seed step skipped (${(err as Error).message})`);
      }
    }

    const day = (n: number, h = 3) => sqlDate(new Date(Date.now() - n * 86400_000 - h * 3600_000));
    const admin = ctx.superAdmin.id;
    const history: [string, string, string, string][] = [
      ['server.apt_update', 'Periksa pembaruan sistem', day(1), 'Selesai: 10 paket dapat diperbarui (5 pembaruan keamanan).'],
      ['server.apt_upgrade', 'Pasang pembaruan keamanan', day(9), 'Setting up openssl (3.5.3-1ubuntu1) ...\nSetting up curl (8.16.0-1ubuntu1) ...\nPembaruan selesai, tidak perlu memulai ulang server.'],
      ['server.apt_update', 'Periksa pembaruan sistem', day(9, 4), 'Selesai: 7 paket dapat diperbarui (3 pembaruan keamanan).'],
    ];
    for (const [type, title, at, log] of history) {
      insert('jobs', { type, title, payload: '{}', status: 'done', progress: 100, message: 'Selesai', log, result: '{}', user_id: admin, run_after: at, created_at: at, started_at: at, finished_at: at });
    }
  },
});
