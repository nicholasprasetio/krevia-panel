/**
 * HTTPS security headers for generated site vhosts.
 *
 * nginx `add_header` is not inherited by a location that sets any `add_header` of its own (the maintenance
 * 503 location is the one the panel emits today). The same rule applies to `proxy_hide_header` and
 * `fastcgi_hide_header`. `inheritSecurityHeaders` repeats the server-level directives inside those locations.
 *
 * A proxied or FastCGI application often sends the same headers. Emitting a second `add_header` would duplicate
 * them, so each header is a `map` of `$upstream_http_*`: the upstream value when it is non-empty, otherwise the
 * panel default. `proxy_hide_header` / `fastcgi_hide_header` drop the upstream copy and `add_header` sends exactly
 * one. `$upstream_http_*` is read from the upstream response (proxy and FastCGI), not from the headers already
 * filtered for the client, so hiding the header does not clear the variable. The map is `volatile` and the
 * variable is used only from `add_header`, which runs after the upstream response headers exist.
 *
 * Custom headers (a Content-Security-Policy, for example) belong in
 * `/etc/nginx/snippets/krevia-site/<domain>.conf`. The file is included, when it exists, on every rebuild.
 * Keep it to `add_header` directives: a location that sets its own `add_header` includes the file again, and
 * anything that is illegal in a location makes `nginx -t` fail and the rebuild rolls back.
 */
import { statSync } from 'node:fs';
import { z } from 'zod';
import { json, update } from './db.ts';
import { sys } from './system.ts';
import type { DomainRow } from './types.ts';

export const SITE_SNIPPET_DIR = '/etc/nginx/snippets/krevia-site';
export const HSTS_VALUE = 'max-age=31536000';
export const DEFAULT_PERMISSIONS_POLICY =
  'accelerometer=(), camera=(), geolocation=(), gyroscope=(), interest-cohort=(), magnetometer=(), microphone=(), midi=(), payment=(), usb=()';

/** Header values that can sit in a quoted nginx string: no quotes, dollars, semicolons or braces. */
export const HEADER_VALUE = /^[A-Za-z0-9 .,_=()/*:+-]{1,400}$/;

const HEADER_KEYS = ['x_content_type_options', 'x_frame_options', 'referrer_policy', 'permissions_policy'] as const;
export type SecurityHeaderKey = (typeof HEADER_KEYS)[number];

interface HeaderDef {
  key: SecurityHeaderKey | 'hsts';
  header: string;
  upstream: string;
  id: string;
  fallback: string;
}

const BASE_HEADERS: (HeaderDef & { key: SecurityHeaderKey })[] = [
  { key: 'x_content_type_options', header: 'X-Content-Type-Options', upstream: '$upstream_http_x_content_type_options', id: 'xcto', fallback: 'nosniff' },
  { key: 'x_frame_options', header: 'X-Frame-Options', upstream: '$upstream_http_x_frame_options', id: 'xfo', fallback: 'SAMEORIGIN' },
  { key: 'referrer_policy', header: 'Referrer-Policy', upstream: '$upstream_http_referrer_policy', id: 'ref', fallback: 'strict-origin-when-cross-origin' },
  { key: 'permissions_policy', header: 'Permissions-Policy', upstream: '$upstream_http_permissions_policy', id: 'perm', fallback: DEFAULT_PERMISSIONS_POLICY },
];

const HSTS: HeaderDef = {
  key: 'hsts',
  header: 'Strict-Transport-Security',
  upstream: '$upstream_http_strict_transport_security',
  id: 'hsts',
  fallback: HSTS_VALUE,
};

export const SECURITY_HEADER_DEFAULTS: Record<SecurityHeaderKey, string> = {
  x_content_type_options: 'nosniff',
  x_frame_options: 'SAMEORIGIN',
  referrer_policy: 'strict-origin-when-cross-origin',
  permissions_policy: DEFAULT_PERMISSIONS_POLICY,
};

const headerField = z.union([
  z.string().trim().min(1).max(400).regex(HEADER_VALUE, 'Nilai header memuat karakter yang tidak diizinkan. / Header value contains characters that are not allowed.'),
  z.literal(false),
  z.null(),
]);

export const securityHeaderPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    x_content_type_options: headerField.optional(),
    x_frame_options: headerField.optional(),
    referrer_policy: headerField.optional(),
    permissions_policy: headerField.optional(),
  })
  .strict();

export type SecurityHeaderPatch = z.infer<typeof securityHeaderPatchSchema>;

/** Root-owned per-site snippet, or null when the domain name is not a safe file name. */
export function siteSnippetPath(domain: string): string | null {
  const name = String(domain).toLowerCase();
  if (name.length > 253 || name.includes('..')) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(name)) return null;
  return `${SITE_SNIPPET_DIR}/${name}.conf`;
}

