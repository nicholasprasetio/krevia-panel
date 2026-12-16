/**
 * Web server composer: renders one Nginx server block per site (primary, addon and
 * subdomain; alias domains are folded into their parent's server_name) plus one PHP-FPM
 * pool per account and PHP version. Feature modules plug in via contributors:
 *
 *   registerVhostContributor('ip-blocker', (ctx) => ({ server: ['deny 1.2.3.4;'] }))
 *   registerVhostContributor('apps', (ctx) => ctx.domain.id === 5 ? { rootLocation: 'location / { proxy_pass ...; }' } : null)
 *   registerPoolContributor('php-ini', (account, version) => ['php_admin_value[memory_limit] = 256M'])
 *   registerSslProvider((domain) => ({ cert: '/etc/krevia/ssl/x/fullchain.pem', key: '...' }) | null)
 *
 * After changing anything that affects a site call rebuildSite(domainId) or rebuildAccount(accountId).
 * Writes are validated with `nginx -t` and rolled back on failure.
 *
 * HTTPS server blocks get security headers from security-headers.ts (not a contributor, so a suspended
 * site still gets them). Hand-edited lines in the vhost file are replaced on every rebuild; extra
 * add_header directives belong in /etc/nginx/snippets/krevia-site/<domain>.conf.
 */
import path from 'node:path';
import { config } from '../config.ts';
import { all, get, json } from './db.ts';
import { HttpError } from './http.ts';
import { escapeHtml } from './notify.ts';
import { inheritSecurityHeaders, securityHeadersFor } from './security-headers.ts';
import { getSetting, type ServerSettings } from './settings.ts';
import { sys } from './system.ts';
import type { AccountRow, DomainRow } from './types.ts';

export const NGINX_SITES = '/etc/nginx/sites-enabled';
export const LOG_DIR = '/var/log/krevia/domains';
/** Shared ACME HTTP-01 webroot (written by acme.sh as root; never inside a customer home). */
export const ACME_WEBROOT = '/var/lib/krevia-acme';

/**
 * TLS listen lines with HTTP/2 for one port: `http2 on;` on nginx >= 1.25.1, the `http2` listen parameter on older
 * nginx (Ubuntu 24.04 ships 1.24, which rejects the directive; config.nginxHttp2Listen comes from the installer).
 */
export function tlsListen(port: number | string = 443): string[] {
  return config.nginxHttp2Listen
    ? [`listen ${port} ssl http2;`, `listen [::]:${port} ssl http2;`]
    : [`listen ${port} ssl;`, `listen [::]:${port} ssl;`, 'http2 on;'];
}

export interface VhostContext {
  account: AccountRow;
  /** the site (primary/addon/subdomain) */
  domain: DomainRow;
  /** alias domains served by this site */
  aliases: DomainRow[];
  serverNames: string[];
  /** absolute server path of the document root */
  docroot: string;
  home: string;
  phpVersion: string;
  phpSocket: string;
  ssl: { cert: string; key: string } | null;
  suspended: boolean;
  settings: Record<string, any>;
}

export interface VhostFragment {
  /** directives inside every server {} block of the site */
  server?: string[];
  /** extra location blocks (placed before the default location /) */
  locations?: string[];
  /** replaces the default `location / { try_files ... }` (e.g. reverse proxy) */
  rootLocation?: string;
  /** disable PHP handling for this site (static or proxied apps) */
  disablePhp?: boolean;
  /** directives only for the plain-HTTP server block */
  httpOnly?: string[];
  /** directives at http{} level, written above the server blocks (map, upstream, limit_req_zone) */
  top?: string[];
}

export type VhostContributor = (ctx: VhostContext) => VhostFragment | null | undefined | void;
export type PoolContributor = (account: AccountRow, phpVersion: string) => string[] | null | undefined | void;
export type SslProvider = (domain: DomainRow) => { cert: string; key: string } | null | undefined;

const vhostContributors: { name: string; order: number; fn: VhostContributor }[] = [];
const poolContributors: { name: string; fn: PoolContributor }[] = [];
let sslProvider: SslProvider = () => null;

