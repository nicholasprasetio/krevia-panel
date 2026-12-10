/**
 * Guards for real servers (audit before the first git commit, 2026-12-10, and its review):
 *  - demo data is refused in linux mode, before --reset can delete the database (demo passwords are public);
 *  - a database a real server has used is refused as well, whatever the mode of the process that runs the seed;
 *  - <repo>/.env is a development file only: ignored when KP_ENV_FILE or KP_MODE=linux configures the process;
 *  - the server-database check fails closed: a database it cannot read (locked, not a database) is refused;
 *  - the CLI tools refuse to run on a server without KP_ENV_FILE, or with one that names a missing file (they would use
 *    a simulation database), and print a command that works.
 * Seed and config cases run in child processes, because config.ts reads the environment once at import. The seed
 * children run in a sandbox that refuses to load any panel module besides seed.ts, config.ts and server-marker.ts: if a
 * guard ever regresses, the test fails at the first import instead of provisioning for real (useradd as root on Linux).
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SERVER_ENV_FILE, serverEnvProblem } from '../src/cli/server-env.ts';
import { SERVER_DB_MARKER, checkServerDatabase } from '../src/core/server-marker.ts';

const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = (...p: string[]) => join(serverRoot, 'src', ...p);
const url = (file: string) => pathToFileURL(file).href;
const seedCli = src('core', 'seed.ts');
const temps: string[] = [];
const temp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

/** Runs node with a clean Krevia environment: only the given KP_* / NODE_ENV values are set. */
function node(args: string[], env: Record<string, string>) {
  const base: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(KP_|NODE_ENV$)/.test(k)) base[k] = v;
  return spawnSync(process.execPath, args, { env: { ...base, KP_SECRET: 'x'.repeat(48), ...env }, encoding: 'utf8', timeout: 60_000 });
}

// Sandbox for the children (see the header): module resolution is limited to node: builtins and the given files.
function sandbox(files: string[]) {
  const hook = join(temp('kp-sandbox-'), 'sandbox.mjs');
  writeFileSync(hook, [
    "import { registerHooks } from 'node:module';",
    `const allowed = new Set(${JSON.stringify(files.map(url))});`,
    'registerHooks({',
    '  resolve(specifier, context, nextResolve) {',
    '    const r = nextResolve(specifier, context);',
    "    if (r.url.startsWith('node:') || allowed.has(r.url)) return r;",
    "    throw new Error('test sandbox: the process went past its guards and tried to load ' + r.url);",
    '  },',
    '});',
  ].join('\n'));
  return (args: string[]) => ['--import', url(hook), ...args];
}
const sandboxed = sandbox([seedCli, src('config.ts'), src('core', 'server-marker.ts')]);

/** A database holding the server marker, like one a real server has used (plain journal mode, so a lock blocks readers). */
function markedDatabase(file: string) {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(SERVER_DB_MARKER, '{}');
  db.close();
}
const seedDemoCall = `import(${JSON.stringify(url(seedCli))}).then((m) => m.seedDemo({ quiet: true })).then(() => process.exit(0), (e) => { console.error(e.message); process.exit(3); });`;

