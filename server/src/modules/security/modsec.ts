/** ModSecurity (nginx connector + OWASP CRS): global config (admin) and events. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { requireRole } from '../../core/auth.ts';
import { all, get, insert } from '../../core/db.ts';
import { httpError, parse } from '../../core/http.ts';
import { patchSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { rebuildAccount } from '../../core/webserver.ts';
import { CRS_RULES_GLOB, CRS_SETUP_CONF, MODSEC_AUDIT_LOG, MODSEC_HTTP_CONF, MODSEC_MAIN_CONF, modsecSettings, type ModsecSettings } from './catalog.ts';

export const MODSEC_PACKAGES = ['libnginx-mod-http-modsecurity', 'modsecurity-crs'];

export async function modsecInstalled(): Promise<boolean> {
  if (sys.isSim) return true;
  const res = await sys.exec('dpkg-query', ['-W', '-f=${Status}', 'libnginx-mod-http-modsecurity'], { allowFail: true });
  return res.code === 0 && res.stdout.includes('install ok installed');
}

export function renderHttpConf(): string {
  return `# Dikelola oleh Krevia Panel (modul security). Aturan ModSecurity dimuat sekali untuk semua situs.
modsecurity_rules_file ${MODSEC_MAIN_CONF};
`;
}

export function renderMainConf(s: ModsecSettings): string {
  const lines = [
    '# Dikelola oleh Krevia Panel (modul security). Jangan diedit manual - perubahan akan ditimpa.',
    'Include /etc/modsecurity/modsecurity.conf',
    `SecRuleEngine ${s.mode}`,
    'SecAuditEngine RelevantOnly',
    'SecAuditLogType Serial',
    'SecAuditLogFormat JSON',
    'SecAuditLogParts ABFHZ',
    `SecAuditLog ${MODSEC_AUDIT_LOG}`,
    'SecRequestBodyLimit 13107200',
    'SecRequestBodyNoFilesLimit 131072',
  ];
  if (s.crs) {
    // OWASP CRS 3.3 (Ubuntu package modsecurity-crs): crs-setup.conf MUST be loaded before the rules (rule 901001 otherwise
    // denies every request). Its 900000/900110 SecActions ship commented out, so ours set paranoia + thresholds.
    lines.push(
      `Include ${CRS_SETUP_CONF}`,
      `SecAction "id:900000,phase:1,nolog,pass,t:none,setvar:tx.paranoia_level=${s.paranoia}"`,
      `SecAction "id:900110,phase:1,nolog,pass,t:none,setvar:tx.inbound_anomaly_score_threshold=${s.anomaly_threshold},setvar:tx.outbound_anomaly_score_threshold=${s.anomaly_threshold}"`,
      `Include ${CRS_RULES_GLOB}`,
    );
  }
  return lines.join('\n') + '\n';
}

/** Re-render the sites that use ModSecurity (after the global switch changed). */
async function rebuildModsecSites() {
  const ids = all<{ account_id: number }>('SELECT DISTINCT account_id FROM sec_domain_settings WHERE modsec_enabled = 1');
  for (const r of ids) await rebuildAccount(r.account_id);
}

export interface ModsecEvent {
  id: number | string;
  occurred_at: string;
  host: string;
  client_ip: string;
  uri: string;
  rule_id: number;
  message: string;
  severity: string;
  action: string;
  account_id?: number | null;
}

/** Recent blocked requests. sim: demo rows from the DB; linux: tail of the JSON audit log. */
export async function listModsecEvents(opts: { hosts?: string[]; accountId?: number; limit?: number }): Promise<ModsecEvent[]> {
  const limit = Math.min(opts.limit ?? 100, 500);
  if (sys.isSim) {
    const rows = opts.accountId
      ? all<ModsecEvent>('SELECT * FROM sec_modsec_events WHERE account_id = ? ORDER BY id DESC LIMIT ?', opts.accountId, limit)
      : all<ModsecEvent>('SELECT * FROM sec_modsec_events ORDER BY id DESC LIMIT ?', limit);
    return rows;
  }
  const res = await sys.exec('tail', ['-n', '3000', MODSEC_AUDIT_LOG], { allowFail: true, sensitive: true });
  if (res.code !== 0) return [];
  const hosts = opts.hosts ? new Set(opts.hosts.map((h) => h.toLowerCase())) : null;
  const out: ModsecEvent[] = [];
  const lines = res.stdout.split('\n');
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    const line = lines[i].trim();
    if (!line.startsWith('{')) continue;
    try {
      const t = JSON.parse(line).transaction;
      const host = String(t?.request?.headers?.Host ?? t?.request?.headers?.host ?? '').toLowerCase().replace(/:\d+$/, '');
      if (hosts && !hosts.has(host)) continue;
      const msg = (t.messages ?? [])[0] ?? {};
      out.push({
        id: `${t.unique_id ?? i}`,
        occurred_at: String(t.time_stamp ?? ''),
        host,
        client_ip: String(t.client_ip ?? ''),
        uri: String(t.request?.uri ?? '').slice(0, 300),
        rule_id: Number(msg.details?.ruleId ?? 0),
        message: String(msg.message ?? '').slice(0, 300),
        severity: String(msg.details?.severity ?? ''),
        action: Number(t.response?.http_code) === 403 ? 'blocked' : 'logged',
      });
    } catch {
      /* partial line */
    }
  }
  return out;
}