/** The snippet path when a regular file is there, otherwise null. Missing files are not included (`nginx -t` would fail). */
export function siteSnippetFile(domain: string): string | null {
  const p = siteSnippetPath(domain);
  if (!p) return null;
  try {
    return statSync(sys.path(p)).isFile() ? p : null;
  } catch {
    return null;
  }
}

function storedObject(settings: Record<string, any>): Record<string, unknown> {
  const raw = settings?.security_headers;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as Record<string, unknown>;
}

function headerSetting(raw: unknown): string | false | null {
  if (raw === false) return false;
  if (typeof raw === 'string' && HEADER_VALUE.test(raw)) return raw;
  return null;
}

interface ActiveHeader extends HeaderDef {
  value: string;
}

function activeHeaders(settings: Record<string, any>, forceHttps: boolean): ActiveHeader[] {
  const stored = storedObject(settings);
  const enabled = stored.enabled !== false && stored.enabled !== 0;
  const out: ActiveHeader[] = [];
  if (enabled) {
    for (const def of BASE_HEADERS) {
      const chosen = headerSetting(stored[def.key]);
      if (chosen === false) continue;
      out.push({ ...def, value: chosen ?? def.fallback });
    }
  }
  if (forceHttps) out.push({ ...HSTS, value: HSTS.fallback });
  return out;
}

function nginxLiteral(value: string): string {
  return /^[A-Za-z0-9._-]+$/.test(value) ? value : `"${value}"`;
}

export interface SecurityHeaderDirectives {
  /** `map` blocks for the http context (above the server blocks). */
  top: string[];
  /** Directives for the HTTPS server block. */
  server: string[];
}

export function securityHeadersFor(input: {
  domainId: number;
  domainName: string;
  forceHttps: boolean;
  settings: Record<string, any>;
}): SecurityHeaderDirectives {
  const domainId = Number(input.domainId);
  if (!Number.isInteger(domainId) || domainId < 1) return { top: [], server: [] };
  const headers = activeHeaders(input.settings, input.forceHttps);
  const snippet = siteSnippetPath(input.domainName);
  const include = siteSnippetFile(input.domainName);
  const top: string[] = [];
  const server: string[] = [];
  if (snippet) {
    server.push(
      '# krevia-security-headers',
      `# Custom add_header (CSP, ...): ${snippet} — included on rebuild while that file exists. add_header directives only.`,
    );
  }
  if (headers.length) {
    server.push(
      '# One header each: maps above keep an upstream value when the application already set it, and hide_header drops the copy.',
    );
  }
  headers.forEach((h, i) => {
    const variable = `$kp_sec_${h.id}_${domainId}`;
    if (i) top.push('');
    top.push(
      `map ${h.upstream} ${variable} {`,
      '    volatile;',
      `    ""      ${nginxLiteral(h.value)};`,
      `    default ${h.upstream};`,
      '}',
    );
    server.push(`fastcgi_hide_header ${h.header};`, `proxy_hide_header ${h.header};`);
  });
  for (const h of headers) server.push(`add_header ${h.header} "$kp_sec_${h.id}_${domainId}" always;`);
  if (include) server.push(`include ${include};`);
  return { top, server };
}

export function saveSecurityHeaderSettings(domain: DomainRow, patch: SecurityHeaderPatch) {
  const settings = json<Record<string, any>>(domain.settings, {});
  const next: Record<string, unknown> = { ...storedObject(settings) };
  if (patch.enabled !== undefined) {
    if (patch.enabled) delete next.enabled;
    else next.enabled = false;
  }
  for (const key of HEADER_KEYS) {
    if (patch[key] === undefined) continue;
    if (patch[key] === null) delete next[key];
    else next[key] = patch[key];
  }
  if (Object.keys(next).length === 0) delete settings.security_headers;
  else settings.security_headers = next;
  update('domains', domain.id, { settings });
}

export function presentSecurityHeaders(domain: DomainRow) {
  const settings = json<Record<string, any>>(domain.settings, {});
  const stored = storedObject(settings);
  const enabled = stored.enabled !== false && stored.enabled !== 0;
  const headers = {} as Record<SecurityHeaderKey, { value: string | false | null; effective: string | null; default: string }>;
  for (const def of BASE_HEADERS) {
    const value = headerSetting(stored[def.key]);
    headers[def.key] = {
      value,
      effective: !enabled || value === false ? null : (value ?? def.fallback),
      default: def.fallback,
    };
  }
  const path = siteSnippetPath(domain.name);
  return {
    domain_id: domain.id,
    domain: domain.name,
    enabled,
    headers,
    hsts: {
      enabled: !!domain.force_https,
      value: HSTS_VALUE,
      follows: 'force_https',
    },
    snippet: {
      path,
      present: !!siteSnippetFile(domain.name),
    },
  };
}

