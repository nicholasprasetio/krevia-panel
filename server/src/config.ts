/**
 * Runtime configuration for Krevia Panel.
 *
 * Everything can be overridden with environment variables (listed in README.md; servers read /etc/krevia/krevia.env, see docs/INSTALL.md).
 * KP_MODE decides how the panel touches the operating system:
 *   - "sim"   (default) : every system change happens inside data/sandbox and every command
 *                         is recorded instead of executed. Safe on Windows/macOS/dev machines.
 *   - "linux"           : real provisioning on an Ubuntu server (set by deploy/install.sh).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const serverRoot = resolve(here, '..');
export const repoRoot = resolve(serverRoot, '..');

function loadEnvFile(path: string) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const value = m[2].replace(/^['"]|['"]$/g, '');
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}
// <repo>/.env is a development convenience only. A server is configured by /etc/krevia/krevia.env alone: systemd
// loads it for the service (EnvironmentFile, which sets KP_MODE=linux) and the CLI tools get it as KP_ENV_FILE.
// A stray .env in the app folder must never override or extend that configuration, so it is skipped in both cases.
const envFile = process.env.KP_ENV_FILE;
const devEnvFile = join(repoRoot, '.env');
if (!envFile && process.env.KP_MODE !== 'linux') loadEnvFile(devEnvFile);
else if (existsSync(devEnvFile)) console.warn(`[krevia] ${devEnvFile} diabaikan: konfigurasi server dibaca dari ${envFile ?? 'environment (krevia.env)'}.`);
if (envFile) {
  // a missing file would leave every setting at its simulation default (database in <repo>/data): stop instead
  if (!existsSync(envFile)) throw new Error(`KP_ENV_FILE=${envFile}: berkas tidak ada / file not found. Tanpa berkas itu semua pengaturan kembali ke nilai simulasi / without it every setting falls back to the simulation defaults.`);
  loadEnvFile(envFile);
}

const env = process.env;
const dataDir = resolve(env.KP_DATA_DIR ?? join(repoRoot, 'data'));
mkdirSync(dataDir, { recursive: true });

function persistentSecret(): string {
  if (env.KP_SECRET && env.KP_SECRET.length >= 32) return env.KP_SECRET;
  const file = join(dataDir, 'secret.key');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const s = randomBytes(48).toString('base64url');
  writeFileSync(file, s, { mode: 0o600 });
  return s;
}

export type SystemMode = 'sim' | 'linux';

export const config = {
  version: '2.0.0',
  env: env.NODE_ENV ?? 'development',
  isProd: env.NODE_ENV === 'production',
  host: env.KP_HOST ?? '0.0.0.0',
  port: Number(env.KP_PORT ?? 2087),
  /** Public HTTPS port of the panel. Behind nginx (unix socket) KP_PORT is only the loopback webhook listener: KP_PANEL_PORT (written by the installer), else 2087. */
  publicPort: (() => {
    const e = Number(env.KP_PANEL_PORT);
    if (Number.isInteger(e) && e > 0 && e < 65536) return e;
    return env.KP_SOCKET ? 2087 : Number(env.KP_PORT ?? 2087);
  })(),
  /** sim = sandboxed simulation, linux = real provisioning */
  mode: (env.KP_MODE === 'linux' ? 'linux' : 'sim') as SystemMode,
  /**
   * Demo mode shows the demo credentials on the login page (one-click sign-in). Simulation only: on a real server
   * (KP_MODE=linux) KP_DEMO=1 is ignored, so a stray env line can never publish working logins (B8).
   */
  demo: env.KP_MODE !== 'linux' && (env.KP_DEMO === '1' || env.KP_DEMO === undefined),
  dataDir,
  dbPath: env.KP_DB_PATH ?? join(dataDir, 'krevia.db'),
  sandboxDir: join(dataDir, 'sandbox'),
  backupDir: env.KP_BACKUP_DIR ?? join(dataDir, 'backups'),
  webDist: join(repoRoot, 'web', 'dist'),
  secret: persistentSecret(),
  /** TLS for the panel itself (production). */
  tlsCert: env.KP_TLS_CERT,
  tlsKey: env.KP_TLS_KEY,
  /**
   * Unix socket the panel listens on behind nginx (production: /run/krevia/panel.sock). Only nginx's group can
   * enter the directory, so only nginx can reach the panel and X-Forwarded-For is trusted on this listener only.
   * Without it the panel listens on TCP (KP_HOST/KP_PORT) for sim mode and development.
   */
  socket: env.KP_SOCKET || undefined,
  /** Group that may connect to the socket (nginx's user group). */
  socketGroup: env.KP_SOCKET_GROUP ?? 'www-data',
  /** True when requests are known to come from our reverse proxy (client IP is read from X-Forwarded-For). */
  trustProxy: !!env.KP_SOCKET || env.KP_TRUST_PROXY === '1',
  /**
   * Fastify trustProxy value. On the unix socket every peer is nginx. On TCP (legacy KP_TRUST_PROXY=1) only loopback
   * peers are trusted; note that on a shared host any local tenant is a loopback peer, so prefer KP_SOCKET.
   */
  trustProxyPeers: (env.KP_SOCKET ? true : env.KP_TRUST_PROXY === '1' ? ['127.0.0.1', '::1'] : false) as boolean | string[],
  sessionTtlHours: Number(env.KP_SESSION_TTL_HOURS ?? 12),
  /**
   * nginx older than 1.25.1 (Ubuntu 24.04 ships 1.24) does not know the `http2 on;` directive: HTTP/2 goes on the
   * listen line instead (`listen 443 ssl http2;`). The installer and update.sh set KP_NGINX_HTTP2_LISTEN=1 from `nginx -v`.
   */
  nginxHttp2Listen: env.KP_NGINX_HTTP2_LISTEN === '1',
  /** Base directory where hosting accounts live on the real server. */
  homeBase: env.KP_HOME_BASE ?? '/home',
  logLevel: env.KP_LOG_LEVEL ?? (env.NODE_ENV === 'production' ? 'info' : 'warn'),
};

mkdirSync(config.sandboxDir, { recursive: true });
mkdirSync(config.backupDir, { recursive: true });
