import type { Msg } from '@/lib/i18n';
import { getLocale, t } from '@/lib/i18n';

export const ADMIN = '/api/admin/server';

export interface ServerInfo {
  hostname: string;
  ip_address: string;
  os: { name: string; version: string; codename: string; pretty: string; kernel: string; arch: string };
  cpu: { model: string; cores: number; load: { '1m': number; '5m': number; '15m': number } };
  memory: { total_mb: number; used_mb: number; free_mb: number; swap_total_mb: number; swap_used_mb: number };
  disks: { mount: string; device: string; fs: string; size_mb: number; used_mb: number; free_mb: number; percent: number }[];
  uptime_seconds: number;
  boot_at: string;
  time: string;
  timezone: string;
  panel: { version: string; mode: string; node: string; demo: boolean };
  reboot_required: boolean;
  reboot_packages: string[];
  reboot_scheduled_at: string | null;
}

export interface Service {
  key: string;
  unit: string;
  label: Msg;
  description: Msg;
  group: string;
  critical: boolean;
  can_reload: boolean;
  installed: boolean;
  state: string;
  sub_state: string;
  active: boolean;
  enabled: boolean;
  pid: number | null;
  memory_mb: number | null;
  since: string | null;
}

export interface ServicesResponse {
  items: Service[];
  summary: { total: number; running: number; stopped: number; failed: number; not_installed: number };
  php_versions: string[];
}

export interface IpRow {
  id: number;
  address: string;
  version: 4 | 6;
  is_shared: boolean;
  is_main: boolean;
  account_id: number | null;
  account: { id: number; username: string; primary_domain: string } | null;
  accounts_using: number;
  note: string | null;
  interface: string | null;
  prefix: number | null;
  bound: boolean;
  present: boolean;
  created_at: string;
}

export interface UpgradablePackage {
  name: string;
  current: string;
  candidate: string;
  security: boolean;
  new: boolean;
}

export interface AptJobRef {
  id: number;
  type: string;
  status: string;
}

export interface UpdatesResponse {
  checked_at: string | null;
  upgradable: UpgradablePackage[];
  counts: { total: number; security: number; upgrades: number; new_deps: number; kept_back: number; phased: number };
  /** packages apt keeps back (need removals or conflict), not installed by "Install all" */
  kept_back: string[];
  /** Ubuntu phased updates: skipped by apt until the gradual rollout reaches this server */
  phased: string[];
  /** what a full upgrade (dist-upgrade) adds; null when nothing is kept back */
  full_upgrade: { installs: number; removes: string[] } | null;
  reboot_required: boolean;
  reboot_packages: string[];
  auto_security_updates: boolean;
  busy_job: AptJobRef | null;
  last_check_job: AptJobRef | null;
}

export interface AptHistoryItem {
  id: number;
  type: string;
  title: string | null;
  status: string;
  progress: number;
  message: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface PackageRow {
  name: string;
  version: string;
  arch: string;
  summary: string;
  upgradable: string | null;
  protected: boolean;
}

export interface JobResponse {
  job: { id: number };
  will_install?: string[];
  will_remove?: string[];
}

export const SERVICE_GROUPS: Record<string, Msg> = {
  web: { id: 'Web', en: 'Web' },
  php: { id: 'PHP', en: 'PHP' },
  database: { id: 'Database', en: 'Database' },
  mail: { id: 'Email', en: 'Email' },
  dns: { id: 'DNS', en: 'DNS' },
  ftp: { id: 'FTP', en: 'FTP' },
  security: { id: 'Keamanan', en: 'Security' },
  cache: { id: 'Cache', en: 'Cache' },
};

/** Plain-language consequence of stopping a service (shown in the confirm dialog). */
export function stopConsequence(key: string): string {
  if (key === 'nginx') return t('Semua website dan panel ini tidak bisa dibuka sampai layanan dijalankan lagi.', 'All websites and this panel become unreachable until the service is started again.');
  if (key === 'mariadb' || key === 'postgresql') return t('Website yang memakai database ini akan error sampai layanan dijalankan lagi.', 'Websites that use this database will fail until the service is started again.');
  if (key === 'postfix') return t('Email tidak bisa dikirim atau diterima sampai layanan dijalankan lagi.', 'Mail cannot be sent or received until the service is started again.');
  if (key === 'dovecot') return t('Pengguna tidak bisa membuka kotak surat (IMAP/POP3/webmail) sampai layanan dijalankan lagi.', 'Users cannot open their mailboxes (IMAP/POP3/webmail) until the service is started again.');
  if (key === 'named') return t('Nama domain yang dilayani server ini tidak bisa diterjemahkan ke alamat IP sampai layanan dijalankan lagi.', 'Domains served by this server stop resolving until the service is started again.');
  if (key === 'ufw') return t('Firewall mati dan server terbuka untuk semua koneksi.', 'The firewall turns off and the server is open to every connection.');
  return t('Fitur yang bergantung pada layanan ini berhenti sampai layanan dijalankan lagi.', 'Features that depend on this service stop until it is started again.');
}

/**
 * Apt job titles and progress messages are stored by the API as Indonesian strings (core jobs have no
 * bilingual title). Translate the known ones for English; unknown text is returned unchanged.
 */
const APT_EN: [RegExp, string][] = [
  [/^Periksa pembaruan sistem$/, 'Check for system updates'],
  [/^Pasang pembaruan keamanan$/, 'Install security updates'],
  [/^Pasang pembaruan terpilih$/, 'Install selected updates'],
  [/^Pasang semua pembaruan sistem$/, 'Install all system updates'],
  [/^Pasang paket: (.*)$/, 'Install packages: $1'],
  [/^Hapus paket: (.*)$/, 'Remove packages: $1'],
  [/^Pembaruan sistem selesai \((\d+) paket\)$/, 'System update finished ($1 packages)'],
  [/^Memasang paket…$/, 'Installing packages…'],
  [/^Menghapus paket…$/, 'Removing packages…'],
  [/^Memeriksa apakah server perlu dimulai ulang…$/, 'Checking whether the server needs a restart…'],
  [/^Memeriksa paket yang bisa diperbarui…$/, 'Checking which packages can be updated…'],
  [/^Memperbarui daftar paket…$/, 'Updating the package lists…'],
  [/^Menyiapkan daftar pembaruan…$/, 'Preparing the update list…'],
  [/^Memperbarui (\d+) paket…$/, 'Updating $1 packages…'],
  [/^Selesai$/, 'Finished'],
];
export function aptText(s: string | null | undefined): string {
  if (!s) return '';
  if (getLocale() !== 'en') return s;
  for (const [re, en] of APT_EN) if (re.test(s)) return s.replace(re, en);
  return s;
}

export function loadTone(load: number, cores: number): 'success' | 'warning' | 'danger' {
  const r = cores > 0 ? load / cores : load;
  return r < 0.7 ? 'success' : r < 1 ? 'warning' : 'danger';
}