describe('seed: demo data is refused on a real server', () => {
  it('KP_MODE=linux: --reset --force exits 1 and leaves the database alone', () => {
    const dir = temp('kp-seed-linux-');
    writeFileSync(join(dir, 'krevia.db'), 'real customers');
    const r = node(sandboxed([seedCli, '--reset', '--force']), { KP_MODE: 'linux', KP_DATA_DIR: dir });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /KP_MODE=linux/);
    assert.equal(readFileSync(join(dir, 'krevia.db'), 'utf8'), 'real customers');
    assert.doesNotMatch(r.stdout, /Demo logins/);
  });

  it('linux mode from KP_ENV_FILE (how CLI tools run on a server) is refused on an empty panel too', () => {
    const dir = temp('kp-seed-envfile-');
    writeFileSync(join(dir, 'krevia.env'), `KP_MODE=linux\nKP_DATA_DIR=${dir}\n`);
    const r = node(sandboxed([seedCli]), { KP_ENV_FILE: join(dir, 'krevia.env') });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /KP_MODE=linux/);
    assert.equal(existsSync(join(dir, 'krevia.db')), false, 'no database is created');
  });

  it('seedDemo() itself throws in linux mode (any future caller is covered)', () => {
    const dir = temp('kp-seed-fn-');
    const r = node(sandboxed(['-e', seedDemoCall]), { KP_MODE: 'linux', KP_DATA_DIR: dir });
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.match(r.stderr, /simulasi/);
  });

  it('a database a real server has used is refused in sim mode too, before --reset deletes it', () => {
    const dir = temp('kp-seed-serverdb-');
    const dbFile = join(dir, 'krevia.db');
    // what the panel does in linux mode (applyCoreSchema -> markServerDatabase), run here in sim mode
    const stamp = `Promise.all([import(${JSON.stringify(url(src('app.ts')))}), import(${JSON.stringify(url(src('core', 'server-marker.ts')))})]).then(([app, marker]) => { app.applyCoreSchema(); app.markServerDatabase('linux'); console.log('marked=' + marker.isServerDatabase(${JSON.stringify(dbFile)})); process.exit(0); });`;
    const s = node(['-e', stamp], { KP_MODE: 'sim', KP_DATA_DIR: dir });
    assert.equal(s.status, 0, s.stdout + s.stderr);
    assert.match(s.stdout, /marked=true/);

    const r = node(sandboxed([seedCli, '--reset']), { KP_MODE: 'sim', KP_DATA_DIR: dir });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /server sungguhan/);
    assert.doesNotMatch(r.stdout, /wiped|Demo logins/);
    assert.ok(existsSync(dbFile), 'the database is not deleted');

    const f = node(sandboxed(['-e', seedDemoCall]), { KP_MODE: 'sim', KP_DATA_DIR: dir });
    assert.equal(f.status, 3, f.stdout + f.stderr);
    assert.match(f.stderr, /server sungguhan/);
  });

  it('an unmarked database (sim mode, applyCoreSchema) is not mistaken for a server database', () => {
    const dir = temp('kp-seed-simdb-');
    const dbFile = join(dir, 'krevia.db');
    const probe = `Promise.all([import(${JSON.stringify(url(src('app.ts')))}), import(${JSON.stringify(url(src('core', 'server-marker.ts')))})]).then(([app, marker]) => { app.applyCoreSchema(); console.log('marked=' + marker.isServerDatabase(${JSON.stringify(dbFile)})); process.exit(0); });`;
    const s = node(['-e', probe], { KP_MODE: 'sim', KP_DATA_DIR: dir });
    assert.equal(s.status, 0, s.stdout + s.stderr);
    assert.match(s.stdout, /marked=false/);
  });

  it('the check fails closed: only a missing file or one without the settings table counts as unused', () => {
    const dir = temp('kp-seed-check-');
    assert.deepEqual(checkServerDatabase(join(dir, 'missing.db')), { server: false });
    writeFileSync(join(dir, 'empty.db'), '');
    assert.deepEqual(checkServerDatabase(join(dir, 'empty.db')), { server: false });
    markedDatabase(join(dir, 'marked.db'));
    assert.deepEqual(checkServerDatabase(join(dir, 'marked.db')), { server: true, reason: 'marker' });
    writeFileSync(join(dir, 'junk.db'), 'not a sqlite file, maybe a damaged one '.repeat(200));
    const junk = checkServerDatabase(join(dir, 'junk.db'));
    assert.equal(junk.server, true);
    assert.equal(junk.server && junk.reason, 'unreadable');
  });

  it('a server database that another process holds locked is refused, not deleted (review 2026-12-10)', async () => {
    const dir = temp('kp-seed-locked-');
    const dbFile = join(dir, 'krevia.db');
    markedDatabase(dbFile);
    // the panel stopping (last-connection checkpoint) or recovering after a crash holds a lock like this for a moment
    const holder = spawn(process.execPath, ['-e', "const d = new (require('node:sqlite').DatabaseSync)(process.argv[1]); d.exec('BEGIN EXCLUSIVE'); console.log('locked'); setInterval(() => {}, 1000);", dbFile], { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      await new Promise<void>((done, fail) => {
        holder.stdout.on('data', (b) => String(b).includes('locked') && done());
        holder.on('exit', (code) => fail(new Error(`lock holder exited early (${code})`)));
      });
      const r = node(sandboxed([seedCli, '--reset']), { KP_MODE: 'sim', KP_DATA_DIR: dir });
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr, /tidak bisa diperiksa/);
      assert.match(r.stderr, /locked/);
      assert.doesNotMatch(r.stdout, /wiped|Demo logins/);
    } finally {
      holder.kill();
    }
    assert.deepEqual(checkServerDatabase(dbFile), { server: true, reason: 'marker' }, 'the database is intact');
  });
});

