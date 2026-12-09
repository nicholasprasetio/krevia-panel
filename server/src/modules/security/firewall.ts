/** Admin: firewall (UFW). DB table sec_fw_rules mirrors the rules the panel knows; linux mode re-syncs from `ufw show added`. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.ts';
import { audit } from '../../core/audit.ts';
import { requireRole } from '../../core/auth.ts';
import { all, get, insert, paginate, run } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { getSetting, patchSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { firewallState, sshSettings, type FirewallState } from './catalog.ts';
import { ipInCidr, normalizeIpOrCidr, oneLine } from './util.ts';

export interface FwRule {
  id: number;
  action: 'allow' | 'deny' | 'reject' | 'limit';
  proto: 'any' | 'tcp' | 'udp';
  port: string | null;
  source: string;
  comment: string;
  preset: string | null;
  origin: 'panel' | 'system';
  created_by: number | null;
  created_at: string;
}
type RuleSpec = Pick<FwRule, 'action' | 'proto' | 'port' | 'source'>;

// ---------------------------------------------------------------- ufw argument helpers

export function ufwSpec(r: RuleSpec): string[] {
  if (r.source === 'any') {
    const p = r.port ?? '';
    return [r.proto === 'any' ? p : `${p}/${r.proto}`];
  }
  const out = ['from', r.source, 'to', 'any'];
  if (r.port) out.push('port', r.port);
  if (r.proto !== 'any') out.push('proto', r.proto);
  return out;
}

export function ufwAddArgs(r: RuleSpec & { comment?: string }): string[] {
  // deny/reject must win over the allow rules: `prepend` (ufw >= 0.35) puts them first and, unlike `insert 1`,
  // also works for IPv6 rules when the first rule is IPv4.
  const head = r.action === 'deny' || r.action === 'reject' ? ['prepend', r.action] : [r.action];
  const comment = r.comment ? ['comment', r.comment] : [];
  return [...head, ...ufwSpec(r), ...comment];
}

export const ufwDeleteArgs = (r: RuleSpec): string[] => ['--force', 'delete', r.action, ...ufwSpec(r)];

/** `ufw show added` line for a rule (used by the simulator and tests). */
export function renderAddedLine(r: FwRule): string {
  return `ufw ${r.action} ${ufwSpec(r).join(' ')}${r.comment ? ` comment '${r.comment}'` : ''}`;
}

export function parseAddedLine(line: string): (RuleSpec & { comment: string }) | null {
  let s = line.trim();
  if (!s.startsWith('ufw ')) return null;
  s = s.slice(4);
  let comment = '';
  const cm = /\s+comment\s+'([^']*)'\s*$/.exec(s);
  if (cm) {
    comment = cm[1];
    s = s.slice(0, cm.index);
  }
  const t = s.split(/\s+/).filter(Boolean);
  const action = t.shift();
  if (!action || !['allow', 'deny', 'reject', 'limit'].includes(action)) return null;
  if (t[0] === 'in') t.shift();
  if (t.includes('out') || t.includes('on') || t.includes('app') || t.includes('route')) return null;
  const mk = (proto: string, port: string | null, source: string) => ({ action: action as FwRule['action'], proto: proto as FwRule['proto'], port, source, comment });
  const simple = /^(\d{1,5}(?::\d{1,5})?)(?:\/(tcp|udp))?$/.exec(t[0] ?? '');
  if (simple && t.length === 1) return mk(simple[2] ?? 'any', simple[1], 'any');
  if (t[0] === 'from') {
    const source = normalizeIpOrCidr(t[1] ?? '') ?? (t[1] === 'any' ? 'any' : null);
    if (!source) return null;
    let i = 2;
    if (t[i] === 'to') {
      if (t[i + 1] !== 'any' && t[i + 1] !== 'any/any') return null;
      i += 2;
    }
    let port: string | null = null;
    let proto = 'any';
    while (i < t.length) {
      if (t[i] === 'port') port = t[++i] ?? null;
      else if (t[i] === 'proto') proto = t[++i] ?? 'any';
      else return null;
      i++;
    }
    if (!['any', 'tcp', 'udp'].includes(proto)) return null;
    return mk(proto, port, source);
  }
  return null;
}

// ---------------------------------------------------------------- ufw status

export async function ufwInstalled(): Promise<boolean> {
  return sys.which('ufw');
}

