import { chmodSync, chownSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildApp } from './app.ts';
import { config, repoRoot } from './config.ts';
import { db, scalar } from './core/db.ts';
import { startJobWorker, stopJobWorker } from './core/jobs.ts';
import { startTimers, stopTimers } from './core/modules.ts';
import { sys } from './core/system.ts';

const app = await buildApp();

if (config.mode === 'linux' && !sys.isRoot) {
  app.log.warn('KP_MODE=linux but the panel is not running as root — provisioning commands will fail.');
}

startJobWorker();
startTimers();

/** gid of a group from /etc/group (the socket directory is reserved for nginx's group). */
function groupId(name: string): number | null {
  try {
    for (const line of readFileSync('/etc/group', 'utf8').split(/\r?\n/)) {
      const f = line.split(':');
      if (f[0] === name && /^\d+$/.test(f[2] ?? '')) return Number(f[2]);
    }
  } catch {
    /* no /etc/group (Windows) */
  }
  return null;
}

if (config.socket) {
  // Production: listen on a unix socket inside a directory that only root and nginx's group can enter, so tenants on
  // the same host cannot reach the panel (and cannot spoof X-Forwarded-For). Fastify trusts the proxy header here only.
  const dir = dirname(config.socket);
  mkdirSync(dir, { recursive: true, mode: 0o750 });
  if (existsSync(config.socket)) rmSync(config.socket, { force: true });
  const gid = groupId(config.socketGroup);
  if (sys.isRoot && gid !== null) {
    chownSync(dir, 0, gid);
    // setgid: the socket is created with nginx's group at bind(), so there is no moment after start where it is
    // root:root and nginx gets "connect() ... (13: Permission denied)", answered as 502 (STATUS.md section 5)
    chmodSync(dir, 0o2750);
  } else if (config.mode === 'linux') {
    app.log.warn(`socket group "${config.socketGroup}" not found or not running as root: the socket directory ${dir} must be restricted manually.`);
  }
  const oldUmask = process.umask(0o117);
  await app.listen({ path: config.socket });
  process.umask(oldUmask);
  if (sys.isRoot && gid !== null) chownSync(config.socket, 0, gid);
  chmodSync(config.socket, 0o660);
} else {
  if (config.trustProxy && config.mode === 'linux') {
    app.log.warn('KP_TRUST_PROXY=1 on a TCP listener: every local process can spoof X-Forwarded-For. Use KP_SOCKET (the installer does).');
  }
  await app.listen({ host: config.host, port: config.port });
}

const users = Number(scalar('SELECT COUNT(*) FROM users') ?? 0);
const scheme = config.tlsCert ? 'https' : 'http';
console.log(`\n  Krevia Panel ${config.version} — mode: ${config.mode.toUpperCase()}${config.demo ? ' (demo)' : ''}`);
console.log(config.socket ? `  ➜  unix:${config.socket}` : `  ➜  ${scheme}://localhost:${config.port}`);
if (!users) {
  console.log(
    config.mode === 'linux'
      ? '  ➜  Belum ada pengguna. Buat Super Admin pertama (sebagai root):\n' +
        `       cd ${repoRoot} && KP_ENV_FILE=/etc/krevia/krevia.env node server/src/cli/create-admin.ts --username admin --email <email> --password-file /root/krevia-initial-admin.txt\n` +
        '     atau buka wizard penyiapan dengan KP_SETUP_TOKEN (lihat docs/INSTALL.md bagian 3).'
      : '  ➜  Belum ada pengguna. Buka panel untuk menjalankan wizard penyiapan, atau jalankan: npm run seed',
  );
}
if (config.mode === 'linux' && process.env.KP_DEMO === '1') console.warn('  ⚠  KP_DEMO=1 diabaikan di mode linux (kredensial demo tidak pernah ditampilkan di server sungguhan). Hapus baris itu dari krevia.env.');
console.log('');

async function shutdown(signal: string) {
  console.log(`\n${signal} received, shutting down...`);
  stopTimers();
  stopJobWorker();
  await app.close();
  db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