export function registerVhostContributor(name: string, fn: VhostContributor, order = 100) {
  const i = vhostContributors.findIndex((c) => c.name === name);
  if (i >= 0) vhostContributors.splice(i, 1);
  vhostContributors.push({ name, order, fn });
  vhostContributors.sort((a, b) => a.order - b.order);
}

export function registerPoolContributor(name: string, fn: PoolContributor) {
  const i = poolContributors.findIndex((c) => c.name === name);
  if (i >= 0) poolContributors.splice(i, 1);
  poolContributors.push({ name, fn });
}

export function registerSslProvider(fn: SslProvider) {
  sslProvider = fn;
}

export function siteConfPath(domain: string) {
  return `${NGINX_SITES}/kp-${domain}.conf`;
}

export function poolConfPath(username: string, version: string) {
  return `/etc/php/${version}/fpm/pool.d/kp-${username}.conf`;
}

export function phpSocketPath(username: string, version: string) {
  return `/run/php/kp-${username}-${version}.sock`;
}

export function accessLogPath(domain: string) {
  return `${LOG_DIR}/${domain}.access.log`;
}

export function errorLogPath(domain: string) {
  return `${LOG_DIR}/${domain}.error.log`;
}

export function phpVersionFor(account: AccountRow, domain: DomainRow): string {
  const s = getSetting<ServerSettings>('server');
  return domain.php_version || account.php_version || s.default_php;
}

export function docrootOf(account: AccountRow, domain: DomainRow): string {
  const rel = (domain.document_root || 'public_html').replace(/^\/+/, '');
  return path.posix.join(account.home_dir, rel);
}

/** The site a domain is served by (aliases are served by their parent). */
export function siteOf(domain: DomainRow): DomainRow {
  if (domain.type === 'alias' && domain.parent_id) {
    return get<DomainRow>('SELECT * FROM domains WHERE id = ?', domain.parent_id) ?? domain;
  }
  return domain;
}

function buildContext(account: AccountRow, domain: DomainRow): VhostContext {
  const aliases = all<DomainRow>(`SELECT * FROM domains WHERE parent_id = ? AND type = 'alias' ORDER BY name`, domain.id);
  const names = new Set<string>();
  const add = (d: DomainRow) => {
    names.add(d.name);
    if (d.type !== 'subdomain') names.add(`www.${d.name}`);
  };
  add(domain);
  aliases.forEach(add);
  const phpVersion = phpVersionFor(account, domain);
  return {
    account,
    domain,
    aliases,
    serverNames: [...names],
    docroot: docrootOf(account, domain),
    home: account.home_dir,
    phpVersion,
    phpSocket: phpSocketPath(account.username, phpVersion),
    ssl: domain.ssl_enabled ? (sslProvider(domain) ?? null) : null,
    suspended: account.status === 'suspended',
    settings: json(domain.settings, {}),
  };
}

const indent = (lines: string[], n = 1) => lines.flatMap((l) => l.split('\n')).map((l) => (l ? '    '.repeat(n) + l : l));

/**
 * Text that is safe inside a single-quoted nginx string: HTML-escaped first (names are user/admin data), then no
 * dollar sign (nginx expands variables in return bodies), no backslash/quote and no control characters or line breaks.
 * Braces and semicolons are harmless inside the quotes.
 */
