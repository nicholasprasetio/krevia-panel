/**
 * Redirect rules: validation, nginx rendering and a JS matcher with the same semantics
 * (used by the "test redirect" endpoint and by sim-mode probes).
 *
 * nginx strategy: one server-level `set $kp_u "$host$request_uri"` followed by `if ($kp_u ~ "regex") { return ...; }`
 * lines. `if` is only used with `return` at server level (the safe usage); the ACME challenge path is excluded
 * from whole-site redirects so certificate issuance keeps working.
 */
import { HttpError, type Msg } from '../../core/http.ts';
import type { DomainRow } from '../../core/types.ts';

export type WwwHandling = 'both' | 'only_www' | 'no_www';

export interface RedirectRow {
  id: number;
  account_id: number;
  domain_id: number;
  source_path: string;
  destination: string;
  status_code: 301 | 302 | 307 | 308;
  wildcard: number;
  www_handling: WwwHandling;
  enabled: number;
  note: string | null;
  created_at: string;
  updated_at: string;
}

const SAFE_PATH = /^\/[A-Za-z0-9._~\-/%+@:,=!*()]*$/;
const SAFE_DEST = /^[A-Za-z0-9\-._~:/?#@!&()*+,=%[\]]+$/;

const bad = (id: string, en: string, field?: string) => new HttpError(400, 'validation', { id, en }, field ? { fields: { [field]: id } } : undefined);

/** Normalise a source path: leading slash, no trailing slash (except root), no duplicate slashes. */
export function normalizeSourcePath(input: string): string {
  let p = input.trim();
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/{2,}/g, '/');
  if (p.length > 1) p = p.replace(/\/+$/, '');
  if (!SAFE_PATH.test(p) || p.length > 512 || p.split('/').includes('..')) {
    throw bad(
      'Path sumber tidak valid. Gunakan huruf, angka dan karakter - _ . / % saja, tanpa spasi atau tanda tanya.',
      'Invalid source path. Use letters, digits and - _ . / % only, without spaces or "?".',
      'source_path',
    );
  }
  return p;
}

export interface NormalizedDestination {
  value: string;
  /** site-relative path (starts with "/") instead of an absolute URL */
  relative: boolean;
}

