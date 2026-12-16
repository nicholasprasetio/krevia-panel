/**
 * devtools/apps — Node.js / Python / Ruby application manager.
 * One systemd unit per app (kp-app-<user>-<id>.service, User=<user>) + nginx reverse proxy (vhost contributor).
 */
import path from 'node:path';
import { all, get, json, run, scalar, update } from '../../core/db.ts';
import { accountLimits } from '../../core/features.ts';
import { httpError } from '../../core/http.ts';
import { registerVhostContributor, rebuildSite } from '../../core/webserver.ts';
import { allowCommands, sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { asUser, bad, RUN_ETC, mkdirUser, removeInHome, resolveInHome, settings, SYSTEMD_DIR, tailLines, writeUserFile } from './common.ts';

allowCommands(['ruby', 'bundle', 'systemd-analyze', 'script']);

export type Runtime = 'node' | 'python' | 'ruby';

export interface EnvVar {
  key: string;
  value: string;
  secret: boolean;
}

export interface AppRow {
  id: number;
  account_id: number;
  name: string;
  runtime: Runtime;
  runtime_version: string;
  domain_id: number | null;
  url_path: string;
  app_root: string;
  startup_file: string;
  start_command: string;
  mode: 'production' | 'development';
  port: number;
  env: string;
  enabled: number;
  autostart: number;
  status: 'running' | 'stopped' | 'failed';
  resume_on_unsuspend: number;
  last_started_at: string | null;
  last_install_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface RuntimeInfo {
  runtime: Runtime;
  version: string;
  full_version: string;
  binary: string;
  default: boolean;
}

export const MASK = '••••••••';
export const DEFAULT_STARTUP: Record<Runtime, string> = { node: 'app.js', python: 'app.py', ruby: 'app.rb' };
export const RUNTIME_LABEL: Record<Runtime, string> = { node: 'Node.js', python: 'Python', ruby: 'Ruby' };

const RESERVED_ENV = new Set(['PORT', 'HOST', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT', 'NODE_ENV_FILE']);

export const unitName = (account: Pick<AccountRow, 'username'>, app: Pick<AppRow, 'id'>) => `kp-app-${account.username}-${app.id}.service`;
const baseName = (account: Pick<AccountRow, 'username'>, app: Pick<AppRow, 'id'>) => `kp-app-${account.username}-${app.id}`;
const appsEtc = `${RUN_ETC}/apps`;
const venvDir = (account: AccountRow, app: Pick<AppRow, 'id'>) => `${account.home_dir}/.krevia/venv/${app.id}`;
const simLogPath = (account: AccountRow, app: Pick<AppRow, 'id'>) => `/var/log/krevia/apps/${baseName(account, app)}.log`;

export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// ------------------------------------------------------------------ runtimes
let runtimeCache: { at: number; items: RuntimeInfo[] } | null = null;

export function resetRuntimeCache() {
  runtimeCache = null;
}

export async function detectRuntimes(force = false): Promise<RuntimeInfo[]> {
  if (!force && runtimeCache && Date.now() - runtimeCache.at < 5 * 60_000) return runtimeCache.items;
  const items: RuntimeInfo[] = [];
  if (sys.isSim) {
    items.push(
      { runtime: 'node', version: '22', full_version: '22.22.1', binary: '/usr/bin/node', default: true },
      { runtime: 'node', version: '24', full_version: '24.11.0', binary: '/opt/krevia/node/24/bin/node', default: false },
      { runtime: 'python', version: '3.14', full_version: '3.14.3', binary: '/usr/bin/python3', default: true },
      { runtime: 'python', version: '3.12', full_version: '3.12.9', binary: '/usr/bin/python3.12', default: false },
      { runtime: 'ruby', version: '3.4', full_version: '3.4.7', binary: '/usr/bin/ruby', default: true },
    );
  } else {
    const ver = async (cmd: string, args: string[], re: RegExp) => {
      const r = await sys.exec(cmd, args, { allowFail: true });
      return re.exec(`${r.stdout} ${r.stderr}`)?.[1] ?? null;
    };
    const node = await ver('node', ['-v'], /v?(\d+\.\d+\.\d+)/);
    // node may come from the distro (/usr/bin) or from a tarball install (/usr/local/bin -> /opt/node): use the path that exists
    let nodeBin = '/usr/bin/node';
    for (const cand of ['/usr/bin/node', '/usr/local/bin/node']) {
      if (await sys.exists(cand)) {
        nodeBin = cand;
        break;
      }
    }
    if (node) items.push({ runtime: 'node', version: node.split('.')[0], full_version: node, binary: nodeBin, default: true });
    for (const d of await sys.readDir('/opt/krevia/node')) {
      if (/^\d{1,3}$/.test(d) && (await sys.exists(`/opt/krevia/node/${d}/bin/node`)) && !items.some((i) => i.runtime === 'node' && i.version === d)) {
        items.push({ runtime: 'node', version: d, full_version: d, binary: `/opt/krevia/node/${d}/bin/node`, default: false });
      }
    }
    const py = await ver('python3', ['-V'], /Python (\d+\.\d+\.\d+)/);
    if (py) items.push({ runtime: 'python', version: py.split('.').slice(0, 2).join('.'), full_version: py, binary: '/usr/bin/python3', default: true });
    for (const f of await sys.readDir('/usr/bin')) {
      const m = /^python(3\.\d{1,2})$/.exec(f);
      if (m && !items.some((i) => i.runtime === 'python' && i.version === m[1])) {
        items.push({ runtime: 'python', version: m[1], full_version: m[1], binary: `/usr/bin/${f}`, default: false });
      }
    }
    if (await sys.exists('/usr/bin/ruby')) {
      const rb = await ver('ruby', ['-v'], /ruby (\d+\.\d+\.\d+)/);
      if (rb) items.push({ runtime: 'ruby', version: rb.split('.').slice(0, 2).join('.'), full_version: rb, binary: '/usr/bin/ruby', default: true });
    }
  }
  for (const e of settings().extra_runtimes) {
    if (!items.some((i) => i.runtime === e.runtime && i.version === e.version)) {
      items.push({ runtime: e.runtime, version: e.version, full_version: e.version, binary: e.binary, default: false });
    }
  }
  runtimeCache = { at: Date.now(), items };
  return items;
}

async function resolveRuntime(runtime: Runtime, version: string): Promise<RuntimeInfo> {
  const found = (await detectRuntimes()).find((r) => r.runtime === runtime && r.version === version);
  if (!found) {
    throw bad(`${RUNTIME_LABEL[runtime]} versi ${version} belum terpasang di server ini.`, `${RUNTIME_LABEL[runtime]} version ${version} is not installed on this server.`);
  }
  return found;
}

// ------------------------------------------------------------------ env vars
export function parseEnv(app: Pick<AppRow, 'env'>): EnvVar[] {
  return json<EnvVar[]>(app.env, []);
}

export function maskEnv(env: EnvVar[]): EnvVar[] {
  return env.map((e) => (e.secret ? { ...e, value: MASK } : e));
}

/** Validate user-supplied env vars; secret entries still holding the mask keep their stored value. */
export function normalizeEnv(input: { key: string; value: string; secret?: boolean }[], previous: EnvVar[] = []): EnvVar[] {
  if (input.length > 50) throw bad('Maksimal 50 variabel lingkungan.', 'At most 50 environment variables are allowed.');
  const seen = new Set<string>();
  return input.map((e) => {
    const key = e.key.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)) {
      throw bad(`Nama variabel "${key}" tidak valid (huruf, angka, garis bawah; tidak boleh diawali angka).`, `Variable name "${key}" is not valid (letters, digits, underscore; must not start with a digit).`);
    }
    if (RESERVED_ENV.has(key.toUpperCase()) || key.toUpperCase().startsWith('KP_')) {
      throw bad(`Variabel "${key}" diatur otomatis oleh panel dan tidak bisa diubah.`, `The variable "${key}" is managed by the panel and cannot be changed.`);
    }
    if (seen.has(key)) throw bad(`Variabel "${key}" ditulis dua kali.`, `The variable "${key}" appears twice.`);
    seen.add(key);
    let value = e.value;
    if (e.secret && value === MASK) {
      const old = previous.find((p) => p.key === key);
      if (!old) throw bad(`Isi nilai untuk variabel rahasia "${key}".`, `Provide a value for the secret variable "${key}".`);
      value = old.value;
    }
    if (value.length > 4096 || /[\u0000\r\n]/.test(value)) {
      throw bad(`Nilai variabel "${key}" tidak valid (maks. 4096 karakter, satu baris).`, `The value of "${key}" is not valid (max 4096 characters, single line).`);
    }
    return { key, value, secret: !!e.secret };
  });
}

const envQuote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`;

// ------------------------------------------------------------------ ports
async function listeningPorts(): Promise<Set<number>> {
  const set = new Set<number>();
  if (sys.isSim) return set;
  const r = await sys.exec('ss', ['-ltnH'], { allowFail: true });
  for (const line of r.stdout.split('\n')) {
    const m = /:(\d+)\s/.exec(line.trim().split(/\s+/)[3] + ' ');
    if (m) set.add(Number(m[1]));
  }
  return set;
}

export async function allocatePort(): Promise<number> {
  const { port_min, port_max } = settings();
  const used = new Set(all<{ port: number }>('SELECT port FROM devtools_apps').map((r) => r.port));
  const busy = await listeningPorts();
  for (let p = port_min; p <= port_max; p++) {
    if (!used.has(p) && !busy.has(p)) return p;
  }
  throw httpError.conflict({ id: 'Tidak ada port kosong di server ini. Hubungi administrator.', en: 'There are no free ports on this server. Contact the administrator.' });
}

// ------------------------------------------------------------------ rendering
function appAbsRoot(account: AccountRow, app: AppRow) {
  return path.posix.join(account.home_dir, app.app_root);
}

async function wrapperScript(account: AccountRow, app: AppRow): Promise<string> {
  const rt = await resolveRuntime(app.runtime, app.runtime_version);
  const binDir = path.posix.dirname(rt.binary);
  const venv = venvDir(account, app);
  const root = appAbsRoot(account, app);
  const startup = app.startup_file || DEFAULT_STARTUP[app.runtime];
  const out = ['#!/bin/bash', '# Dibuat oleh Krevia Panel — jangan diubah manual. / Generated by Krevia Panel — do not edit.', 'set -e', `cd ${shq(root)}`];
  const pathParts = [binDir];
  if (app.runtime === 'python') pathParts.unshift(`${venv}/bin`);
  if (app.runtime === 'node') pathParts.push(`${root}/node_modules/.bin`);
  out.push(`export PATH=${shq(`${pathParts.join(':')}:/usr/local/bin:/usr/bin:/bin`)}`);
  if (app.runtime === 'ruby') out.push(`export BUNDLE_PATH=${shq(`${root}/vendor/bundle`)}`);
  if (app.start_command.trim()) {
    out.push(`exec ${app.start_command.trim()}`);
  } else if (app.runtime === 'node') {
    out.push(`exec ${shq(rt.binary)} ${shq(startup)}`);
  } else if (app.runtime === 'python') {
    out.push(`PY=${shq(rt.binary)}`, `[ -x ${shq(`${venv}/bin/python`)} ] && PY=${shq(`${venv}/bin/python`)}`, `exec "$PY" ${shq(startup)}`);
  } else if (startup.endsWith('config.ru')) {
    out.push(`exec bundle exec rackup -o 127.0.0.1 -p "$PORT" ${shq(startup)}`);
  } else {
    out.push(`exec ${shq(rt.binary)} ${shq(startup)}`);
  }
  return `${out.join('\n')}\n`;
}

function envFile(app: AppRow): string {
  const rows: string[] = [`PORT=${app.port}`, 'HOST=127.0.0.1'];
  if (app.runtime === 'node') rows.push(`NODE_ENV=${app.mode}`);
  if (app.runtime === 'ruby') rows.push(`RACK_ENV=${app.mode}`, `RAILS_ENV=${app.mode}`);
  if (app.runtime === 'python') rows.push(`APP_ENV=${app.mode}`, 'PYTHONUNBUFFERED=1');
  for (const e of parseEnv(app)) rows.push(`${e.key}=${envQuote(e.value)}`);
  return `${rows.join('\n')}\n`;
}

function unitFile(account: AccountRow, app: AppRow): string {
  const lim = accountLimits(account);
  const base = baseName(account, app);
  const safeName = app.name.replace(/[^A-Za-z0-9 ._-]/g, '');
  const l = [
    '[Unit]',
    `Description=Krevia app ${safeName} (${account.username})`,
    'After=network.target',
    'StartLimitIntervalSec=60',
    'StartLimitBurst=5',
    '',
    '[Service]',
    'Type=simple',
    `User=${account.username}`,
    `Group=${account.username}`,
    `WorkingDirectory=${appAbsRoot(account, app)}`,
    `EnvironmentFile=${appsEtc}/${base}.env`,
    `ExecStart=/bin/bash ${appsEtc}/${base}.sh`,
    'Restart=on-failure',
    'RestartSec=3',
    'NoNewPrivileges=yes',
    'PrivateTmp=yes',
    'ProtectSystem=full',
    'LimitNOFILE=65536',
    `SyslogIdentifier=${base}`,
  ];
  if (lim.memory_mb > 0) l.push(`MemoryMax=${lim.memory_mb}M`);
  if (lim.cpu_percent > 0) l.push(`CPUQuota=${lim.cpu_percent}%`);
  if (lim.max_processes > 0) l.push(`TasksMax=${lim.max_processes}`);
  l.push('', '[Install]', 'WantedBy=multi-user.target', '');
  return l.join('\n');
}

async function simLog(account: AccountRow, app: Pick<AppRow, 'id'>, line: string) {
  if (!sys.isSim) return;
  await sys.appendFile(simLogPath(account, app), `${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${line}\n`).catch(() => {});
}

/** Write env, wrapper and unit; validate; restore the previous files when validation fails. */
export async function writeAppFiles(account: AccountRow, app: AppRow) {
  const base = baseName(account, app);
  const files: [string, string, number][] = [
    [`${appsEtc}/${base}.env`, envFile(app), 0o600],
    [`${appsEtc}/${base}.sh`, await wrapperScript(account, app), 0o755],
    [`${SYSTEMD_DIR}/${base}.service`, unitFile(account, app), 0o644],
  ];
  const previous = new Map<string, string | null>();
  for (const [p] of files) previous.set(p, await sys.readFile(p));
  await sys.mkdir(appsEtc, { mode: 0o755 });
  for (const [p, content, mode] of files) await sys.writeFile(p, content, { mode, mkdir: true });
  try {
    const unitPath = `${SYSTEMD_DIR}/${base}.service`;
    await sys.exec('systemd-analyze', ['verify', unitPath], { accountId: account.id, simulate: () => ({ stdout: '' }) });
    await sys.exec('systemctl', ['daemon-reload'], { accountId: account.id });
  } catch (err: any) {
    for (const [p, old] of previous) {
      if (old === null) await sys.remove(p).catch(() => {});
      else await sys.writeFile(p, old, { mode: p.endsWith('.sh') ? 0o755 : p.endsWith('.env') ? 0o600 : 0o644 }).catch(() => {});
    }
    await sys.exec('systemctl', ['daemon-reload'], { accountId: account.id, allowFail: true }).catch(() => {});
    throw httpError.server({
      id: `Konfigurasi layanan aplikasi ditolak sistem dan dibatalkan: ${String(err?.stderr || err?.message || '').slice(0, 300)}`,
      en: `The application service configuration was rejected by the system and rolled back: ${String(err?.stderr || err?.message || '').slice(0, 300)}`,
    });
  }
}

// ------------------------------------------------------------------ lifecycle
export function getApp(account: AccountRow, id: number | string): AppRow {
  const app = get<AppRow>('SELECT * FROM devtools_apps WHERE id = ? AND account_id = ?', Number(id), account.id);
  if (!app) throw httpError.notFound({ id: 'Aplikasi tidak ditemukan.', en: 'Application not found.' });
  return app;
}

export async function liveStatus(account: AccountRow, app: AppRow): Promise<AppRow['status']> {
  if (sys.isSim) return app.status;
  const r = await sys.exec('systemctl', ['is-active', unitName(account, app)], { allowFail: true });
  const s = r.stdout.trim();
  const status = s === 'active' || s === 'activating' ? 'running' : s === 'failed' ? 'failed' : 'stopped';
  if (status !== app.status) update('devtools_apps', app.id, { status, updated_at: sqlDate() });
  return status;
}

export async function readAppLogs(account: AccountRow, app: AppRow, n: number): Promise<{ source: string; lines: string[] }> {
  if (sys.isSim) {
    const text = (await sys.readFile(simLogPath(account, app))) ?? '';
    return { source: 'file', lines: tailLines(text, n) };
  }
  const r = await sys.exec('journalctl', ['-u', unitName(account, app), '-n', String(n), '--no-pager', '-o', 'short-iso'], { allowFail: true });
  return { source: 'journal', lines: tailLines(r.stdout, n) };
}

export async function startApp(account: AccountRow, app: AppRow, action: 'start' | 'restart' = 'start') {
  await writeAppFiles(account, app); // always refresh limits / runtime path before (re)starting
  const unit = unitName(account, app);
  if (action === 'start') await sys.exec('systemctl', ['enable', unit], { accountId: account.id, allowFail: true });
  await sys.service(unit, action, { accountId: account.id });
  let status: AppRow['status'] = 'running';
  if (sys.isLinux) {
    await new Promise((r) => setTimeout(r, 1200));
    status = await liveStatus(account, { ...app, status: 'running' });
  }
  const now = sqlDate();
  update('devtools_apps', app.id, { status, last_started_at: now, updated_at: now });
  await simLog(account, app, `Aplikasi ${action === 'start' ? 'dimulai' : 'dimulai ulang'} — mendengarkan di 127.0.0.1:${app.port} (${RUNTIME_LABEL[app.runtime]} ${app.runtime_version}).`);
  if (status === 'failed') {
    const logs = (await readAppLogs(account, app, 8)).lines.join('\n');
    throw httpError.conflict({
      id: `Aplikasi langsung berhenti setelah dijalankan. Periksa file mulai dan log berikut:\n${logs}`,
      en: `The application stopped right after starting. Check the startup file and this log:\n${logs}`,
    });
  }
}

export async function stopApp(account: AccountRow, app: AppRow, opts: { disable?: boolean } = {}) {
  const unit = unitName(account, app);
  await sys.service(unit, 'stop', { accountId: account.id, allowFail: true });
  if (opts.disable) await sys.exec('systemctl', ['disable', unit], { accountId: account.id, allowFail: true });
  update('devtools_apps', app.id, { status: 'stopped', updated_at: sqlDate() });
  await simLog(account, app, 'Aplikasi dihentikan.');
}

/** Remove the unit and generated files (not the user's code). */
export async function removeAppFiles(account: AccountRow, app: AppRow) {
  const base = baseName(account, app);
  await stopApp(account, app, { disable: true }).catch(() => {});
  for (const p of [`${SYSTEMD_DIR}/${base}.service`, `${appsEtc}/${base}.env`, `${appsEtc}/${base}.sh`]) await sys.remove(p).catch(() => {});
  await sys.exec('systemctl', ['daemon-reload'], { accountId: account.id, allowFail: true });
  await sys.exec('systemctl', ['reset-failed', unitName(account, app)], { accountId: account.id, allowFail: true });
  await sys.remove(simLogPath(account, app)).catch(() => {});
}

export async function deleteApp(account: AccountRow, app: AppRow, opts: { deleteFiles?: boolean } = {}) {
  await removeAppFiles(account, app);
  if (opts.deleteFiles) {
    // removed as the account user and only when the path really is inside the home (no symlink escape)
    if (app.app_root) await removeInHome(account, appAbsRoot(account, app), { recursive: true });
    await removeInHome(account, venvDir(account, app), { recursive: true });
  }
  run('DELETE FROM devtools_apps WHERE id = ?', app.id);
  if (app.domain_id) await rebuildSite(app.domain_id).catch(() => {});
}

// ------------------------------------------------------------------ scaffolding
const SAMPLES: Record<Runtime, (name: string) => string> = {
  node: (name) =>
    `// Aplikasi contoh Krevia Panel — ganti dengan kode Anda.\nconst http = require('node:http');\nconst port = process.env.PORT || 3000;\nhttp\n  .createServer((req, res) => {\n    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });\n    res.end('<h1>${name}</h1><p>Aplikasi Node.js Anda berjalan di Krevia Panel.</p>');\n  })\n  .listen(port, process.env.HOST || '127.0.0.1', () => console.log('Mendengarkan di port ' + port));\n`,
  python: (name) =>
    `# Aplikasi contoh Krevia Panel — ganti dengan kode Anda.\nimport os\nfrom http.server import BaseHTTPRequestHandler, HTTPServer\n\nclass Handler(BaseHTTPRequestHandler):\n    def do_GET(self):\n        self.send_response(200)\n        self.send_header('Content-Type', 'text/html; charset=utf-8')\n        self.end_headers()\n        self.wfile.write('<h1>${name}</h1><p>Aplikasi Python Anda berjalan di Krevia Panel.</p>'.encode())\n\nport = int(os.environ.get('PORT', '8000'))\nprint('Mendengarkan di port', port, flush=True)\nHTTPServer((os.environ.get('HOST', '127.0.0.1'), port), Handler).serve_forever()\n`,
  ruby: (name) =>
    `# Aplikasi contoh Krevia Panel — ganti dengan kode Anda.\nrequire 'socket'\nport = (ENV['PORT'] || 3000).to_i\nserver = TCPServer.new(ENV['HOST'] || '127.0.0.1', port)\nputs "Mendengarkan di port #{port}"\nloop do\n  client = server.accept\n  client.gets\n  body = '<h1>${name}</h1><p>Aplikasi Ruby Anda berjalan di Krevia Panel.</p>'\n  client.print "HTTP/1.1 200 OK\\r\\nContent-Type: text/html; charset=utf-8\\r\\nContent-Length: #{body.bytesize}\\r\\nConnection: close\\r\\n\\r\\n#{body}"\n  client.close\nend\n`,
};

export async function scaffoldApp(account: AccountRow, app: AppRow) {
  const root = await resolveInHome(account, app.app_root);
  await mkdirUser(account, root);
  if (app.start_command.trim()) return false;
  const startup = app.startup_file || DEFAULT_STARTUP[app.runtime];
  if (startup.endsWith('config.ru')) return false;
  const target = await resolveInHome(account, path.posix.join(app.app_root, startup));
  if (await sys.exists(target)) return false;
  await writeUserFile(account, target, SAMPLES[app.runtime](app.name.replace(/[^A-Za-z0-9 ._-]/g, '')));
  if (app.runtime === 'node' && !(await sys.exists(path.posix.join(root, 'package.json')))) {
    const pkg = { name: app.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+/, '') || 'app', version: '1.0.0', private: true, main: startup, scripts: { start: `node ${startup}` } };
    await writeUserFile(account, path.posix.join(root, 'package.json'), `${JSON.stringify(pkg, null, 2)}
`);
  }
  return true;
}

// ------------------------------------------------------------------ install / script tasks
const busy = new Set<number>();

export async function runAppTask(
  account: AccountRow,
  app: AppRow,
  task: { kind: 'install' } | { kind: 'script'; script: string },
  log: (line: string) => void,
) {
  if (busy.has(app.id)) throw httpError.conflict({ id: 'Aplikasi ini sedang menjalankan tugas lain. Tunggu sampai selesai.', en: 'This application is busy with another task. Wait until it finishes.' });
  busy.add(app.id);
  try {
    const rt = await resolveRuntime(app.runtime, app.runtime_version);
    const root = await resolveInHome(account, app.app_root);
    const binDir = path.posix.dirname(rt.binary);
    const env = { PATH: `${binDir}:/usr/local/bin:/usr/bin:/bin`, npm_config_cache: `${account.home_dir}/.npm`, npm_config_update_notifier: 'false', CI: '1' };
    const step = async (cmd: string, args: string[], simulated: string) => {
      log(`$ ${[cmd, ...args].join(' ')}`);
      const r = await asUser(account, cmd, args, { cwd: root, env, timeoutMs: 15 * 60_000, allowFail: true, simulate: () => ({ stdout: simulated }) });
      for (const l of tailLines(`${r.stdout}\n${r.stderr}`, 60)) if (l.trim()) log(l);
      if (r.code !== 0) throw httpError.conflict({ id: `Perintah gagal (kode ${r.code}). Lihat log tugas.`, en: `The command failed (exit code ${r.code}). See the task log.` });
    };
    const has = (f: string) => sys.exists(path.posix.join(root, f));
    if (task.kind === 'script') {
      if (app.runtime !== 'node') throw bad('Menjalankan skrip hanya tersedia untuk aplikasi Node.js.', 'Running scripts is only available for Node.js applications.');
      if (!/^[A-Za-z0-9:_.-]{1,64}$/.test(task.script) || task.script.startsWith('-')) throw bad('Nama skrip tidak valid.', 'Invalid script name.');
      await step('npm', ['run', task.script, '--if-present'], `> ${task.script}\nSelesai.`);
      return;
    }
    if (app.runtime === 'node') {
      if (!(await sys.exists(root)))
        throw bad(
          `Folder aplikasi "${app.app_root}" belum ada di akun Anda. Buat folder tersebut dan unggah file aplikasi (termasuk package.json) lewat File Manager, atau ubah Application root pada pengaturan aplikasi, lalu pasang dependensi lagi.`,
          `The application folder "${app.app_root}" does not exist in your account yet. Create it and upload your app files (including package.json) with the File Manager, or change the Application root in the app settings, then install the dependencies again.`,
        );
      if (!(await has('package.json')))
        throw bad(
          `File package.json tidak ditemukan di folder aplikasi "${app.app_root}". Unggah package.json ke folder tersebut (atau jalankan "npm init -y" di terminal), lalu pasang dependensi lagi.`,
          `package.json was not found in the application folder "${app.app_root}". Upload package.json to that folder (or run "npm init -y" in the terminal), then install the dependencies again.`,
        );
      await step('npm', [(await has('package-lock.json')) ? 'ci' : 'install', '--no-audit', '--no-fund', ...(app.mode === 'production' ? ['--omit=dev'] : [])], 'added 54 packages in 4s');
      if (sys.isSim) await writeUserFile(account, `${root}/node_modules/.kp-installed`, `${new Date().toISOString()}\n`);
    } else if (app.runtime === 'python') {
      const venv = venvDir(account, app);
      if (!(await sys.exists(`${venv}/bin/python`)) && !(sys.isSim && (await sys.exists(`${venv}/pyvenv.cfg`)))) {
        await mkdirUser(account, path.posix.dirname(venv));
        await step(rt.binary, ['-m', 'venv', venv], 'Lingkungan virtual dibuat.');
        if (sys.isSim) await writeUserFile(account, `${venv}/pyvenv.cfg`, `home = ${binDir}\nversion = ${rt.full_version}\n`);
      }
      if (await has('requirements.txt')) await step(`${venv}/bin/pip`, ['install', '--disable-pip-version-check', '-r', 'requirements.txt'], 'Successfully installed paket-paket dari requirements.txt');
      else log('requirements.txt tidak ditemukan — hanya lingkungan virtual yang dibuat.');
    } else {
      if (!(await has('Gemfile'))) throw bad('File Gemfile tidak ditemukan di folder aplikasi.', 'Gemfile was not found in the application folder.');
      await step('bundle', ['install', '--jobs', '2'], 'Bundle complete! 12 Gemfile dependencies installed.');
    }
    update('devtools_apps', app.id, { last_install_at: sqlDate(), updated_at: sqlDate() });
    await simLog(account, app, 'Dependensi dipasang.');
  } finally {
    busy.delete(app.id);
  }
}

// ------------------------------------------------------------------ nginx reverse proxy
function proxyBlock(app: AppRow): string[] {
  return [
    `proxy_pass http://127.0.0.1:${app.port};`,
    'proxy_http_version 1.1;',
    'proxy_set_header Host $host;',
    'proxy_set_header X-Real-IP $remote_addr;',
    'proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
    'proxy_set_header X-Forwarded-Proto $scheme;',
    'proxy_set_header X-Forwarded-Host $host;',
    'proxy_set_header Upgrade $http_upgrade;',
    'proxy_set_header Connection $http_connection;',
    'proxy_read_timeout 120s;',
    'proxy_send_timeout 120s;',
    'client_max_body_size 64m;',
  ];
}

export function registerAppProxy() {
  registerVhostContributor('devtools-apps', (ctx) => {
    if (ctx.suspended) return null;
    const apps = all<AppRow>('SELECT * FROM devtools_apps WHERE domain_id = ? AND enabled = 1 ORDER BY LENGTH(url_path) DESC, id', ctx.domain.id);
    if (!apps.length) return null;
    const locations: string[] = [];
    let rootLocation: string | undefined;
    let disablePhp = false;
    for (const app of apps) {
      const body = proxyBlock(app).map((l) => `    ${l}`).join('\n');
      if (app.url_path === '/') {
        rootLocation = `location / {\n${body}\n}`;
        disablePhp = true;
      } else {
        locations.push(`# kp-app ${app.id} (${app.name})\nlocation ^~ ${app.url_path}/ {\n${body}\n}`, `location = ${app.url_path} {\n${body}\n}`);
      }
    }
    return { locations, rootLocation, disablePhp };
  });
}

// ------------------------------------------------------------------ presentation
/** Row of a list query that already joined the domain (`d_name`, `d_ssl`) — avoids one lookup per app. */
export type AppListRow = AppRow & { d_name?: string | null; d_ssl?: number | null };

export function presentApp(app: AppListRow, opts: { account?: AccountRow; reveal?: boolean } = {}) {
  const domain: Pick<DomainRow, 'name' | 'ssl_enabled'> | undefined =
    'd_name' in app
      ? app.d_name
        ? ({ name: app.d_name, ssl_enabled: app.d_ssl ?? 0 } as Pick<DomainRow, 'name' | 'ssl_enabled'>)
        : undefined
      : app.domain_id
        ? get<DomainRow>('SELECT name, ssl_enabled FROM domains WHERE id = ?', app.domain_id)
        : undefined;
  const env = parseEnv(app);
  return {
    id: app.id,
    account_id: app.account_id,
    name: app.name,
    runtime: app.runtime,
    runtime_version: app.runtime_version,
    domain_id: app.domain_id,
    domain: domain?.name ?? null,
    url_path: app.url_path,
    url: domain ? `${domain.ssl_enabled ? 'https' : 'http'}://${domain.name}${app.url_path === '/' ? '/' : `${app.url_path}/`}` : null,
    app_root: app.app_root,
    startup_file: app.startup_file,
    start_command: app.start_command,
    mode: app.mode,
    port: app.port,
    env: opts.reveal ? env : maskEnv(env),
    enabled: !!app.enabled,
    autostart: !!app.autostart,
    status: app.status,
    unit: opts.account ? unitName(opts.account, app) : null,
    last_started_at: app.last_started_at,
    last_install_at: app.last_install_at,
    created_at: app.created_at,
    updated_at: app.updated_at,
  };
}

export const countApps = (accountId: number) => Number(scalar('SELECT COUNT(*) FROM devtools_apps WHERE account_id = ?', accountId));
