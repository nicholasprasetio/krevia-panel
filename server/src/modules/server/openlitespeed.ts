/**
 * OpenLiteSpeed (free/open-source) integration & Web Server Engine switcher (Nginx <-> OpenLiteSpeed).
 *
 * - Keeps Nginx as the default active engine on ports 80/443/2087 unless explicitly switched.
 * - Generates valid OpenLiteSpeed vhost configs (vhconf.conf) and main httpd_config.conf from Krevia DB
 *   (domains, aliases, SSL certs, PHP/lsphp handlers, Node/Python reverse proxies, redirects, custom error pages, LSCache).
 * - Safe engine switching: validates target config first, switches services, runs local health check, and
 *   automatically rolls back to the previous engine if startup or health check fails.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { all, get } from '../../core/db.ts';
import { badRequest, conflict, HttpError, pickMsg, type Locale } from '../../core/http.ts';
import { getSetting, patchSetting, registerSettingDefaults, setSetting, type ServerSettings } from '../../core/settings.ts';
import { allowCommands, sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { zBool } from '../../core/validators.ts';
import { accessLogPath, ACME_WEBROOT, docrootOf, errorLogPath } from '../../core/webserver.ts';
import { applyFiles, boolOf, intIn, m, serial, tail } from './common.ts';
import { testNginx } from './nginx.ts';

export const OLS_BIN = '/usr/local/lsws/bin/openlitespeed';
export const OLS_CTRL = '/usr/local/lsws/bin/lswsctrl';
export const OLS_ROOT = '/usr/local/lsws';
export const OLS_MAIN = '/usr/local/lsws/conf/httpd_config.conf';
export const OLS_MAIN_BACKUP = '/usr/local/lsws/conf/httpd_config.conf.krevia-orig';
export const OLS_VHOSTS_DIR = '/usr/local/lsws/conf/vhosts';
export const OLS_CACHE_DIRS = ['/tmp/lshttpd/cachedata', '/usr/local/lsws/cachedata'];
export const OLS_UNIT = 'lshttpd';
const MARKER = '# Managed by Krevia Panel';

allowCommands([OLS_BIN, OLS_CTRL, 'systemctl', 'nginx', 'curl']);

export type WebServerEngine = 'nginx' | 'openlitespeed';

export interface OlsSettings {
  enable_lscache: boolean;
  lscache_ttl: number;
  enable_gzip: boolean;
  gzip_level: number;
  enable_brotli: boolean;
  brotli_level: number;
  enable_http3: boolean;
  max_connections: number;
  keep_alive_timeout: number;
  webadmin_enabled: boolean;
  default_lsphp: string;
}

export const OLS_DEFAULTS: OlsSettings = {
  enable_lscache: true,
  lscache_ttl: 3600,
  enable_gzip: true,
  gzip_level: 6,
  enable_brotli: true,
  brotli_level: 4,
  enable_http3: true,
  max_connections: 10000,
  keep_alive_timeout: 5,
  webadmin_enabled: false,
  default_lsphp: 'lsphp84',
};
registerSettingDefaults<OlsSettings>('server_ols', OLS_DEFAULTS);

export const olsSettings = (): OlsSettings => ({
  ...OLS_DEFAULTS,
  ...getSetting<Partial<OlsSettings>>('server_ols'),
});

export const olsPatchSchema = z.object({
  enable_lscache: zBool.optional(),
  lscache_ttl: intIn(60, 86400).optional(),
  enable_gzip: zBool.optional(),
  gzip_level: intIn(1, 9).optional(),
  enable_brotli: zBool.optional(),
  brotli_level: intIn(1, 11).optional(),
  enable_http3: zBool.optional(),
  max_connections: intIn(100, 100000).optional(),
  keep_alive_timeout: intIn(1, 120).optional(),
  webadmin_enabled: zBool.optional(),
  default_lsphp: z.string().regex(/^lsphp\d{2}$/, 'Format versi LSPHP tidak valid (contoh: lsphp84). / Invalid LSPHP version (e.g. lsphp84).').optional(),
});

export const switchEngineSchema = z.object({
  engine: z.enum(['nginx', 'openlitespeed']),
  confirm: zBool,
});

export const engineActionSchema = z.object({
  action: z.enum(['reload', 'restart']),
});

export interface OlsSiteInput {
  domain: string;
  aliases: string[];
  docroot: string;
  home: string;
  username: string;
  suspended: boolean;
  forceHttps: boolean;
  wwwMode: string;
  ssl: { cert: string; key: string } | null;
  proxyPort: number | null;
  proxyAppName: string | null;
  redirects: { source_path: string; destination: string; status_code: number; wildcard: number; www_handling: string }[];
  errorPages: { code: number; path: string }[];
  accessLog: string;
  errorLog: string;
}

/** Detect installed lsphp binaries on the server (or simulated ones in test mode). */
export function detectLsphpVersions(): string[] {
  if (sys.isSim) return ['lsphp84', 'lsphp83'];
  try {
    const entries = fs.readdirSync(OLS_ROOT);
    return entries
      .filter((e) => /^lsphp\d{2}$/.test(e) && fs.existsSync(path.posix.join(OLS_ROOT, e, 'bin/lsphp')))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

function tableExists(name: string): boolean {
  const row = get<{ name: string }>(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, name);
  return !!row;
}

/** Collect all Krevia hosting sites from the SQLite database for OLS config rendering. */
export function collectOlsSites(): OlsSiteInput[] {
  const domains = all<DomainRow>(
    `SELECT d.* FROM domains d
     JOIN accounts a ON a.id = d.account_id
     WHERE d.type != 'alias' AND a.status != 'provisioning'
     ORDER BY d.name`,
  );
  const hasApps = tableExists('devtools_apps');
  const hasRedirects = tableExists('domain_redirects');
  const hasErrorPages = tableExists('files_error_pages');
  const hasSsl = tableExists('ssl_certs');

  const out: OlsSiteInput[] = [];
  for (const d of domains) {
    const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', d.account_id);
    if (!account) continue;
    const aliasRows = all<DomainRow>(
      `SELECT * FROM domains WHERE parent_id = ? AND type = 'alias' ORDER BY name`,
      d.id,
    );
    const aliases = aliasRows.map((a) => a.name);
    const docroot = docrootOf(account, d);

    // SSL cert paths (standard Krevia SSL layout)
    const certPath = `/etc/krevia/ssl/${d.name}/fullchain.pem`;
    const keyPath = `/etc/krevia/ssl/${d.name}/privkey.pem`;
    let ssl: { cert: string; key: string } | null = null;
    if (sys.isSim && hasSsl) {
      const certRow = get<{ id: number }>(
        `SELECT id FROM ssl_certs WHERE scope = 'domain' AND name = ?`,
        d.name,
      );
      if (certRow) ssl = { cert: certPath, key: keyPath };
    } else if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
      ssl = { cert: certPath, key: keyPath };
    }

    // Active reverse-proxied Node/Python app on this domain
    let proxyPort: number | null = null;
    let proxyAppName: string | null = null;
    if (hasApps) {
      const app = get<{ name: string; port: number }>(
        `SELECT name, port FROM devtools_apps WHERE domain_id = ? AND enabled = 1 ORDER BY id DESC LIMIT 1`,
        d.id,
      );
      if (app && app.port) {
        proxyPort = app.port;
        proxyAppName = app.name;
      }
    }

    // Domain redirects
    const redirects = hasRedirects
      ? all<{ source_path: string; destination: string; status_code: number; wildcard: number; www_handling: string }>(
          `SELECT source_path, destination, status_code, wildcard, www_handling
           FROM domain_redirects WHERE domain_id = ? AND enabled = 1 ORDER BY id`,
          d.id,
        )
      : [];

    // Custom error pages
    const errorPages = hasErrorPages
      ? all<{ code: number }>(
          `SELECT code FROM files_error_pages WHERE domain_id = ? ORDER BY code`,
          d.id,
        ).map((e) => ({ code: e.code, path: `/.krevia-errors/${e.code}.html` }))
      : [];

    out.push({
      domain: d.name,
      aliases,
      docroot,
      home: account.home_dir,
      username: account.username,
      suspended: account.status === 'suspended',
      forceHttps: !!d.force_https,
      wwwMode: d.www_mode || 'both',
      ssl,
      proxyPort,
      proxyAppName,
      redirects,
      errorPages,
      accessLog: accessLogPath(d.name),
      errorLog: errorLogPath(d.name),
    });
  }
  return out;
}

function safeVhName(domain: string): string {
  return `kp-${domain.replace(/[^a-zA-Z0-9.-]/g, '_')}`;
}

function escapeRewriteTarget(dest: string): string {
  return dest.replace(/[\r\n\s]+/g, '');
}

/** Render a single site's OpenLiteSpeed vhconf.conf. */
export function renderOlsVhost(site: OlsSiteInput, s: OlsSettings, lsphpName: string): string {
  const lines: string[] = [
    `${MARKER} (OpenLiteSpeed vhost for ${site.domain}) — do not edit by hand.`,
    `docRoot                   ${site.docroot}`,
    `enableGzip                ${s.enable_gzip ? 1 : 0}`,
    `enableBr                  ${s.enable_brotli ? 1 : 0}`,
    '',
    'index {',
    '  useServer               0',
    '  indexFiles              index.php, index.html, index.htm',
    '}',
    '',
    `errorlog ${site.errorLog} {`,
    '  useServer               0',
    '  logLevel                WARN',
    '  rollingSize             10M',
    '}',
    '',
    `accesslog ${site.accessLog} {`,
    '  useServer               0',
    '  rollingSize             10M',
    '  keepDays                30',
    '  compressArchive         1',
    '}',
    '',
  ];

  for (const ep of site.errorPages) {
    lines.push(`errorpage ${ep.code} {`);
    lines.push(`  url                     ${ep.path}`);
    lines.push('}');
    lines.push('');
  }

  // ACME HTTP-01 challenge context
  lines.push('context /.well-known/acme-challenge/ {');
  lines.push(`  location                ${ACME_WEBROOT}/.well-known/acme-challenge/`);
  lines.push('  allowBrowse             1');
  lines.push('  rewrite {');
  lines.push('    enable                0');
  lines.push('  }');
  lines.push('}');
  lines.push('');

  if (site.proxyPort) {
    const extName = `kp_app_${site.domain.replace(/[^a-zA-Z0-9]/g, '_')}`;
    lines.push(`extprocessor ${extName} {`);
    lines.push('  type                    proxy');
    lines.push(`  address                 127.0.0.1:${site.proxyPort}`);
    lines.push('  maxConns                100');
    lines.push('  pcKeepAliveTimeout      60');
    lines.push('  initTimeout             60');
    lines.push('  retryTimeout            0');
    lines.push('  respBuffer              0');
    lines.push('}');
    lines.push('');
    lines.push('context / {');
    lines.push('  type                    proxy');
    lines.push(`  handler                 ${extName}`);
    lines.push('  addDefaultCharset       off');
    lines.push('}');
    lines.push('');
  } else {
    lines.push('scripthandler {');
    lines.push(`  add                     lsapi:${lsphpName} php`);
    lines.push('}');
    lines.push('');
  }

  // Rewrite rules: force HTTPS, www mode, domain redirects, and .htaccess support
  const rwRules: string[] = [];
  if (site.forceHttps && site.ssl) {
    rwRules.push('    RewriteCond %{HTTPS} !=on');
    rwRules.push('    RewriteCond %{REQUEST_URI} !^/\.well-known/acme-challenge/');
    rwRules.push('    RewriteRule ^(.*)$ https://%{HTTP_HOST}/$1 [R=301,L]');
  }
  if (site.wwwMode === 'www') {
    const esc = site.domain.replace(/\./g, '\\.');
    rwRules.push(`    RewriteCond %{HTTP_HOST} ^${esc}$ [NC]`);
    rwRules.push(`    RewriteRule ^(.*)$ https://www.${site.domain}/$1 [R=301,L]`);
  } else if (site.wwwMode === 'non_www') {
    const esc = site.domain.replace(/\./g, '\\.');
    rwRules.push(`    RewriteCond %{HTTP_HOST} ^www\.${esc}$ [NC]`);
    rwRules.push(`    RewriteRule ^(.*)$ https://${site.domain}/$1 [R=301,L]`);
  }
  for (const r of site.redirects) {
    const dest = escapeRewriteTarget(r.destination);
    if (!dest) continue;
    const src = (r.source_path || '/').replace(/^\/+/, '');
    if (r.www_handling === 'only_www') {
      rwRules.push('    RewriteCond %{HTTP_HOST} ^www\. [NC]');
    } else if (r.www_handling === 'no_www') {
      rwRules.push('    RewriteCond %{HTTP_HOST} !^www\. [NC]');
    }
    const escSrc = src.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
    if (r.wildcard) {
      rwRules.push(`    RewriteRule ^${escSrc}(.*)$ ${dest}$1 [R=${r.status_code},L]`);
    } else {
      rwRules.push(`    RewriteRule ^${escSrc}$ ${dest} [R=${r.status_code},L]`);
    }
  }

  lines.push('rewrite {');
  lines.push('  enable                  1');
  lines.push('  autoLoadHtaccess        1');
  if (rwRules.length) {
    lines.push('  rules                   <<<END_rules');
    lines.push(...rwRules);
    lines.push('  END_rules');
  }
  lines.push('}');
  lines.push('');

  // LSCache per-vhost directive
  lines.push('module cache {');
  lines.push(`  ls_enabled              ${s.enable_lscache ? 1 : 0}`);
  lines.push(`  enableCache             ${s.enable_lscache ? 1 : 0}`);
  lines.push(`  expireInSeconds         ${s.lscache_ttl}`);
  lines.push('}');
  lines.push('');

  if (site.ssl) {
    lines.push('vhssl {');
    lines.push(`  keyFile                 ${site.ssl.key}`);
    lines.push(`  certFile                ${site.ssl.cert}`);
    lines.push('  certChain               1');
    lines.push('  enableSpdy              15');
    lines.push('}');
    lines.push('');
  }

  return lines.join('\n');
}

/** Render the OpenLiteSpeed vhost for Krevia Panel (:2087) proxying to /run/krevia/panel.sock. */
export function renderOlsPanelVhost(): string {
  return [
    `${MARKER} (OpenLiteSpeed vhost for Krevia Panel :2087) — do not edit by hand.`,
    'docRoot                   /opt/krevia-panel/web/dist',
    'enableGzip                1',
    '',
    'extprocessor kp_panel_backend {',
    '  type                    proxy',
    '  address                 uds://run/krevia/panel.sock',
    '  maxConns                64',
    '  pcKeepAliveTimeout      60',
    '  initTimeout             60',
    '  retryTimeout            0',
    '  respBuffer              0',
    '}',
    '',
    'context / {',
    '  type                    proxy',
    '  handler                 kp_panel_backend',
    '  addDefaultCharset       off',
    '}',
    '',
    'vhssl {',
    '  keyFile                 /etc/krevia/ssl/_service/panel/privkey.pem',
    '  certFile                /etc/krevia/ssl/_service/panel/fullchain.pem',
    '  certChain               1',
    '  enableSpdy              15',
    '}',
    '',
  ].join('\n');
}

/** Render main /usr/local/lsws/conf/httpd_config.conf for Krevia Panel. */
export function renderOlsMain(s: OlsSettings, sites: OlsSiteInput[], installedLsphp: string[]): string {
  const srv = getSetting<ServerSettings>('server');
  const lsphpList = installedLsphp.length ? installedLsphp : [s.default_lsphp || 'lsphp84'];
  const activeLsphp = lsphpList.includes(s.default_lsphp) ? s.default_lsphp : lsphpList[0];

  const lines: string[] = [
    `${MARKER} (OpenLiteSpeed main config) — do not edit by hand.`,
    'workerVault               0',
    'workerUser                lswrkr',
    `serverName                ${srv.hostname || 'krevia'}`,
    'user                      www-data',
    'group                     www-data',
    'priority                  0',
    'autoRestart               1',
    'chrootPath                /',
    'enableChroot              0',
    'inMemBufSize              60M',
    'swappingDir               /tmp/lshttpd/swap',
    'autoFix503                1',
    'gracefulRestartTimeout    300',
    'mime                      conf/mime.properties',
    'showVersionNumber         0',
    `adminEmails               ${srv.admin_email || 'root@localhost'}`,
    'indexFiles                index.php, index.html, index.htm',
    `disableWebAdmin           ${s.webadmin_enabled ? 0 : 1}`,
    '',
    'errorlog logs/error.log {',
    '  logLevel                WARN',
    '  debugLevel              0',
    '  rollingSize             10M',
    '  enableStderrLog         1',
    '}',
    '',
    'accessLog logs/access.log {',
    '  rollingSize             10M',
    '  keepDays                30',
    '  compressArchive         1',
    '  logReferer              1',
    '  logUserAgent            1',
    '}',
    '',
    'expires {',
    '  enableExpires           1',
    '  expiresByType           image/*=A604800,text/css=A604800,application/x-javascript=A604800,application/javascript=A604800,font/*=A604800,application/x-font-ttf=A604800',
    '}',
    '',
    'tuning {',
    `  maxConnections          ${s.max_connections}`,
    `  maxSSLConnections       ${s.max_connections}`,
    '  connTimeout             300',
    '  maxKeepAliveReq         10000',
    '  smartKeepAlive          0',
    `  keepAliveTimeout        ${s.keep_alive_timeout}`,
    '  eventDispatcher         best',
    '  useSendfile             1',
    '  fileETag                28',
    '  maxReqURLLen            32768',
    '  maxReqHeaderSize        65536',
    '  maxReqBodySize          2047M',
    '  maxDynRespHeaderSize    32768',
    '  maxDynRespSize          2047M',
    `  enableGzipCompress      ${s.enable_gzip ? 1 : 0}`,
    `  enableDynGzipCompress   ${s.enable_gzip ? 1 : 0}`,
    `  gzipCompressLevel       ${s.gzip_level}`,
    `  gzipStaticCompressLevel ${s.gzip_level}`,
    `  enableBrCompress        ${s.enable_brotli ? s.brotli_level : 0}`,
    `  brStaticCompressLevel   ${s.enable_brotli ? s.brotli_level : 0}`,
    '  compressibleTypes       default',
    '  gzipAutoUpdateStatic    1',
    '  gzipMinFileSize         300',
    `  quicEnable              ${s.enable_http3 ? 1 : 0}`,
    '  quicShmDir              /dev/shm/ols',
    '}',
    '',
    'accessDenyDir {',
    '  dir                     /',
    '  dir                     /etc/*',
    '  dir                     /dev/*',
    '  dir                     conf/*',
    '  dir                     admin/conf/*',
    '}',
    '',
    'fileAccessControl {',
    '  followSymbolLink        1',
    '  checkSymbolLink         0',
    '  requiredPermissionMask  000',
    '  restrictedPermissionMask 000',
    '}',
    '',
    'module cache {',
    `  ls_enabled              ${s.enable_lscache ? 1 : 0}`,
    '  checkPrivateCache       1',
    '  checkPublicCache        1',
    '  maxCacheObjSize         10000000',
    '  maxStaleAge             200',
    '  qsCache                 1',
    '  reqCookieCache          1',
    '  respCookieCache         1',
    '  ignoreReqCacheCtrl      1',
    '  ignoreRespCacheCtrl     0',
    `  enableCache             ${s.enable_lscache ? 1 : 0}`,
    `  expireInSeconds         ${s.lscache_ttl}`,
    '  enablePrivateCache      0',
    '  privateExpireInSeconds  3600',
    '}',
    '',
  ];

  // LSPHP external processors
  for (const ver of lsphpList) {
    lines.push(`extprocessor ${ver} {`);
    lines.push('  type                    lsapi');
    lines.push(`  address                 uds://tmp/lshttpd/${ver}.sock`);
    lines.push('  maxConns                35');
    lines.push('  env                     PHP_LSAPI_CHILDREN=35');
    lines.push('  env                     LSAPI_AVOID_FORK=200M');
    lines.push('  initTimeout             60');
    lines.push('  retryTimeout            0');
    lines.push('  persistConn             1');
    lines.push('  pcKeepAliveTimeout      60');
    lines.push('  respBuffer              0');
    lines.push('  autoStart               1');
    lines.push(`  path                    ${OLS_ROOT}/${ver}/bin/lsphp`);
    lines.push('  backlog                 100');
    lines.push('  instances               1');
    lines.push('  extMaxIdleTime          300');
    lines.push('  priority                0');
    lines.push('  memSoftLimit            2047M');
    lines.push('  memHardLimit            2047M');
    lines.push('  procSoftLimit           1400');
    lines.push('  procHardLimit           1500');
    lines.push('}');
    lines.push('');
  }

  lines.push('scripthandler {');
  lines.push(`  add                     lsapi:${activeLsphp} php`);
  lines.push('}');
  lines.push('');

  // VirtualHost declarations
  for (const site of sites) {
    const vh = safeVhName(site.domain);
    lines.push(`virtualHost ${vh} {`);
    lines.push(`  vhRoot                  ${site.home}`);
    lines.push(`  configFile              ${OLS_VHOSTS_DIR}/${vh}/vhconf.conf`);
    lines.push('  allowSymbolLink         1');
    lines.push('  enableScript            1');
    lines.push('  restrained              1');
    lines.push('}');
    lines.push('');
  }

  // Krevia Panel virtual host
  lines.push('virtualHost kp-panel {');
  lines.push('  vhRoot                  /opt/krevia-panel/web');
  lines.push(`  configFile              ${OLS_VHOSTS_DIR}/kp-panel/vhconf.conf`);
  lines.push('  allowSymbolLink         1');
  lines.push('  enableScript            0');
  lines.push('  restrained              1');
  lines.push('}');
  lines.push('');

  // HTTP Listener (port 80)
  lines.push('listener HTTP {');
  lines.push('  address                 *:80');
  lines.push('  secure                  0');
  for (const site of sites) {
    const vh = safeVhName(site.domain);
    const hosts = [site.domain, `www.${site.domain}`, ...site.aliases, ...site.aliases.map((a) => `www.${a}`)].join(', ');
    lines.push(`  map                     ${vh} ${hosts}`);
  }
  lines.push('}');
  lines.push('');

  // HTTPS Listener (port 443)
  const sslSites = sites.filter((x) => x.ssl);
  lines.push('listener HTTPS {');
  lines.push('  address                 *:443');
  lines.push('  secure                  1');
  lines.push('  keyFile                 /etc/krevia/ssl/_service/panel/privkey.pem');
  lines.push('  certFile                /etc/krevia/ssl/_service/panel/fullchain.pem');
  lines.push('  certChain               1');
  lines.push(`  enableSpdy              ${s.enable_http3 ? 15 : 3}`);
  for (const site of sslSites) {
    const vh = safeVhName(site.domain);
    const hosts = [site.domain, `www.${site.domain}`, ...site.aliases, ...site.aliases.map((a) => `www.${a}`)].join(', ');
    lines.push(`  map                     ${vh} ${hosts}`);
  }
  lines.push('}');
  lines.push('');

  // Krevia Panel HTTPS Listener (port 2087)
  lines.push('listener KreviaPanel {');
  lines.push('  address                 *:2087');
  lines.push('  secure                  1');
  lines.push('  keyFile                 /etc/krevia/ssl/_service/panel/privkey.pem');
  lines.push('  certFile                /etc/krevia/ssl/_service/panel/fullchain.pem');
  lines.push('  certChain               1');
  lines.push('  enableSpdy              3');
  lines.push('  map                     kp-panel *');
  lines.push('}');
  lines.push('');

  return lines.join('\n');
}

async function serviceIsActive(unit: string, simDefault: boolean): Promise<boolean> {
  const r = await sys.exec('systemctl', ['is-active', unit], {
    allowFail: true,
    simulate: () => ({ stdout: simDefault ? 'active\n' : 'inactive\n', code: simDefault ? 0 : 3 }),
  });
  return r.stdout.trim() === 'active';
}

async function getNginxVersion(): Promise<{ installed: boolean; version: string }> {
  const r = await sys.exec('nginx', ['-v'], {
    allowFail: true,
    simulate: () => ({ stderr: 'nginx version: nginx/1.24.0 (Ubuntu)\n', code: 0 }),
  });
  const text = (r.stderr || r.stdout || '').trim();
  const mVer = /nginx\/([0-9.]+)/.exec(text);
  return { installed: r.code === 0 && !!mVer, version: mVer ? mVer[1] : text };
}

async function getOlsVersion(): Promise<{ installed: boolean; version: string }> {
  if (sys.isSim) return { installed: true, version: '1.9.6' };
  if (!sys.isSim && !fs.existsSync(OLS_BIN)) {
    return { installed: false, version: '' };
  }
  const r = await sys.exec(OLS_BIN, ['-v'], {
    allowFail: true,
    simulate: () => ({ stdout: 'LiteSpeed/1.9.6 Open (BUILD built: Dec 18 2026)\n\tmodule versions:\n\tlsquic 4.12.1\n\tcache 1.66\n', code: 0 }),
  });
  const text = (r.stdout || r.stderr || '').trim();
  const firstLine = text.split('\n')[0] || '';
  const mVer = /LiteSpeed\/([0-9.]+[^\s(]*)/.exec(firstLine);
  return { installed: r.code === 0 && !!firstLine, version: mVer ? mVer[1] : firstLine };
}

/** Test OpenLiteSpeed configuration syntax with `openlitespeed -t`. */
export async function testOlsConfig(): Promise<{ ok: boolean; output: string }> {
  if (!sys.isSim && !fs.existsSync(OLS_BIN)) {
    return { ok: false, output: 'OpenLiteSpeed is not installed.' };
  }
  const r = await sys.exec(OLS_BIN, ['-t'], {
    allowFail: true,
    simulate: () => ({ stdout: 'OpenLiteSpeed configuration test successful.\n', code: 0 }),
  });
  const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
  // OpenLiteSpeed 1.9.x exits 1 even when only benign [WARN] lines are printed (including on default config).
  // Treat config as valid if exit code is 0 or 1 and no [ERROR]/[FATAL]/fatal message appears.
  const low = out.toLowerCase(); const hasError = out.includes('[ERROR]') || out.includes('[FATAL]') || low.includes('must be an existing') || low.includes('syntax error') || low.includes('failed to parse') || low.includes('cannot open');
  const ok = (r.code === 0 || r.code === 1) && !hasError;
  return { ok, output: tail(out || 'OK', 40) };
}

/** Preview rendered OpenLiteSpeed httpd_config.conf and per-site vhconf.conf without writing to disk. */
export function previewOlsConfigs(patch: Partial<OlsSettings> = {}) {
  const next: OlsSettings = { ...olsSettings(), ...patch };
  const lsphp = detectLsphpVersions();
  const activeLsphp = lsphp.includes(next.default_lsphp) ? next.default_lsphp : (lsphp[0] || next.default_lsphp);
  const sites = collectOlsSites();
  const main = renderOlsMain(next, sites, lsphp);
  const vhosts = sites.map((site) => ({
    domain: site.domain,
    path: `${OLS_VHOSTS_DIR}/${safeVhName(site.domain)}/vhconf.conf`,
    content: renderOlsVhost(site, next, activeLsphp),
  }));
  return {
    main,
    panel: { path: `${OLS_VHOSTS_DIR}/kp-panel/vhconf.conf`, content: renderOlsPanelVhost() },
    vhosts,
  };
}

/** Write OpenLiteSpeed main config and all Krevia site vhconf.conf files, then validate with `openlitespeed -t`. */
export async function syncOlsVhosts(opts: { locale?: Locale; settingsOverride?: OlsSettings } = {}): Promise<{ synced: number; test: { ok: boolean; output: string } }> {
  return serial('openlitespeed', async () => {
    const s = opts.settingsOverride ?? olsSettings();
    const lsphp = detectLsphpVersions();
    const activeLsphp = lsphp.includes(s.default_lsphp) ? s.default_lsphp : (lsphp[0] || s.default_lsphp);
    const sites = collectOlsSites();

    // Backup original httpd_config.conf once if it exists and is not Krevia-managed
    if (!sys.isSim && fs.existsSync(OLS_MAIN) && !fs.existsSync(OLS_MAIN_BACKUP)) {
      const orig = fs.readFileSync(OLS_MAIN, 'utf8');
      if (!orig.includes(MARKER)) {
        fs.copyFileSync(OLS_MAIN, OLS_MAIN_BACKUP);
      }
    }

    const files: { path: string; content: string }[] = [
      { path: OLS_MAIN, content: renderOlsMain(s, sites, lsphp) },
      { path: `${OLS_VHOSTS_DIR}/kp-panel/vhconf.conf`, content: renderOlsPanelVhost() },
    ];
    for (const site of sites) {
      const vh = safeVhName(site.domain);
      files.push({
        path: `${OLS_VHOSTS_DIR}/${vh}/vhconf.conf`,
        content: renderOlsVhost(site, s, activeLsphp),
      });
    }

    const applied = await applyFiles(files, async () => {
      const t = await testOlsConfig();
      return { ok: t.ok, output: t.output };
    });
    if (!applied.ok) {
      throw badRequest(m(`Konfigurasi OpenLiteSpeed tidak valid: ${applied.output}`, `OpenLiteSpeed configuration is invalid: ${applied.output}`));
    }

    const test = await testOlsConfig();
    return { synced: sites.length, test };
  });
}

/** Update OpenLiteSpeed settings, sync configs, and reload OLS only if OLS is currently running. */
export async function applyOlsSettings(patch: z.infer<typeof olsPatchSchema>, opts: { locale?: Locale } = {}): Promise<OlsSettings> {
  const cur = olsSettings();
  const next: OlsSettings = {
    ...cur,
    ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
  };
  next.enable_lscache = boolOf(next.enable_lscache);
  next.enable_gzip = boolOf(next.enable_gzip);
  next.enable_brotli = boolOf(next.enable_brotli);
  next.enable_http3 = boolOf(next.enable_http3);
  next.webadmin_enabled = boolOf(next.webadmin_enabled);

  const olsInfo = await getOlsVersion();
  if (olsInfo.installed) {
    await syncOlsVhosts({ locale: opts.locale, settingsOverride: next });
    const olsRunning = await serviceIsActive(OLS_UNIT, getSetting<ServerSettings>('server').webserver === 'openlitespeed');
    if (olsRunning) {
      await sys.exec(OLS_CTRL, ['restart'], { allowFail: false, simulate: () => ({ stdout: 'OK\n' }) });
    }
  }
  setSetting('server_ols', next);
  return next;
}

/** Flush OpenLiteSpeed LSCache directories safely. */
export async function flushLscache(): Promise<{ cleared: number; dirs: string[] }> {
  if (sys.isSim) return { cleared: 0, dirs: OLS_CACHE_DIRS };
  let cleared = 0;
  for (const dir of OLS_CACHE_DIRS) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      const full = path.posix.join(dir, entry);
      fs.rmSync(full, { recursive: true, force: true });
      cleared++;
    }
  }
  return { cleared, dirs: OLS_CACHE_DIRS };
}

