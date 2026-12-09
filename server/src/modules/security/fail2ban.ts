/** Admin: Fail2ban (jails, bans, whitelist). Config lives in /etc/fail2ban/jail.d/krevia.local, validated with `fail2ban-client -t`. */
import { isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { requireRole } from '../../core/auth.ts';
import { all, get, insert, run } from '../../core/db.ts';
import { httpError, listQuery, parse } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import { sqlDate } from '../../core/util.ts';
import { sshSettings } from './catalog.ts';
import { ipInAny, oneLine, parseIp, zIpEntry } from './util.ts';

export const JAIL_FILE = '/etc/fail2ban/jail.d/krevia.local';

interface JailDef {
  name: string;
  label: { id: string; en: string };
  description: { id: string; en: string };
  defaults: { enabled: boolean; maxretry: number; findtime: number; bantime: number };
  logpath?: string;
  backend?: string;
}
export interface JailRow {
  name: string;
  enabled: number;
  maxretry: number;
  findtime: number;
  bantime: number;
}

export const JAIL_CATALOG: JailDef[] = [
  { name: 'sshd', label: { id: 'Login SSH', en: 'SSH login' }, description: { id: 'Memblokir IP yang gagal login SSH berulang kali.', en: 'Bans IPs with repeated failed SSH logins.' }, defaults: { enabled: true, maxretry: 5, findtime: 600, bantime: 3600 }, backend: 'systemd' },
  { name: 'recidive', label: { id: 'Pelanggar berulang', en: 'Repeat offenders' }, description: { id: 'Ban lebih lama untuk IP yang sering terkena ban di jail lain.', en: 'Longer ban for IPs that get banned repeatedly by other jails.' }, defaults: { enabled: true, maxretry: 3, findtime: 86400, bantime: 604800 }, logpath: '/var/log/fail2ban.log', backend: 'auto' },
  { name: 'nginx-http-auth', label: { id: 'Autentikasi HTTP nginx', en: 'nginx HTTP auth' }, description: { id: 'Kata sandi HTTP Basic salah berulang kali.', en: 'Repeated HTTP Basic auth failures.' }, defaults: { enabled: true, maxretry: 5, findtime: 600, bantime: 3600 }, logpath: '/var/log/krevia/domains/*.error.log', backend: 'auto' },
  { name: 'nginx-botsearch', label: { id: 'Pemindai URL (bot)', en: 'URL scanners (bots)' }, description: { id: 'Bot yang mencari halaman rentan (wp-login, phpmyadmin, dsb.).', en: 'Bots probing for vulnerable pages (wp-login, phpmyadmin, …).' }, defaults: { enabled: false, maxretry: 10, findtime: 600, bantime: 3600 }, logpath: '/var/log/krevia/domains/*.access.log', backend: 'auto' },
  { name: 'nginx-bad-request', label: { id: 'Permintaan HTTP rusak', en: 'Bad HTTP requests' }, description: { id: 'Permintaan HTTP tidak valid berulang.', en: 'Repeated malformed HTTP requests.' }, defaults: { enabled: false, maxretry: 10, findtime: 600, bantime: 3600 }, logpath: '/var/log/krevia/domains/*.access.log', backend: 'auto' },
  { name: 'postfix', label: { id: 'Email masuk (Postfix)', en: 'Mail server (Postfix)' }, description: { id: 'Percobaan relay/SMTP mencurigakan.', en: 'Suspicious SMTP/relay attempts.' }, defaults: { enabled: true, maxretry: 5, findtime: 600, bantime: 3600 } },
  { name: 'dovecot', label: { id: 'Login email (Dovecot)', en: 'Mailbox login (Dovecot)' }, description: { id: 'Gagal login IMAP/POP3 berulang.', en: 'Repeated IMAP/POP3 login failures.' }, defaults: { enabled: true, maxretry: 5, findtime: 600, bantime: 3600 } },
  { name: 'roundcube-auth', label: { id: 'Login Webmail (Roundcube)', en: 'Webmail login (Roundcube)' }, description: { id: 'Gagal login Roundcube berulang.', en: 'Repeated Roundcube login failures.' }, defaults: { enabled: false, maxretry: 5, findtime: 600, bantime: 3600 }, logpath: '/var/log/roundcube/errors.log', backend: 'auto' },
  { name: 'pure-ftpd', label: { id: 'Login FTP', en: 'FTP login' }, description: { id: 'Gagal login FTP berulang.', en: 'Repeated FTP login failures.' }, defaults: { enabled: true, maxretry: 5, findtime: 600, bantime: 3600 } },
  { name: 'mysqld-auth', label: { id: 'Login database', en: 'Database login' }, description: { id: 'Gagal login MariaDB berulang.', en: 'Repeated MariaDB login failures.' }, defaults: { enabled: false, maxretry: 5, findtime: 600, bantime: 3600 } },
  { name: 'named-refused', label: { id: 'Kueri DNS ditolak', en: 'Refused DNS queries' }, description: { id: 'Kueri DNS tidak sah ke BIND.', en: 'Unauthorised DNS queries to BIND.' }, defaults: { enabled: false, maxretry: 5, findtime: 600, bantime: 3600 } },
];
const catalogOf = (name: string) => JAIL_CATALOG.find((j) => j.name === name);

/** Make sure every catalogue jail has a DB row (idempotent). */
export function ensureJails() {
  for (const j of JAIL_CATALOG) {
    if (!get('SELECT 1 FROM sec_f2b_jails WHERE name = ?', j.name)) insert('sec_f2b_jails', { name: j.name, ...j.defaults });
  }
}

export function renderJailConf(jails: JailRow[], whitelist: string[]): string {
  const lines = [
    '# Dikelola oleh Krevia Panel (modul security). Jangan diedit manual - perubahan akan ditimpa.',
    '[DEFAULT]',
    `ignoreip = ${['127.0.0.1/8', '::1', ...whitelist].join(' ')}`,
    '',
  ];
  for (const j of jails) {
    const def = catalogOf(j.name);
    if (!def) continue;
    lines.push(`[${j.name}]`, `enabled = ${j.enabled ? 'true' : 'false'}`);
    if (j.name === 'sshd') lines.push(`port = ${sshSettings().port}`);
    if (def.backend) lines.push(`backend = ${def.backend}`);
    if (def.logpath) lines.push(`logpath = ${def.logpath}`);
    lines.push(`maxretry = ${j.maxretry}`, `findtime = ${j.findtime}`, `bantime = ${j.bantime}`, '');
  }
  return lines.join('\n');
}

export async function fail2banInstalled(): Promise<boolean> {
  return sys.which('fail2ban-client');
}

async function assertFail2ban() {
  if (!(await fail2banInstalled())) throw httpError.conflict({ id: 'Fail2ban belum terpasang. Jalankan: apt install fail2ban', en: 'Fail2ban is not installed. Run: apt install fail2ban' });
}
const zJail = z.string().trim().refine((v) => !!catalogOf(v), 'Jail tidak dikenal. / Unknown jail.');

/** Write the jail file, validate and reload; restores the previous file on failure. */
export async function applyFail2banConfig() {
  ensureJails();
  const jails = all<JailRow>('SELECT * FROM sec_f2b_jails ORDER BY name');
  const white = all<{ ip: string }>('SELECT ip FROM sec_f2b_whitelist ORDER BY id').map((r) => r.ip);
  const previous = await sys.readFile(JAIL_FILE);
  await sys.writeFile(JAIL_FILE, renderJailConf(jails, white), { mode: 0o644 });
  const test = await sys.exec('fail2ban-client', ['-t'], { allowFail: true, simulate: () => ({ stdout: 'OK: configuration test is successful' }) });
  if (test.code !== 0) {
    if (previous === null) await sys.remove(JAIL_FILE).catch(() => undefined);
    else await sys.writeFile(JAIL_FILE, previous, { mode: 0o644 });
    throw httpError.badRequest({ id: 'Konfigurasi Fail2ban ditolak, perubahan dibatalkan.', en: 'Fail2ban rejected the configuration; the change was rolled back.' }, { output: (test.stderr || test.stdout).slice(0, 1000) });
  }
  if (await sys.service('fail2ban', 'is-active', { allowFail: true }).then((r) => r.code === 0 && r.stdout.trim() === 'active')) {
    await sys.exec('fail2ban-client', ['reload'], { allowFail: false });
  } else {
    await sys.service('fail2ban', 'enable');
    await sys.service('fail2ban', 'restart');
  }
}

// ---------------------------------------------------------------- status parsing (with sim rendering)

interface SimBan {
  jail: string;
  ip: string;
  bantime: number;
  banned_at: string;
}
const simBans = (jail: string) => all<SimBan>('SELECT * FROM sec_f2b_bans WHERE jail = ? ORDER BY id', jail);

export async function runningJails(): Promise<string[]> {
  const res = await sys.exec('fail2ban-client', ['status'], {
    allowFail: true,
    simulate: () => ({ stdout: `Status\n|- Number of jail:\t${enabledJails().length}\n\`- Jail list:\t${enabledJails().join(', ')}\n` }),
  });
  const m = /Jail list:\s*(.*)$/m.exec(res.stdout);
  return m ? m[1].split(/[,\s]+/).filter(Boolean) : [];
}
const enabledJails = () => all<JailRow>('SELECT * FROM sec_f2b_jails WHERE enabled = 1 ORDER BY name').map((j) => j.name);

export interface JailStatus {
  currently_failed: number;
  total_failed: number;
  currently_banned: number;
  total_banned: number;
  banned: string[];
}
export async function jailStatus(jail: string): Promise<JailStatus> {
  const res = await sys.exec('fail2ban-client', ['status', jail], {
    allowFail: true,
    simulate: () => {
      const b = simBans(jail);
      return {
        stdout: `Status for the jail: ${jail}\n|- Filter\n|  |- Currently failed:\t${b.length ? 2 : 0}\n|  |- Total failed:\t${b.length * 7}\n|  \`- File list:\t/var/log/auth.log\n\`- Actions\n   |- Currently banned:\t${b.length}\n   |- Total banned:\t${b.length + 3}\n   \`- Banned IP list:\t${b.map((x) => x.ip).join(' ')}\n`,
      };
    },
  });
  const n = (re: RegExp) => Number(re.exec(res.stdout)?.[1] ?? 0);
  const list = /Banned IP list:\s*(.*)$/m.exec(res.stdout)?.[1] ?? '';
  return {
    currently_failed: n(/Currently failed:\s*(\d+)/),
    total_failed: n(/Total failed:\s*(\d+)/),
    currently_banned: n(/Currently banned:\s*(\d+)/),
    total_banned: n(/Total banned:\s*(\d+)/),
    banned: list.split(/\s+/).filter(Boolean),
  };
}

export interface BanEntry {
  jail: string;
  ip: string;
  banned_at: string | null;
  expires_at: string | null;
}
async function jailBans(jail: string): Promise<BanEntry[]> {
  const res = await sys.exec('fail2ban-client', ['get', jail, 'banip', '--with-time'], {
    allowFail: true,
    simulate: () => ({
      stdout: simBans(jail)
        .map((b) => {
          const end = sqlDate(new Date(Date.parse(b.banned_at.replace(' ', 'T') + 'Z') + Math.max(b.bantime, 0) * 1000));
          return `${b.ip} \t${b.banned_at} + ${b.bantime} = ${b.bantime < 0 ? 'permanent' : end}`;
        })
        .join('\n'),
    }),
  });
  if (res.code === 0) {
    return res.stdout
      .split('\n')
      .map((l) => /^(\S+)\s+(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\s+\+\s+-?\d+\s+=\s+(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d|permanent)/.exec(l.trim()) ?? /^(\S+)$/.exec(l.trim()))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => ({ jail, ip: m[1], banned_at: m[2] ?? null, expires_at: m[3] && m[3] !== 'permanent' ? m[3] : null }));
  }
  return (await jailStatus(jail)).banned.map((ip) => ({ jail, ip, banned_at: null, expires_at: null }));
}

export async function listAllBans(): Promise<BanEntry[]> {
  const out: BanEntry[] = [];
  for (const jail of await runningJails()) out.push(...(await jailBans(jail)));
  return out;
}

async function unbanIp(ip: string, jail?: string) {
  if (jail) await sys.exec('fail2ban-client', ['set', jail, 'unbanip', ip], { allowFail: true });
  else await sys.exec('fail2ban-client', ['unban', ip], { allowFail: true });
  if (sys.isSim) run(jail ? 'DELETE FROM sec_f2b_bans WHERE ip = ? AND jail = ?' : 'DELETE FROM sec_f2b_bans WHERE ip = ?', ...(jail ? [ip, jail] : [ip]));
}

export function registerFail2banRoutes(app: FastifyInstance) {
  const F = '/admin/security/fail2ban';

  app.get(F, async (req) => {
    requireRole(req, 'super_admin');
    ensureJails();
    const installed = await fail2banInstalled();
    const active = installed && (await sys.exec('fail2ban-client', ['ping'], { allowFail: true, simulate: () => ({ stdout: 'Server replied: pong' }) })).stdout.includes('pong');
    const running = active ? await runningJails() : [];
    const rows = all<JailRow>('SELECT * FROM sec_f2b_jails ORDER BY name');
    const jails = [];
    for (const r of rows) {
      const def = catalogOf(r.name);
      if (!def) continue;
      const live = r.enabled && running.includes(r.name) ? await jailStatus(r.name) : null;
      jails.push({
        name: r.name, label: def.label, description: def.description, enabled: !!r.enabled, running: running.includes(r.name),
        maxretry: r.maxretry, findtime: r.findtime, bantime: r.bantime,
        currently_failed: live?.currently_failed ?? 0, currently_banned: live?.currently_banned ?? 0, total_banned: live?.total_banned ?? 0,
      });
    }
    return {
      installed, active, config_file: JAIL_FILE, your_ip: req.ip, jails,
      totals: { banned: jails.reduce((s, j) => s + j.currently_banned, 0), whitelist: Number(get('SELECT COUNT(*) c FROM sec_f2b_whitelist')?.c ?? 0) },
    };
  });

  app.put(`${F}/jails/:name`, async (req) => {
    requireRole(req, 'super_admin');
    ensureJails();
    const name = String((req.params as any).name);
    const row = get<JailRow>('SELECT * FROM sec_f2b_jails WHERE name = ?', name);
    if (!row || !catalogOf(name)) throw httpError.notFound();
    await assertFail2ban();
    const body = parse(
      z.object({
        enabled: z.boolean().optional(),
        maxretry: z.number().int().min(1).max(100).optional(),
        findtime: z.number().int().min(10).max(31_536_000).optional(),
        bantime: z.number().int().min(-1).max(315_360_000).refine((v) => v !== 0, 'bantime tidak boleh 0. / bantime cannot be 0.').optional(),
      }),
      req.body,
      req,
    );
    const next = { enabled: body.enabled === undefined ? row.enabled : body.enabled ? 1 : 0, maxretry: body.maxretry ?? row.maxretry, findtime: body.findtime ?? row.findtime, bantime: body.bantime ?? row.bantime };
    run('UPDATE sec_f2b_jails SET enabled = ?, maxretry = ?, findtime = ?, bantime = ?, updated_at = ? WHERE name = ?', next.enabled, next.maxretry, next.findtime, next.bantime, sqlDate(), name);
    try {
      await applyFail2banConfig();
    } catch (e) {
      run('UPDATE sec_f2b_jails SET enabled = ?, maxretry = ?, findtime = ?, bantime = ? WHERE name = ?', row.enabled, row.maxretry, row.findtime, row.bantime, name);
      throw e;
    }
    audit(req, 'security.fail2ban.jail_update', { target: name, details: { ...next } });
    return { name, enabled: !!next.enabled, maxretry: next.maxretry, findtime: next.findtime, bantime: next.bantime };
  });

  app.get(`${F}/bans`, async (req) => {
    requireRole(req, 'super_admin');
    const q = listQuery(req);
    const { jail } = parse(z.object({ jail: zJail.optional() }).passthrough(), req.query ?? {}, req);
    let items = await listAllBans();
    if (jail) items = items.filter((b) => b.jail === jail);
    if (q.search) items = items.filter((b) => b.ip.includes(q.search) || b.jail.includes(q.search));
    items.sort((a, b) => (b.banned_at ?? '').localeCompare(a.banned_at ?? ''));
    const total = items.length;
    const start = (q.page - 1) * q.perPage;
    return { items: items.slice(start, start + q.perPage), total, page: q.page, perPage: q.perPage, pages: Math.max(1, Math.ceil(total / q.perPage)) };
  });

  app.post(`${F}/bans`, async (req, reply) => {
    requireRole(req, 'super_admin');
    ensureJails();
    await assertFail2ban();
    const body = parse(z.object({ ip: z.string().trim().max(64), jail: zJail.default('sshd'), force: z.boolean().default(false), reason: z.string().trim().max(200).default('') }), req.body, req);
    const ip = parseIp(body.ip) && isIP(body.ip) ? body.ip : null;
    if (!ip) throw httpError.badRequest({ id: 'Masukkan satu alamat IP yang valid (bukan rentang CIDR).', en: 'Enter a single valid IP address (not a CIDR range).' });
    const jail = get<JailRow>('SELECT * FROM sec_f2b_jails WHERE name = ?', body.jail);
    if (!jail || !jail.enabled) throw httpError.badRequest({ id: 'Jail tidak ditemukan atau belum aktif.', en: 'The jail does not exist or is not enabled.' });
    const white = all<{ ip: string }>('SELECT ip FROM sec_f2b_whitelist').map((r) => r.ip);
    if (ipInAny(ip, ['127.0.0.0/8', '::1', ...white])) throw httpError.conflict({ id: 'IP ini ada di daftar putih (atau loopback) dan tidak bisa diban.', en: 'This IP is whitelisted (or loopback) and cannot be banned.' });
    if (ipInAny(req.ip, [ip]) && !body.force) throw httpError.conflict({ id: 'Ini adalah alamat IP Anda sendiri. Kirim ulang dengan force bila Anda yakin.', en: 'This is your own IP address. Resend with force if you are sure.' });
    await sys.exec('fail2ban-client', ['set', body.jail, 'banip', ip]);
    if (sys.isSim) run('INSERT OR REPLACE INTO sec_f2b_bans (jail, ip, bantime, reason, banned_at) VALUES (?, ?, ?, ?, ?)', body.jail, ip, jail.bantime, oneLine(body.reason), sqlDate());
    audit(req, 'security.fail2ban.ban', { target: ip, details: { jail: body.jail, reason: body.reason } });
    reply.code(201);
    return { jail: body.jail, ip, banned_at: sqlDate() };
  });

  app.post(`${F}/unban`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(z.object({ ip: z.string().trim().max(64), jail: zJail.optional() }), req.body, req);
    if (!isIP(body.ip)) throw httpError.badRequest({ id: 'Alamat IP tidak valid.', en: 'Invalid IP address.' });
    await unbanIp(body.ip, body.jail);
    audit(req, 'security.fail2ban.unban', { target: body.ip, details: { jail: body.jail ?? 'all' } });
    return { ok: true };
  });

  app.get(`${F}/whitelist`, async (req) => {
    requireRole(req, 'super_admin');
    return { items: all('SELECT * FROM sec_f2b_whitelist ORDER BY id DESC'), your_ip: req.ip };
  });

  app.post(`${F}/whitelist`, async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    await assertFail2ban();
    const body = parse(z.object({ ip: zIpEntry, note: z.string().trim().max(200).default('') }), req.body, req);
    if (get('SELECT 1 FROM sec_f2b_whitelist WHERE ip = ?', body.ip)) throw httpError.conflict({ id: 'IP ini sudah ada di daftar putih.', en: 'This IP is already whitelisted.' });
    const id = insert('sec_f2b_whitelist', { ip: body.ip, note: oneLine(body.note), created_by: user.id });
    try {
      await applyFail2banConfig();
    } catch (e) {
      run('DELETE FROM sec_f2b_whitelist WHERE id = ?', id);
      throw e;
    }
    // lift current bans of whitelisted addresses
    for (const b of await listAllBans()) if (ipInAny(b.ip, [body.ip])) await unbanIp(b.ip, b.jail);
    audit(req, 'security.fail2ban.whitelist_add', { target: body.ip });
    reply.code(201);
    return get('SELECT * FROM sec_f2b_whitelist WHERE id = ?', id);
  });

  app.delete(`${F}/whitelist/:id`, async (req) => {
    requireRole(req, 'super_admin');
    const row = get<{ id: number; ip: string; note: string }>('SELECT * FROM sec_f2b_whitelist WHERE id = ?', Number((req.params as any).id));
    if (!row) throw httpError.notFound();
    await assertFail2ban();
    run('DELETE FROM sec_f2b_whitelist WHERE id = ?', row.id);
    try {
      await applyFail2banConfig();
    } catch (e) {
      insert('sec_f2b_whitelist', { ...row });
      throw e;
    }
    audit(req, 'security.fail2ban.whitelist_remove', { target: row.ip });
    return { ok: true };
  });
}

