#!/usr/bin/env node
/**
 * Development runner: API server (watch mode, port 2087) + Vite web UI (port 5173, proxies /api).
 *   npm run dev
 * Seeds demo data automatically the first time (empty database).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
const dataDir = process.env.KP_DATA_DIR ?? join(root, 'data');

if (!existsSync(join(dataDir, 'krevia.db')) && process.env.KP_MODE !== 'linux') {
  console.log('[dev] Empty panel — seeding demo data...');
  spawnSync(process.execPath, [join(root, 'server', 'src', 'core', 'seed.ts')], { stdio: 'inherit', cwd: root, env: process.env });
}

const colors = { api: '\x1b[36m', web: '\x1b[35m' };
const procs = [];

function run(name, cmd, args, cwd) {
  const child = spawn(cmd, args, { cwd, env: { ...process.env, FORCE_COLOR: '1' }, shell: isWin, stdio: ['inherit', 'pipe', 'pipe'] });
  const prefix = `${colors[name]}[${name}]\x1b[0m `;
  const pipe = (stream, out) => {
    let buf = '';
    stream.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) out.write(prefix + line + '\n');
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => {
    console.log(`${prefix}exited with code ${code}`);
    shutdown(code ?? 0);
  });
  procs.push(child);
}

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const p of procs) {
    try {
      if (isWin) spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
      else p.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

run('api', process.execPath, ['--watch-path=src', '--watch-preserve-output', 'src/main.ts'], join(root, 'server'));
run('web', isWin ? 'npx.cmd' : 'npx', ['vite', '--port', '5173'], join(root, 'web'));
console.log('\n  Krevia Panel dev: buka http://localhost:5173  (API: http://localhost:2087)\n');
