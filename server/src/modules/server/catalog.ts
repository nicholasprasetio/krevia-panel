/** Static catalogues of the server module: managed services and viewable log files. */
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import { m } from './common.ts';

export interface ServiceDef {
  key: string;
  unit: string;
  label: { id: string; en: string };
  description: { id: string; en: string };
  group: 'web' | 'php' | 'database' | 'mail' | 'dns' | 'ftp' | 'security' | 'cache';
  /** stop/disable need `confirm: true` */
  critical: boolean;
  reloadable: boolean;
  /** validation run before reload/restart/start: [command, args] */
  check?: [string, string[]];
}

const BASE: ServiceDef[] = [
  { key: 'nginx', unit: 'nginx', label: m('Web server Nginx', 'Nginx web server'), description: m('Melayani semua situs web dan panel.', 'Serves every website and the panel.'), group: 'web', critical: true, reloadable: true, check: ['nginx', ['-t']] },
  { key: 'openlitespeed', unit: 'lshttpd', label: m('Web server OpenLiteSpeed', 'OpenLiteSpeed web server'), description: m('Web server open-source dengan LSCache dan HTTP/3 (QUIC).', 'Open-source web server with LSCache and HTTP/3 (QUIC).'), group: 'web', critical: false, reloadable: true, check: ['/usr/local/lsws/bin/openlitespeed', ['-t']] },
  { key: 'mariadb', unit: 'mariadb', label: m('Database MariaDB', 'MariaDB database'), description: m('Database MySQL/MariaDB pelanggan.', 'Customer MySQL/MariaDB databases.'), group: 'database', critical: true, reloadable: false },
  { key: 'postgresql', unit: 'postgresql', label: m('Database PostgreSQL', 'PostgreSQL database'), description: m('Database PostgreSQL pelanggan.', 'Customer PostgreSQL databases.'), group: 'database', critical: false, reloadable: true },
  { key: 'postfix', unit: 'postfix', label: m('Pengirim email Postfix', 'Postfix mail transfer'), description: m('Mengirim dan menerima email (SMTP).', 'Sends and receives email (SMTP).'), group: 'mail', critical: true, reloadable: true, check: ['postfix', ['check']] },
  { key: 'dovecot', unit: 'dovecot', label: m('Kotak surat Dovecot', 'Dovecot mailboxes'), description: m('Layanan IMAP/POP3 dan pengiriman lokal.', 'IMAP/POP3 and local delivery.'), group: 'mail', critical: true, reloadable: true, check: ['doveconf', ['-n']] },
  { key: 'named', unit: 'named', label: m('Server DNS BIND', 'BIND DNS server'), description: m('Melayani zona DNS domain pelanggan.', 'Serves customer DNS zones.'), group: 'dns', critical: true, reloadable: true, check: ['named-checkconf', []] },
  { key: 'pure-ftpd', unit: 'pure-ftpd', label: m('Server FTP Pure-FTPd', 'Pure-FTPd server'), description: m('Layanan FTP/FTPS untuk unggah berkas.', 'FTP/FTPS file transfer.'), group: 'ftp', critical: false, reloadable: false },
  { key: 'rspamd', unit: 'rspamd', label: m('Filter spam Rspamd', 'Rspamd spam filter'), description: m('Penyaring spam dan penandatangan DKIM.', 'Spam filtering and DKIM signing.'), group: 'mail', critical: false, reloadable: true },
  { key: 'redis-server', unit: 'redis-server', label: m('Cache Redis', 'Redis cache'), description: m('Penyimpanan cache untuk Rspamd dan aplikasi.', 'Cache store for Rspamd and applications.'), group: 'cache', critical: false, reloadable: false },
  { key: 'fail2ban', unit: 'fail2ban', label: m('Perlindungan Fail2ban', 'Fail2ban protection'), description: m('Memblokir IP yang berulang kali gagal login.', 'Bans IPs with repeated failed logins.'), group: 'security', critical: false, reloadable: true },
  { key: 'clamav-daemon', unit: 'clamav-daemon', label: m('Antivirus ClamAV', 'ClamAV antivirus'), description: m('Pemindai virus untuk berkas dan email.', 'Virus scanner for files and mail.'), group: 'security', critical: false, reloadable: true },
  { key: 'ufw', unit: 'ufw', label: m('Firewall UFW', 'UFW firewall'), description: m('Firewall server.', 'Server firewall.'), group: 'security', critical: true, reloadable: true },
];

