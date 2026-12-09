/**
 * security — IP blocker, SSH keys, AI-bot blocking, ModSecurity, firewall (UFW), Fail2ban, panel brute-force protection,
 * SSH server settings, malware scanner (ClamAV) and the security advisor. Reference: docs/api/security.md
 */
import { all, get, insert, run, scalar } from '../../core/db.ts';
import { registerUsageProvider } from '../../core/features.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { patchSetting } from '../../core/settings.ts';
import { allowCommands, sys } from '../../core/system.ts';
import type { DomainRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { dropAccountRows, dropDomainRows, registerAccountRoutes } from './account.ts';
import { registerAdvisorRoutes } from './advisor.ts';
import { AI_PRESETS } from './catalog.ts';
import { ensureJails, registerFail2banRoutes } from './fail2ban.ts';
import { registerFirewallRoutes } from './firewall.ts';
import { dropAccountMalware, EICAR, QUARANTINE_DIR, registerMalwareRoutes, SCAN_JOB, scanJob, scheduledScanTick } from './malware.ts';
import { registerModsecAdminRoutes, seedModsecEvents } from './modsec.ts';
import { pruneBlocks, registerPanelRoutes } from './panel.ts';
import { dropAccountSshFiles, purgeStalePrivateKeys, registerSshRoutes } from './ssh.ts';
import { authorizeKey, parsePublicKeyLine, publicLine } from './sshkeys.ts';
import { registerSshdRoutes } from './sshd.ts';

allowCommands(['sshd', 'ufw', 'fail2ban-client', 'clamscan', 'freshclam', 'ssh-keygen', 'dpkg-query', 'apt-get', 'find', 'systemctl', 'nginx', 'tail', 'sh']);

registerUsageProvider('ssh_keys', (a) => Number(scalar('SELECT COUNT(*) FROM sec_ssh_keys WHERE account_id = ?', a.id) ?? 0));

const ago = (hours: number) => sqlDate(new Date(Date.now() - hours * 3600_000));

function u32(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
/** A syntactically valid (random) ed25519 public key line for demo data. */
function demoKey(rand: () => number, comment: string): string {
  const type = Buffer.from('ssh-ed25519');
  const raw = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) raw[i] = Math.floor(rand() * 256);
  const blob = Buffer.concat([u32(type.length), type, u32(raw.length), raw]);
  return `ssh-ed25519 ${blob.toString('base64')} ${comment}`;
}

export default defineModule({
  name: 'security',
  order: 500,
  schema: readSchema(import.meta.url),
  features: [
    { key: 'security', group: 'security', label: { id: 'Keamanan (blokir IP, bot AI, ModSecurity, malware)', en: 'Security (IP blocker, AI bots, ModSecurity, malware)' } },
    { key: 'ssh', group: 'security', label: { id: 'Akses SSH & kunci SSH', en: 'SSH access & SSH keys' } },
  ],
  permissions: [{ key: 'security.malware', group: 'security', label: { id: 'Pindai malware akun pelanggan', en: 'Scan customer accounts for malware' }, default: true }],
  async init() {
    ensureJails();
    await purgeStalePrivateKeys().catch(() => undefined);
  },
  routes(app) {
    registerAccountRoutes(app);
    registerSshRoutes(app);
    registerMalwareRoutes(app);
    registerModsecAdminRoutes(app);
    registerFirewallRoutes(app);
    registerFail2banRoutes(app);
    registerPanelRoutes(app);
    registerSshdRoutes(app);
    registerAdvisorRoutes(app);
  },
  hooks: {
    'account.deleting': async ({ account }) => {
      await dropAccountSshFiles(account.id);
      await dropAccountMalware(account.id);
      dropAccountRows(account.id);
      run('DELETE FROM sec_ssh_keys WHERE account_id = ?', account.id);
    },
    'domain.deleting': async ({ domain }) => {
      dropDomainRows(domain.id);
    },
  },
  jobs: { [SCAN_JOB]: scanJob },
  timers: [
    { name: 'panel-prune', everyMs: 10 * 60_000, run: () => pruneBlocks() },
    { name: 'ssh-private-purge', everyMs: 60 * 60_000, run: async () => void (await purgeStalePrivateKeys()) },
    { name: 'malware-schedule', everyMs: 15 * 60_000, run: async () => void (await scheduledScanTick()) },
  ],

  async seed(ctx) {
    const demo = ctx.accounts[0];
    if (!demo) return;
    const rand = ctx.rand;

    // ---- hosting: IP blocker, SSH keys, AI bots, ModSecurity
    const ips: [string, string][] = [
      ['45.155.205.12', 'Scanner otomatis mencari wp-login'],
      ['185.220.101.0/24', 'Jaringan Tor exit node'],
      ['103.28.12.45', 'Spam komentar berulang'],
    ];
    for (const [ip, note] of ips) {
      if (!get('SELECT 1 FROM sec_blocked_ips WHERE account_id = ? AND ip = ?', demo.id, ip)) insert('sec_blocked_ips', { account_id: demo.id, ip, note, created_by: demo.owner_id });
    }
    for (const [name, comment] of [['laptop-andi', 'andi@laptop'], ['deploy-github', 'github-actions']] as const) {
      const parsed = parsePublicKeyLine(demoKey(rand, comment));
      if (!parsed || get('SELECT 1 FROM sec_ssh_keys WHERE account_id = ? AND name = ?', demo.id, name)) continue;
      insert('sec_ssh_keys', { account_id: demo.id, name, key_type: parsed.type, bits: parsed.bits, fingerprint: parsed.fingerprint, public_key: publicLine(parsed), origin: 'imported' });
      if (name === 'laptop-andi') await authorizeKey(demo, publicLine(parsed)).catch(() => undefined);
    }
    patchSetting('security_modsec', { enabled: true });
    const domains = all<DomainRow>('SELECT * FROM domains WHERE account_id = ? ORDER BY id', demo.id);
    for (const [i, d] of domains.entries()) {
      if (get('SELECT 1 FROM sec_domain_settings WHERE domain_id = ?', d.id)) continue;
      insert('sec_domain_settings', { domain_id: d.id, account_id: demo.id, ai_enabled: i === 0 ? 1 : 0, ai_bots: JSON.stringify(i === 0 ? AI_PRESETS.training : []), ai_robots_hint: 1, modsec_enabled: i === 0 ? 1 : 0, modsec_disabled_rules: '[]' });
    }
    if (domains[0]) seedModsecEvents(demo.id, domains[0].name, rand);
    for (const a of ctx.accounts.slice(1, 3)) {
      if (!get('SELECT 1 FROM sec_blocked_ips WHERE account_id = ?', a.id)) insert('sec_blocked_ips', { account_id: a.id, ip: '194.26.135.99', note: 'Brute-force XML-RPC', created_by: a.owner_id });
    }

    // ---- malware: scan history + two threats on the demo account (the open one is a real EICAR test file in the sandbox)
    if (!scalar('SELECT COUNT(*) FROM sec_scans')) {
      for (const [infected, hrs] of [[0, 24 * 6], [0, 24 * 3], [2, 6]] as const) {
        insert('sec_scans', { scope: 'all', trigger: 'schedule', status: 'done', accounts_scanned: ctx.accounts.length, files_scanned: 41000 + hrs * 5, infected, started_at: ago(hrs), finished_at: ago(hrs - 0.2), created_at: ago(hrs) });
      }
      const scanId = Number(scalar('SELECT MAX(id) FROM sec_scans'));
      const sample = `${demo.home_dir}/public_html/wp-content/uploads/2026/cache.php`;
      await sys.writeFile(sample, EICAR, { mode: 0o644, mkdir: true }).catch(() => undefined);
      insert('sec_threats', { scan_id: scanId, account_id: demo.id, path: sample, signature: 'Win.Test.EICAR_HDB-1', size: EICAR.length, found_at: ago(6) });
      const qpath = `${QUARANTINE_DIR}/${demo.id}/1-backup-old.php.quarantined`;
      await sys.writeFile(qpath, '/* contoh file karantina */', { mode: 0o600, mkdir: true }).catch(() => undefined);
      insert('sec_threats', { scan_id: scanId, account_id: demo.id, path: `${demo.home_dir}/public_html/old/backup-old.php`, signature: 'Php.Webshell.Generic', size: 27, status: 'quarantined', quarantine_path: qpath, found_at: ago(6), handled_at: ago(5) });
    }
    patchSetting('security_malware', { schedule: 'weekly' });

    // ---- admin: firewall, fail2ban, panel protection
    const rules: [string, string, string | null, string, string, string | null][] = [
      ['allow', 'tcp', '22', 'any', 'krevia:ssh', 'ssh'],
      ['allow', 'tcp', '80', 'any', 'krevia:web', 'web'],
      ['allow', 'tcp', '443', 'any', 'krevia:web', 'web'],
      ['allow', 'tcp', '2087', 'any', 'krevia:panel', 'panel'],
      ['allow', 'tcp', '25', 'any', 'krevia:mail', 'mail'],
      ['allow', 'tcp', '587', 'any', 'krevia:mail', 'mail'],
      ['allow', 'tcp', '993', 'any', 'krevia:mail', 'mail'],
      ['allow', 'tcp', '53', 'any', 'krevia:dns', 'dns'],
      ['allow', 'udp', '53', 'any', 'krevia:dns', 'dns'],
      ['deny', 'any', null, '45.155.205.0/24', 'Blok jaringan penyerang', null],
    ];
    for (const [action, proto, port, source, comment, preset] of rules) {
      if (!get("SELECT 1 FROM sec_fw_rules WHERE action = ? AND proto = ? AND IFNULL(port, '') = ? AND source = ?", action, proto, port ?? '', source)) {
        insert('sec_fw_rules', { action, proto, port, source, comment, preset });
      }
    }
    patchSetting('security_firewall', { enabled: true });

    ensureJails();
    for (const name of ['sshd', 'recidive', 'nginx-http-auth', 'nginx-botsearch', 'postfix', 'dovecot', 'pure-ftpd']) run('UPDATE sec_f2b_jails SET enabled = 1 WHERE name = ?', name);
    const bans: [string, string, string][] = [
      ['sshd', '218.92.0.31', 'Failed password for root'],
      ['sshd', '61.177.172.140', 'Failed password for invalid user admin'],
      ['sshd', '112.85.42.88', 'Failed password for root'],
      ['nginx-botsearch', '45.155.205.12', 'Pemindai wp-login.php'],
      ['postfix', '141.98.10.25', 'SASL LOGIN authentication failed'],
    ];
    for (const [jail, ip, reason] of bans) {
      if (!get('SELECT 1 FROM sec_f2b_bans WHERE jail = ? AND ip = ?', jail, ip)) insert('sec_f2b_bans', { jail, ip, bantime: 3600, reason, banned_at: ago(Math.floor(rand() * 5) + 0.3) });
    }
    if (!get("SELECT 1 FROM sec_f2b_whitelist WHERE ip = '103.150.10.0/28'")) insert('sec_f2b_whitelist', { ip: '103.150.10.0/28', note: 'Jaringan kantor PT Prasetio Kreasi Digital' });

    if (!get("SELECT 1 FROM sec_panel_ips WHERE ip = '103.150.10.0/28'")) insert('sec_panel_ips', { ip: '103.150.10.0/28', list: 'allow', note: 'Kantor (tidak pernah diblokir)' });
    if (!get("SELECT 1 FROM sec_panel_ips WHERE ip = '185.220.101.0/24'")) insert('sec_panel_ips', { ip: '185.220.101.0/24', list: 'deny', note: 'Tor exit node' });
    if (!scalar('SELECT COUNT(*) FROM sec_panel_blocks')) {
      insert('sec_panel_blocks', { ip: '91.240.118.33', failures: 10, usernames: JSON.stringify(['admin', 'root', 'administrator']), blocked_at: ago(26), expires_at: ago(25.5) });
      insert('sec_panel_blocks', { ip: '194.26.135.99', failures: 12, usernames: JSON.stringify(['admin', 'demo']), blocked_at: ago(0.1), expires_at: sqlDate(new Date(Date.now() + 25 * 60_000)) });
    }
    ctx.log('  security: demo data inserted');
  },
});
