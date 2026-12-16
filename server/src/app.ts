import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { config, serverRoot, type SystemMode } from './config.ts';
import { authenticate } from './core/auth.ts';
import { execScript, run } from './core/db.ts';
import { errorHandler, HttpError } from './core/http.ts';
import { loadModules, registerModuleRoutes } from './core/modules.ts';
import { registerNicholaiRoutes } from './integrations/nicholai.ts';
import { SERVER_DB_MARKER } from './core/server-marker.ts';

let schemaApplied = false;
export function applyCoreSchema() {
  if (schemaApplied) return;
  execScript(readFileSync(join(serverRoot, 'src', 'core', 'schema.sql'), 'utf8'));
  markServerDatabase();
  schemaApplied = true;
}

/**
 * Marks the database as one a real server uses (once, in linux mode: the panel service, and the CLI tools run with
 * KP_ENV_FILE), so the demo seed refuses it whatever mode the process running the seed has (core/server-marker.ts).
 */
export function markServerDatabase(mode: SystemMode = config.mode) {
  if (mode !== 'linux') return;
  run('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', SERVER_DB_MARKER, JSON.stringify({ since: new Date().toISOString() }));
}

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

/**
 * Canonical request URL: percent-escapes of unreserved characters (RFC 3986 section 2.3, for example /%61pi) are
 * decoded so the hooks below, the router and the 2FA/CSRF checks all see the same path.
 */
export function normalizeRequestUrl(url: string): string {
  const q = url.indexOf('?');
  const path = q === -1 ? url : url.slice(0, q);
  if (!path.includes('%')) return url;
  const out = path.replace(/%([0-9a-fA-F]{2})/g, (m, h: string) => {
    const c = String.fromCharCode(parseInt(h, 16));
    return /[A-Za-z0-9\-._~]/.test(c) ? c : m.toUpperCase();
  });
  return q === -1 ? out : out + url.slice(q);
}

/** API requests are recognised by the normalized path or by the matched route, never by the raw URL alone. */
function isApiRequest(req: { url: string; routeOptions?: { url?: string } }): boolean {
  const path = normalizeRequestUrl(req.url).split('?')[0];
  return path === '/api' || path.startsWith('/api/') || !!req.routeOptions?.url?.startsWith('/api/');
}

export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  applyCoreSchema();

  const https =
    config.tlsCert && config.tlsKey && existsSync(config.tlsCert) && existsSync(config.tlsKey)
      ? { key: readFileSync(config.tlsKey), cert: readFileSync(config.tlsCert) }
      : null;

  const app = Fastify({
    logger: opts.logger === false ? false : { level: config.logLevel },
    trustProxy: config.trustProxyPeers,
    rewriteUrl: (req) => normalizeRequestUrl(req.url ?? '/'),
    bodyLimit: 20 * 1024 * 1024,
    ...(https ? { https } : {}),
  }) as unknown as FastifyInstance;

  await app.register(cookie, { secret: config.secret });
  await app.register(multipart, { limits: { fileSize: 1024 * 1024 * 1024, files: 50 } });
  await app.register(websocket);
  await app.register(rateLimit, { global: false });

  app.setErrorHandler(errorHandler);

  app.addHook('onRequest', async (req) => {
    if (isApiRequest(req)) await authenticate(req);
  });

  // CSRF defence: browser mutations must carry a custom header (cannot be sent cross-site without CORS).
  app.addHook('preHandler', async (req) => {
    if (!isApiRequest(req)) return;
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    if (String(req.headers.authorization ?? '').startsWith('Bearer ')) return;
    // token-authenticated webhooks (git push-to-deploy) are called by third parties that cannot send our header
    if (normalizeRequestUrl(req.url).startsWith('/api/hooks/')) return;
    if (!req.headers['x-kp-client']) {
      throw new HttpError(403, 'csrf', { id: 'Permintaan ditolak (header keamanan tidak ada).', en: 'Request rejected (missing security header).' });
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      if (!reply.hasHeader(k)) reply.header(k, v);
    }
    if (isApiRequest(req)) reply.header('cache-control', 'no-store');
    return payload;
  });

  app.get('/api/health', async () => ({ ok: true, version: config.version, mode: config.mode }));

  await loadModules();
  await registerModuleRoutes(app);
  registerNicholaiRoutes(app);

  // Unknown API routes -> JSON 404
  app.all('/api/*', async () => {
    throw new HttpError(404, 'not_found', { id: 'Endpoint API tidak ditemukan.', en: 'API endpoint not found.' });
  });

  // Production web UI (built by `npm run build`)
  if (existsSync(config.webDist)) {
    await app.register(fastifyStatic, { root: config.webDist, prefix: '/', wildcard: false, index: false });
    const indexHtml = readFileSync(join(config.webDist, 'index.html'), 'utf8');
    app.get('/*', async (req, reply) => {
      const url = req.url.split('?')[0];
      if (/\.[a-z0-9]{2,5}$/i.test(url)) {
        return reply.sendFile(url.replace(/^\/+/, ''));
      }
      return reply.type('text/html').header('cache-control', 'no-cache').send(indexHtml);
    });
  } else {
    app.get('/', async (_req, reply) =>
      reply
        .type('text/html')
        .send('<h1>Krevia Panel API</h1><p>Web UI belum di-build. Jalankan <code>npm run build</code> atau gunakan <code>npm run dev</code>.</p>'),
    );
  }

  return app;
}
