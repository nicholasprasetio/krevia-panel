import { AppWindow, Globe, Link2, Split, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import type { Msg } from '@/lib/i18n';
import { t } from '@/lib/i18n';

export type DomainType = 'primary' | 'addon' | 'subdomain' | 'alias';
export type WwwMode = 'both' | 'www' | 'non-www';

export interface MaintenanceBrief {
  enabled: boolean;
  started_at: string | null;
}

export interface Domain {
  id: number;
  account_id: number;
  name: string;
  type: DomainType;
  parent_id: number | null;
  parent_name: string | null;
  document_root: string;
  php_version: string | null;
  effective_php_version: string | null;
  force_https: boolean;
  www_mode: WwwMode;
  ssl_enabled: boolean;
  status: string;
  state: 'active' | 'maintenance' | 'suspended';
  maintenance: MaintenanceBrief | null;
  redirect_count: number;
  url: string;
  created_at: string;
  updated_at: string;
}

export interface DomainSummary {
  primary_domain: string;
  used: { addon: number; subdomain: number; alias: number };
  limits: { addon: number; subdomain: number; alias: number };
  redirects: number;
  php_versions: string[];
  account_php_version: string;
  server_ip: string;
  nameservers: string[];
}

export interface DomainListResponse {
  items: Domain[];
  total: number;
  page: number;
  perPage: number;
  pages: number;
  summary?: DomainSummary;
}

export interface Redirect {
  id: number;
  domain_id: number;
  domain_name: string;
  source_path: string;
  source_url: string;
  destination: string;
  status_code: 301 | 302 | 307 | 308;
  wildcard: boolean;
  www_handling: 'both' | 'only_www' | 'no_www';
  enabled: boolean;
  note: string | null;
  created_at: string;
}

export interface ProbeIssue {
  level: 'info' | 'warning' | 'error';
  code: string;
  message: string;
}
interface ProbeHttp {
  status: number | null;
  location: string | null;
  server: string | null;
  time_ms: number | null;
  error: string | null;
}
export interface Probe {
  domain: string;
  checked_at: string;
  simulated: boolean;
  state: 'ok' | 'redirect' | 'maintenance' | 'suspended' | 'error';
  served: boolean;
  dns: { ips: string[]; expected: string[]; points_here: boolean | null; error: string | null };
  http: ProbeHttp | null;
  https: (ProbeHttp & { cert?: { valid_to: string | null; issuer: string | null; trusted: boolean; error: string | null } | null }) | null;
  issues: ProbeIssue[];
}

export interface MaintenanceView {
  domain_id: number;
  domain: string;
  enabled: boolean;
  title: string | null;
  message: string | null;
  allow_ips: string[];
  retry_after_minutes: number;
  started_at: string | null;
  started_by: string | null;
  effective_title: string;
  effective_message: string;
  preview_html: string;
  client_ip: string;
}

export interface DomainDetail extends Domain {
  subdomains: string[];
  aliases: string[];
  site_id: number | null;
  site_name: string | null;
  maintenance: (MaintenanceBrief & Partial<MaintenanceView>) | null;
  nginx_conf?: string;
}

export interface AdminDomain extends Domain {
  account: { id: number; username: string; status: string };
  owner: { id: number; username: string; name: string };
  reseller_id: number | null;
}

export interface DomainMutationResult {
  warnings?: string[];
}

export const TYPE_META: Record<DomainType, { label: Msg; icon: LucideIcon; tone: 'primary' | 'info' | 'success' | 'neutral'; short: Msg; help: Msg }> = {
  primary: {
    label: { id: 'Domain utama', en: 'Primary domain' },
    icon: Globe,
    tone: 'primary',
    short: { id: 'Domain utama akun', en: 'Main domain of the account' },
    help: { id: 'Domain pertama akun Anda. Tidak bisa dihapus.', en: 'The first domain of your account. It cannot be deleted.' },
  },
  addon: {
    label: { id: 'Domain tambahan', en: 'Addon domain' },
    icon: AppWindow,
    tone: 'info',
    short: { id: 'Website terpisah dengan folder sendiri', en: 'Separate website with its own folder' },
    help: {
      id: 'Untuk website lain dengan nama domain sendiri (misalnya tokoanda.id), lengkap dengan folder dan pengaturan PHP sendiri.',
      en: 'For another website with its own domain name (e.g. yourshop.com), with its own folder and PHP settings.',
    },
  },
  subdomain: {
    label: { id: 'Subdomain', en: 'Subdomain' },
    icon: Split,
    tone: 'success',
    short: { id: 'Bagian dari domain, mis. blog.domainanda.id', en: 'Part of a domain, e.g. blog.yourdomain.com' },
    help: {
      id: 'Alamat tambahan di bawah domain Anda, misalnya blog.domainanda.id atau toko.domainanda.id, dengan folder sendiri.',
      en: 'An extra address under your domain, such as blog.yourdomain.com or shop.yourdomain.com, with its own folder.',
    },
  },
  alias: {
    label: { id: 'Alias (parkir)', en: 'Alias (parked)' },
    icon: Link2,
    tone: 'neutral',
    short: { id: 'Nama lain untuk website yang sudah ada', en: 'Another name for an existing website' },
    help: {
      id: 'Nama domain tambahan yang membuka website yang sama persis dengan domain lain, tanpa folder baru. Cocok untuk domain .com dan .id yang sama.',
      en: 'An extra domain name that opens exactly the same website as another domain, without a new folder. Good for the .com and .id versions of one name.',
    },
  },
};

export const WWW_OPTIONS: { value: WwwMode; label: Msg; description: Msg }[] = [
  { value: 'both', label: { id: 'Dua-duanya', en: 'Both' }, description: { id: 'domain.id dan www.domain.id sama-sama membuka website.', en: 'domain.id and www.domain.id both open the website.' } },
  { value: 'non-www', label: { id: 'Tanpa www', en: 'Without www' }, description: { id: 'www.domain.id dialihkan ke domain.id.', en: 'www.domain.id redirects to domain.id.' } },
  { value: 'www', label: { id: 'Dengan www', en: 'With www' }, description: { id: 'domain.id dialihkan ke www.domain.id.', en: 'domain.id redirects to www.domain.id.' } },
];

export const base = (accountId: number | string) => `/api/accounts/${accountId}`;

/** Show non-fatal warnings returned by a mutation as toasts. */
export function showWarnings(res: unknown) {
  const w = (res as DomainMutationResult | undefined)?.warnings;
  if (Array.isArray(w)) for (const m of w) toast.warning(m);
}

export function stateTone(s: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (s === 'active') return 'success';
  if (s === 'maintenance') return 'warning';
  if (s === 'suspended') return 'danger';
  return 'neutral';
}

export function stateLabel(s: string): string {
  if (s === 'active') return t('Aktif', 'Active');
  if (s === 'maintenance') return t('Perawatan', 'Maintenance');
  if (s === 'suspended') return t('Ditangguhkan', 'Suspended');
  return s;
}

/** Limit text, 0 = unlimited. */
export function limitText(used: number, limit: number) {
  return limit === 0 ? t(`${used} (tak terbatas)`, `${used} (unlimited)`) : `${used} / ${limit}`;
}

// ---------------------------------------------------------------- client-side validation
const DOMAIN_RE = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
// Non-ASCII (IDN) names are left to the server, which converts them to punycode.
const ascii = (s: string) => /^[ -~]*$/.test(s);

/** True when the name looks like a complete domain name (used to skip pointless server calls). */
export function looksLikeDomain(name: string) {
  const n = name.trim().toLowerCase();
  return ascii(n) ? DOMAIN_RE.test(n) : n.includes('.');
}

export function domainNameError(name: string): Msg | undefined {
  const n = name.trim().toLowerCase();
  if (!n) return { id: 'Isi nama domain.', en: 'Enter a domain name.' };
  if (/^https?:\/\//.test(n) || n.includes('/')) return { id: 'Tulis nama domainnya saja, tanpa http:// atau garis miring.', en: 'Enter just the domain name, without http:// or slashes.' };
  if (!looksLikeDomain(n)) return { id: 'Nama domain tidak valid, contoh: tokoanda.id', en: 'Invalid domain name, e.g. yourshop.com' };
  return undefined;
}

export function subdomainLabelError(label: string): Msg | undefined {
  const n = label.trim().toLowerCase();
  if (!n) return { id: 'Isi nama subdomain.', en: 'Enter a subdomain name.' };
  if (ascii(n) && !LABEL_RE.test(n)) return { id: 'Gunakan huruf, angka dan tanda minus saja, mis. blog.', en: 'Use only letters, digits and dashes, e.g. blog.' };
  return undefined;
}