/** Demo rows for sim mode. */
export function seedModsecEvents(accountId: number, host: string, rand: () => number) {
  const rules: [number, string][] = [
    [942100, 'SQL Injection Attack Detected via libinjection'],
    [941100, 'XSS Attack Detected via libinjection'],
    [930120, 'OS File Access Attempt'],
    [920350, 'Host header is a numeric IP address'],
    [913100, 'Found User-Agent associated with security scanner'],
  ];
  const uris = ['/wp-login.php?log=admin%27%20OR%201=1', '/index.php?id=1%20UNION%20SELECT%201,2', '/?s=<script>alert(1)</script>', '/../../etc/passwd', '/xmlrpc.php'];
  const ips = ['45.155.205.12', '185.220.101.7', '103.28.12.45', '91.240.118.33', '194.26.135.99'];
  for (let i = 0; i < 8; i++) {
    const r = rules[Math.floor(rand() * rules.length)];
    insert('sec_modsec_events', {
      account_id: accountId, host, client_ip: ips[Math.floor(rand() * ips.length)], uri: uris[Math.floor(rand() * uris.length)],
      rule_id: r[0], message: r[1], severity: 'CRITICAL', action: 'blocked',
      occurred_at: new Date(Date.now() - Math.floor(rand() * 72 * 3600_000)).toISOString().slice(0, 19).replace('T', ' '),
    });
  }
}

export function registerModsecAdminRoutes(app: FastifyInstance) {
  app.get('/admin/security/modsecurity', async (req) => {
    requireRole(req, 'super_admin');
    return {
      settings: modsecSettings(),
      installed: await modsecInstalled(),
      packages: MODSEC_PACKAGES,
      domains_enabled: Number(get('SELECT COUNT(*) c FROM sec_domain_settings WHERE modsec_enabled = 1')?.c ?? 0),
      config_file: MODSEC_MAIN_CONF,
    };
  });

  app.put('/admin/security/modsecurity', async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(
      z.object({
        enabled: z.boolean().optional(),
        mode: z.enum(['On', 'DetectionOnly']).optional(),
        crs: z.boolean().optional(),
        paranoia: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
        anomaly_threshold: z.number().int().min(1).max(100).optional(),
      }),
      req.body,
      req,
    );
    const prev = modsecSettings();
    const next: ModsecSettings = { ...prev, ...body };
    if (next.enabled && !(await modsecInstalled())) {
      throw httpError.conflict({
        id: `ModSecurity belum terpasang di server. Jalankan: apt install ${MODSEC_PACKAGES.join(' ')}`,
        en: `ModSecurity is not installed on this server. Run: apt install ${MODSEC_PACKAGES.join(' ')}`,
      });
    }
    const oldConf = await sys.readFile(MODSEC_MAIN_CONF);
    const oldHttp = await sys.readFile(MODSEC_HTTP_CONF);
    const restore = async () => {
      for (const [file, content] of [[MODSEC_MAIN_CONF, oldConf], [MODSEC_HTTP_CONF, oldHttp]] as const) {
        if (content === null) await sys.remove(file).catch(() => undefined);
        else await sys.writeFile(file, content, { mode: 0o644, mkdir: true }).catch(() => undefined);
      }
    };
    const switched = prev.enabled !== next.enabled;
    try {
      await sys.writeFile(MODSEC_MAIN_CONF, renderMainConf(next), { mode: 0o644, mkdir: true });
      if (next.enabled) await sys.writeFile(MODSEC_HTTP_CONF, renderHttpConf(), { mode: 0o644, mkdir: true });
      const test = await sys.exec('nginx', ['-t'], { allowFail: true, simulate: () => ({ stderr: 'syntax is ok\ntest is successful' }) });
      if (test.code !== 0) {
        throw httpError.badRequest({ id: 'Konfigurasi ModSecurity ditolak nginx, perubahan dibatalkan.', en: 'nginx rejected the ModSecurity configuration; the change was rolled back.' }, { output: (test.stderr || test.stdout).slice(0, 1000) });
      }
      patchSetting('security_modsec', next);
      // enabling: rules are loaded (http level) before any site switches `modsecurity on`;
      // disabling: sites drop `modsecurity on` first, then the http include goes away.
      if (switched) await rebuildModsecSites();
      if (!next.enabled && oldHttp !== null) await sys.remove(MODSEC_HTTP_CONF);
      await sys.service('nginx', 'reload');
    } catch (e) {
      await restore();
      patchSetting('security_modsec', prev);
      if (switched) await rebuildModsecSites().catch(() => undefined);
      await sys.service('nginx', 'reload', { allowFail: true }).catch(() => undefined);
      throw e;
    }
    audit(req, 'security.modsec.update', { target: 'global', details: { ...body } });
    return { settings: next, installed: true };
  });

  app.get('/admin/security/modsecurity/events', async (req) => {
    requireRole(req, 'super_admin');
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).passthrough(), req.query ?? {}, req);
    return { items: await listModsecEvents({ limit: q.limit }) };
  });
}