export function nginxHtmlText(raw: string): string {
  return escapeHtml(String(raw))
    .replace(/[\x00-\x1f\x7f\s]+/g, ' ')
    .replace(/\\/g, '&#92;')
    .replace(/\$/g, '&#36;')
    .replace(/'/g, '&#39;');
}

export function suspendedBody(ctx: VhostContext): string[] {
  const b = getSetting('branding');
  const html = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Akun ditangguhkan</title></head><body style="font-family:system-ui,sans-serif;background:#f4f6fa;color:#17263a;display:grid;place-items:center;min-height:100vh;margin:0"><div style="text-align:center;max-width:480px;padding:24px"><h1>Website sementara tidak tersedia</h1><p>Akun hosting untuk ${nginxHtmlText(ctx.domain.name)} sedang ditangguhkan. Pemilik website dapat menghubungi ${nginxHtmlText(b.company_name)}.</p><p style="color:#5b6b7f">This website is temporarily unavailable.</p></div></body></html>`;
  return [`location / {`, `    default_type text/html;`, `    return 503 '${html}';`, `}`];
}

/** Render the complete nginx config file for a site. */
export function renderSite(ctx: VhostContext): string {
  const frags: VhostFragment[] = [];
  if (!ctx.suspended) {
    for (const c of vhostContributors) {
      try {
        const f = c.fn(ctx);
        if (f) frags.push(f);
      } catch (err) {
        console.error(`[webserver] contributor ${c.name} failed`, err);
      }
    }
  }
  const top = frags.flatMap((f) => f.top ?? []);
  const serverExtra = frags.flatMap((f) => f.server ?? []);
  const locations = frags.flatMap((f) => f.locations ?? []);
  const httpOnly = frags.flatMap((f) => f.httpOnly ?? []);
  const rootLocation = [...frags].reverse().find((f) => f.rootLocation)?.rootLocation;
  const disablePhp = frags.some((f) => f.disablePhp);
  const d = ctx.domain;
  const sec = ctx.ssl
    ? securityHeadersFor({ domainId: d.id, domainName: d.name, forceHttps: !!d.force_https, settings: ctx.settings })
    : null;
  if (sec?.top.length) top.push(...sec.top);

  const pushServer = (lines: string[]) => {
    out.push('server {');
    // join/split so a multi-line location string is scanned the same way indent() would flatten it
    out.push(...indent(inheritSecurityHeaders(lines.join('\n')).split('\n')));
    out.push('}');
  };

  const wwwRedirect: string[] = [];
  if (d.type !== 'subdomain') {
    for (const name of [d.name, ...ctx.aliases.map((a) => a.name)]) {
      if (d.www_mode === 'www') wwwRedirect.push(`if ($host = ${name}) { return 301 $scheme://www.${name}$request_uri; }`);
      if (d.www_mode === 'non-www') wwwRedirect.push(`if ($host = www.${name}) { return 301 $scheme://${name}$request_uri; }`);
    }
  }

  const body: string[] = ctx.suspended
    ? suspendedBody(ctx)
    : [
        `root ${ctx.docroot};`,
        // a tenant symlink to another tenant's file (wp-config.php ...) must not be served by nginx (www-data can read
        // every docroot): follow a link only when the link and its target have the same owner
        `disable_symlinks if_not_owner from=$document_root;`,
        `index index.php index.html index.htm;`,
        `client_max_body_size 256m;`,
        ...wwwRedirect,
        ...serverExtra,
        `location ~ /\\.(?!well-known) { deny all; }`,
        `location ~* /(?:uploads|files)/.*\\.php$ { deny all; }`,
        ...locations,
        rootLocation ?? `location / {\n    try_files $uri $uri/ ${disablePhp ? '=404' : '/index.php?$args'};\n}`,
        ...(disablePhp
          ? []
          : [
              `location ~ \\.php$ {`,
              `    try_files $uri =404;`,
              `    fastcgi_split_path_info ^(.+\\.php)(/.+)$;`,
              `    fastcgi_pass unix:${ctx.phpSocket};`,
              `    fastcgi_index index.php;`,
              `    include fastcgi_params;`,
              `    fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;`,
              `    fastcgi_param DOCUMENT_ROOT $realpath_root;`,
              `    fastcgi_param HTTPS $https if_not_empty;`,
              `    fastcgi_read_timeout 300;`,
              `}`,
            ]),
        `location ~* \\.(?:css|js|mjs|jpg|jpeg|gif|png|webp|avif|svg|ico|woff2?|ttf|eot|mp4|webm)$ {`,
        `    expires 30d;`,
        `    access_log off;`,
        `    try_files $uri =404;`,
        `}`,
      ];

  const common = [
    `server_name ${ctx.serverNames.join(' ')};`,
    `access_log ${accessLogPath(d.name)} combined;`,
    `error_log ${errorLogPath(d.name)} warn;`,
  ];

  const out: string[] = [
    `# Managed by Krevia Panel — manual changes will be overwritten.`,
    `# account=${ctx.account.username} site=${d.name} type=${d.type}`,
    ...top,
    '',
  ];
  const httpLines = ['listen 80;', 'listen [::]:80;', ...common, ...httpOnly, `location ^~ /.well-known/acme-challenge/ { root ${ACME_WEBROOT}; default_type text/plain; }`];
  if (ctx.ssl && d.force_https && !ctx.suspended) httpLines.push(`location / { return 301 https://$host$request_uri; }`);
  else httpLines.push(...body);
  pushServer(httpLines);

  if (ctx.ssl) {
    out.push('');
    pushServer([
      ...tlsListen(443),
      ...common,
      `ssl_certificate ${ctx.ssl.cert};`,
      `ssl_certificate_key ${ctx.ssl.key};`,
      'ssl_protocols TLSv1.2 TLSv1.3;',
      'ssl_prefer_server_ciphers off;',
      'ssl_session_cache shared:KPSSL:10m;',
      'ssl_session_timeout 1d;',
      ...(sec?.server ?? []),
      ...body,
    ]);
  }
  return out.join('\n') + '\n';
}