// -------------------------------------------------------------------------------------------------
// add_header / hide_header inheritance
// -------------------------------------------------------------------------------------------------

const REPEAT_RE = /^\s*(?:add_header\s+\S|include\s+\/etc\/nginx\/snippets\/krevia-site\/)/;
const PROXY_HIDE_RE = /^\s*proxy_hide_header\s+\S/;
const FCGI_HIDE_RE = /^\s*fastcgi_hide_header\s+\S/;

interface QuoteState {
  quote: '"' | "'" | null;
}

/** Brace counts for one line. Braces inside quotes, comments and `${var}` are not blocks. Quote state carries across lines. */
function lineBraces(line: string, st: QuoteState): { open: number; close: number } {
  let open = 0;
  let close = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (st.quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === st.quote) st.quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      st.quote = ch;
      continue;
    }
    if (ch === '#') break;
    if (ch === '$' && line[i + 1] === '{') {
      i += 2;
      while (i < line.length && line[i] !== '}') i++;
      continue;
    }
    if (ch === '{') open++;
    else if (ch === '}') close++;
  }
  return { open, close };
}

interface LocFrame {
  depth: number;
  insertAt: number;
  hasAdd: boolean;
  hasProxyHide: boolean;
  hasFcgiHide: boolean;
  own: Set<string>;
}

/**
 * Repeat server-level `add_header` and the per-site snippet include inside every location that has its own
 * `add_header`, and repeat server-level hide_header directives inside locations that already hide headers
 * (those locations would otherwise drop the server-level ones).
 */
export function inheritSecurityHeaders(block: string): string {
  const lines = block.split('\n');
  const serverAdd: string[] = [];
  const serverProxyHide: string[] = [];
  const serverFcgiHide: string[] = [];
  const scan = newQuote();
  let depth = 0;
  for (const line of lines) {
    const quoteBefore = scan.quote;
    const { open, close } = lineBraces(line, scan);
    if (!quoteBefore && depth === 0) {
      const trimmed = line.trim();
      if (REPEAT_RE.test(line)) serverAdd.push(trimmed);
      if (PROXY_HIDE_RE.test(line)) serverProxyHide.push(trimmed);
      if (FCGI_HIDE_RE.test(line)) serverFcgiHide.push(trimmed);
    }
    depth += open - close;
    if (depth < 0) depth = 0;
  }
  if (!serverAdd.length && !serverProxyHide.length && !serverFcgiHide.length) return block;

  const out: string[] = [];
  const stack: LocFrame[] = [];
  const scan2 = newQuote();
  depth = 0;
  for (const line of lines) {
    const quoteBefore = scan2.quote;
    const { open, close } = lineBraces(line, scan2);
    const top = stack[stack.length - 1];
    if (!quoteBefore && top && top.depth === depth) {
      if (/^\s*add_header\s/.test(line)) top.hasAdd = true;
      if (PROXY_HIDE_RE.test(line)) top.hasProxyHide = true;
      if (FCGI_HIDE_RE.test(line)) top.hasFcgiHide = true;
      top.own.add(line.trim());
    }
    out.push(line);
    const opensLocation = !quoteBefore && /^\s*location\b/.test(line) && open > close;
    if (opensLocation) {
      depth += open;
      stack.push({ depth, insertAt: out.length, hasAdd: false, hasProxyHide: false, hasFcgiHide: false, own: new Set() });
      depth -= close;
    } else {
      depth += open - close;
    }
    if (depth < 0) depth = 0;
    while (stack.length && depth < stack[stack.length - 1].depth) inject(out, stack.pop()!, serverAdd, serverProxyHide, serverFcgiHide);
  }
  return out.join('\n');
}

function newQuote(): QuoteState {
  return { quote: null };
}

function inject(out: string[], loc: LocFrame, serverAdd: string[], serverProxyHide: string[], serverFcgiHide: string[]) {
  const pad = '    '.repeat(loc.depth);
  const extra: string[] = [];
  const push = (lines: string[]) => {
    for (const line of lines) if (!loc.own.has(line)) extra.push(pad + line);
  };
  if (loc.hasProxyHide) push(serverProxyHide);
  if (loc.hasFcgiHide) push(serverFcgiHide);
  if (loc.hasAdd) push(serverAdd);
  if (extra.length) out.splice(loc.insertAt, 0, ...extra);
}