export function phpVersions(): string[] {
  const list = getSetting<ServerSettings>('server').php_versions;
  return (Array.isArray(list) ? list : []).filter((v) => /^\d\.\d$/.test(v)).sort();
}

export function serviceCatalog(): ServiceDef[] {
  const php: ServiceDef[] = phpVersions().map((v) => ({
    key: `php${v}-fpm`,
    unit: `php${v}-fpm`,
    label: m(`PHP ${v} FPM`, `PHP ${v} FPM`),
    description: m(`Menjalankan situs berbasis PHP ${v}.`, `Runs PHP ${v} websites.`),
    group: 'php',
    critical: false,
    reloadable: true,
    check: [`php-fpm${v}`, ['-t']],
  }));
  return [BASE[0], ...php, ...BASE.slice(1)];
}

export function findService(key: string): ServiceDef | undefined {
  return serviceCatalog().find((s) => s.key === key);
}

// ------------------------------------------------------------------------------------------------
// Log files (allowlist — the API never accepts a path)
// ------------------------------------------------------------------------------------------------

export interface LogDef {
  key: string;
  path: string;
  label: { id: string; en: string };
  group: 'system' | 'web' | 'php' | 'mail' | 'database' | 'security' | 'panel';
}

export const PANEL_LOG = '/var/log/krevia/panel.log';

export function logCatalog(): LogDef[] {
  const logs: LogDef[] = [
    { key: 'syslog', path: '/var/log/syslog', label: m('Log sistem (syslog)', 'System log (syslog)'), group: 'system' },
    { key: 'auth', path: '/var/log/auth.log', label: m('Log login & SSH (auth)', 'Login & SSH log (auth)'), group: 'security' },
    { key: 'kern', path: '/var/log/kern.log', label: m('Log kernel', 'Kernel log'), group: 'system' },
    { key: 'nginx-access', path: '/var/log/nginx/access.log', label: m('Nginx - akses', 'Nginx - access'), group: 'web' },
    { key: 'nginx-error', path: '/var/log/nginx/error.log', label: m('Nginx - error', 'Nginx - error'), group: 'web' },
    ...phpVersions().map<LogDef>((v) => ({ key: `php${v}-fpm`, path: `/var/log/php${v}-fpm.log`, label: m(`PHP ${v} FPM`, `PHP ${v} FPM`), group: 'php' })),
    { key: 'mail', path: '/var/log/mail.log', label: m('Email (Postfix & Dovecot)', 'Mail (Postfix & Dovecot)'), group: 'mail' },
    { key: 'mail-error', path: '/var/log/mail.err', label: m('Email - error', 'Mail - errors'), group: 'mail' },
    { key: 'rspamd', path: '/var/log/rspamd/rspamd.log', label: m('Rspamd', 'Rspamd'), group: 'mail' },
    { key: 'mariadb', path: '/var/log/mysql/error.log', label: m('MariaDB - error', 'MariaDB - error'), group: 'database' },
    { key: 'postgresql', path: '/var/log/postgresql/postgresql-18-main.log', label: m('PostgreSQL', 'PostgreSQL'), group: 'database' },
    { key: 'fail2ban', path: '/var/log/fail2ban.log', label: m('Fail2ban', 'Fail2ban'), group: 'security' },
    { key: 'ufw', path: '/var/log/ufw.log', label: m('Firewall UFW', 'UFW firewall'), group: 'security' },
    { key: 'clamav', path: '/var/log/clamav/clamav.log', label: m('ClamAV', 'ClamAV'), group: 'security' },
    { key: 'freshclam', path: '/var/log/clamav/freshclam.log', label: m('ClamAV - pembaruan virus', 'ClamAV - signature updates'), group: 'security' },
    { key: 'apt', path: '/var/log/apt/history.log', label: m('Riwayat apt', 'apt history'), group: 'system' },
    { key: 'dpkg', path: '/var/log/dpkg.log', label: m('Riwayat dpkg', 'dpkg history'), group: 'system' },
    { key: 'panel', path: PANEL_LOG, label: m('Krevia Panel', 'Krevia Panel'), group: 'panel' },
  ];
  return logs;
}

export function findLog(key: string): LogDef | undefined {
  return logCatalog().find((l) => l.key === key);
}