/** Render the PHP-FPM pool for an account and PHP version. */
export function renderPool(account: AccountRow, version: string): string {
  const home = account.home_dir;
  const extra = poolContributors.flatMap((c) => {
    try {
      return c.fn(account, version) ?? [];
    } catch (err) {
      console.error(`[webserver] pool contributor ${c.name} failed`, err);
      return [];
    }
  });
  return [
    `; Managed by Krevia Panel — account ${account.username}, PHP ${version}`,
    `[kp-${account.username}]`,
    `user = ${account.username}`,
    `group = ${account.username}`,
    `listen = ${phpSocketPath(account.username, version)}`,
    `listen.owner = www-data`,
    `listen.group = www-data`,
    `listen.mode = 0660`,
    `pm = ondemand`,
    `pm.max_children = 10`,
    `pm.process_idle_timeout = 30s`,
    `pm.max_requests = 500`,
    `chdir = /`,
    `php_admin_value[open_basedir] = ${home}/:/tmp/:/usr/share/php/:/dev/urandom`,
    `php_admin_value[upload_tmp_dir] = ${home}/tmp`,
    `php_admin_value[session.save_path] = ${home}/tmp`,
    `php_admin_value[sys_temp_dir] = ${home}/tmp`,
    `php_admin_value[error_log] = ${home}/logs/php-error.log`,
    `php_admin_flag[log_errors] = on`,
    `php_admin_value[disable_functions] = exec,passthru,shell_exec,system,proc_open,popen,show_source,pcntl_exec`,
    ...extra,
    '',
  ].join('\n');
}

async function nginxTestAndReload(accountId: number | null) {
  const test = await sys.exec('nginx', ['-t'], {
    allowFail: true,
    accountId,
    simulate: () => ({ stderr: 'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful' }),
  });
  if (test.code !== 0) return test;
  await sys.service('nginx', 'reload', { accountId });
  return test;
}

/** Write a set of files, test nginx, and roll back if the test fails. */
async function writeWithRollback(files: { path: string; content: string }[], removals: string[], accountId: number | null) {
  const backups = new Map<string, string | null>();
  for (const f of [...files.map((x) => x.path), ...removals]) backups.set(f, await sys.readFile(f));
  for (const f of files) await sys.writeFile(f.path, f.content, { mode: 0o644 });
  for (const r of removals) await sys.remove(r);
  const test = await nginxTestAndReload(accountId);
  if (test.code !== 0) {
    for (const [p, prev] of backups) {
      if (prev === null) await sys.remove(p);
      else await sys.writeFile(p, prev);
    }
    throw new HttpError(500, 'webserver_config', {
      id: `Konfigurasi web server ditolak Nginx, perubahan dibatalkan: ${test.stderr.slice(0, 400)}`,
      en: `Nginx rejected the configuration; changes were rolled back: ${test.stderr.slice(0, 400)}`,
    });
  }
}