/** Safely switch active web server engine between Nginx and OpenLiteSpeed with automatic rollback on failure. */
export async function switchWebserver(target: WebServerEngine, opts: { locale?: Locale } = {}): Promise<{ active: WebServerEngine; rolled_back: boolean; message: string }> {
  return serial('webserver-switch', async () => {
    const srv = getSetting<ServerSettings>('server');
    const current: WebServerEngine = srv.webserver === 'openlitespeed' ? 'openlitespeed' : 'nginx';
    if (current === target) {
      return {
        active: current,
        rolled_back: false,
        message: pickMsg(m(`Server web sudah menggunakan ${target}.`, `Web server is already using ${target}.`), opts.locale ?? 'id'),
      };
    }

    // 1. Ensure target is installed & validate target configuration BEFORE touching live traffic
    if (target === 'openlitespeed') {
      const ols = await getOlsVersion();
      if (!ols.installed) {
        throw badRequest(m('OpenLiteSpeed belum terpasang di server ini.', 'OpenLiteSpeed is not installed on this server.'));
      }
      await syncOlsVhosts({ locale: opts.locale });
      const check = await testOlsConfig();
      if (!check.ok) {
        throw badRequest(m(`Konfigurasi OpenLiteSpeed tidak valid: ${check.output}`, `OpenLiteSpeed configuration is invalid: ${check.output}`));
      }
    } else {
      const ng = await getNginxVersion();
      if (!ng.installed) {
        throw badRequest(m('Nginx belum terpasang di server ini.', 'Nginx is not installed on this server.'));
      }
      const check = await testNginx();
      if (!check.ok) {
        throw badRequest(m(`Konfigurasi Nginx tidak valid: ${check.output}`, `Nginx configuration is invalid: ${check.output}`));
      }
    }

    const fromUnit = current === 'nginx' ? 'nginx' : OLS_UNIT;
    const toUnit = target === 'nginx' ? 'nginx' : OLS_UNIT;

    // 2. Stop current engine, start target engine, run health check; auto-rollback on any failure
    try {
      await sys.exec('systemctl', ['stop', fromUnit], { allowFail: true, simulate: () => ({ stdout: '' }) });
      const startRes = await sys.exec('systemctl', ['start', toUnit], { allowFail: true, simulate: () => ({ stdout: '', code: 0 }) });
      if (startRes.code !== 0) {
        throw new Error(`systemctl start ${toUnit} failed: ${startRes.stderr || startRes.stdout}`);
      }

      // Local HTTP health check on port 80
      const health = await sys.exec('curl', ['-sk', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '5', 'http://127.0.0.1/'], {
        allowFail: true,
        simulate: () => ({ stdout: '200', code: 0 }),
      });
      const code = Number((health.stdout || '').trim());
      if (!code || code >= 500) {
        throw new Error(`Local health check failed with HTTP ${code || 0}`);
      }

      await sys.exec('systemctl', ['disable', fromUnit], { allowFail: true, simulate: () => ({ stdout: '' }) });
      await sys.exec('systemctl', ['enable', toUnit], { allowFail: true, simulate: () => ({ stdout: '' }) });
      patchSetting<ServerSettings>('server', { webserver: target });

      return {
        active: target,
        rolled_back: false,
        message: pickMsg(
          m(`Berhasil beralih server web ke ${target}.`, `Successfully switched web server to ${target}.`),
          opts.locale ?? 'id',
        ),
      };
    } catch (err: any) {
      // Auto-rollback to previous engine
      await sys.exec('systemctl', ['stop', toUnit], { allowFail: true, simulate: () => ({ stdout: '' }) });
      await sys.exec('systemctl', ['start', fromUnit], { allowFail: true, simulate: () => ({ stdout: '' }) });
      throw new HttpError(
        500,
        'WEBSERVER_SWITCH_FAILED',
        pickMsg(
          m(
            `Gagal beralih ke ${target} (${err?.message || 'error'}). Server otomatis dikembalikan ke ${current}.`,
            `Failed to switch to ${target} (${err?.message || 'error'}). Automatically rolled back to ${current}.`,
          ),
          opts.locale ?? 'id',
        ),
        { rolled_back: true, active: current },
      );
    }
  });
}