/** Validate/normalise the redirect target: absolute http(s) URL or a site-relative path. */
export function normalizeDestination(input: string, wildcard: boolean): NormalizedDestination {
  const raw = input.trim();
  const fail = (): never => {
    throw bad(
      'Tujuan pengalihan tidak valid. Gunakan URL lengkap seperti https://contoh.id/halaman atau path seperti /halaman-baru.',
      'Invalid destination. Use a full URL like https://example.com/page or a path like /new-page.',
      'destination',
    );
  };
  if (!raw || raw.length > 1024) return fail();
  let value: string;
  let relative = false;
  if (raw.startsWith('/') && !raw.startsWith('//')) {
    relative = true;
    value = raw.replace(/ /g, '%20');
  } else {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return fail();
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return fail();
    if (url.username || url.password) return fail();
    value = url.href;
  }
  if (!SAFE_DEST.test(value) || value.includes('..')) return fail();
  if (wildcard && /[?#]/.test(value)) {
    throw bad(
      'Pengalihan wildcard tidak boleh memakai tanda ? atau # pada URL tujuan.',
      'A wildcard redirect destination must not contain "?" or "#".',
      'destination',
    );
  }
  return { value, relative };
}

export function escapeRegex(s: string): string {
  return s.replace(/[.+*?()[\]{}|^$\\]/g, (c) => `\\${c}`);
}

function hostPattern(domain: Pick<DomainRow, 'name' | 'type'>, www: WwwHandling): string {
  const h = escapeRegex(domain.name);
  if (domain.type === 'subdomain' || www === 'no_www') return h;
  if (www === 'only_www') return `www\\.${h}`;
  return `(?:www\\.)?${h}`;
}

/** The regex (PCRE, matched against "<host><request_uri>") for a rule. */
export function ruleRegex(rule: Pick<RedirectRow, 'source_path' | 'wildcard' | 'www_handling'>, domain: Pick<DomainRow, 'name' | 'type'>): string {
  const host = hostPattern(domain, rule.www_handling);
  const p = rule.source_path;
  if (rule.wildcard) {
    if (p === '/') return `^${host}(?!/\\.well-known/acme-challenge/)(/.*)$`;
    return `^${host}${escapeRegex(p)}([/?].*)?$`;
  }
  if (p === '/') return `^${host}/(?:\\?.*)?$`;
  return `^${host}${escapeRegex(p)}/?(?:\\?.*)?$`;
}

/** Order rules most-specific first: longer path, exact before wildcard, explicit www before both. */
export function sortRules<T extends Pick<RedirectRow, 'id' | 'source_path' | 'wildcard' | 'www_handling'>>(rules: T[]): T[] {
  return [...rules].sort(
    (a, b) =>
      b.source_path.length - a.source_path.length ||
      a.wildcard - b.wildcard ||
      Number(a.www_handling === 'both') - Number(b.www_handling === 'both') ||
      a.id - b.id,
  );
}

function targetExpr(rule: Pick<RedirectRow, 'destination' | 'wildcard'>): string {
  const dest = rule.destination;
  const base = dest.startsWith('/') ? `$scheme://$host${dest}` : dest;
  if (!rule.wildcard) return base;
  return `${base.replace(/\/+$/, '')}$1`;
}

/** nginx server-level directives for the redirect rules of one site (site + alias domains). */
export function renderRedirects(rules: RedirectRow[], domains: Pick<DomainRow, 'id' | 'name' | 'type'>[]): string[] {
  const byId = new Map(domains.map((d) => [d.id, d]));
  const active = sortRules(rules.filter((r) => r.enabled && byId.has(r.domain_id)));
  if (!active.length) return [];
  const out = ['# redirects (managed by Krevia Panel)', 'set $kp_u "$host$request_uri";'];
  for (const r of active) {
    const d = byId.get(r.domain_id)!;
    out.push(`if ($kp_u ~ "${ruleRegex(r, d)}") { return ${r.status_code} "${targetExpr(r)}"; }`);
  }
  return out;
}

export interface MatchResult {
  rule: RedirectRow;
  location: string;
}

/** Evaluate rules the way nginx would. `host` must be lowercase, `uri` is the raw request URI. */
export function matchRedirect(
  rules: RedirectRow[],
  domains: Pick<DomainRow, 'id' | 'name' | 'type'>[],
  host: string,
  uri: string,
  scheme = 'http',
): MatchResult | null {
  const byId = new Map(domains.map((d) => [d.id, d]));
  const subject = `${host.toLowerCase()}${uri}`;
  for (const r of sortRules(rules.filter((x) => x.enabled && byId.has(x.domain_id)))) {
    const m = new RegExp(ruleRegex(r, byId.get(r.domain_id)!)).exec(subject);
    if (!m) continue;
    const rel = r.destination.startsWith('/');
    const base = rel ? `${scheme}://${host}${r.destination}` : r.destination;
    return { rule: r, location: r.wildcard ? `${base.replace(/\/+$/, '')}${m[1] ?? ''}` : base };
  }
  return null;
}

/** Reject rules that obviously loop (destination == source on the same host). */
export function assertNoLoop(domain: Pick<DomainRow, 'name'>, rule: { source_path: string; wildcard: boolean }, dest: NormalizedDestination) {
  let host = domain.name;
  let path = '/';
  if (dest.relative) path = dest.value.split(/[?#]/)[0];
  else {
    const u = new URL(dest.value);
    host = u.hostname.replace(/^www\./, '');
    path = u.pathname;
  }
  const same = host === domain.name || host === `www.${domain.name}`;
  if (!same) return;
  const src = rule.source_path;
  const loops = rule.wildcard ? path === src || path.startsWith(src === '/' ? '/' : `${src}/`) : path.replace(/\/+$/, '') === src.replace(/\/+$/, '') || (src === '/' && path === '/');
  if (loops) {
    throw bad(
      'Pengalihan ini akan berputar tanpa henti karena tujuannya sama dengan sumbernya.',
      'This redirect would loop forever because the destination matches the source.',
      'destination',
    );
  }
}

export const REDIRECT_TYPES: Record<number, Msg> = {
  301: { id: 'Permanen (301)', en: 'Permanent (301)' },
  302: { id: 'Sementara (302)', en: 'Temporary (302)' },
  307: { id: 'Sementara, metode dipertahankan (307)', en: 'Temporary, keeps method (307)' },
  308: { id: 'Permanen, metode dipertahankan (308)', en: 'Permanent, keeps method (308)' },
};
