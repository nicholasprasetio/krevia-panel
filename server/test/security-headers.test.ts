/**
 * HTTPS security headers rendered into site vhosts, plus the per-site setting API.
 * helpers.ts must load first so KP_DATA_DIR / KP_MODE are set before config opens the database.
 */
import './helpers.ts';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { inheritSecurityHeaders, HEADER_VALUE, DEFAULT_PERMISSIONS_POLICY, HSTS_VALUE, siteSnippetPath } from '../src/core/security-headers.ts';
import { registerVhostContributor, renderSite, type VhostContext } from '../src/core/webserver.ts';
import type { AccountRow, DomainRow } from '../src/core/types.ts';
import { setupTest, type TestContext } from './helpers.ts';

registerVhostContributor('security-headers-test', (ctx) => {
  if (ctx.domain.name === 'app.example.com') {
    return {
      disablePhp: true,
      rootLocation: [
        'location / {',
        '    proxy_pass http://127.0.0.1:4010;',
        '    proxy_http_version 1.1;',
        '    proxy_set_header Host $host;',
        '    proxy_set_header X-Real-IP $remote_addr;',
        '    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
        '    proxy_set_header X-Forwarded-Proto $scheme;',
        '    proxy_set_header Upgrade $http_upgrade;',
        '    proxy_set_header Connection $http_connection;',
        '    proxy_read_timeout 120s;',
        '}',
      ].join('\n'),
    };
  }
  if (ctx.domain.name === 'maint.example.com') {
    return {
      server: ['add_header X-Robots-Tag "noai, noimageai" always;'],
      locations: [
        'location @kp_maint_7 {',
        '    default_type text/html;',
        '    add_header Retry-After 60 always;',
        '    add_header Cache-Control "no-store" always;',
        '    return 503 "brace { test } <b>ok</b>";',
        '}',
      ],
    };
  }
  if (ctx.domain.name === 'hide.example.com') {
    return {
      locations: ['location /app/ {', '    proxy_hide_header X-Accel-Redirect;', '    proxy_pass http://127.0.0.1:4011;', '}'],
    };
  }
  return null;
});

function site(partial: {
  name: string;
  id?: number;
  forceHttps?: boolean;
  ssl?: boolean;
  settings?: Record<string, unknown>;
}): VhostContext {
  const id = partial.id ?? 7;
  const ssl = partial.ssl !== false;
  return {
    account: { username: 'kreviademo', home_dir: '/home/kreviademo', status: 'active' } as AccountRow,
    domain: {
      id,
      name: partial.name,
      type: 'primary',
      force_https: partial.forceHttps === false ? 0 : 1,
      www_mode: 'both',
      ssl_enabled: ssl ? 1 : 0,
    } as DomainRow,
    aliases: [],
    serverNames: [partial.name, `www.${partial.name}`],
    docroot: '/home/kreviademo/public_html',
    home: '/home/kreviademo',
    phpVersion: '8.5',
    phpSocket: '/run/php/kp-kreviademo-8.5.sock',
    ssl: ssl ? { cert: `/etc/krevia/ssl/${partial.name}/fullchain.pem`, key: `/etc/krevia/ssl/${partial.name}/privkey.pem` } : null,
    suspended: false,
    settings: partial.settings ?? {},
  };
}

function httpsBlock(text: string): string {
  const marker = 'listen 443';
  const at = text.indexOf(marker);
  assert.ok(at > 0, 'https server');
  return text.slice(text.lastIndexOf('server {', at));
}

function httpBlock(text: string): string {
  const start = text.indexOf('server {');
  const next = text.indexOf('server {', start + 1);
  return next === -1 ? text.slice(start) : text.slice(start, next);
}