/** Reload or restart the currently active web server engine. */
export async function runActiveEngineAction(action: 'reload' | 'restart'): Promise<{ engine: WebServerEngine; action: string; ok: boolean; output: string }> {
  const srv = getSetting<ServerSettings>('server');
  const engine: WebServerEngine = srv.webserver === 'openlitespeed' ? 'openlitespeed' : 'nginx';
  if (engine === 'nginx') {
    const check = await testNginx();
    if (!check.ok) throw conflict(m(`Konfigurasi Nginx tidak valid: ${check.output}`, `Nginx configuration is invalid: ${check.output}`));
    const r = await sys.exec('systemctl', [action, 'nginx'], { allowFail: true, simulate: () => ({ stdout: 'OK', code: 0 }) });
    return { engine, action, ok: r.code === 0, output: (r.stderr || r.stdout || 'OK').trim() };
  } else {
    const check = await testOlsConfig();
    if (!check.ok) throw conflict(m(`Konfigurasi OpenLiteSpeed tidak valid: ${check.output}`, `OpenLiteSpeed configuration is invalid: ${check.output}`));
    const cmdArgs = action === 'reload' ? ['restart'] : ['restart'];
    const r = await sys.exec(OLS_CTRL, cmdArgs, { allowFail: true, simulate: () => ({ stdout: 'OK', code: 0 }) });
    return { engine, action, ok: r.code === 0, output: (r.stderr || r.stdout || 'OK').trim() };
  }
}

