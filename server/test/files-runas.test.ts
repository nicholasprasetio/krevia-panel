/**
 * B11: in linux mode every mutating file-manager operation runs as the account user (runuser), never as root.
 * The linux branches are exercised here by flipping `sys.isLinux` and replacing `sys.execAs` / `sys.writeAs` with a
 * recorder that performs the same command inside the sandbox; the assertions check WHICH commands ran as WHICH user
 * and that the panel itself did not write the tenant paths.
 */
import assert from 'node:assert/strict';
import { createWriteStream, promises as fs } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { after, before, beforeEach, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let sys: typeof import('../src/core/system.ts').sys;
let fsops: typeof import('../src/modules/files/fsops.ts');
let archive: typeof import('../src/modules/files/archive.ts');
let account: import('../src/core/types.ts').AccountRow;
let calls: { user: string; cmd: string; args: string[] }[] = [];
let origWriteAs: typeof import('../src/core/system.ts').sys.writeAs;
const restore: (() => void)[] = [];

async function fakeExecAs(user: string, cmd: string, args: string[]): Promise<boolean> {
  calls.push({ user, cmd, args });
  const sep = args.indexOf('--');
  const flags = args.slice(0, sep);
  const paths = args.slice(sep + 1);
  switch (cmd) {
    case 'mkdir':
      for (const p of paths) await fs.mkdir(p, { recursive: flags.includes('-p') });
      break;
    case 'mv':
      await fs.rename(paths[0], paths[1]);
      break;
    case 'rm':
      for (const p of paths) await fs.rm(p, { recursive: flags.includes('-rf'), force: true });
      break;
    case 'cp':
      await fs.cp(paths[0], paths[1], { recursive: true, force: true, verbatimSymlinks: true });
      break;
    case 'chmod':
      for (const p of paths.slice(0)) await fs.chmod(p, parseInt(flags[0], 8));
      break;
    default:
      throw new Error(`unexpected ${cmd}`);
  }
  return true;
}

before(async () => {
  t = await setupTest({ only: ['files'] });
  sys = (await import('../src/core/system.ts')).sys;
  fsops = await import('../src/modules/files/fsops.ts');
  archive = await import('../src/modules/files/archive.ts');
  const db = await import('../src/core/db.ts');
  account = db.get('SELECT * FROM accounts WHERE id = ?', t.ids.account)!;
  await sys.mkdir(`${account.home_dir}/public_html/runas`);
  // the linux branches, with the privileged commands recorded and replayed inside the sandbox
  const desc = Object.getOwnPropertyDescriptor(sys, 'isLinux')!;
  Object.defineProperty(sys, 'isLinux', { get: () => true, configurable: true });
  restore.push(() => Object.defineProperty(sys, 'isLinux', desc));
  const execAs = sys.execAs;
  const writeAs = sys.writeAs;
  origWriteAs = writeAs;
  (sys as any).execAs = (user: string, cmd: string, args: string[]) => fakeExecAs(user, cmd, args);
  (sys as any).writeAs = async (user: string, target: string, source: Buffer | NodeJS.ReadableStream, opts: { transform?: NodeJS.ReadWriteStream } = {}) => {
    calls.push({ user, cmd: 'tee', args: ['--', target] });
    let bytes = 0;
    const src = Buffer.isBuffer(source) ? Readable.from([source]) : source;
    const out = createWriteStream(target, { flags: 'w' });
    await pipeline([src, ...(opts.transform ? [opts.transform] : []), async function* (chunks: AsyncIterable<Buffer>) {
      for await (const c of chunks) {
        bytes += c.length;
        yield c;
      }
    }, out] as any);
    return bytes;
  };
  restore.push(() => {
    (sys as any).execAs = execAs;
    (sys as any).writeAs = writeAs;
  });
});
after(async () => {
  for (const r of restore.reverse()) r();
  await t.close();
});
beforeEach(() => {
  calls = [];
});

const machine = (rel: string) => sys.path(`${account.home_dir}/${rel}`);
const ran = (cmd: string) => calls.filter((c) => c.cmd === cmd);

describe('B11 file operations run as the account user', () => {
  it('mkdir and nested ensureDir use runuser mkdir', async () => {
    await fsops.makeDirectory(account, 'public_html/runas/a');
    await fsops.ensureDir(account, 'public_html/runas/b/c/d');
    assert.equal(ran('mkdir').length, 4);
    assert.ok(calls.every((c) => c.user === account.username));
    assert.ok((await fs.stat(machine('public_html/runas/b/c/d'))).isDirectory());
  });

  it('save / upload streams the bytes through writeAs, then chmod + mv -T as the user', async () => {
    const r1 = await fsops.writeFileAtomic(account, 'public_html/runas/a/index.html', '<h1>hi</h1>', { overwrite: true });
    assert.equal(r1.size, 11);
    const r2 = await fsops.writeFileAtomic(account, 'public_html/runas/a/up.bin', Readable.from([Buffer.alloc(5000, 1)]), { overwrite: true });
    assert.equal(r2.size, 5000);
    assert.equal(ran('tee').length, 2);
    assert.equal(ran('chmod').length, 2);
    const mv = ran('mv');
    assert.equal(mv.length, 2);
    assert.deepEqual(mv[0].args.slice(0, 2), ['-T', '--']);
    assert.match(mv[0].args[2], /\.kp-tmp-/);
    assert.equal(await fs.readFile(machine('public_html/runas/a/index.html'), 'utf8'), '<h1>hi</h1>');
    const left = (await fs.readdir(machine('public_html/runas/a'))).filter((n) => n.startsWith('.kp-tmp-'));
    assert.deepEqual(left, [], 'no temp file left behind');
  });

  it('a quota failure while streaming removes the partial temp file as the user', async () => {
    const db = await import('../src/core/db.ts');
    const before = db.get<{ overrides: string }>('SELECT overrides FROM accounts WHERE id = ?', account.id)!.overrides;
    db.run('UPDATE accounts SET overrides = ? WHERE id = ?', JSON.stringify({ disk_mb: 1 }), account.id);
    db.run('UPDATE accounts SET disk_used_mb = 0 WHERE id = ?', account.id);
    try {
      await assert.rejects(() => fsops.writeFileAtomic({ ...account, overrides: JSON.stringify({ disk_mb: 1 }) }, 'public_html/runas/a/big.bin', Readable.from([Buffer.alloc(3 * 1024 * 1024, 2)]), { overwrite: true }), (e: any) => e.statusCode === 413 || e.status === 413 || /quota|kuota/i.test(String(e.message)));
    } finally {
      db.run('UPDATE accounts SET overrides = ? WHERE id = ?', before, account.id);
    }
    const rm = ran('rm');
    assert.equal(rm.length, 1);
    assert.match(rm[0].args.at(-1)!, /\.kp-tmp-/);
    assert.ok(!(await fs.readdir(machine('public_html/runas/a'))).some((n) => n.startsWith('.kp-tmp-') || n === 'big.bin'));
  });

  it('copy runs one cp -R -P as the user and still refuses conflicts up front', async () => {
    const { plan } = await fsops.planTransfers(account, ['public_html/runas/a'], 'public_html/runas/b');
    const stats = await fsops.copyItems(account, plan, false);
    assert.equal(stats.files, 2);
    const cp = ran('cp');
    assert.equal(cp.length, 1);
    assert.equal(cp[0].user, account.username);
    assert.ok(cp[0].args.includes('-P') && cp[0].args.includes('-T'), 'symlinks are never followed, never copied INTO the target');
    assert.equal(await fs.readFile(machine('public_html/runas/b/a/index.html'), 'utf8'), '<h1>hi</h1>');
    calls = [];
    await assert.rejects(() => fsops.copyItems(account, plan, false), (e: any) => (e.statusCode ?? e.status) === 409 || /already exists/.test(e.message));
    assert.equal(ran('cp').length, 0, 'a conflict is reported before anything is copied');
  });

  it('chmod (recursive) is applied by the user in batches', async () => {
    const n = await fsops.chmodItems(account, ['public_html/runas/b'], 0o750, { recursive: true, applyTo: 'all' });
    assert.ok(n >= 4);
    const ch = ran('chmod');
    assert.ok(ch.length >= 1 && ch.length < n, 'batched');
    assert.ok(ch.every((c) => c.user === account.username && c.args[0] === '0750'));
  });

  it('rename, trash, restore and purge go through mv / rm as the user', async () => {
    await fsops.renameItem(account, 'public_html/runas/b/a', 'z');
    const row = await fsops.moveToTrash(account, 'public_html/runas/b/z', null);
    const back = await fsops.restoreFromTrash(account, row, { overwrite: false });
    assert.equal(back, 'public_html/runas/b/z');
    const row2 = await fsops.moveToTrash(account, 'public_html/runas/b/z', null);
    await fsops.purgeTrashRow(account, row2);
    await fsops.removeItem(account, 'public_html/runas/b');
    assert.ok(ran('mv').length >= 4);
    assert.ok(ran('rm').length >= 3);
    assert.ok(ran('tee').length >= 2, 'trash metadata written by the user');
    assert.ok(calls.every((c) => c.user === account.username));
  });

  it('compress renames the finished archive as the user', async () => {
    await fsops.writeFileAtomic(account, 'public_html/runas/c/x.txt', 'x', { overwrite: true, ensureParents: true });
    calls = [];
    const res = await archive.compressItems(account, ['public_html/runas/c/x.txt'], 'public_html/runas/c/x.zip', 'zip', true);
    assert.equal(res.path, 'public_html/runas/c/x.zip');
    const mv = ran('mv');
    assert.equal(mv.length, 1);
    assert.match(mv[0].args[2], /\.kp-tmp-.*\.zip$/);
  });

  it('every command is passed after "--" (no option injection from file names)', async () => {
    await fsops.writeFileAtomic(account, 'public_html/runas/-rf', 'x', { overwrite: true });
    await fsops.removeItem(account, 'public_html/runas/-rf');
    assert.ok(calls.length >= 3 && calls.every((c) => c.args.includes('--')));
  });
});

describe('B11 sys helpers', () => {
  it('writeAs validates the user and target and does nothing in sim mode', async () => {
    await assert.rejects(() => origWriteAs.call(sys, 'root; x', '/home/a/x', Buffer.from('')), /Invalid account name/);
    await assert.rejects(() => origWriteAs.call(sys, 'alice', 'relative/path', Buffer.from('')), /Invalid target/);
    assert.equal(await origWriteAs.call(sys, 'alice', '/home/alice/x', Buffer.from('x')), false);
  });
});
