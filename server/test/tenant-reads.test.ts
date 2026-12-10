/**
 * N17 tenant trees (core/system.ts): root-run sys.* file helpers inside a customer home never follow a link out of
 * that home. exists/stat/readDir resolve through a verified O_PATH handle (a link out of the home reads as missing),
 * reads reopen only a verified regular file, and creating, renaming, chmod and chown act on /proc/self/fd/<n>.
 *  - sim mode (runs everywhere): behaviour is unchanged, sandbox links are still followed.
 *  - linux mode (runs only on Linux as root, skipped elsewhere): the real checks against a scratch homes base in the
 *    temp folder; nothing outside that folder is touched. deploy/checks/n17-tenant-symlink.ts covers a real account.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

const dataDir = mkdtempSync(join(tmpdir(), 'kp-test-'));
delete process.env.KP_ENV_FILE; // never the server's configuration
process.env.KP_DATA_DIR = dataDir;
process.env.KP_MODE = 'sim';
process.env.KP_DEMO = '0';
process.env.KP_LOG_LEVEL = 'silent';
const { config } = await import('../src/config.ts');
const { sys } = await import('../src/core/system.ts');

after(async () => {
  const { db } = await import('../src/core/db.ts');
  try {
    db.close();
  } catch {
    /* already closed */
  }
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* windows may keep handles briefly */
  }
});

describe('outside linux mode nothing changes (sim sandbox)', () => {
  it('exists/stat/readDir/readFile/writeFile/rename work on sandbox paths and still follow links', async () => {
    assert.equal(sys.mode, 'sim');
    await sys.writeFile('/home/tuser/public_html/index.html', 'hi');
    assert.equal(await sys.exists('/home/tuser/public_html/index.html'), true);
    assert.equal((await sys.stat('/home/tuser/public_html/index.html'))?.size, 2);
    assert.deepEqual(await sys.readDir('/home/tuser/public_html'), ['index.html']);
    assert.equal(await sys.readFile('/home/tuser/public_html/index.html'), 'hi');
    assert.equal(await sys.exists('/home/tuser/nope'), false);
    assert.equal(await sys.stat('/home/tuser/nope'), null);
    assert.deepEqual(await sys.readDir('/home/tuser/nope'), []);
    // a folder link out of the "home" (a junction on Windows needs no privilege): sim mode keeps following it
    await sys.writeFile('/srv/kp-outside/secret.txt', 'outside');
    symlinkSync(sys.path('/srv/kp-outside'), sys.path('/home/tuser/out'), 'junction');
    assert.equal(await sys.exists('/home/tuser/out/secret.txt'), true);
    assert.equal((await sys.stat('/home/tuser/out'))?.isDirectory(), true);
    assert.deepEqual(await sys.readDir('/home/tuser/out'), ['secret.txt']);
    assert.equal(await sys.readFile('/home/tuser/out/secret.txt'), 'outside');
    await sys.writeFile('/home/tuser/out/new.txt', 'n');
    assert.equal(readFileSync(sys.path('/srv/kp-outside/new.txt'), 'utf8'), 'n');
    await sys.rename('/home/tuser/out/new.txt', '/home/tuser/moved.txt');
    assert.equal(await sys.readFile('/home/tuser/moved.txt'), 'n');
  });
});

const linuxRoot = process.platform === 'linux' && process.getuid?.() === 0;

