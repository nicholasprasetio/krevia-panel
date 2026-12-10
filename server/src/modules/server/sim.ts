/** Realistic simulated data used in sim mode (no Linux host behind the panel). */
import { sqlDate, seededRandom } from '../../core/util.ts';
import { getSetting, registerSettingDefaults, setSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { hash } from './common.ts';
import { logCatalog } from './catalog.ts';

export interface SimState {
  boot_at: string | null;
  reboot_required: boolean;
  reboot_pkgs: string[];
  /** package -> version installed by a simulated upgrade */
  upgraded: Record<string, string>;
  /** packages installed through the panel (sim) */
  extra: string[];
  /** packages removed through the panel (sim) */
  removed: string[];
  /** a full upgrade (dist-upgrade) was run: the kept-back packages are installed */
  full_upgraded: boolean;
}

registerSettingDefaults<SimState>('server_sim', { boot_at: null, reboot_required: false, reboot_pkgs: [], upgraded: {}, extra: [], removed: [], full_upgraded: false });

export function simState(): SimState {
  const s = getSetting<SimState>('server_sim');
  if (!s.boot_at) {
    s.boot_at = new Date(Date.now() - (17 * 24 + 6) * 3600_000).toISOString();
    setSetting('server_sim', s);
  }
  return s;
}

export function simPatch(patch: Partial<SimState>): SimState {
  const next = { ...simState(), ...patch };
  setSetting('server_sim', next);
  return next;
}

export const SIM_OS = { name: 'Ubuntu', version: '26.04 LTS', codename: 'resolute', pretty: 'Ubuntu 26.04 LTS', kernel: '7.0.0-14-generic', arch: 'x86_64' };

export function simLoad(): [number, number, number] {
  const r = seededRandom(Math.floor(Date.now() / 60_000));
  const base = 0.4 + r() * 0.9;
  return [Number(base.toFixed(2)), Number((base * 0.9).toFixed(2)), Number((base * 0.8).toFixed(2))];
}

export function simMemory() {
  const r = seededRandom(Math.floor(Date.now() / 120_000) + 7);
  const total = 8192;
  const used = Math.round(3100 + r() * 500);
  return { total_mb: total, used_mb: used, free_mb: total - used, swap_total_mb: 2048, swap_used_mb: Math.round(r() * 60) };
}

export function simDfOutput(): string {
  return [
    'Filesystem     Type 1048576-blocks   Used Available Capacity Mounted on',
    '/dev/vda2      ext4        102400M 41312M    56800M      43% /',
    '/dev/vda1      vfat           512M     7M      505M       2% /boot/efi',
    '/dev/vdb1      xfs         204800M 88410M   116390M      44% /home',
    '/dev/vdc1      ext4        102400M 23155M    74000M      24% /var/backups',
  ].join('\n');
}

// ------------------------------------------------------------------------------------------------
// Packages
// ------------------------------------------------------------------------------------------------

/** name, version, summary */
export const SIM_PACKAGES: [string, string, string][] = [
  ['nginx', '1.28.3-1ubuntu1', 'small, powerful, scalable web/proxy server'],
  ['nginx-common', '1.28.3-1ubuntu1', 'small, powerful, scalable web/proxy server - common files'],
  ['php8.5-fpm', '8.5.4-1ubuntu1', 'server-side, HTML-embedded scripting language (FPM-CGI binary)'],
  ['php8.5-cli', '8.5.4-1ubuntu1', 'command-line interpreter for the PHP scripting language'],
  ['php8.4-fpm', '8.4.15-1+ubuntu26.04.1+deb.sury.org+1', 'server-side, HTML-embedded scripting language (FPM-CGI binary)'],
  ['php8.3-fpm', '8.3.28-1+ubuntu26.04.1+deb.sury.org+1', 'server-side, HTML-embedded scripting language (FPM-CGI binary)'],
  ['mariadb-server', '1:11.8.6-1', 'MariaDB database server binaries'],
  ['mariadb-client', '1:11.8.6-1', 'MariaDB database client binaries'],
  ['postgresql-18', '18.1-1ubuntu1', 'The World\'s Most Advanced Open Source Relational Database'],
  ['postfix', '3.10.6-1', 'High-performance mail transport agent'],
  ['dovecot-core', '2:2.4.2-1', 'secure POP3/IMAP mail server - core files'],
  ['dovecot-imapd', '2:2.4.2-1', 'secure POP3/IMAP mail server - IMAP daemon'],
  ['dovecot-lmtpd', '2:2.4.2-1', 'secure POP3/IMAP mail server - LMTP daemon'],
  ['bind9', '1:9.20.24-1ubuntu1', 'Internet Domain Name Server'],
  ['pure-ftpd', '1.0.50-1', 'Secure and efficient FTP server'],
  ['rspamd', '3.8.1-1', 'Fast, free and open-source spam filtering system'],
  ['redis-server', '5:8.0.5-1', 'Persistent key-value database with network interface'],
  ['fail2ban', '1.1.0-8', 'ban hosts that cause multiple authentication errors'],
  ['clamav-daemon', '1.5.4+dfsg-1', 'anti-virus utility for Unix - scanner daemon'],
  ['clamav-freshclam', '1.5.4+dfsg-1', 'anti-virus utility for Unix - virus database update utility'],
  ['ufw', '0.36.2-9', 'program for managing a Netfilter firewall'],
  ['openssh-server', '1:10.2p1-2ubuntu1', 'secure shell (SSH) server, for secure access from remote machines'],
  ['openssl', '3.5.4-1ubuntu1', 'Secure Sockets Layer toolkit - cryptographic utility'],
  ['libssl3t64', '3.5.4-1ubuntu1', 'Secure Sockets Layer toolkit - shared libraries'],
  ['libc6', '2.42-0ubuntu3', 'GNU C Library: Shared libraries'],
  ['systemd', '259.1-1ubuntu2', 'system and service manager'],
  ['linux-image-generic', '7.0.0.14.15', 'Generic Linux kernel image'],
  ['linux-image-7.0.0-14-generic', '7.0.0-14.14', 'Signed kernel image generic'],
  ['curl', '8.17.0-1ubuntu1', 'command line tool for transferring data with URL syntax'],
  ['git', '1:2.51.0-1ubuntu1', 'fast, scalable, distributed revision control system'],
  ['unattended-upgrades', '2.12ubuntu7', 'automatic installation of security upgrades'],
  ['rsyslog', '8.2512.0-1ubuntu1', 'reliable system and kernel logging daemon'],
  ['logrotate', '3.22.0-1ubuntu1', 'Log rotation utility'],
  ['quota', '4.09-1', 'disk quota management tools'],
  ['apache2-utils', '2.4.66-1ubuntu1', 'Apache HTTP Server (utility programs for web servers)'],
  ['acme.sh', '3.1.2-1', 'ACME protocol client written purely in Shell'],
  ['certbot', '4.0.0-2', 'automatically configure HTTPS using Let\'s Encrypt'],
  ['goaccess', '1:1.9.4-1', 'real-time web log analyzer and interactive viewer'],
  ['nodejs', '22.22.1+dfsg-1', 'evented I/O for V8 javascript - runtime executable'],
  ['python3', '3.14.3-0ubuntu1', 'interactive high-level object-oriented language'],
  ['composer', '2.9.5-1', 'dependency manager for PHP'],
  ['rsync', '3.5.2-1', 'fast, versatile, remote (and local) file-copying tool'],
  ['sudo', '1.9.17p2-1ubuntu1', 'Provide limited super user privileges to specific users'],
  ['tzdata', '2026a-1ubuntu1', 'time zone and daylight-saving time data'],
  ['ca-certificates', '20250619ubuntu1', 'Common CA certificates'],
  ['netplan.io', '1.2-1ubuntu1', 'YAML network configuration abstraction for various backends'],
  ['bash', '5.3-2ubuntu1', 'GNU Bourne Again SHell'],
  ['coreutils', '9.7-3ubuntu1', 'GNU core utilities'],
];

/** name, new version, security? */
export const SIM_UPGRADES: [string, string, boolean][] = [
  ['openssl', '3.5.4-1ubuntu1.1', true],
  ['libssl3t64', '3.5.4-1ubuntu1.1', true],
  ['libc6', '2.42-0ubuntu3.1', true],
  ['linux-image-generic', '7.0.0.15.16', true],
  ['curl', '8.17.0-1ubuntu1.1', true],
  ['nginx', '1.28.3-1ubuntu1.1', false],
  ['nginx-common', '1.28.3-1ubuntu1.1', false],
  ['postfix', '3.10.6-1ubuntu0.1', false],
  ['tzdata', '2026b-0ubuntu1', false],
  ['git', '1:2.51.0-1ubuntu1.1', false],
];

export function simInstalledPackages(): { name: string; version: string; arch: string; summary: string }[] {
  const st = simState();
  const up = st.upgraded;
  const removed = new Set(st.removed ?? []);
  const base = SIM_PACKAGES.filter((p) => !removed.has(p[0])).map(([name, version, summary]) => ({
    name,
    version: up[name] ?? version,
    arch: name === 'tzdata' || name === 'ca-certificates' || name === 'composer' ? 'all' : 'amd64',
    summary,
  }));
  const known = new Set(base.map((p) => p.name));
  for (const name of st.extra ?? []) if (!known.has(name)) base.push({ name, version: '1.0-1ubuntu1', arch: 'amd64', summary: 'Paket tambahan (simulasi) / extra package (simulated)' });
  return base.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Simulated packages that stay kept back until a full upgrade, and one phased (gradual rollout) update. */
export const SIM_KEPT_BACK = ['libgbm1', 'mesa-vulkan-drivers'];
export const SIM_PHASED = ['tmux'];

export function simFullRemovals(): string[] {
  return simState().full_upgraded ? [] : ['libgbm-legacy'];
}

function simPlanNotes(): string[] {
  const out = ['The following upgrades have been deferred due to phasing:', `  ${SIM_PHASED.join(' ')}`];
  if (!simState().full_upgraded) out.push('The following packages have been kept back:', `  ${SIM_KEPT_BACK.join(' ')}`);
  return out;
}

/** `apt-get -s upgrade` output for the pending simulated upgrades. */
export function simAptSimulate(): string {
  const up = simState().upgraded;
  const lines = ['Reading package lists...', 'Building dependency tree...', 'Reading state information...', 'Calculating upgrade...'];
  lines.push(...simPlanNotes());
  const current = new Map(SIM_PACKAGES.map((p) => [p[0], p[1]]));
  for (const [name, cand, security] of SIM_UPGRADES) {
    if (up[name] === cand) continue;
    const cur = up[name] ?? current.get(name) ?? '0';
    lines.push(`Inst ${name} [${cur}] (${cand} Ubuntu:26.04/resolute-${security ? 'security' : 'updates'}${security ? ', Ubuntu:26.04/resolute-updates' : ''} [amd64])`);
  }
  lines.push('Conf nginx (simulated)');
  return lines.join('\n');
}

// ------------------------------------------------------------------------------------------------
// Network / cron / logs
// ------------------------------------------------------------------------------------------------

export function simInterfacesJson(mainIp: string): string {
  return JSON.stringify([
    { ifname: 'lo', operstate: 'UNKNOWN', address: '00:00:00:00:00:00', addr_info: [{ family: 'inet', local: '127.0.0.1', prefixlen: 8 }, { family: 'inet6', local: '::1', prefixlen: 128 }] },
    { ifname: 'eth0', operstate: 'UP', address: '52:54:00:4b:1c:9e', addr_info: [{ family: 'inet', local: mainIp, prefixlen: 24 }, { family: 'inet6', local: '2001:db8:150:10::20', prefixlen: 64 }] },
  ]);
}

export const SIM_CRONTAB = `# /etc/crontab: system-wide crontab
SHELL=/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin

# m h dom mon dow user  command
17 *    * * *   root    cd / && run-parts --report /etc/cron.hourly
25 6    * * *   root    test -x /usr/sbin/anacron || { cd / && run-parts --report /etc/cron.daily; }
47 6    * * 7   root    test -x /usr/sbin/anacron || { cd / && run-parts --report /etc/cron.weekly; }
52 6    1 * *   root    test -x /usr/sbin/anacron || { cd / && run-parts --report /etc/cron.monthly; }
`;

export const SIM_CRON_D: Record<string, string> = {
  'krevia-panel': `# Managed by Krevia Panel
SHELL=/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
*/5 * * * * root /usr/bin/node /opt/krevia-panel/server/src/main.ts --tick >/dev/null 2>&1
`,
  certbot: `0 */12 * * * root test -x /usr/bin/certbot -a \\! -d /run/systemd/system && perl -e 'sleep int(rand(43200))' && certbot -q renew
`,
  mdadm: `57 0 * * 0 root if [ -x /usr/share/mdadm/checkarray ] && [ $(date +\\%d) -le 7 ]; then /usr/share/mdadm/checkarray --cron --all --idle --quiet; fi
`,
};

export const SIM_ROOT_CRONTAB = `# m h dom mon dow command
30 3 * * * /usr/local/bin/krevia-backup --daily >/var/log/krevia/backup.log 2>&1
0 4 * * 0 /usr/bin/freshclam --quiet
`;

export const SIM_CRON_DIRS: Record<string, string[]> = {
  'cron.hourly': [],
  'cron.daily': ['apt-compat', 'dpkg', 'logrotate', 'man-db', 'sysstat'],
  'cron.weekly': ['man-db'],
  'cron.monthly': [],
};

export const SIM_TIMERS = [
  { unit: 'apt-daily.timer', next: 'in 5 h', last: '19 h ago', activates: 'apt-daily.service' },
  { unit: 'logrotate.timer', next: 'in 8 h', last: '16 h ago', activates: 'logrotate.service' },
  { unit: 'fstrim.timer', next: 'in 3 days', last: '4 days ago', activates: 'fstrim.service' },
  { unit: 'certbot.timer', next: 'in 6 h', last: '6 h ago', activates: 'certbot.service' },
];

// documentation addresses (RFC 5737) and the seeded demo domains: no real host or business appears in the sample logs
const IPS = ['198.51.100.8', '198.51.100.200', '198.51.100.127', '198.51.100.14', '198.51.100.105', '198.51.100.33', '198.51.100.65', '198.51.100.112'];
const DOMAINS = ['krevia-demo.id', 'tokoandi.id', 'batikpesona.example', 'sdharapanbangsa.example'];

/** Generate a plausible log file body for a log key. Deterministic per key; timestamps end at "now". */
export function simLogContent(key: string, lines = 320): string {
  const r = seededRandom(hash(key) || 1);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const out: string[] = [];
  const end = Date.now();
  const step = Math.max(20_000, Math.floor((6 * 3600_000) / lines));
  const host = 'server1';
  for (let i = 0; i < lines; i++) {
    const t = new Date(end - (lines - i) * step);
    const iso = t.toISOString();
    const syslogTs = `${t.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${String(t.getUTCDate()).padStart(2, ' ')} ${iso.slice(11, 19)}`;
    const ip = pick(IPS);
    const dom = pick(DOMAINS);
    switch (key) {
      case 'nginx-access':
        out.push(`${ip} - - [${t.getUTCDate()}/${t.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })}/${t.getUTCFullYear()}:${iso.slice(11, 19)} +0000] "${pick(['GET', 'GET', 'GET', 'POST'])} ${pick(['/', '/wp-login.php', '/api/v1/items', '/assets/app.css', '/produk/kopi-gayo', '/xmlrpc.php'])} HTTP/2.0" ${pick([200, 200, 200, 301, 304, 404, 500])} ${Math.floor(r() * 90000)} "-" "Mozilla/5.0 (Linux; Android 14) Chrome/124.0"`);
        break;
      case 'nginx-error':
        out.push(`${iso.slice(0, 10).replace(/-/g, '/')} ${iso.slice(11, 19)} [${pick(['warn', 'error', 'notice'])}] 1234#1234: *${Math.floor(r() * 99999)} ${pick(['open() "/home/kreviademo/public_html/favicon.ico" failed (2: No such file or directory)', 'upstream timed out (110: Connection timed out) while reading response header from upstream', 'client intended to send too large body: 52428800 bytes'])}, client: ${ip}, server: ${dom}`);
        break;
      case 'auth':
        out.push(pick([
          `${syslogTs} ${host} sshd[${1000 + Math.floor(r() * 8000)}]: Failed password for invalid user admin from ${ip} port ${20000 + Math.floor(r() * 40000)} ssh2`,
          `${syslogTs} ${host} sshd[${1000 + Math.floor(r() * 8000)}]: Accepted publickey for root from ${ip} port ${20000 + Math.floor(r() * 40000)} ssh2: ED25519 SHA256:abc123`,
          `${syslogTs} ${host} sudo: pam_unix(sudo:session): session opened for user root(uid=0) by deploy(uid=1000)`,
          `${syslogTs} ${host} sshd[${1000 + Math.floor(r() * 8000)}]: Connection closed by authenticating user root ${ip} port ${20000 + Math.floor(r() * 40000)} [preauth]`,
        ]));
        break;
      case 'mail':
      case 'mail-error':
        out.push(pick([
          `${iso} ${host} postfix/smtpd[${2000 + Math.floor(r() * 5000)}]: connect from unknown[${ip}]`,
          `${iso} ${host} postfix/smtp[${2000 + Math.floor(r() * 5000)}]: A1B2C3D4E5: to=<budi@${dom}>, relay=mx1.surel-gratis.example[198.51.100.61]:25, delay=1.4, status=sent (250 2.0.0 OK)`,
          `${iso} ${host} dovecot: imap-login: Login: user=<info@${dom}>, method=PLAIN, rip=${ip}, lip=203.0.113.20, TLS`,
          `${iso} ${host} postfix/smtpd[${2000 + Math.floor(r() * 5000)}]: NOQUEUE: reject: RCPT from unknown[${ip}]: 554 5.7.1 Relay access denied`,
        ]));
        break;
      case 'fail2ban':
        out.push(`${iso.slice(0, 10)} ${iso.slice(11, 19)},${String(Math.floor(r() * 999)).padStart(3, '0')} fail2ban.actions [812]: NOTICE  [${pick(['sshd', 'postfix', 'nginx-botsearch'])}] ${pick(['Ban', 'Found', 'Unban'])} ${ip}`);
        break;
      case 'panel':
        out.push(`${iso} ${pick(['INFO', 'INFO', 'INFO', 'WARN'])} ${pick(['login ok user=superadmin', 'job server.apt-check done', 'nginx reload ok', 'backup daily finished', 'ssl renew check'])}`);
        break;
      case 'apt':
        out.push(i % 5 === 0 ? `Start-Date: ${iso.slice(0, 10)}  ${iso.slice(11, 19)}` : `Upgrade: ${pick(['openssl:amd64 (3.5.3, 3.5.4)', 'curl:amd64 (8.16.0, 8.17.0)', 'tzdata:amd64 (2025c, 2026a)'])}`);
        break;
      default:
        out.push(`${syslogTs} ${host} ${pick(['systemd[1]: Started Daily apt download activities.', 'CRON[1234]: (root) CMD (cd / && run-parts --report /etc/cron.hourly)', 'systemd[1]: logrotate.service: Deactivated successfully.', 'kernel: [UFW BLOCK] IN=eth0 OUT= SRC=' + ip + ' DST=203.0.113.20 PROTO=TCP DPT=23', 'systemd-resolved[612]: Using degraded feature set UDP instead of UDP+EDNS0 for DNS server 1.1.1.1.'])}`);
    }
  }
  return out.join('\n') + '\n';
}

/** Create the simulated file when it does not exist yet (sim only). */
export async function ensureSimLog(key: string, serverPath: string): Promise<void> {
  if (!sys.isSim) return;
  if (await sys.exists(serverPath)) return;
  await sys.writeFile(serverPath, simLogContent(key), { mkdir: true, mode: 0o640 });
}

export async function ensureAllSimLogs(): Promise<void> {
  if (!sys.isSim) return;
  for (const l of logCatalog()) await ensureSimLog(l.key, l.path);
}

export const simNow = () => sqlDate();