/** Full state returned by GET /admin/server/webserver. */
export async function webserverState() {
  const srv = getSetting<ServerSettings>('server');
  const configured: WebServerEngine = srv.webserver === 'openlitespeed' ? 'openlitespeed' : 'nginx';
  const [ngVer, olsVer, ngActive, olsActive] = await Promise.all([
    getNginxVersion(),
    getOlsVersion(),
    serviceIsActive('nginx', configured === 'nginx'),
    serviceIsActive(OLS_UNIT, configured === 'openlitespeed'),
  ]);
  const lsphpVersions = detectLsphpVersions();
  const sites = collectOlsSites();
  const active: WebServerEngine = olsActive && !ngActive ? 'openlitespeed' : ngActive ? 'nginx' : configured;

  let olsManaged = false;
  if (!sys.isSim && fs.existsSync(OLS_MAIN)) {
    try {
      olsManaged = fs.readFileSync(OLS_MAIN, 'utf8').includes(MARKER);
    } catch {
      olsManaged = false;
    }
  } else if (sys.isSim) {
    olsManaged = true;
  }

  return {
    active_engine: active,
    configured_engine: configured,
    engines: {
      nginx: {
        installed: ngVer.installed,
        active: ngActive,
        version: ngVer.version,
        unit: 'nginx',
      },
      openlitespeed: {
        installed: olsVer.installed,
        active: olsActive,
        version: olsVer.version,
        unit: OLS_UNIT,
        managed: olsManaged,
        lsphp_versions: lsphpVersions,
        webadmin_port: 7080,
      },
    },
    ols_settings: olsSettings(),
    ols_defaults: OLS_DEFAULTS,
    sites_count: sites.length,
    sites: sites.map((s) => ({
      domain: s.domain,
      has_ssl: !!s.ssl,
      proxy_port: s.proxyPort,
      redirects: s.redirects.length,
    })),
  };
}