describe('config: <repo>/.env is for development only', () => {
  // A copy of config.ts in a scratch "repo", so the real repository's .env (if any) plays no part.
  const repo = temp('kp-config-');
  mkdirSync(join(repo, 'server', 'src'), { recursive: true });
  copyFileSync(src('config.ts'), join(repo, 'server', 'src', 'config.ts'));
  writeFileSync(join(repo, '.env'), 'KP_LOG_LEVEL=from-dotenv\nKP_HOME_BASE=/dotenv-home\n');
  writeFileSync(join(repo, 'krevia.env'), 'KP_MODE=linux\nKP_LOG_LEVEL=from-envfile\n');
  const probe = `import(${JSON.stringify(url(join(repo, 'server', 'src', 'config.ts')))}).then(({ config }) => console.log(JSON.stringify({ mode: config.mode, logLevel: config.logLevel, homeBase: config.homeBase })));`;
  const read = (env: Record<string, string>) => {
    const r = node(['-e', probe], { KP_DATA_DIR: join(repo, 'data'), ...env });
    assert.equal(r.status, 0, r.stderr);
    return { cfg: JSON.parse(r.stdout.trim().split('\n').pop()!), stderr: r.stderr };
  };

  it('development (no KP_ENV_FILE, sim mode) reads .env', () => {
    const { cfg } = read({});
    assert.deepEqual(cfg, { mode: 'sim', logLevel: 'from-dotenv', homeBase: '/dotenv-home' });
  });

  it('KP_ENV_FILE set: .env neither overrides nor extends the server env file', () => {
    const { cfg, stderr } = read({ KP_ENV_FILE: join(repo, 'krevia.env') });
    assert.deepEqual(cfg, { mode: 'linux', logLevel: 'from-envfile', homeBase: '/home' });
    assert.match(stderr, /diabaikan/);
  });

  it('KP_MODE=linux from systemd (EnvironmentFile): .env is ignored', () => {
    const { cfg } = read({ KP_MODE: 'linux' });
    assert.equal(cfg.mode, 'linux');
    assert.equal(cfg.homeBase, '/home');
    assert.notEqual(cfg.logLevel, 'from-dotenv');
  });

  it('a KP_ENV_FILE that does not exist stops the process instead of falling back to the simulation defaults', () => {
    const r = node(['-e', probe], { KP_DATA_DIR: join(repo, 'data'), KP_ENV_FILE: join(repo, 'kreiva.env') });
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(r.stderr, /kreiva\.env: berkas tidak ada/);
  });
});