/** PHP versions used by the account's sites. */
function phpVersionsInUse(account: AccountRow): string[] {
  const sites = all<DomainRow>(`SELECT * FROM domains WHERE account_id = ? AND type != 'alias'`, account.id);
  return [...new Set(sites.map((d) => phpVersionFor(account, d)))];
}

/** (Re)write PHP-FPM pools for an account; removes pools of versions no longer used. */
export async function rebuildPools(account: AccountRow) {
  const s = getSetting<ServerSettings>('server');
  const inUse = new Set(phpVersionsInUse(account));
  for (const v of s.php_versions) {
    const file = poolConfPath(account.username, v);
    if (inUse.has(v)) {
      await sys.writeFile(file, renderPool(account, v), { mode: 0o644 });
      await sys.service(`php${v}-fpm`, 'reload', { accountId: account.id, allowFail: true });
    } else if (await sys.exists(file)) {
      await sys.remove(file);
      await sys.service(`php${v}-fpm`, 'reload', { accountId: account.id, allowFail: true });
    }
  }
}

/** Re-render and apply the nginx config of one site (or the parent site of an alias). */
export async function rebuildSite(domainId: number) {
  const domain = get<DomainRow>('SELECT * FROM domains WHERE id = ?', domainId);
  if (!domain) return;
  const site = siteOf(domain);
  const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', site.account_id);
  if (!account) return;
  await sys.mkdir(LOG_DIR, { mode: 0o750 }); // root:adm, tenants must not read each other's access logs
  const ctx = buildContext(account, site);
  await writeWithRollback([{ path: siteConfPath(site.name), content: renderSite(ctx) }], [], account.id);
}

/** Re-render every site and PHP pool of an account. */
export async function rebuildAccount(accountId: number) {
  const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', accountId);
  if (!account) return;
  await sys.mkdir(LOG_DIR, { mode: 0o750 }); // root:adm, tenants must not read each other's access logs
  const sites = all<DomainRow>(`SELECT * FROM domains WHERE account_id = ? AND type != 'alias' ORDER BY id`, accountId);
  await rebuildPools(account);
  await writeWithRollback(
    sites.map((d) => ({ path: siteConfPath(d.name), content: renderSite(buildContext(account, d)) })),
    [],
    account.id,
  );
}

/** Remove the nginx config of a site (when a domain is deleted). */
export async function removeSite(domainName: string, accountId: number | null) {
  const file = siteConfPath(domainName);
  if (await sys.exists(file)) await writeWithRollback([], [file], accountId);
}

/** Remove all web server config of an account (termination). */
export async function removeAccountWeb(account: AccountRow) {
  const sites = all<DomainRow>(`SELECT * FROM domains WHERE account_id = ? AND type != 'alias'`, account.id);
  const removals: string[] = [];
  for (const d of sites) if (await sys.exists(siteConfPath(d.name))) removals.push(siteConfPath(d.name));
  if (removals.length) await writeWithRollback([], removals, account.id);
  const s = getSetting<ServerSettings>('server');
  for (const v of s.php_versions) {
    const file = poolConfPath(account.username, v);
    if (await sys.exists(file)) {
      await sys.remove(file);
      await sys.service(`php${v}-fpm`, 'reload', { accountId: account.id, allowFail: true });
    }
  }
}

/** Preview the generated config of a site without applying it (for the UI). */
export function previewSite(domainId: number): string | null {
  const domain = get<DomainRow>('SELECT * FROM domains WHERE id = ?', domainId);
  if (!domain) return null;
  const site = siteOf(domain);
  const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', site.account_id);
  if (!account) return null;
  return renderSite(buildContext(account, site));
}
