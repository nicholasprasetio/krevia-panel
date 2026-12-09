import { t } from '@/lib/i18n';
import type { Job } from '@/lib/query';

export type CertStatus = 'valid' | 'expiring' | 'expired' | 'selfsigned' | 'none';
export type CertKind = 'autossl' | 'custom' | 'selfsigned';

export interface Certificate {
  id: number;
  scope: 'domain' | 'service';
  account_id: number | null;
  domain_id: number | null;
  domain: string | null;
  service: string | null;
  kind: CertKind;
  provider: string;
  names: string[];
  subject_cn: string | null;
  issuer_cn: string | null;
  issuer_org: string | null;
  serial: string | null;
  fingerprint_sha256: string | null;
  key_type: string;
  key_bits: number;
  not_before: string;
  not_after: string;
  days_left: number;
  status: CertStatus;
  auto_renew: boolean;
  simulated: boolean;
  chain_complete: boolean;
  last_renewed_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  files?: { fullchain: string; privkey: string };
  account?: { id: number; username: string; primary_domain: string; owner?: any };
}

export interface CertDetail extends Certificate {
  certificate_pem: string;
  chain_pem: string;
  fullchain_pem: string;
}

export interface StatusItem {
  domain_id: number;
  domain: string;
  type: string;
  site_domain: string | null;
  covered_by: string | null;
  ssl_enabled: boolean;
  force_https: boolean;
  status: CertStatus;
  certificate: Certificate | null;
  autossl: { excluded: boolean; names: string[] };
}

export interface StatusResponse {
  items: StatusItem[];
  total: number;
  page: number;
  perPage: number;
  pages: number;
  summary: Record<CertStatus | 'total', number>;
  autossl: {
    feature_enabled: boolean;
    global_enabled: boolean;
    account_enabled: boolean;
    blocked_reason: string | null;
    provider: string;
    provider_label: string;
    provider_trusted: boolean;
    renew_days_before: number;
    job: Job | null;
  };
}

export interface HistoryEntry {
  id: number;
  account_id: number | null;
  account?: { id: number; username: string; primary_domain?: string } | null;
  domain_id: number | null;
  domain: string | null;
  action: string;
  kind: string | null;
  provider: string | null;
  status: 'success' | 'failed' | 'skipped';
  message: string | null;
  detail: string | null;
  names: string[];
  not_after: string | null;
  simulated: boolean;
  source: string;
  created_at: string;
}

export interface SslKey {
  id: number;
  account_id: number;
  name: string;
  key_type: string;
  key_bits: number;
  fingerprint: string;
  created_at: string;
  csr_count: number;
  private_key?: string;
}

export interface Csr {
  id: number;
  key_id: number;
  common_name: string;
  names: string[];
  organization: string | null;
  country: string | null;
  created_at: string;
  csr_pem?: string;
  private_key?: string;
}

export interface AutoSslRunResult {
  summary?: { issued: number; renewed: number; skipped: number; failed: number };
  results?: { domain_id: number; domain: string; status: string; message: string; message_en?: string; names?: string[] }[];
  issued?: number;
  renewed?: number;
  failed?: number;
  skipped?: number;
  notified?: number;
}

export const STATUS_LABEL: Record<CertStatus, () => string> = {
  valid: () => t('Aktif', 'Valid'),
  expiring: () => t('Segera berakhir', 'Expiring soon'),
  expired: () => t('Kedaluwarsa', 'Expired'),
  selfsigned: () => t('Self-signed', 'Self-signed'),
  none: () => t('Belum ada SSL', 'No SSL'),
};

export const KIND_LABEL: Record<string, () => string> = {
  autossl: () => 'AutoSSL',
  custom: () => t('Kustom', 'Custom'),
  selfsigned: () => 'Self-signed',
};

export const PROVIDER_LABEL: Record<string, string> = {
  letsencrypt: "Let's Encrypt",
  letsencrypt_staging: "Let's Encrypt (staging)",
  zerossl: 'ZeroSSL',
  custom: 'Custom',
  self: 'Self-signed',
};

export function describeDays(days: number): string {
  if (days < 0) return t(`Berakhir ${-days} hari lalu`, `Expired ${-days} days ago`);
  if (days === 0) return t('Berakhir hari ini', 'Expires today');
  return t(`${days} hari lagi`, `${days} days left`);
}

/** Normalises the result of a ssl.autossl / admin run job. */
export function summarize(result: AutoSslRunResult | null | undefined) {
  const s = result?.summary ?? result ?? {};
  return {
    issued: Number((s as any).issued ?? 0),
    renewed: Number((s as any).renewed ?? 0),
    skipped: Number((s as any).skipped ?? 0),
    failed: Number((s as any).failed ?? 0),
  };
}

export function summaryText(result: AutoSslRunResult | null | undefined): string {
  const s = summarize(result);
  return t(
    `${s.issued} diterbitkan, ${s.renewed} diperbarui, ${s.skipped} dilewati, ${s.failed} gagal`,
    `${s.issued} issued, ${s.renewed} renewed, ${s.skipped} skipped, ${s.failed} failed`,
  );
}

export const COUNTRY_RE = /^[A-Za-z]{2}$/;