describe('CLI tools: a server needs KP_ENV_FILE', () => {
  const ctx = (files: string[], script?: string) => ({ exists: (p: string) => files.includes(p), appRoot: '/opt/krevia-panel', script });
  const onServer = ctx([SERVER_ENV_FILE]);
  const hint = (script?: string) => /^Jalankan \/ run: (.*)$/m.exec(serverEnvProblem({}, ctx([SERVER_ENV_FILE], script)) ?? '')?.[1];

  it('refuses a run on a server without KP_ENV_FILE, allows KP_ENV_FILE or KP_MODE=sim, and does nothing elsewhere', () => {
    assert.match(serverEnvProblem({}, onServer) ?? '', /KP_ENV_FILE=\/etc\/krevia\/krevia\.env/);
    // KP_MODE=linux alone still puts the database in <app>/data
    assert.match(serverEnvProblem({ KP_MODE: 'linux' }, onServer) ?? '', /Ditolak/);
    assert.equal(serverEnvProblem({ KP_ENV_FILE: SERVER_ENV_FILE }, onServer), null);
    assert.equal(serverEnvProblem({ KP_MODE: 'sim' }, onServer), null);
    assert.equal(serverEnvProblem({}, ctx([])), null);
  });

  it('refuses a KP_ENV_FILE that names a missing file, on a server and elsewhere (review 2026-12-10)', () => {
    const typo = serverEnvProblem({ KP_ENV_FILE: '/etc/krevia/kreiva.env' }, onServer) ?? '';
    assert.match(typo, /\/etc\/krevia\/kreiva\.env, tetapi berkas itu tidak ada/);
    assert.match(typo, /KP_ENV_FILE=\/etc\/krevia\/krevia\.env node/);
    assert.match(serverEnvProblem({ KP_ENV_FILE: 'krevia.env', KP_MODE: 'sim' }, ctx([])) ?? '', /Ditolak/);
  });

  it('prints a command that still works after its cd, wherever the tool was started from (review 2026-12-10)', () => {
    assert.equal(hint('/opt/krevia-panel/server/src/cli/create-admin.ts'), 'cd /opt/krevia-panel && KP_ENV_FILE=/etc/krevia/krevia.env node server/src/cli/create-admin.ts ...');
    // a check started from a source copy outside the panel folder keeps its absolute path
    assert.equal(hint('/root/kp-src/deploy/checks/n17-tenant-symlink.ts'), 'cd /opt/krevia-panel && KP_ENV_FILE=/etc/krevia/krevia.env node /root/kp-src/deploy/checks/n17-tenant-symlink.ts ...');
    assert.equal(hint(undefined), 'cd /opt/krevia-panel && KP_ENV_FILE=/etc/krevia/krevia.env node server/src/cli/<tool>.ts ...');
  });

  it('the guard module itself stops the process: exit 1 for a missing KP_ENV_FILE, exit 0 for an existing one', () => {
    const guard = src('cli', 'require-server-env.ts');
    const run = sandbox([guard, src('cli', 'server-env.ts')]);
    const dir = temp('kp-cli-guard-');
    const missing = node(run([guard]), { KP_ENV_FILE: join(dir, 'missing.env') });
    assert.equal(missing.status, 1, missing.stdout + missing.stderr);
    assert.match(missing.stderr, /missing\.env, tetapi berkas itu tidak ada/);
    writeFileSync(join(dir, 'krevia.env'), 'KP_MODE=sim\n');
    const present = node(run([guard]), { KP_ENV_FILE: join(dir, 'krevia.env') });
    assert.equal(present.status, 0, present.stdout + present.stderr);
  });

  it('every CLI tool loads that check before anything that reads the configuration', () => {
    for (const tool of ['create-admin.ts', 'rerender-vhosts.ts']) {
      const firstImport = /^import\s.*$/m.exec(readFileSync(src('cli', tool), 'utf8'))?.[0];
      assert.equal(firstImport, "import './require-server-env.ts';", tool);
    }
    // the N17 server check imports the panel dynamically: the guard has to come first there too
    const n17 = readFileSync(join(serverRoot, '..', 'deploy', 'checks', 'n17-tenant-symlink.ts'), 'utf8');
    const guard = n17.indexOf('await import(`${APP}/cli/require-server-env.ts`)');
    assert.ok(guard > 0 && guard < n17.indexOf('await import(`${APP}/app.ts`)'), 'deploy/checks/n17-tenant-symlink.ts');
  });

  it('applyCoreSchema() writes the server marker (the seed refusal depends on it)', () => {
    const body = /export function applyCoreSchema\(\) \{([\s\S]*?)\n\}/.exec(readFileSync(src('app.ts'), 'utf8'))?.[1] ?? '';
    assert.match(body, /\bmarkServerDatabase\(\);/);
  });
});