function renderStatus(s: FirewallState): string {
  return s.enabled
    ? `Status: active\nLogging: ${s.logging === 'off' ? 'off' : `on (${s.logging})`}\nDefault: ${s.default_incoming} (incoming), ${s.default_outgoing} (outgoing), disabled (routed)\nNew profiles: skip\n`
    : 'Status: inactive\n';
}

export async function firewallStatus(): Promise<FirewallState & { installed: boolean }> {
  const stored = firewallState();
  if (!(await ufwInstalled())) return { ...stored, enabled: false, installed: false };
  const res = await sys.exec('ufw', ['status', 'verbose'], { allowFail: true, simulate: () => ({ stdout: renderStatus(stored) }) });
  const out = res.stdout;
  const enabled = /Status:\s+active/.test(out);
  const def = /Default:\s+(\w+)\s+\(incoming\),\s+(\w+)\s+\(outgoing\)/.exec(out);
  const log = /Logging:\s+(on|off)(?:\s+\((\w+)\))?/.exec(out);
  const status: FirewallState = {
    enabled,
    default_incoming: (def?.[1] as FirewallState['default_incoming']) ?? stored.default_incoming,
    default_outgoing: (def?.[2] as FirewallState['default_outgoing']) ?? stored.default_outgoing,
    logging: log ? (log[1] === 'off' ? 'off' : ((log[2] as FirewallState['logging']) ?? 'low')) : stored.logging,
  };
  if (!sys.isSim) patchSetting('security_firewall', status);
  return { ...status, installed: true };
}

/** linux: import rules that exist in UFW but not in the panel DB, forget rules removed outside the panel. */
export async function syncRules() {
  if (sys.isSim || !(await ufwInstalled())) return;
  const res = await sys.exec('ufw', ['show', 'added'], { allowFail: true });
  if (res.code !== 0) return;
  const seen = new Set<string>();
  for (const line of res.stdout.split('\n')) {
    const p = parseAddedLine(line);
    if (!p) continue;
    const key = `${p.action}|${p.proto}|${p.port ?? ''}|${p.source}`;
    seen.add(key);
    if (!get('SELECT 1 FROM sec_fw_rules WHERE action = ? AND proto = ? AND IFNULL(port, \'\') = ? AND source = ?', p.action, p.proto, p.port ?? '', p.source)) {
      insert('sec_fw_rules', { action: p.action, proto: p.proto, port: p.port, source: p.source, comment: oneLine(p.comment), origin: 'system' });
    }
  }
  for (const r of all<FwRule>('SELECT * FROM sec_fw_rules')) {
    if (!seen.has(`${r.action}|${r.proto}|${r.port ?? ''}|${r.source}`)) run('DELETE FROM sec_fw_rules WHERE id = ?', r.id);
  }
}

// ---------------------------------------------------------------- presets & protection

export function panelPort(): number {
  return config.publicPort;
}

export function presetCatalog() {
  const ssh = sshSettings().port;
  const ftp = getSetting<{ passive_min?: number; passive_max?: number }>('ftp', {});
  const passive = `${ftp.passive_min ?? 30000}:${ftp.passive_max ?? 30100}`;
  const t = (port: string | number) => ({ proto: 'tcp' as const, port: String(port) });
  return [
    { key: 'ssh', label: { id: 'SSH (login server)', en: 'SSH (server login)' }, rules: [t(ssh)] },
    { key: 'web', label: { id: 'Web (HTTP & HTTPS)', en: 'Web (HTTP & HTTPS)' }, rules: [t(80), t(443)] },
    { key: 'panel', label: { id: 'Panel Krevia', en: 'Krevia Panel' }, rules: [t(panelPort())] },
    { key: 'dns', label: { id: 'DNS (BIND)', en: 'DNS (BIND)' }, rules: [t(53), { proto: 'udp' as const, port: '53' }] },
    { key: 'mail', label: { id: 'Email (SMTP, IMAP, POP3)', en: 'Email (SMTP, IMAP, POP3)' }, rules: ['25', '465', '587', '143', '993', '110', '995', '4190'].map(t) },
    { key: 'ftp', label: { id: 'FTP (Pure-FTPd)', en: 'FTP (Pure-FTPd)' }, rules: [t(21), t(passive)] },
    { key: 'mysql', label: { id: 'MariaDB/MySQL jarak jauh', en: 'Remote MariaDB/MySQL' }, rules: [t(3306)] },
    { key: 'postgresql', label: { id: 'PostgreSQL jarak jauh', en: 'Remote PostgreSQL' }, rules: [t(5432)] },
  ];
}