/** The location whose text begins at `header`, respecting quotes so a `{` inside a return string is not a block. */
function locationBody(server: string, header: string): string {
  const at = server.indexOf(header);
  assert.ok(at >= 0, header);
  const line = server.lastIndexOf('\n', at) + 1;
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let i = line; i < server.length; i++) {
    const ch = server[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return server.slice(line, i + 1);
    }
  }
  throw new Error(`unclosed location: ${header}`);
}

describe('security header rendering', () => {
  it('accepts the default header values as overrides', () => {
    assert.equal(HEADER_VALUE.test(DEFAULT_PERMISSIONS_POLICY), true);
    assert.equal(HEADER_VALUE.test(HSTS_VALUE), true);
    assert.equal(HEADER_VALUE.test('DENY'), true);
    assert.equal(HEADER_VALUE.test('DENY; add_header X 1'), false);
    assert.equal(siteSnippetPath('Shop.Example.com'), '/etc/nginx/snippets/krevia-site/shop.example.com.conf');
    assert.equal(siteSnippetPath('../etc/passwd'), null);
    assert.equal(siteSnippetPath('not a domain'), null);
  });

  it('emits default HTTPS headers for a PHP site and leaves plain HTTP as a redirect', () => {
    const text = renderSite(site({ name: 'shop.example.com' }));
    const https = httpsBlock(text);
    const http = httpBlock(text);
    assert.ok(text.indexOf('map $upstream_http_x_frame_options') < text.indexOf('\nserver {'));
    assert.match(text, /map \$upstream_http_x_frame_options \$kp_sec_xfo_7 \{\n    volatile;\n    ""      SAMEORIGIN;\n    default \$upstream_http_x_frame_options;\n\}/);
    assert.match(text, /map \$upstream_http_x_content_type_options \$kp_sec_xcto_7 \{\n    volatile;\n    ""      nosniff;/);
    assert.match(text, /map \$upstream_http_referrer_policy \$kp_sec_ref_7 \{\n    volatile;\n    ""      strict-origin-when-cross-origin;/);
    assert.match(text, /""\s+"accelerometer=\(\), camera=\(\), geolocation=\(\), gyroscope=\(\), interest-cohort=\(\), magnetometer=\(\), microphone=\(\), midi=\(\), payment=\(\), usb=\(\)";/);
    assert.match(https, /add_header X-Content-Type-Options "\$kp_sec_xcto_7" always;/);
    assert.match(https, /add_header X-Frame-Options "\$kp_sec_xfo_7" always;/);
    assert.match(https, /add_header Referrer-Policy "\$kp_sec_ref_7" always;/);
    assert.match(https, /add_header Permissions-Policy "\$kp_sec_perm_7" always;/);
    assert.match(https, /add_header Strict-Transport-Security "\$kp_sec_hsts_7" always;/);
    assert.equal(https.match(/add_header Strict-Transport-Security/g)?.length, 1);
    assert.doesNotMatch(https, /add_header Strict-Transport-Security "max-age/);
    assert.match(https, /fastcgi_hide_header X-Frame-Options;/);
    assert.match(https, /proxy_hide_header X-Frame-Options;/);
    assert.match(https, /fastcgi_pass unix:\/run\/php\/kp-kreviademo-8\.5\.sock;/);
    assert.doesNotMatch(locationBody(https, 'location ~ \\.php$'), /add_header/);
    assert.doesNotMatch(locationBody(https, 'location ~* \\.(?:css'), /add_header/);
    assert.match(http, /return 301 https:\/\/\$host\$request_uri;/);
    assert.doesNotMatch(http, /X-Frame-Options|Strict-Transport-Security|kp_sec_/);
    assert.match(text, /# Custom add_header \(CSP/);
    assert.match(text, /\/etc\/nginx\/snippets\/krevia-site\/shop\.example\.com\.conf/);
  });

  it('omits HSTS when force HTTPS is off, and still skips the plain HTTP server', () => {
    const text = renderSite(site({ name: 'open.example.com', forceHttps: false }));
    const https = httpsBlock(text);
    assert.match(https, /add_header X-Frame-Options "\$kp_sec_xfo_7" always;/);
    assert.doesNotMatch(text, /Strict-Transport-Security|kp_sec_hsts/);
    assert.match(httpBlock(text), /fastcgi_pass/);
    assert.doesNotMatch(httpBlock(text), /X-Frame-Options|kp_sec_/);
  });

  it('does not add headers to a site without SSL', () => {
    const text = renderSite(site({ name: 'plain.example.com', ssl: false, forceHttps: false }));
    assert.doesNotMatch(text, /kp_sec_|X-Frame-Options|X-Content-Type-Options|Permissions-Policy/);
    assert.match(text, /fastcgi_pass/);
  });

  it('honours per-site overrides and ignores a value that would break the config', () => {
    const text = renderSite(
      site({
        name: 'custom.example.com',
        settings: {
          security_headers: {
            x_frame_options: 'DENY',
            permissions_policy: false,
            x_content_type_options: 'nosniff; add_header X-Injected 1',
          },
        },
      }),
    );
    assert.match(text, /\$kp_sec_xfo_7 \{\n    volatile;\n    ""      DENY;/);
    assert.doesNotMatch(text, /Permissions-Policy|kp_sec_perm/);
    assert.match(text, /""\s+nosniff;/);
    assert.doesNotMatch(text, /X-Injected/);
    assert.match(text, /Strict-Transport-Security/);
  });

  it('disabling the set keeps HSTS, which follows force HTTPS', () => {
    const text = renderSite(site({ name: 'off.example.com', settings: { security_headers: { enabled: false } } }));
    const https = httpsBlock(text);
    assert.match(https, /add_header Strict-Transport-Security "\$kp_sec_hsts_7" always;/);
    assert.doesNotMatch(https, /X-Frame-Options|X-Content-Type-Options|Referrer-Policy|Permissions-Policy/);
  });

  it('repeats headers inside a location that sets its own add_header, including braces inside the return string', () => {
    const text = renderSite(site({ name: 'maint.example.com' }));
    const https = httpsBlock(text);
    const maint = locationBody(https, 'location @kp_maint_7');
    assert.match(maint, /add_header Retry-After 60 always;/);
    assert.match(maint, /add_header Cache-Control "no-store" always;/);
    assert.match(maint, /add_header X-Frame-Options "\$kp_sec_xfo_7" always;/);
    assert.match(maint, /add_header X-Robots-Tag "noai, noimageai" always;/);
    assert.match(maint, /add_header Strict-Transport-Security "\$kp_sec_hsts_7" always;/);
    assert.match(maint, /return 503 "brace \{ test \} <b>ok<\/b>";/);
    assert.doesNotMatch(locationBody(https, 'location ~ \\.php$'), /add_header|X-Robots-Tag/);
    // server-level copies still exist, plus the repeated ones inside the named location
    assert.equal(https.match(/add_header X-Frame-Options/g)?.length, 2);
    assert.equal(https.match(/add_header X-Robots-Tag/g)?.length, 2);
  });

  it('a reverse-proxy root location inherits headers and does not duplicate them', () => {
    const text = renderSite(site({ name: 'app.example.com' }));
    const https = httpsBlock(text);
    const proxy = locationBody(https, 'location / {');
    assert.match(proxy, /proxy_pass http:\/\/127\.0\.0\.1:4010;/);
    assert.doesNotMatch(proxy, /add_header|fastcgi_pass/);
    assert.doesNotMatch(https, /fastcgi_pass/);
    assert.equal(https.match(/add_header X-Frame-Options/g)?.length, 1);
    assert.equal(https.match(/proxy_hide_header X-Frame-Options;/g)?.length, 1);
    assert.match(text, /map \$upstream_http_x_frame_options \$kp_sec_xfo_7/);
  });

  it('repeats hide_header inside a location that already hides an upstream header', () => {
    const text = renderSite(site({ name: 'hide.example.com' }));
    const https = httpsBlock(text);
    const app = locationBody(https, 'location /app/');
    assert.match(app, /proxy_hide_header X-Accel-Redirect;/);
    assert.match(app, /proxy_hide_header X-Frame-Options;/);
    assert.doesNotMatch(app, /add_header/);
    assert.doesNotMatch(locationBody(https, 'location / {'), /proxy_hide_header/);
    assert.equal(https.match(/proxy_hide_header X-Frame-Options;/g)?.length, 2);
    assert.equal(https.match(/fastcgi_hide_header X-Frame-Options;/g)?.length, 1);
  });

  it('includes a per-site snippet on the HTTPS server when the file exists', async () => {
    const sys = (await import('../src/core/system.ts')).sys;
    const path = siteSnippetPath('snippet.example.com')!;
    await sys.writeFile(path, 'add_header Content-Security-Policy "default-src \'self\'" always;\n');
    const text = renderSite(
      site({
        name: 'snippet.example.com',
        settings: { security_headers: { enabled: false } },
      }),
    );
    const https = httpsBlock(text);
    const include = `include ${path};`;
    assert.equal(https.match(new RegExp(include.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))?.length, 1);
    // enabled: false still keeps HSTS; the snippet is the only extra add_header at server level.
    // A location with its own add_header is not in this vhost, so the include is not repeated.
    assert.match(https, /Strict-Transport-Security/);
    assert.doesNotMatch(https, /X-Frame-Options/);
    await sys.remove(path);
    const gone = renderSite(site({ name: 'snippet.example.com' }));
    assert.doesNotMatch(gone, /include \/etc\/nginx\/snippets\/krevia-site\//);
  });

  it('repeats the snippet include inside a location that has its own add_header', async () => {
    const sys = (await import('../src/core/system.ts')).sys;
    const path = siteSnippetPath('maint.example.com')!;
    await sys.writeFile(path, 'add_header Content-Security-Policy "default-src \'self\'" always;\n');
    try {
      const https = httpsBlock(renderSite(site({ name: 'maint.example.com' })));
      const maint = locationBody(https, 'location @kp_maint_7');
      assert.match(maint, new RegExp(`include ${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')};`));
      assert.doesNotMatch(locationBody(https, 'location ~ \\.php$'), /krevia-site/);
    } finally {
      await sys.remove(path);
    }
  });
});

describe('inheritSecurityHeaders', () => {
  it('keeps braces inside quoted strings from closing a location early', () => {
    const block = [
      'add_header X-Frame-Options "SAMEORIGIN" always;',
      'location / {',
      `    return 503 '<div style="a{b}">x</div>';`,
      '}',
      'location @err {',
      '    add_header Cache-Control "no-store" always;',
      '    return 503 "ok";',
      '}',
    ].join('\n');
    const out = inheritSecurityHeaders(block);
    const err = locationBody(out, 'location @err');
    assert.match(err, /add_header X-Frame-Options "SAMEORIGIN" always;/);
    assert.match(err, /add_header Cache-Control "no-store" always;/);
    assert.doesNotMatch(locationBody(out, 'location / {'), /X-Frame-Options/);
    assert.match(out, /a\{b\}/);
  });

  it('does not rewrite a block that has no server-level headers', () => {
    const block = 'location / {\n    add_header X-A 1 always;\n    return 200 "ok";\n}\n';
    assert.equal(inheritSecurityHeaders(block), block);
  });
});

describe('security header API', () => {
  let t: TestContext;
  const base = (accountId: number, domainId: number) => `/api/accounts/${accountId}/domains/${domainId}/security-headers`;

  before(async () => {
    t = await setupTest({ only: ['domains'] });
  });
  after(async () => {
    await t?.close();
  });

  async function primary() {
    const list = await t.as('customer').get(`/api/accounts/${t.ids.account}/domains`);
    assert.equal(list.status, 200);
    const row = list.body.items.find((d: { type: string }) => d.type === 'primary');
    assert.ok(row);
    return row as { id: number; name: string };
  }

  it('rejects aliases, empty patches, foreign accounts and unsafe values', async () => {
    const siteRow = await primary();
    const url = base(t.ids.account, siteRow.id);
    const created = await t.as('customer').post(`/api/accounts/${t.ids.account}/domains`, {
      type: 'alias',
      parent_id: siteRow.id,
      name: 'alias-headers.example',
    });
    assert.equal(created.status, 201, created.raw);
    assert.equal((await t.as('customer').get(base(t.ids.account, created.body.id))).status, 400);
    assert.equal((await t.as('customer').put(url, {})).status, 400);
    assert.equal((await t.as('customer').put(url, { x_frame_options: 'DENY; include /etc/passwd' })).status, 400);
    assert.equal((await t.as('customer2').get(url)).status, 404);
    const still = await t.as('customer').get(url);
    assert.equal(still.status, 200);
    assert.equal(still.body.enabled, true);
    assert.equal(still.body.headers.x_frame_options.effective, 'SAMEORIGIN');
    assert.equal(still.body.headers.x_frame_options.value, null);
    assert.equal(still.body.snippet.present, false);
    assert.equal(still.body.snippet.path, `/etc/nginx/snippets/krevia-site/${siteRow.name}.conf`);
  });

  it('stores overrides and renders them into the HTTPS vhost on rebuild', async () => {
    const siteRow = await primary();
    const url = base(t.ids.account, siteRow.id);
    const put = await t.as('customer').put(url, { x_frame_options: 'DENY', permissions_policy: false });
    assert.equal(put.status, 200, put.raw);
    assert.equal(put.body.headers.x_frame_options.value, 'DENY');
    assert.equal(put.body.headers.x_frame_options.effective, 'DENY');
    assert.equal(put.body.headers.permissions_policy.effective, null);
    assert.equal(put.body.headers.referrer_policy.effective, 'strict-origin-when-cross-origin');

    const db = await import('../src/core/db.ts');
    const web = await import('../src/core/webserver.ts');
    const sys = (await import('../src/core/system.ts')).sys;
    web.registerSslProvider(() => ({ cert: '/etc/krevia/ssl/demo/fullchain.pem', key: '/etc/krevia/ssl/demo/privkey.pem' }));
    db.run('UPDATE domains SET ssl_enabled = 1, force_https = 1 WHERE id = ?', siteRow.id);
    await web.rebuildSite(siteRow.id);
    let text = (await sys.readFile(web.siteConfPath(siteRow.name))) ?? '';
    assert.match(text, new RegExp(`\\$kp_sec_xfo_${siteRow.id} \\{\\n    volatile;\\n    ""      DENY;`));
    assert.doesNotMatch(text, /Permissions-Policy/);
    assert.match(text, new RegExp(`add_header Strict-Transport-Security "\\$kp_sec_hsts_${siteRow.id}" always;`));
    assert.match(httpsBlock(text), /fastcgi_pass/);

    const reset = await t.as('customer').put(url, { x_frame_options: null, enabled: false });
    assert.equal(reset.status, 200, reset.raw);
    assert.equal(reset.body.enabled, false);
    assert.equal(reset.body.headers.x_frame_options.value, null);
    assert.equal(reset.body.headers.x_frame_options.effective, null);
    text = (await sys.readFile(web.siteConfPath(siteRow.name))) ?? '';
    assert.doesNotMatch(text, /X-Frame-Options|Permissions-Policy/);
    assert.match(text, /Strict-Transport-Security/);

    const back = await t.as('customer').put(url, { enabled: true });
    assert.equal(back.status, 200, back.raw);
    assert.equal(back.body.enabled, true);
    assert.equal(back.body.headers.x_frame_options.effective, 'SAMEORIGIN');
  });
});
