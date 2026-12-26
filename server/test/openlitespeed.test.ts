import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';
import {
  OLS_DEFAULTS,
  renderOlsMain,
  renderOlsPanelVhost,
  renderOlsVhost,
  type OlsSiteInput,
} from '../src/modules/server/openlitespeed.ts';

let t: TestContext;
const A = '/api/admin/server/webserver';

before(async () => {
  t = await setupTest({ only: ['server'] });
});

after(async () => {
  await t.close();
});

describe('openlitespeed: config generators', () => {
  const phpSite: OlsSiteInput = {
    domain: 'example.test',
    aliases: ['alias.test'],
    docroot: '/home/example/public_html',
    home: '/home/example',
    username: 'example',
    suspended: false,
    forceHttps: true,
    wwwMode: 'non_www',
    ssl: { cert: '/etc/krevia/ssl/example.test/fullchain.pem', key: '/etc/krevia/ssl/example.test/privkey.pem' },
    proxyPort: null,
    proxyAppName: null,
    redirects: [{ source_path: '/old', destination: 'https://example.test/new', status_code: 301, wildcard: 0, www_handling: 'both' }],
    errorPages: [{ code: 404, path: '/.krevia-errors/404.html' }],
    accessLog: '/var/log/krevia/domains/example.test.access.log',
    errorLog: '/var/log/krevia/domains/example.test.error.log',
  };

  const proxySite: OlsSiteInput = {
    ...phpSite,
    domain: 'app.test',
    aliases: [],
    proxyPort: 20000,
    proxyAppName: 'nichol-lab',
    redirects: [],
    errorPages: [],
  };

  it('renders PHP vhost with SSL, LSCache, force HTTPS, www redirect, custom redirect, and error page', () => {
    const out = renderOlsVhost(phpSite, OLS_DEFAULTS, 'lsphp84');
    assert.match(out, /docRoot\s+\/home\/example\/public_html/);
    assert.match(out, /add\s+lsapi:lsphp84 php/);
    assert.match(out, /errorpage 404/);
    assert.match(out, /RewriteRule \^old\$ https:\/\/example\.test\/new \[R=301,L\]/);
    assert.match(out, /RewriteCond %\{HTTPS\} !=on/);
    assert.match(out, /vhssl \{/);
    assert.match(out, /enableCache\s+1/);
  });

  it('renders Node/Python reverse proxy vhost without PHP handler', () => {
    const out = renderOlsVhost(proxySite, { ...OLS_DEFAULTS, enable_lscache: false }, 'lsphp84');
    assert.match(out, /type\s+proxy/);
    assert.match(out, /address\s+127\.0\.0\.1:20000/);
    assert.doesNotMatch(out, /scripthandler/);
    assert.match(out, /enableCache\s+0/);
  });

  it('renders main httpd_config.conf with listeners (80, 443, 2087), HTTP/3 QUIC, Brotli, and panel vhost', () => {
    const main = renderOlsMain(OLS_DEFAULTS, [phpSite, proxySite], ['lsphp84', 'lsphp83']);
    assert.match(main, /quicEnable\s+1/);
    assert.match(main, /enableBrCompress\s+4/);
    assert.match(main, /disableWebAdmin\s+1/);
    assert.match(main, /extprocessor lsphp84/);
    assert.match(main, /listener HTTP \{/);
    assert.match(main, /listener HTTPS \{/);
    assert.match(main, /listener KreviaPanel \{/);
    assert.match(main, /map\s+kp-example\.test example\.test, www\.example\.test, alias\.test, www\.alias\.test/);
    const panelVh = renderOlsPanelVhost();
    assert.match(panelVh, /uds:\/\/run\/krevia\/panel\.sock/);
  });
});

describe('openlitespeed: admin API routes', () => {
  it('restricts webserver routes to super_admin', async () => {
    assert.equal((await t.anonymous.get(A)).status, 401);
    assert.equal((await t.as('customer').get(A)).status, 403);
    assert.equal((await t.as('admin').get(A)).status, 403);
    const ok = await t.as('superAdmin').get(A);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.active_engine, 'nginx');
    assert.equal(ok.body.engines.openlitespeed.installed, true);
  });

  it('updates OpenLiteSpeed settings, previews, syncs, tests, and flushes LSCache', async () => {
    const su = t.as('superAdmin');
    const upd = await su.put(A + '/openlitespeed', {
      enable_lscache: true,
      lscache_ttl: 7200,
      enable_http3: false,
      brotli_level: 6,
    });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.ols_settings.lscache_ttl, 7200);
    assert.equal(upd.body.ols_settings.enable_http3, false);

    const prev = await su.post(A + '/openlitespeed/preview', { enable_http3: true });
    assert.equal(prev.status, 200);
    assert.match(prev.body.main, /quicEnable\s+1/);

    const synced = await su.post(A + '/openlitespeed/sync', {});
    assert.equal(synced.status, 200);
    assert.equal(synced.body.test.ok, true);

    const tested = await su.post(A + '/openlitespeed/test', {});
    assert.equal(tested.status, 200);
    assert.equal(tested.body.ok, true);

    const flushed = await su.post(A + '/openlitespeed/flush-cache', {});
    assert.equal(flushed.status, 200);
    assert.equal(typeof flushed.body.cleared, 'number');
  });

  it('switches web server engine safely with confirmation and reloads active engine', async () => {
    const su = t.as('superAdmin');
    const noConfirm = await su.post(A + '/switch', { engine: 'openlitespeed', confirm: false });
    assert.equal(noConfirm.status, 400);

    const toOls = await su.post(A + '/switch', { engine: 'openlitespeed', confirm: true });
    assert.equal(toOls.status, 200);
    assert.equal(toOls.body.active, 'openlitespeed');

    const reload = await su.post(A + '/action', { action: 'reload' });
    assert.equal(reload.status, 200);
    assert.equal(reload.body.engine, 'openlitespeed');
    assert.equal(reload.body.ok, true);

    const backToNginx = await su.post(A + '/switch', { engine: 'nginx', confirm: true });
    assert.equal(backToNginx.status, 200);
    assert.equal(backToNginx.body.active, 'nginx');
  });
});