function portCovers(port: string | null, target: number): boolean {
  if (!port) return true;
  const [a, b] = port.split(':').map(Number);
  return b === undefined ? a === target : target >= a && target <= b;
}

/** Rules that keep the admin connected (SSH + panel). */
function protectsAccess(r: Pick<FwRule, 'action' | 'proto' | 'port' | 'source'>): boolean {
  return r.action === 'allow' && r.source === 'any' && r.proto !== 'udp' && (portCovers(r.port, sshSettings().port) || portCovers(r.port, panelPort())) && r.port !== null;
}

function assertNotLockout(rule: FwRule, status: FirewallState) {
  if (!status.enabled || status.default_incoming === 'allow' || !protectsAccess(rule)) return;
  const others = all<FwRule>("SELECT * FROM sec_fw_rules WHERE id != ? AND action = 'allow' AND source = 'any'", rule.id);
  const covers = (target: number) => others.some((o) => o.proto !== 'udp' && o.port !== null && portCovers(o.port, target));
  const needSsh = portCovers(rule.port, sshSettings().port) && !covers(sshSettings().port);
  const needPanel = portCovers(rule.port, panelPort()) && !covers(panelPort());
  if (needSsh || needPanel) {
    throw httpError.conflict({
      id: `Aturan ini membuka akses ${needSsh ? `SSH (port ${sshSettings().port})` : ''}${needSsh && needPanel ? ' dan ' : ''}${needPanel ? `panel (port ${panelPort()})`: ''}. Menghapusnya akan memutus koneksi Anda ke server.`,
      en: `This rule keeps ${needSsh ? `SSH (port ${sshSettings().port})` : ''}${needSsh && needPanel ? ' and ' : ''}${needPanel ? `the panel (port ${panelPort()})` : ''} reachable. Removing it would lock you out of the server.`,
    });
  }
}

// ---------------------------------------------------------------- rule operations

export async function applyAdd(rule: Omit<FwRule, 'id' | 'created_at' | 'created_by' | 'origin'> & { created_by?: number | null; origin?: 'panel' | 'system' }): Promise<FwRule | null> {
  const dup = get<FwRule>("SELECT * FROM sec_fw_rules WHERE action = ? AND proto = ? AND IFNULL(port, '') = ? AND source = ?", rule.action, rule.proto, rule.port ?? '', rule.source);
  if (dup) return null;
  const id = insert('sec_fw_rules', { action: rule.action, proto: rule.proto, port: rule.port, source: rule.source, comment: rule.comment, preset: rule.preset, origin: rule.origin ?? 'panel', created_by: rule.created_by ?? null });
  try {
    await sys.exec('ufw', ufwAddArgs(rule), { allowFail: false });
  } catch (e) {
    run('DELETE FROM sec_fw_rules WHERE id = ?', id);
    throw httpError.server({ id: 'UFW menolak aturan ini. Periksa port/IP yang dimasukkan.', en: 'UFW rejected this rule. Check the port/IP you entered.' }, { output: String((e as Error).message).slice(0, 500) });
  }
  return get<FwRule>('SELECT * FROM sec_fw_rules WHERE id = ?', id)!;
}

async function applyDelete(rule: FwRule) {
  await sys.exec('ufw', ufwDeleteArgs(rule), { allowFail: true });
  run('DELETE FROM sec_fw_rules WHERE id = ?', rule.id);
}

const portSchema = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim().replace('-', ':'))
  .refine((v) => {
    const m = /^(\d{1,5})(?::(\d{1,5}))?$/.exec(v);
    if (!m) return false;
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    return a >= 1 && b <= 65535 && a <= b;
  }, 'Port tidak valid (1-65535, atau rentang 30000:30100). / Invalid port (1-65535 or a range like 30000:30100).');

const ruleSchema = z.object({
  action: z.enum(['allow', 'deny', 'reject', 'limit']),
  proto: z.enum(['any', 'tcp', 'udp']).default('any'),
  port: portSchema.optional(),
  source: z.string().trim().default('any'),
  comment: z.string().trim().max(100).default(''),
  force: z.boolean().default(false),
});

