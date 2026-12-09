/** Maintenance mode: settings shape, 503 page and the nginx fragment (geo allowlist + named location). */
import { isIP } from 'node:net';
import { z } from 'zod';
import { zIpOrCidr } from '../../core/validators.ts';
import type { VhostFragment } from '../../core/webserver.ts';

export interface MaintenanceSettings {
  enabled: boolean;
  title: string | null;
  message: string | null;
  allow_ips: string[];
  retry_after_minutes: number;
  started_at: string | null;
  started_by: string | null;
}

export const DEFAULT_MAINTENANCE: MaintenanceSettings = {
  enabled: false,
  title: null,
  message: null,
  allow_ips: [],
  retry_after_minutes: 60,
  started_at: null,
  started_by: null,
};

export const DEFAULT_TITLE = 'Sedang dalam pemeliharaan';
export const DEFAULT_MESSAGE = 'Website ini sedang kami perbarui. Silakan kembali beberapa saat lagi. Terima kasih atas pengertian Anda.';

export const maintenanceInput = z.object({
  enabled: z.boolean(),
  title: z.string().trim().max(100).nullish(),
  message: z.string().trim().max(1000).nullish(),
  allow_ips: z.array(zIpOrCidr).max(50).optional(),
  retry_after_minutes: z.coerce.number().int().min(1).max(10080).optional(),
});

export function readMaintenance(settings: Record<string, any>): MaintenanceSettings {
  const m = (settings?.maintenance ?? {}) as Partial<MaintenanceSettings>;
  return {
    ...DEFAULT_MAINTENANCE,
    ...m,
    enabled: !!m.enabled,
    allow_ips: Array.isArray(m.allow_ips) ? m.allow_ips : [],
  };
}

/** Canonical form for nginx `geo`: IPv4 CIDRs get their host bits cleared, bare addresses stay as they are. */
export function canonicalIp(value: string): string {
  const [ip, bits] = value.trim().split('/');
  if (bits === undefined || isIP(ip) !== 4) return value.trim().toLowerCase();
  const n = Number(bits);
  const parts = ip.split('.').map(Number);
  let num = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
  const mask = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
  num = (num & mask) >>> 0;
  return `${num >>> 24}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}/${n}`;
}

const esc = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\$/g, '&#36;')
    .replace(/\\/g, '&#92;')
    .replace(/%/g, '&#37;')
    .replace(/\r\n|\r|\n/g, '<br>')
    .replace(/[\u0000-\u001f\u007f]/g, ' ');

/** Single-line HTML (safe to embed in a quoted nginx string). */
export function renderMaintenancePage(m: Pick<MaintenanceSettings, 'title' | 'message'>, domainName: string): string {
  const title = esc(m.title?.trim() || DEFAULT_TITLE);
  const message = esc(m.message?.trim() || DEFAULT_MESSAGE);
  return (
    `<!doctype html><html lang='id'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>` +
    `<meta name='robots' content='noindex'><title>${title}</title></head>` +
    `<body style='font-family:system-ui,Segoe UI,Arial,sans-serif;background:#f4f6fa;color:#17263a;display:grid;place-items:center;min-height:100vh;margin:0'>` +
    `<main style='text-align:center;max-width:520px;padding:32px'>` +
    `<div style='font-size:48px'>&#128736;</div><h1 style='margin:12px 0'>${title}</h1><p style='line-height:1.6'>${message}</p>` +
    `<p style='color:#5b6b7f;font-size:13px'>${esc(domainName)} &middot; Under maintenance &mdash; please check back soon.</p>` +
    `</main></body></html>`
  );
}

/** Contribution to the site's nginx server (called for non-suspended sites only). */
export function maintenanceFragment(domainId: number, domainName: string, m: MaintenanceSettings): VhostFragment {
  const v = `kp_mt_${domainId}`;
  const x = `kp_mx_${domainId}`;
  const allow = m.allow_ips.map(canonicalIp);
  return {
    top: [`geo $${v} {`, `    default 1;`, ...allow.map((ip) => `    ${ip} 0;`), `}`],
    server: [
      `# maintenance mode`,
      `set $${x} $${v};`,
      `if ($uri ~ "^/\\.well-known/acme-challenge/") { set $${x} 0; }`,
      `if ($${x}) { return 503; }`,
      `error_page 503 @kp_maint_${domainId};`,
    ],
    locations: [
      `location @kp_maint_${domainId} {`,
      `    default_type text/html;`,
      `    add_header Retry-After ${Math.max(1, m.retry_after_minutes) * 60} always;`,
      `    add_header Cache-Control "no-store" always;`,
      `    return 503 "${renderMaintenancePage(m, domainName)}";`,
      `}`,
    ],
  };
}
