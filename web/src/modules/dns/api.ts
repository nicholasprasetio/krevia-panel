import { t } from '@/lib/i18n';
import { formatDuration } from '@/lib/format';
import { useApi } from '@/lib/query';

/** Types + small helpers shared by the dns module (see docs/api/dns.md). */

export type HealthStatus = 'ok' | 'warn' | 'fail' | 'skip';

export interface DnsZone {
  id: number;
  name: string;
  account_id: number | null;
  account?: { id: number; username: string } | null;
  owner?: { username: string; name: string } | null;
  serial: number;
  ttl: number;
  soa?: { mname: string; email: string; serial: number; refresh: number; retry: number; expire: number; minimum: number };
  records?: { total: number; managed: number; custom: number };
  record_count?: number;
  dnssec: { enabled: boolean; state: 'off' | 'pending' | 'active' | 'unsigning' | string };
  ddns_count?: number;
  health: { status: HealthStatus; checked_at: string | null; simulated?: boolean } | null;
  nameservers?: string[];
  created_at: string;
  updated_at: string;
}

export interface DnsRecord {
  id: number;
  zone_id: number;
  name: string;
  fqdn: string;
  type: string;
  content: string;
  ttl: number;
  priority: number | null;
  data?: Record<string, any>;
  managed_by: string | null;
  managed_label: string | null;
  editable: boolean;
  created_at: string;
  updated_at: string;
}

export interface PresetParam {
  key: string;
  label: string;
  placeholder?: string | null;
  required: boolean;
  options?: string[] | null;
}
export interface Preset {
  key: string;
  label: string;
  description: string;
  params: PresetParam[];
  replaces_mx?: boolean;
}

export interface DnsMeta {
  types: { type: string; label: string; example?: string; name_hint?: string; note?: string }[];
  ttl_options: number[];
  default_ttl: number;
  nameservers: { ns1: string; ns2: string; ns1_ip: string | null; ns2_ip: string | null };
  server_ip: string;
  max_records_per_zone: number;
  lookup_types: string[];
  resolvers: { key: string; label: string }[];
  presets: Preset[];
}

export interface HealthCheck {
  key: string;
  status: HealthStatus;
  title: string;
  message: string;
  details?: Record<string, any>;
}
export interface HealthReport {
  zone: string;
  status: HealthStatus;
  simulated: boolean;
  checked_at: string;
  cached: boolean;
  checks: HealthCheck[];
}

export interface DnssecInfo {
  zone: string;
  enabled: boolean;
  state: 'off' | 'pending' | 'active' | 'unsigning' | string;
  keys: { flags: number; protocol: number; algorithm: string | number; key_tag: number; public_key: string }[];
  ds: { key_tag: number; algorithm: string | number; digest_type: number; digest: string; record: string }[];
  bind_status: string | null;
  instructions?: string;
}

export interface Ddns {
  id: number;
  zone_id: number;
  zone: string;
  name: string;
  hostname: string;
  type: 'A' | 'AAAA';
  ttl: number;
  description: string | null;
  enabled: boolean;
  token_hint: string;
  last_ip: string | null;
  last_update_at: string | null;
  last_client_ip: string | null;
  update_count: number;
  created_at: string;
  token?: string;
  update_url?: string;
}

export interface GlueHint {
  nameserver: string;
  role: 'ns1' | 'ns2';
  ip: string;
  hosted_zone: string | null;
  has_record: boolean;
  needs_registrar_glue: boolean;
  hint: string;
}

export const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS'] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

/** Plain-language names for record types (shown in the type picker). */
export const TYPE_INFO: Record<string, { id: string; en: string; hintId: string; hintEn: string }> = {
  A: { id: 'Alamat IPv4', en: 'IPv4 address', hintId: 'Mengarahkan nama ke alamat IP server, mis. 103.150.10.20.', hintEn: 'Points a name to a server IP address, e.g. 103.150.10.20.' },
  AAAA: { id: 'Alamat IPv6', en: 'IPv6 address', hintId: 'Seperti A, tetapi untuk alamat IPv6.', hintEn: 'Like A, but for IPv6 addresses.' },
  CNAME: { id: 'Alias (CNAME)', en: 'Alias (CNAME)', hintId: 'Membuat nama menjadi alias dari nama lain, mis. toko → toko.shopify.com.', hintEn: 'Makes a name an alias of another name, e.g. shop → shop.shopify.com.' },
  MX: { id: 'Server email (MX)', en: 'Mail server (MX)', hintId: 'Menentukan server yang menerima email domain ini. Angka kecil = prioritas tinggi.', hintEn: 'Which servers receive email for this domain. Lower number = higher priority.' },
  TXT: { id: 'Teks (TXT)', en: 'Text (TXT)', hintId: 'Dipakai untuk SPF, DKIM, DMARC dan verifikasi domain.', hintEn: 'Used for SPF, DKIM, DMARC and domain verification.' },
  SRV: { id: 'Layanan (SRV)', en: 'Service (SRV)', hintId: 'Menunjuk layanan tertentu, mis. _sip._tcp. Jarang dipakai.', hintEn: 'Points to a specific service, e.g. _sip._tcp. Rarely needed.' },
  CAA: { id: 'Otoritas sertifikat (CAA)', en: 'Certificate authority (CAA)', hintId: 'Membatasi siapa yang boleh menerbitkan sertifikat SSL untuk domain Anda.', hintEn: 'Limits who may issue SSL certificates for your domain.' },
  NS: { id: 'Delegasi nameserver (NS)', en: 'Nameserver delegation (NS)', hintId: 'Menyerahkan subdomain ke nameserver lain.', hintEn: 'Hands a subdomain over to other nameservers.' },
};