export function registerFirewallRoutes(app: FastifyInstance) {
  const F = '/admin/security/firewall';

  app.get(F, async (req) => {
    requireRole(req, 'super_admin');
    const status = await firewallStatus();
    return {
      ...status,
      rule_count: Number(get('SELECT COUNT(*) c FROM sec_fw_rules')?.c ?? 0),
      protected: { ssh_port: sshSettings().port, panel_port: panelPort() },
      presets: presetCatalog().map((p) => ({
        ...p,
        applied: p.rules.every((r) => !!get("SELECT 1 FROM sec_fw_rules WHERE action = 'allow' AND source = 'any' AND proto = ? AND port = ?", r.proto, r.port)),
      })),
      your_ip: req.ip,
    };
  });

  app.get(`${F}/rules`, async (req) => {
    requireRole(req, 'super_admin');
    await syncRules();
    const q = listQuery(req);
    const where = ['1=1'];
    const params: string[] = [];
    if (q.search) {
      where.push("(IFNULL(port, '') LIKE ? ESCAPE '\\' OR source LIKE ? ESCAPE '\\' OR comment LIKE ? ESCAPE '\\')");
      const t = `%${likeTerm(q.search)}%`;
      params.push(t, t, t);
    }
    if (q.status) {
      where.push('action = ?');
      params.push(q.status);
    }
    return paginate<FwRule>(`SELECT * FROM sec_fw_rules WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: 'id DESC' });
  });

  app.post(`${F}/rules`, async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    const body = parse(ruleSchema, req.body, req);
    const source = body.source === 'any' ? 'any' : normalizeIpOrCidr(body.source);
    if (!source) throw httpError.badRequest({ id: 'Sumber harus berupa "any", alamat IP, atau CIDR.', en: 'Source must be "any", an IP address or a CIDR.' });
    if (!body.port && source === 'any') throw httpError.badRequest({ id: 'Tentukan port atau alamat sumber agar aturan tidak berlaku untuk semua lalu lintas.', en: 'Provide a port or a source address so the rule does not apply to all traffic.' });
    if (body.port?.includes(':') && body.proto === 'any') throw httpError.badRequest({ id: 'Rentang port memerlukan protokol (tcp atau udp).', en: 'A port range requires a protocol (tcp or udp).' });
    if ((body.action === 'deny' || body.action === 'reject') && source !== 'any' && ipInCidr(req.ip, source) && (!body.port || protectsAccess({ action: 'allow', proto: body.proto, port: body.port ?? null, source: 'any' })) && !body.force) {
      throw httpError.conflict({ id: 'Aturan ini akan memblokir alamat IP Anda sendiri dan memutus koneksi ke server. Kirim ulang dengan force bila Anda yakin.', en: 'This rule would block your own IP address and cut your connection to the server. Resend with force if you are sure.' });
    }
    const rule = await applyAdd({ action: body.action, proto: body.proto, port: body.port ?? null, source, comment: oneLine(body.comment).replace(/'/g, ''), preset: null, created_by: user.id });
    if (!rule) throw httpError.conflict({ id: 'Aturan yang sama sudah ada.', en: 'The same rule already exists.' });
    audit(req, 'security.firewall.rule_add', { target: renderAddedLine(rule), details: { id: rule.id } });
    reply.code(201);
    return rule;
  });

  app.delete(`${F}/rules/:id`, async (req) => {
    requireRole(req, 'super_admin');
    const rule = get<FwRule>('SELECT * FROM sec_fw_rules WHERE id = ?', Number((req.params as any).id));
    if (!rule) throw httpError.notFound();
    assertNotLockout(rule, await firewallStatus());
    await applyDelete(rule);
    audit(req, 'security.firewall.rule_delete', { target: renderAddedLine(rule) });
    return { ok: true };
  });

  app.post(`${F}/enable`, async (req) => {
    const user = requireRole(req, 'super_admin');
    if (!(await ufwInstalled())) throw httpError.conflict({ id: 'UFW belum terpasang. Jalankan: apt install ufw', en: 'UFW is not installed. Run: apt install ufw' });
    await enableFirewallWithBaseline(user.id);
    audit(req, 'security.firewall.enable', { target: 'ufw' });
    return firewallStatus();
  });

  app.post(`${F}/disable`, async (req) => {
    requireRole(req, 'super_admin');
    parse(z.object({ confirm: z.literal(true, { error: 'Konfirmasi diperlukan. / Confirmation required.' }) }), req.body, req);
    await sys.exec('ufw', ['disable']);
    patchSetting('security_firewall', { enabled: false });
    audit(req, 'security.firewall.disable', { target: 'ufw' });
    return firewallStatus();
  });

  app.post(`${F}/reload`, async (req) => {
    requireRole(req, 'super_admin');
    await sys.exec('ufw', ['reload'], { allowFail: true });
    audit(req, 'security.firewall.reload', { target: 'ufw' });
    return { ok: true };
  });

  app.put(`${F}/defaults`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(z.object({ incoming: z.enum(['deny', 'allow', 'reject']).optional(), outgoing: z.enum(['deny', 'allow', 'reject']).optional() }), req.body, req);
    const state = firewallState();
    if (body.incoming && body.incoming !== 'allow' && state.enabled) {
      const open = (t: number) => !!all<FwRule>("SELECT * FROM sec_fw_rules WHERE action = 'allow' AND source = 'any' AND port IS NOT NULL").find((r) => r.proto !== 'udp' && portCovers(r.port, t));
      if (!open(sshSettings().port) || !open(panelPort())) {
        throw httpError.conflict({ id: 'Buka dulu port SSH dan port panel sebelum menolak lalu lintas masuk, agar Anda tidak terkunci.', en: 'Allow the SSH and panel ports first before denying incoming traffic, so you are not locked out.' });
      }
    }
    if (body.incoming) await sys.exec('ufw', ['default', body.incoming, 'incoming']);
    if (body.outgoing) await sys.exec('ufw', ['default', body.outgoing, 'outgoing']);
    patchSetting('security_firewall', { ...(body.incoming ? { default_incoming: body.incoming } : {}), ...(body.outgoing ? { default_outgoing: body.outgoing } : {}) });
    audit(req, 'security.firewall.defaults', { target: 'ufw', details: { ...body } });
    return firewallStatus();
  });

  app.put(`${F}/logging`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(z.object({ level: z.enum(['off', 'low', 'medium', 'high', 'full']) }), req.body, req);
    await sys.exec('ufw', ['logging', body.level]);
    patchSetting('security_firewall', { logging: body.level });
    audit(req, 'security.firewall.logging', { target: 'ufw', details: { level: body.level } });
    return firewallStatus();
  });

  app.post(`${F}/presets/:key`, async (req) => {
    const user = requireRole(req, 'super_admin');
    const preset = presetCatalog().find((p) => p.key === (req.params as any).key);
    if (!preset) throw httpError.notFound();
    const added: FwRule[] = [];
    for (const r of preset.rules) {
      const rule = await applyAdd({ action: 'allow', proto: r.proto, port: r.port, source: 'any', comment: `krevia:${preset.key}`, preset: preset.key, created_by: user.id });
      if (rule) added.push(rule);
    }
    audit(req, 'security.firewall.preset_apply', { target: preset.key, details: { added: added.length } });
    return { ok: true, added: added.length, rules: added };
  });

  app.delete(`${F}/presets/:key`, async (req) => {
    requireRole(req, 'super_admin');
    const preset = presetCatalog().find((p) => p.key === (req.params as any).key);
    if (!preset) throw httpError.notFound();
    const status = await firewallStatus();
    let removed = 0;
    for (const r of preset.rules) {
      const rule = get<FwRule>("SELECT * FROM sec_fw_rules WHERE action = 'allow' AND source = 'any' AND proto = ? AND port = ?", r.proto, r.port);
      if (!rule) continue;
      assertNotLockout(rule, status);
      await applyDelete(rule);
      removed++;
    }
    audit(req, 'security.firewall.preset_remove', { target: preset.key, details: { removed } });
    return { ok: true, removed };
  });
}

/** Used by the advisor "fix" action. */
export async function enableFirewallWithBaseline(userId: number | null) {
  for (const key of ['ssh', 'web', 'panel']) {
    const p = presetCatalog().find((x) => x.key === key)!;
    for (const r of p.rules) await applyAdd({ action: 'allow', proto: r.proto, port: r.port, source: 'any', comment: `krevia:${key}`, preset: key, created_by: userId });
  }
  const state = firewallState();
  await sys.exec('ufw', ['default', state.default_incoming, 'incoming']);
  await sys.exec('ufw', ['default', state.default_outgoing, 'outgoing']);
  await sys.exec('ufw', ['--force', 'enable']);
  patchSetting('security_firewall', { enabled: true });
}