describe('linux mode: tenant trees never follow a link out of the home', { skip: linuxRoot ? false : 'needs Linux and root' }, () => {
  let base = '';
  let home = '';
  let out = '';
  const saved = { mode: config.mode, homeBase: config.homeBase };
  const writers: ChildProcess[] = [];
  const at = (rel: string) => join(home, rel);
  const sig = (p: string) => {
    const s = lstatSync(p);
    return `${p.slice(base.length)}=${s.uid}:${s.gid}:${(s.mode & 0o7777).toString(8)}`;
  };
  /** owner, mode and names of everything outside the home that the links point at */
  const outSig = () =>
    [out, join(out, 'secret.txt'), join(out, 'sub'), join(out, 'sub', 'g.txt'), join(out, 'fifo')].map(sig).join(' ') +
    ` names=${readdirSync(out).sort().join(',')}|${readdirSync(join(out, 'sub')).sort().join(',')}`;

  before(() => {
    base = mkdtempSync(join(tmpdir(), 'kp-tenant-'));
    home = join(base, 'homes', 'u');
    out = join(base, 'outside');
    mkdirSync(at('in'), { recursive: true });
    mkdirSync(join(base, 'homes', 'u2', 'data'), { recursive: true });
    mkdirSync(join(out, 'sub'), { recursive: true });
    writeFileSync(at('in/f.txt'), 'hi');
    writeFileSync(join(out, 'secret.txt'), 'outside secret', { mode: 0o600 });
    writeFileSync(join(out, 'sub', 'g.txt'), 'g', { mode: 0o600 });
    writeFileSync(join(base, 'homes', 'u2', 'data', 'h.txt'), 'u2');
    execFileSync('mkfifo', ['-m', '0600', join(out, 'fifo')]);
    symlinkSync(out, at('x')); // folder link out of the home
    symlinkSync(join(out, 'secret.txt'), at('fout')); // final link to a file out of the home
    symlinkSync(join(base, 'homes', 'u2'), at('sib')); // another home whose name starts with "u"
    symlinkSync(at('in'), at('inlink')); // folder link inside the home
    symlinkSync(at('in/f.txt'), at('flink')); // final link to a file inside the home
    config.mode = 'linux';
    config.homeBase = join(base, 'homes');
  });

  after(() => {
    config.mode = saved.mode;
    config.homeBase = saved.homeBase;
    for (const w of writers) w.kill('SIGKILL');
    if (base) rmSync(base, { recursive: true, force: true });
  });

  it('exists/stat/readDir: a link out of the home reads as missing', async () => {
    assert.equal(existsSync(join(out, 'secret.txt')), true); // the targets are there for root
    for (const rel of ['x', 'x/secret.txt', 'x/sub', 'x/sub/g.txt', 'fout', 'sib', 'sib/data/h.txt']) {
      assert.equal(await sys.exists(at(rel)), false, rel);
      assert.equal(await sys.stat(at(rel)), null, rel);
    }
    for (const rel of ['x', 'x/sub', 'sib', 'sib/data']) assert.deepEqual(await sys.readDir(at(rel)), [], rel);
  });

  it('exists/stat/readDir: links inside the home keep working', async () => {
    assert.equal(await sys.exists(at('inlink/f.txt')), true);
    assert.equal(await sys.exists(at('flink')), true);
    assert.equal((await sys.stat(at('inlink')))?.isDirectory(), true);
    assert.equal((await sys.stat(at('flink')))?.size, 2);
    assert.deepEqual(await sys.readDir(at('inlink')), ['f.txt']);
    assert.equal(await sys.exists(at('in/nope')), false);
    assert.equal(await sys.stat(at('in/nope')), null);
    assert.deepEqual(await sys.readDir(at('in/nope')), []);
  });

  it('a FIFO outside the home is never opened (its blocked writer stays blocked)', async () => {
    const marker = join(base, 'released');
    const w = spawn('sh', ['-c', 'echo x > "$0" && touch "$1"', join(out, 'fifo'), marker], { stdio: 'ignore' });
    writers.push(w);
    await sleep(300);
    assert.equal(await sys.readFile(at('x/fifo')), null);
    assert.equal(await sys.stat(at('x/fifo')), null);
    assert.equal(await sys.exists(at('x/fifo')), false);
    await assert.rejects(sys.chmod(at('x/fifo'), 0o666), { code: 'KP_TENANT_SYMLINK' });
    await sleep(300);
    assert.equal(existsSync(marker), false, 'the writer was released: something opened the FIFO');
    assert.equal(w.exitCode, null);
    assert.equal(statSync(join(out, 'fifo')).mode & 0o777, 0o600);
  });

  it('readFile: only regular files inside the home', async () => {
    assert.equal(await sys.readFile(at('inlink/f.txt')), 'hi');
    assert.equal(await sys.readFile(at('x/secret.txt')), null);
    assert.equal(await sys.readFile(at('fout')), null);
    assert.equal(await sys.readFile(at('flink')), null); // a final link is refused, as before
  });

  it('writeFile through a link out of the home creates nothing there (no stray temp file)', async () => {
    await assert.rejects(sys.writeFile(at('x/evil.txt'), 'x'), { code: 'KP_TENANT_SYMLINK' });
    await assert.rejects(sys.writeFile(at('x/evil.txt'), 'x', { mkdir: false }), { code: 'KP_TENANT_SYMLINK' });
    await assert.rejects(sys.writeFile(at('sib/data/evil.txt'), 'x', { mkdir: false }), { code: 'KP_TENANT_SYMLINK' });
    assert.deepEqual(readdirSync(out).filter((n) => n.startsWith('evil')), []);
    assert.deepEqual(readdirSync(join(base, 'homes', 'u2', 'data')).filter((n) => n.startsWith('evil')), []);
    // inside the home (also through an inside link) it works; a final link is replaced, not written through
    await sys.writeFile(at('inlink/w.txt'), 'w', { mode: 0o640, owner: { uid: 4242, gid: 4242 } });
    const w = lstatSync(at('in/w.txt'));
    assert.deepEqual([w.isFile(), w.uid, w.gid, w.mode & 0o777], [true, 4242, 4242, 0o640]);
    await sys.writeFile(at('flink'), 'replaced');
    assert.equal(lstatSync(at('flink')).isFile(), true);
    assert.equal(readFileSync(at('in/f.txt'), 'utf8'), 'hi');
    assert.deepEqual(readdirSync(at('in')).filter((n) => n.includes('.kp-tmp-')), []);
  });

  it('chmod/chown/mkdir/rename through a link out of the home are refused; inside the home they work', async () => {
    const before = outSig();
    const ids = { uid: 4242, gid: 4242 };
    await assert.rejects(sys.chmod(at('x/secret.txt'), 0o666), { code: 'KP_TENANT_SYMLINK' });
    await assert.rejects(sys.chown(at('x/secret.txt'), ids), { code: 'KP_TENANT_SYMLINK' });
    await assert.rejects(sys.chown(at('x/sub'), ids, { recursive: true }), { code: 'KP_TENANT_SYMLINK' });
    await assert.rejects(sys.chown(at('x'), ids, { recursive: true }), { code: 'KP_TENANT_SYMLINK' });
    await assert.rejects(sys.mkdir(at('x/sub'), { mode: 0o777 }));
    await assert.rejects(sys.rename(at('x/secret.txt'), at('stolen.txt')), { code: 'KP_TENANT_SYMLINK' });
    await assert.rejects(sys.rename(at('in/f.txt'), at('x/planted.txt')), { code: 'KP_TENANT_SYMLINK' });
    assert.equal(outSig(), before);
    assert.equal(existsSync(at('stolen.txt')), false);
    assert.equal(existsSync(at('in/f.txt')), true);

    await sys.chown(at('in'), { uid: 4343, gid: 4343 }, { recursive: true });
    assert.deepEqual([statSync(at('in')).uid, statSync(at('in/f.txt')).uid, statSync(at('in/w.txt')).gid], [4343, 4343, 4343]);
    await sys.chmod(at('in/f.txt'), 0o604);
    assert.equal(statSync(at('in/f.txt')).mode & 0o777, 0o604);
    await sys.mkdir(at('inlink'), { mode: 0o750 }); // an existing folder through an inside link: chmod through the handle
    assert.equal(statSync(at('in')).mode & 0o777, 0o750);
    await sys.rename(at('inlink/f.txt'), at('moved.txt'));
    assert.equal(readFileSync(at('moved.txt'), 'utf8'), 'hi');
    assert.equal(existsSync(at('in/f.txt')), false);
  });
});