export function typeLabel(type: string): string {
  const i = TYPE_INFO[type];
  return i ? t(i.id, i.en) : type;
}

export const TTL_LABEL: Record<number, [string, string]> = {
  60: ['1 menit', '1 minute'],
  300: ['5 menit', '5 minutes'],
  600: ['10 menit', '10 minutes'],
  1800: ['30 menit', '30 minutes'],
  3600: ['1 jam', '1 hour'],
  14400: ['4 jam', '4 hours'],
  43200: ['12 jam', '12 hours'],
  86400: ['1 hari', '1 day'],
};

export function ttlLabel(ttl: number): string {
  const l = TTL_LABEL[ttl];
  return l ? t(l[0], l[1]) : formatDuration(ttl);
}

export function typeTone(type: string): 'primary' | 'info' | 'success' | 'warning' | 'neutral' {
  switch (type) {
    case 'A':
    case 'AAAA':
      return 'primary';
    case 'CNAME':
      return 'info';
    case 'MX':
      return 'success';
    case 'TXT':
    case 'CAA':
      return 'warning';
    default:
      return 'neutral';
  }
}

export function managedLabel(r: Pick<DnsRecord, 'managed_by' | 'managed_label'>): string {
  if (r.managed_label) return r.managed_label;
  switch (r.managed_by) {
    case 'system':
      return t('Sistem', 'System');
    case 'ddns':
      return 'Dynamic DNS';
    case 'email':
      return 'Email';
    case 'ssl':
      return 'SSL';
    default:
      return r.managed_by ?? '';
  }
}

export function healthTone(s: string | null | undefined): 'success' | 'warning' | 'danger' | 'neutral' {
  return s === 'ok' ? 'success' : s === 'warn' ? 'warning' : s === 'fail' ? 'danger' : 'neutral';
}
export function healthLabel(s: string | null | undefined): string {
  return s === 'ok' ? t('Sehat', 'Healthy') : s === 'warn' ? t('Perlu dicek', 'Needs attention') : s === 'fail' ? t('Bermasalah', 'Problem') : s === 'skip' ? t('Dilewati', 'Skipped') : t('Belum dicek', 'Not checked');
}

export function dnssecLabel(state: string | undefined): string {
  switch (state) {
    case 'active':
      return t('Aktif', 'Active');
    case 'pending':
      return t('Menyiapkan kunci', 'Preparing keys');
    case 'unsigning':
      return t('Sedang dimatikan', 'Being turned off');
    default:
      return t('Mati', 'Off');
  }
}

/** Zone list for the hosting area. */
export function useHostingZones(accountId: number) {
  return useApi<{ items: DnsZone[]; total: number }>(`/api/accounts/${accountId}/dns/zones`, { params: { perPage: 100 } });
}

export function useDnsMeta(base: string) {
  return useApi<DnsMeta>(`${base}/meta`, { staleTime: 5 * 60_000 });
}

/** Short content summary for the table (MX shows priority). */
export function recordValue(r: DnsRecord): string {
  if (r.type === 'MX') return `${r.priority ?? r.data?.priority ?? ''} ${r.data?.target ?? r.content}`.trim();
  return r.content;
}

/** Trigger a browser download of text. */
export function downloadText(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------- client-side checks
// Obvious mistakes are shown under the field before the request; the server re-validates everything.
const DOMAIN_RE = /^(?=.{1,253}$)(?:(?!-)[a-z0-9-]{1,63}(?<!-)\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/i;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export const requiredMsg = () => t('Wajib diisi', 'Required');

export function isIPv4(v: string): boolean {
  return IPV4_RE.test(v);
}
export function isIPv6(v: string): boolean {
  if (!/^[0-9a-f:.]+$/i.test(v) || !v.includes(':')) return false;
  try {
    new URL(`http://[${v}]/`);
    return true;
  } catch {
    return false;
  }
}
export function isIp(v: string): boolean {
  return isIPv4(v) || isIPv6(v);
}

/** Domain / hostname check. Returns an error message or undefined. */
export function checkDomain(v: string, required = true): string | undefined {
  const s = v.trim().replace(/\.$/, '');
  if (!s) return required ? requiredMsg() : undefined;
  if (!DOMAIN_RE.test(s)) return t('Nama domain tidak valid, contoh: tokoandi.id', 'Invalid domain name, e.g. example.com');
  return undefined;
}

export function checkIp(v: string, required = false): string | undefined {
  const s = v.trim();
  if (!s) return required ? requiredMsg() : undefined;
  if (!isIp(s)) return t('Bukan alamat IP yang valid, contoh: 103.150.10.20', 'Not a valid IP address, e.g. 103.150.10.20');
  return undefined;
}

/** Whole number between min and max (inclusive). */
export function checkRange(v: unknown, min: number, max: number): string | undefined {
  const s = String(v ?? '').trim();
  const n = Number(s);
  if (!s || !Number.isInteger(n)) return t('Isi angka bulat', 'Enter a whole number');
  if (n < min || n > max) return t(`Isi angka ${min}–${max}`, `Enter a number from ${min} to ${max}`);
  return undefined;
}
