import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import './helpers.ts'; // temp data dir + sim mode before any module that opens the database is loaded

const { config } = await import('../src/config.ts');
const { tlsListen } = await import('../src/core/webserver.ts');

describe('nginx HTTP/2 listen syntax (KP_NGINX_HTTP2_LISTEN)', () => {
  it('nginx >= 1.25.1 (default): separate `http2 on;` directive', () => {
    config.nginxHttp2Listen = false;
    assert.deepEqual(tlsListen(443), ['listen 443 ssl;', 'listen [::]:443 ssl;', 'http2 on;']);
  });

  it('nginx 1.24 (Ubuntu 24.04): http2 on the listen line, no directive', () => {
    config.nginxHttp2Listen = true;
    try {
      const lines = tlsListen(2087);
      assert.deepEqual(lines, ['listen 2087 ssl http2;', 'listen [::]:2087 ssl http2;']);
      assert.ok(!lines.some((l) => /^http2\s/.test(l)));
    } finally {
      config.nginxHttp2Listen = false;
    }
  });
});
