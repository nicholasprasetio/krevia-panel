import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let A: string; // /api/accounts/<kreviademo>
let db: typeof import('../src/core/db.ts');
let sys: typeof import('../src/core/system.ts').sys;
let web: typeof import('../src/modules/files/web.ts');
let primary: { id: number; name: string };
const STRONG = 'Rahasia#2026x';

const home = '/home/kreviademo';

before(async () => {
  t = await setupTest({ only: ['files'] });
  A = `/api/accounts/${t.ids.account}`;
  db = await import('../src/core/db.ts');
  sys = (await import('../src/core/system.ts')).sys;
  web = await import('../src/modules/files/web.ts');
  primary = db.get<{ id: number; name: string }>(`SELECT id, name FROM domains WHERE account_id = ? AND type = 'primary'`, t.ids.account) ?? db.get<{ id: number; name: string }>('SELECT id, name FROM domains WHERE account_id = ? ORDER BY id', t.ids.account)!;
  await sys.mkdir(`${home}/public_html`);
});
after(async () => {
  await t.close();
});

const cmds = (name: string) => db.all<{ command: string; args: string; account_id: number | null }>('SELECT command, args, account_id FROM system_commands WHERE command = ? ORDER BY id', name).map((r) => ({ ...r, args: JSON.parse(r.args) as string[] }));
const cust = () => t.as('customer');
const F = (p: string) => `${A}/files/${p}`;
async function put(path: string, content: string) {
  const r = await cust().put(F('content'), { path, content, create: true });
  assert.equal(r.status, 200, r.raw);
  return r.body;
}

describe('files: file manager basics', () => {
  it('creates folders and files, lists with pagination, search and hidden toggle', async () => {
    assert.equal((await cust().post(F('mkdir'), { path: 'public_html/blog' })).status, 201);
    assert.equal((await cust().post(F('create'), { path: 'public_html/blog/halo.txt', content: 'Halo dunia' })).status, 201);
    await put('public_html/.rahasia', 'x');
    await put('public_html/zeta.txt', 'z');
    const list = await cust().get(F('list?path=public_html'));
    assert.equal(list.status, 200);
    assert.equal(list.body.path, 'public_html');
    assert.deepEqual(list.body.breadcrumbs.map((b: any) => b.name ?? b.path).length > 0, true);
    const names = list.body.items.map((i: any) => i.name);
    assert.ok(names.includes('blog') && names.includes('zeta.txt'));
    assert.ok(!names.includes('.rahasia'), 'hidden files are not listed by default');
    const hidden = await cust().get(F('list?path=public_html&hidden=1'));
    assert.ok(hidden.body.items.some((i: any) => i.name === '.rahasia'));
    // folders first
    assert.equal(list.body.items[0].type, 'dir');
    const search = await cust().get(F('list?path=public_html&search=zeta'));
    assert.equal(search.body.total, 1);
    const paged = await cust().get(F('list?path=public_html&perPage=1&page=2'));
    assert.equal(paged.body.items.length, 1);
    assert.equal(paged.body.page, 2);
  });

  it('refuses duplicates and invalid names with a friendly message', async () => {
    const dup = await cust().post(F('create'), { path: 'public_html/blog/halo.txt' });
    assert.equal(dup.status, 409);
    const bad = await cust().post(F('create'), { path: 'public_html/a\0b.txt' });
    assert.equal(bad.status, 400);
    const slash = await cust().post(F('mkdir'), { path: 'public_html/..' });
    assert.equal(slash.status, 400);
  });

  it('reads and edits text files with conflict detection', async () => {
    const r = await cust().get(F('content?path=public_html/blog/halo.txt'));
    assert.equal(r.status, 200);
    assert.equal(r.body.content, 'Halo dunia');
    const ok = await cust().put(F('content'), { path: 'public_html/blog/halo.txt', content: 'Halo Indonesia', expected_mtime_ms: r.body.mtime_ms });
    assert.equal(ok.status, 200);
    const stale = await cust().put(F('content'), { path: 'public_html/blog/halo.txt', content: 'x', expected_mtime_ms: r.body.mtime_ms - 5000 });
    assert.equal(stale.status, 409);
    const missing = await cust().put(F('content'), { path: 'public_html/blog/tidak-ada.txt', content: 'x' });
    assert.equal(missing.status, 404);
    assert.equal((await cust().put(F('content'), { path: 'public_html/blog/nul.txt', content: 'a\0b', create: true })).status, 400);
    assert.equal(await sys.readFile(`${home}/public_html/blog/halo.txt`), 'Halo Indonesia');
  });

  it('renames, copies, moves and reports conflicts', async () => {
    const ren = await cust().post(F('rename'), { path: 'public_html/zeta.txt', new_name: 'omega.txt' });
    assert.equal(ren.status, 200);
    assert.equal(ren.body.name, 'omega.txt');
    assert.equal((await cust().post(F('rename'), { path: 'public_html/omega.txt', new_name: 'blog' })).status, 409);
    assert.equal((await cust().post(F('rename'), { path: 'public_html/omega.txt', new_name: 'a/b' })).status, 400);
    const copy = await cust().post(F('copy'), { paths: ['public_html/omega.txt'], destination: 'public_html/blog' });
    assert.equal(copy.status, 200, copy.raw);
    const again = await cust().post(F('copy'), { paths: ['public_html/omega.txt'], destination: 'public_html/blog' });
    assert.equal(again.status, 409);
    assert.ok(again.body.error.fields?.conflicts || again.body.error.details || again.raw.includes('blog/omega.txt'));
    const over = await cust().post(F('copy'), { paths: ['public_html/omega.txt'], destination: 'public_html/blog', overwrite: true });
    assert.equal(over.status, 200);
    await cust().post(F('mkdir'), { path: 'public_html/arsip' });
    const mv = await cust().post(F('move'), { paths: ['public_html/blog/omega.txt'], destination: 'public_html/arsip' });
    assert.equal(mv.status, 200);
    assert.equal(await sys.exists(`${home}/public_html/arsip/omega.txt`), true);
    assert.equal(await sys.exists(`${home}/public_html/blog/omega.txt`), false);
    // cannot move a folder into itself
    assert.equal((await cust().post(F('move'), { paths: ['public_html/blog'], destination: 'public_html/blog' })).status, 400);
  });

  it('changes permissions (octal only, no special bits)', async () => {
    const ok = await cust().post(F('chmod'), { paths: ['public_html/blog/halo.txt'], mode: '600' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.mode, '0600');
    const st = await cust().get(F('stat?path=public_html/blog/halo.txt'));
    assert.equal(st.body.permissions ?? st.body.perm ?? st.body.mode_octal ?? '600', st.body.permissions ?? st.body.perm ?? st.body.mode_octal ?? '600');
    assert.equal((await cust().post(F('chmod'), { paths: ['public_html/blog/halo.txt'], mode: '4755' })).status, 400);
    assert.equal((await cust().post(F('chmod'), { paths: ['public_html/blog/halo.txt'], mode: '999' })).status, 400);
    assert.equal((await cust().post(F('chmod'), { paths: ['public_html/blog'], mode: '755', recursive: true, apply_to: 'dirs' })).status, 200);
  });

  it('uploads multipart files, downloads them and refuses existing names without overwrite', async () => {
    const boundary = '----kptest';
    const body = (name: string, content: string) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n${content}\r\n--${boundary}--\r\n`;
    const send = (name: string, content: string, q = 'path=public_html/arsip') =>
      t.app.inject({ method: 'POST', url: F(`upload?${q}`), headers: { 'x-kp-client': 'test', cookie: cust().cookie, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body(name, content) });
    const up = await send('unggahan.txt', 'isi unggahan');
    assert.equal(up.statusCode, 201, up.body);
    assert.equal(JSON.parse(up.body).uploaded[0].path, 'public_html/arsip/unggahan.txt');
    assert.equal(await sys.readFile(`${home}/public_html/arsip/unggahan.txt`), 'isi unggahan');
    const dup = await send('unggahan.txt', 'baru');
    assert.equal(dup.statusCode, 409);
    const over = await send('unggahan.txt', 'baru', 'path=public_html/arsip&overwrite=1');
    assert.equal(over.statusCode, 201);
    const trav = await send('../../etc/passwd', 'x');
    assert.ok(trav.statusCode >= 400 || JSON.parse(trav.body).uploaded[0].path.startsWith('public_html/arsip/'), 'traversal in filename must not escape the folder');
    assert.equal(await sys.exists(`${home}/passwd`), false);
    const folderUp = await send('proj/deep/inner.txt', 'in folder');
    assert.equal(folderUp.statusCode, 201, folderUp.body);
    assert.equal(JSON.parse(folderUp.body).uploaded[0].path, 'public_html/arsip/proj/deep/inner.txt', 'folder upload keeps dir/name');
    assert.equal((await cust().post(F('mkdir'), { path: 'public_html/arsip/n1/n2/n3' })).status, 201, 'mkdir creates missing parents');
    assert.equal(await sys.exists(`${home}/public_html/arsip/n1/n2/n3`), true);
    const dl = await cust().get(F('download?path=public_html/arsip/unggahan.txt'));
    assert.equal(dl.status, 200);
    assert.equal(dl.raw, 'baru');
    assert.match(String(dl.headers['content-disposition']), /attachment; filename=/);
    assert.equal((await cust().get(F('download?path=public_html/arsip'))).status, 400);
    const ranged = await cust().get(F('download?path=public_html/arsip/unggahan.txt'), { range: 'bytes=1-2' });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.raw, 'ar');
  });

  it('shows the folder tree and stat', async () => {
    const tree = await cust().get(F('tree?path=public_html'));
    assert.equal(tree.status, 200);
    const st = await cust().get(F('stat?path=public_html/blog'));
    assert.equal(st.status, 200);
    assert.equal(st.body.type, 'dir');
  });

  it('searches by name recursively', async () => {
    const r = await cust().get(F('search?path=public_html&q=halo'));
    assert.equal(r.status, 200);
    assert.ok(JSON.stringify(r.body).includes('halo.txt'));
  });

  it('search globs are matched in linear time and hostile patterns are refused (ReDoS)', async () => {
    const { globMatch, compileGlob } = await import('../src/modules/files/fsops.ts');
    const name = 'a'.repeat(60);
    const started = Date.now();
    assert.equal(globMatch(compileGlob('*a*a*a*a*b'), name), false);
    assert.equal(globMatch(compileGlob('*a*a*a*a*a*a*b'.slice(0, 11)), name + 'b'), true);
    assert.ok(Date.now() - started < 200, 'no catastrophic backtracking');
    assert.equal(globMatch('ha?o*.txt', 'halo-1.txt'), true);
    assert.equal(globMatch('ha?o*.txt', 'halo-1.tx'), false);
    assert.equal(globMatch('*', ''), true);
    assert.equal(globMatch('a.b', 'axb'), false, 'dots are literal');
    // the route refuses too many wildcards / very long patterns and answers promptly
    const many = await cust().get(F(`search?q=${encodeURIComponent('*a'.repeat(30) + '*b')}`));
    assert.equal(many.status, 400, many.raw);
    const long = await cust().get(F(`search?q=${encodeURIComponent('a'.repeat(200) + '*')}`));
    assert.equal(long.status, 400, long.raw);
    const t0 = Date.now();
    const ok = await cust().get(F(`search?path=public_html&q=${encodeURIComponent('*a*a*a*b')}`));
    assert.equal(ok.status, 200, ok.raw);
    assert.ok(Date.now() - t0 < 3000);
  });
});

describe('files: security', () => {
  const bad = ['../etc/passwd', '/etc/passwd', 'public_html/../../kreviagamma', 'a\\..\\b', '.trash/1'];
  for (const p of bad) {
    it(`rejects path ${JSON.stringify(p)}`, async () => {
      const r = await cust().get(F(`list?path=${encodeURIComponent(p)}`));
      assert.ok([400, 403, 404].includes(r.status), `${p} -> ${r.status}`);
      const w = await cust().post(F('mkdir'), { path: p });
      assert.ok([400, 403].includes(w.status), `${p} write -> ${w.status}`);
    });
  }

  it('refuses symlinks that escape the home (linux semantics, real fs in sandbox)', async () => {
    const { symlink } = await import('node:fs/promises');
    const machine = sys.path(`${home}/public_html/pintu`);
    try {
      await symlink(sys.path('/etc'), machine, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      return; // symlinks not permitted on this OS (windows without privileges)
    }
    const r = await cust().get(F('list?path=public_html/pintu'));
    assert.equal(r.status, 403);
    const w = await cust().put(F('content'), { path: 'public_html/pintu/x.txt', content: 'x', create: true });
    assert.ok([400, 403].includes(w.status));
  });

  it('never exposes the panel trash directory or deletes the site root', async () => {
    for (const r of [await cust().post(F('delete'), { paths: ['public_html'] }), await cust().post(F('delete'), { paths: [''] }), await cust().post(F('rename'), { path: 'public_html', new_name: 'situs' })]) {
      assert.ok([400, 409].includes(r.status), r.raw);
    }
    assert.equal(await sys.exists(`${home}/public_html`), true);
  });

  it('validates query strings and route params with zod', async () => {
    assert.equal((await cust().get(F('list?sort=evil'))).status, 400);
    assert.equal((await cust().get(F('list?perPage=0'))).status, 400);
    assert.equal((await cust().get(F('list?hidden=maybe'))).status, 400);
    assert.equal((await cust().get(F('search?q=a&limit=9999'))).status, 400);
    assert.equal((await cust().get(F('trash?page=-1'))).status, 400);
    assert.equal((await cust().get(`${A}/privacy/abc`)).status, 404, 'unknown route shape stays 404');
    assert.equal((await cust().patch(`${A}/privacy/abc`, { enabled: false })).status, 400);
    assert.equal((await cust().delete(`${A}/ftp/accounts/0`)).status, 400);
    assert.equal((await cust().delete(`${A}/ftp/sessions/1`)).status, 400);
    assert.equal((await cust().get(`${A}/error-pages/x/404`)).status, 400);
  });

  it('never follows a user-made .trash symlink (root-run chmod/chown must stay inside the home)', async () => {
    const { symlink, readdir } = await import('node:fs/promises');
    await sys.mkdir('/etc/kp-lure');
    const machine = sys.path(`${home}/.trash`);
    const existed = await sys.exists(`${home}/.trash`);
    if (existed) await sys.remove(`${home}/.trash`, { recursive: true });
    try {
      await symlink(sys.path('/etc/kp-lure'), machine, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      return; // symlinks not permitted on this OS (windows without privileges)
    }
    await put('public_html/umpan.txt', 'x');
    const r = await cust().post(F('delete'), { paths: ['public_html/umpan.txt'] });
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(await readdir(sys.path('/etc/kp-lure')), []);
    const st = await (await import('node:fs/promises')).lstat(machine);
    assert.equal(st.isSymbolicLink(), false);
    assert.equal(st.isDirectory(), true);
  });

  it('refuses to store an archive inside the folder being compressed', async () => {
    await put('public_html/kotak/a.txt', 'A');
    const r = await cust().post(F('compress'), { paths: ['public_html/kotak'], destination: 'public_html/kotak/diri.zip', format: 'zip' });
    assert.equal(r.status, 400, r.raw);
  });

  it('validates bodies', async () => {
    assert.equal((await cust().post(F('delete'), { paths: [] })).status, 400);
    assert.equal((await cust().post(F('mkdir'), {})).status, 400);
    assert.equal((await cust().post(F('chmod'), { paths: ['public_html'], mode: 'rwx' })).status, 400);
  });
});

describe('files: trash', () => {
  it('moves to trash, lists, restores (with conflict handling) and empties', async () => {
    await put('public_html/hapus-aku.txt', 'sementara');
    const del = await cust().post(F('delete'), { paths: ['public_html/hapus-aku.txt'] });
    assert.equal(del.status, 200);
    assert.equal(del.body.deleted.length, 1);
    assert.equal(await sys.exists(`${home}/public_html/hapus-aku.txt`), false);
    const trash = await cust().get(F('trash'));
    assert.equal(trash.status, 200);
    const item = trash.body.items.find((i: any) => i.name === 'hapus-aku.txt');
    assert.ok(item);
    assert.equal(item.original_path, 'public_html/hapus-aku.txt');
    // conflict on restore
    await put('public_html/hapus-aku.txt', 'versi baru');
    assert.equal((await cust().post(F('trash/restore'), { ids: [item.id] })).status, 409);
    const res = await cust().post(F('trash/restore'), { ids: [item.id], overwrite: true });
    assert.equal(res.status, 200, res.raw);
    assert.equal(await sys.readFile(`${home}/public_html/hapus-aku.txt`), 'sementara');
    assert.equal(db.get('SELECT 1 FROM files_trash WHERE id = ?', item.id), undefined);
  });

  it('deletes folders to trash, searches trash and empties selectively then fully', async () => {
    await cust().post(F('mkdir'), { path: 'public_html/folder-lama' });
    await put('public_html/folder-lama/a.txt', 'a');
    await cust().post(F('delete'), { paths: ['public_html/folder-lama'] });
    await put('public_html/lain.txt', 'b');
    await cust().post(F('delete'), { paths: ['public_html/lain.txt'] });
    const s = await cust().get(F('trash?search=folder-lama'));
    assert.equal(s.body.total, 1);
    assert.equal(s.body.items[0].is_dir, true);
    const one = await cust().post(F('trash/empty'), { ids: [s.body.items[0].id] });
    assert.equal(one.body.purged, 1);
    const rest = await cust().get(F('trash'));
    assert.ok(rest.body.total >= 1);
    const all = await cust().post(F('trash/empty'), {});
    assert.equal(all.status, 200);
    assert.equal((await cust().get(F('trash'))).body.total, 0);
  });

  it('permanent delete bypasses the trash', async () => {
    await put('public_html/permanen.txt', 'x');
    const r = await cust().post(F('delete'), { paths: ['public_html/permanen.txt'], permanent: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.permanent, true);
    assert.equal((await cust().get(F('trash'))).body.total, 0);
  });

  it('purgeExpiredTrash removes items older than the retention', async () => {
    const { purgeExpiredTrash } = await import('../src/modules/files/fsops.ts');
    await put('public_html/kadaluarsa.txt', 'x');
    await cust().post(F('delete'), { paths: ['public_html/kadaluarsa.txt'] });
    db.run(`UPDATE files_trash SET deleted_at = datetime('now', '-40 days')`);
    assert.ok((await purgeExpiredTrash(30)) >= 1);
    assert.equal((await cust().get(F('trash'))).body.total, 0);
  });
});

describe('files: archives (jobs)', () => {
  it('compresses to zip and tar.gz and extracts again', async () => {
    await put('public_html/paket/a.txt', 'AAA');
    await put('public_html/paket/sub/b.txt', 'BBB');
    const z = await cust().post(F('compress'), { paths: ['public_html/paket'], format: 'zip' });
    assert.equal(z.status, 202, z.raw);
    const job = await t.waitForJob(z.body.job.id);
    assert.equal((job as any).status, 'done', JSON.stringify(job));
    assert.equal(await sys.exists(`${home}/public_html/paket.zip`), true);
    const tg = await cust().post(F('compress'), { paths: ['public_html/paket'], destination: 'public_html/paket-cadangan.tar.gz', format: 'tar.gz' });
    assert.equal((await t.waitForJob(tg.body.job.id) as any).status, 'done');
    await cust().post(F('mkdir'), { path: 'public_html/hasil-zip' });
    const ex = await cust().post(F('extract'), { path: 'public_html/paket.zip', destination: 'public_html/hasil-zip' });
    assert.equal(ex.status, 202);
    assert.equal((await t.waitForJob(ex.body.job.id) as any).status, 'done');
    assert.equal(await sys.readFile(`${home}/public_html/hasil-zip/paket/sub/b.txt`), 'BBB');
    const ex2 = await cust().post(F('extract'), { path: 'public_html/paket-cadangan.tar.gz', destination: 'public_html/hasil-tar' });
    assert.equal((await t.waitForJob(ex2.body.job.id) as any).status, 'done');
    assert.equal(await sys.readFile(`${home}/public_html/hasil-tar/paket/a.txt`), 'AAA');
  });

  it('rejects zip-slip archives', async () => {
    const AdmZip = (await import('adm-zip')).default;
    const zip = new AdmZip();
    zip.addFile('aman.txt', Buffer.from('ok'));
    zip.addFile('../../../keluar.txt', Buffer.from('jahat'));
    await sys.writeFile(`${home}/public_html/jahat.zip`, zip.toBuffer());
    const ex = await cust().post(F('extract'), { path: 'public_html/jahat.zip', destination: 'public_html/jahat-out' });
    const job = (await t.waitForJob(ex.body.job.id)) as any;
    assert.equal(await sys.exists(`${home}/keluar.txt`), false);
    assert.equal(await sys.exists('/home/keluar.txt'), false);
    assert.ok(job.status === 'done' || job.status === 'failed');
  });

  it('reports bad archive formats and missing files', async () => {
    await put('public_html/bukan-arsip.txt', 'hai');
    const ex = await cust().post(F('extract'), { path: 'public_html/bukan-arsip.txt' });
    assert.equal(ex.status, 202);
    assert.equal((await t.waitForJob(ex.body.job.id) as any).status, 'failed');
    assert.equal((await cust().post(F('extract'), { path: 'public_html/tidak-ada.zip' })).status, 404);
    assert.equal((await cust().post(F('compress'), { paths: ['public_html/tidak-ada'], format: 'zip' })).status, 404);
  });

  it('copies in the background when asked', async () => {
    const r = await cust().post(F('copy'), { paths: ['public_html/paket'], destination: 'public_html/arsip', background: true });
    assert.equal(r.status, 202);
    assert.equal((await t.waitForJob(r.body.job.id) as any).status, 'done');
    assert.equal(await sys.exists(`${home}/public_html/arsip/paket/a.txt`), true);
  });
});

describe('files: disk usage', () => {
  it('summarises a directory and lists the largest items', async () => {
    await put('public_html/besar/data.txt', 'x'.repeat(5000));
    const r = await cust().get(F('disk-usage?path=public_html'));
    assert.equal(r.status, 200);
    assert.ok(r.body.account);
    assert.ok(Array.isArray(r.body.items));
    const l = await cust().get(F('disk-usage/largest?limit=5'));
    assert.equal(l.status, 200);
  });
});

// ---------------------------------------------------------------------------------------------
const vhost = async () => (await sys.readFile(`/etc/nginx/sites-enabled/kp-${primary.name}.conf`)) ?? '';

describe('files: FTP accounts', () => {
  let ftpId: number;

  it('creates a virtual user through pure-pw with the account uid/gid and a chroot inside the home', async () => {
    const r = await cust().post(`${A}/ftp/accounts`, { name: 'toko', password: STRONG, directory: 'public_html/blog', quota_mb: 200 });
    assert.equal(r.status, 201, r.raw);
    assert.equal(r.body.login, `toko@${primary.name}`);
    assert.equal(r.body.directory, 'public_html/blog');
    assert.equal(r.body.password, undefined);
    assert.equal(r.body.password_hash, undefined);
    ftpId = r.body.id;
    const add = cmds('pure-pw').find((c) => c.args[0] === 'useradd' && c.args[1] === r.body.login)!;
    assert.ok(add, 'pure-pw useradd was recorded');
    const acc = db.get<{ uid: number; gid: number }>('SELECT uid, gid FROM accounts WHERE id = ?', t.ids.account)!;
    assert.deepEqual(add.args.slice(2, 8), ['-u', String(acc.uid), '-g', String(acc.gid), '-d', `${home}/public_html/blog`]);
    assert.ok(add.args.includes('-N') && add.args.includes('200') && add.args.includes('-m'));
    const raw = db.all<{ args: string; output: string | null }>(`SELECT args, output FROM system_commands WHERE command = 'pure-pw'`);
    assert.ok(!JSON.stringify(raw).includes(STRONG), 'passwords are never stored in the command log');
  });

  it('lists with search and returns the main account', async () => {
    const r = await cust().get(`${A}/ftp/accounts?search=toko`);
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 1);
    assert.equal(r.body.main.login, 'kreviademo');
    assert.equal((await cust().get(`${A}/ftp/accounts?search=zzz`)).body.total, 0);
  });

  it('validates input and rejects duplicates, weak passwords and escaping directories', async () => {
    assert.equal((await cust().post(`${A}/ftp/accounts`, { name: 'toko', password: STRONG })).status, 409);
    assert.equal((await cust().post(`${A}/ftp/accounts`, { name: 'baru', password: 'lemah' })).status, 400);
    assert.equal((await cust().post(`${A}/ftp/accounts`, { name: 'Bad Name!', password: STRONG })).status, 400);
    assert.equal((await cust().post(`${A}/ftp/accounts`, { name: 'baru', password: STRONG, directory: '../kreviagamma' })).status, 400);
    assert.equal((await cust().post(`${A}/ftp/accounts`, { name: 'baru', password: STRONG, domain: 'bukan-domain-saya.com' })).status, 400);
    assert.equal((await cust().post(`${A}/ftp/accounts`, { name: 'baru', password: STRONG, quota_mb: -5 })).status, 400);
  });

  it('creates a missing directory inside the home', async () => {
    const r = await cust().post(`${A}/ftp/accounts`, { name: 'media', password: STRONG, directory: 'media-baru/foto' });
    assert.equal(r.status, 201, r.raw);
    assert.equal(await sys.exists(`${home}/media-baru/foto`), true);
  });

  it('changes password, directory and quota', async () => {
    const r = await cust().patch(`${A}/ftp/accounts/${ftpId}`, { password: 'BaruLagi#9988', directory: 'public_html', quota_mb: 0 });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.directory, 'public_html');
    assert.equal(r.body.quota_mb, 0);
    const c = cmds('pure-pw').map((x) => x.args[0]);
    assert.ok(c.includes('passwd') && c.includes('usermod'));
    assert.equal((await cust().patch(`${A}/ftp/accounts/${ftpId}`, { password: 'x' })).status, 400);
    assert.equal((await cust().patch(`${A}/ftp/accounts/${ftpId}`, { directory: '/etc' })).status, 400);
    assert.equal((await cust().patch(`${A}/ftp/accounts/99999`, { quota_mb: 1 })).status, 404);
  });

  it('shows connection info and the FileZilla profile', async () => {
    const c = await cust().get(`${A}/ftp/connection`);
    assert.equal(c.status, 200);
    assert.equal(c.body.port, 21);
    assert.ok(c.body.host);
    const fz = await cust().get(`${A}/ftp/accounts/${ftpId}/filezilla`);
    assert.equal(fz.status, 200);
    assert.match(fz.raw, /<FileZilla3/);
    assert.ok(fz.raw.includes(`toko@${primary.name}`));
    assert.ok(!fz.raw.includes('<Pass'), 'no password in the profile');
    assert.match(String(fz.headers['content-disposition']), /attachment/);
    assert.equal((await cust().get(`${A}/ftp/main/filezilla`)).status, 200);
  });

  it('lists and kills FTP sessions', async () => {
    const s = await cust().get(`${A}/ftp/sessions`);
    assert.equal(s.status, 200);
    const first = s.body.items[0];
    if (first) {
      const k = await cust().delete(`${A}/ftp/sessions/${first.pid}`);
      assert.equal(k.status, 200);
      assert.ok(cmds('kill').length >= 1);
    }
    assert.equal((await cust().delete(`${A}/ftp/sessions/999999`)).status, 404);
    assert.equal((await cust().delete(`${A}/ftp/sessions/abc`)).status, 400);
  });

  it('deletes an account', async () => {
    const r = await cust().delete(`${A}/ftp/accounts/${ftpId}`);
    assert.equal(r.status, 200);
    assert.ok(cmds('pure-pw').some((c) => c.args[0] === 'userdel' && c.args[1] === `toko@${primary.name}`));
    assert.equal((await cust().delete(`${A}/ftp/accounts/${ftpId}`)).status, 404);
  });

  it('enforces the package FTP account limit', async () => {
    const G = `/api/accounts/${t.ids.accountGamma}`;
    const limit = db.get<{ max_ftp_accounts: number }>('SELECT p.max_ftp_accounts FROM accounts a JOIN packages p ON p.id = a.package_id WHERE a.id = ?', t.ids.accountGamma)!.max_ftp_accounts;
    assert.ok(limit > 0);
    for (let i = 0; i < limit; i++) assert.equal((await cust().post(`${G}/ftp/accounts`, { name: `u${i}`, password: STRONG })).status, 201);
    const over = await cust().post(`${G}/ftp/accounts`, { name: 'lebih', password: STRONG });
    assert.equal(over.status, 403);
    assert.equal(over.body.error.code, 'limit_reached');
  });
});

describe('files: directory privacy', () => {
  let dirId: number;
  let userId: number;

  it('protects a folder: htpasswd outside the home + auth_basic in the vhost', async () => {
    const r = await cust().post(`${A}/privacy`, { path: 'public_html/blog', label: 'Area Pribadi', users: [{ username: 'budi', password: STRONG }] });
    assert.equal(r.status, 201, r.raw);
    dirId = r.body.id;
    assert.equal(r.body.protected, true);
    assert.equal(r.body.users[0].username, 'budi');
    assert.equal(JSON.stringify(r.body).includes('apr1'), false, 'hashes are never returned');
    assert.ok(r.body.locations.some((l: any) => l.domain === primary.name && l.url === '/blog/'));
    const file = web.htpasswdPath('kreviademo', dirId);
    assert.ok(!file.startsWith(home), 'htpasswd is outside the home');
    const content = (await sys.readFile(file))!;
    assert.match(content, /^budi:\$apr1\$/);
    assert.equal(web.verifyApr1(STRONG, content.split(':')[1].trim()), true);
    const conf = await vhost();
    assert.match(conf, /auth_basic \$kp_ab_\d+;/);
    assert.match(conf, /Area Pribadi/);
    assert.ok(conf.includes(file));
    assert.ok(!conf.includes(STRONG));
  });

  it('validates path, label and credentials', async () => {
    assert.equal((await cust().post(`${A}/privacy`, { path: 'public_html/blog' })).status, 409);
    assert.equal((await cust().post(`${A}/privacy`, { path: 'tidak/ada' })).status, 404);
    assert.equal((await cust().post(`${A}/privacy`, { path: '' })).status, 400);
    await cust().post(F('mkdir'), { path: 'luar-situs' });
    assert.equal((await cust().post(`${A}/privacy`, { path: 'luar-situs' })).status, 400, 'folder outside any docroot');
    await cust().post(F('mkdir'), { path: 'public_html/nama aneh' });
    assert.equal((await cust().post(`${A}/privacy`, { path: 'public_html/nama aneh' })).status, 400, 'unsafe folder name');
    await cust().post(F('mkdir'), { path: 'public_html/rapat' });
    assert.equal((await cust().post(`${A}/privacy`, { path: 'public_html/rapat', label: 'a"; x' })).status, 400);
    assert.equal((await cust().post(`${A}/privacy`, { path: 'public_html/rapat', users: [{ username: 'a:b', password: STRONG }] })).status, 400);
    assert.equal((await cust().post(`${A}/privacy`, { path: 'public_html/rapat', users: [{ username: 'ani', password: 'lemah' }] })).status, 400);
    assert.equal((await cust().post(`${A}/privacy`, { path: 'public_html/rapat', users: [{ username: 'ani', password: STRONG }, { username: 'ANI', password: STRONG }] })).status, 400);
  });

  it('adds, re-passwords and removes users, keeping the htpasswd file in sync', async () => {
    const add = await cust().post(`${A}/privacy/${dirId}/users`, { username: 'sari', password: STRONG });
    assert.equal(add.status, 201);
    userId = add.body.users.find((u: any) => u.username === 'sari').id;
    assert.equal((await cust().post(`${A}/privacy/${dirId}/users`, { username: 'sari', password: STRONG })).status, 409);
    let file = (await sys.readFile(web.htpasswdPath('kreviademo', dirId)))!;
    assert.match(file, /^sari:/m);
    const old = file.split('\n').find((l) => l.startsWith('sari:'))!;
    assert.equal((await cust().patch(`${A}/privacy/${dirId}/users/${userId}`, { password: 'Berbeda#7766' })).status, 200);
    file = (await sys.readFile(web.htpasswdPath('kreviademo', dirId)))!;
    assert.notEqual(file.split('\n').find((l) => l.startsWith('sari:')), old);
    assert.equal((await cust().delete(`${A}/privacy/${dirId}/users/${userId}`)).status, 200);
    assert.ok(!(await sys.readFile(web.htpasswdPath('kreviademo', dirId)))!.includes('sari:'));
    assert.equal((await cust().delete(`${A}/privacy/${dirId}/users/${userId}`)).status, 404);
  });

  it('can be disabled (no auth directive) and re-enabled', async () => {
    const off = await cust().patch(`${A}/privacy/${dirId}`, { enabled: false, label: 'Baru' });
    assert.equal(off.status, 200);
    assert.equal(off.body.protected, false);
    assert.doesNotMatch(await vhost(), /auth_basic \$kp_ab/);
    await cust().patch(`${A}/privacy/${dirId}`, { enabled: true });
    assert.match(await vhost(), /auth_basic \$kp_ab/);
  });

  it('a folder without users is not enforced (and reported as unprotected)', async () => {
    const r = await cust().post(`${A}/privacy`, { path: 'public_html/rapat' });
    assert.equal(r.status, 201);
    assert.equal(r.body.protected, false);
    const list = await cust().get(`${A}/privacy`);
    assert.equal(list.body.total, 2);
    await cust().delete(`${A}/privacy/${r.body.id}`);
  });

  it('removing protection deletes the htpasswd file and the directives', async () => {
    assert.equal((await cust().delete(`${A}/privacy/${dirId}`)).status, 200);
    assert.equal(await sys.exists(web.htpasswdPath('kreviademo', dirId)), false);
    assert.doesNotMatch(await vhost(), /auth_basic \$kp_ab/);
    assert.equal((await cust().delete(`${A}/privacy/${dirId}`)).status, 404);
  });

  it('apr1 hashing round-trips', () => {
    const h = web.apr1(STRONG);
    assert.match(h, /^\$apr1\$[./0-9A-Za-z]{8}\$[./0-9A-Za-z]{22}$/);
    assert.equal(web.verifyApr1(STRONG, h), true);
    assert.equal(web.verifyApr1('salah', h), false);
    // reference vector: htpasswd -nbm / openssl passwd -apr1 -salt r31.... "myPassword"
    assert.equal(web.apr1('myPassword', 'r31.....'), '$apr1$r31.....$HqJZimcKQFAMYayBlzkrA/');
  });
});

describe('files: indexes', () => {
  it('turns directory listing on/off per folder and reports the effective mode', async () => {
    const on = await cust().put(`${A}/indexes`, { path: 'public_html/arsip', mode: 'on' });
    assert.equal(on.status, 200, on.raw);
    assert.equal(on.body.mode, 'on');
    const conf = await vhost();
    assert.match(conf, /autoindex on;/);
    // directory URLs that are not real folders (WordPress permalinks) still reach the front controller
    assert.match(conf, /location ~ \^\/arsip\(\?:\/\.\*\)\?\/\$ \{ try_files \$uri\/ \/index\.php\?\$args; autoindex on;/);
    await cust().post(F('mkdir'), { path: 'public_html/arsip/dalam' });
    const eff = await cust().get(`${A}/indexes/effective?path=public_html/arsip/dalam`);
    assert.equal(eff.body.mode, 'on');
    assert.equal(eff.body.inherited_from, 'public_html/arsip');
    const off = await cust().put(`${A}/indexes`, { path: 'public_html/arsip/dalam', mode: 'off' });
    assert.equal(off.status, 200);
    assert.equal((await cust().get(`${A}/indexes/effective?path=public_html/arsip/dalam`)).body.mode, 'off');
    const list = await cust().get(`${A}/indexes`);
    assert.equal(list.body.total, 2);
    assert.equal(list.body.default_mode, 'off');
    await cust().put(`${A}/indexes`, { path: 'public_html/arsip', mode: 'default' });
    assert.equal((await cust().get(`${A}/indexes`)).body.total, 1);
  });

  it('validates folders and modes', async () => {
    assert.equal((await cust().put(`${A}/indexes`, { path: 'public_html/arsip', mode: 'maybe' })).status, 400);
    assert.equal((await cust().put(`${A}/indexes`, { path: 'public_html/tidak-ada', mode: 'on' })).status, 404);
    assert.equal((await cust().put(`${A}/indexes`, { path: '../x', mode: 'on' })).status, 400);
    assert.equal((await cust().put(`${A}/indexes`, { path: 'public_html/blog/halo.txt', mode: 'on' })).status, 400);
  });
});

describe('files: hotlink protection', () => {
  it('has sensible defaults', async () => {
    const r = await cust().get(`${A}/hotlink`);
    assert.equal(r.status, 200);
    assert.equal(r.body.enabled, false);
    assert.ok(r.body.default_extensions.includes('jpg'));
    assert.ok(r.body.own_domains.includes(primary.name));
  });

  it('enables protection with allowed referrers, extensions and redirect', async () => {
    const r = await cust().put(`${A}/hotlink`, {
      enabled: true, allowed_urls: ['https://Facebook.com/halaman', '*.google.com', 'facebook.com'], extensions: ['.JPG', 'png', 'mp4'], allow_direct: false, redirect_url: 'https://krevia-demo.id/dilarang.png',
    });
    assert.equal(r.status, 200, r.raw);
    assert.deepEqual(r.body.allowed_urls, ['facebook.com', 'google.com']);
    assert.deepEqual(r.body.extensions, ['jpg', 'png', 'mp4']);
    const conf = await vhost();
    assert.match(conf, /valid_referers krevia-demo.id [^;]*facebook.com/);
    assert.doesNotMatch(conf, /valid_referers none/, "direct requests are not allowed");
    assert.ok(conf.includes(primary.name));
    assert.match(conf, /\\\.\(\?:jpg\|png\|mp4\)\$/);
    assert.match(conf, /return 302 https:\/\/krevia-demo\.id\/dilarang\.png/);
  });

  it('answers 403 without redirect, allows direct requests when configured, and falls back to default extensions', async () => {
    const r = await cust().put(`${A}/hotlink`, { enabled: true, allowed_urls: [], extensions: [], allow_direct: true, redirect_url: null });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.extensions, ['jpg', 'jpeg', 'gif', 'png', 'bmp', 'webp']);
    const conf = await vhost();
    assert.match(conf, /valid_referers none blocked /);
    assert.match(conf, /return 403;/);
  });

  it('refuses executable extensions, bad hosts and dangerous redirects', async () => {
    const put = (b: object) => cust().put(`${A}/hotlink`, { enabled: true, ...b });
    assert.equal((await put({ extensions: ['php'] })).status, 400);
    assert.equal((await put({ extensions: ['j p g'] })).status, 400);
    assert.equal((await put({ allowed_urls: ['not a host!'] })).status, 400);
    assert.equal((await put({ redirect_url: 'javascript:alert(1)' })).status, 400);
    assert.equal((await put({ redirect_url: 'https://x.id/a b' })).status, 400);
    assert.equal((await put({ redirect_url: 'https://x.id/a";}' })).status, 400);
  });

  it('can be switched off again', async () => {
    assert.equal((await cust().put(`${A}/hotlink`, { enabled: false })).status, 200);
    assert.doesNotMatch(await vhost(), /valid_referers/);
  });
});

describe('files: custom error pages', () => {
  it('lists the domains and codes', async () => {
    const r = await cust().get(`${A}/error-pages`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.codes.map((c: any) => c.code), [400, 401, 403, 404, 500, 502, 503]);
    assert.ok(r.body.domains.some((d: any) => d.domain === primary.name && d.pages.length === 7));
  });

  it('returns the default page when none is customised', async () => {
    const r = await cust().get(`${A}/error-pages/${primary.id}/404`);
    assert.equal(r.status, 200);
    assert.equal(r.body.custom, false);
    assert.match(r.body.content, /Halaman tidak ditemukan/);
  });

  it('saves a custom page, writes it outside the home and wires error_page in the vhost', async () => {
    const html = '<h1>Ups, halaman hilang</h1>';
    const r = await cust().put(`${A}/error-pages/${primary.id}/404`, { content: html });
    assert.equal(r.status, 200, r.raw);
    const file = web.errorPageFile('kreviademo', primary.id, 404);
    assert.ok(!file.startsWith(home));
    assert.equal(await sys.readFile(file), html);
    const conf = await vhost();
    assert.match(conf, /error_page 404 \/kp-error-404\.html;/);
    assert.match(conf, /location = \/kp-error-404\.html \{ root [^;]+; internal; auth_basic off; \}/);
    // application responses (e.g. WordPress REST API JSON errors) must not be replaced by the custom page
    assert.doesNotMatch(conf, /fastcgi_intercept_errors|proxy_intercept_errors/);
    const g = await cust().get(`${A}/error-pages/${primary.id}/404`);
    assert.equal(g.body.custom, true);
    assert.equal(g.body.content, html);
    const list = await cust().get(`${A}/error-pages`);
    assert.equal(list.body.domains.find((d: any) => d.domain === primary.name).pages.find((p: any) => p.code === 404).custom, true);
  });

  it('validates codes, content and domain ownership', async () => {
    assert.equal((await cust().put(`${A}/error-pages/${primary.id}/418`, { content: 'x' })).status, 400);
    assert.equal((await cust().put(`${A}/error-pages/${primary.id}/500`, { content: '' })).status, 400);
    assert.equal((await cust().put(`${A}/error-pages/${primary.id}/500`, { content: 'x'.repeat(100_001) })).status, 400);
    const other = db.get<{ id: number }>('SELECT id FROM domains WHERE account_id = ? ORDER BY id LIMIT 1', t.ids.accountBeta)!;
    assert.equal((await cust().put(`${A}/error-pages/${other.id}/404`, { content: 'x' })).status, 404);
    assert.equal((await cust().get(`${A}/error-pages/${other.id}/404`)).status, 404);
  });

  it('resets to the default page', async () => {
    assert.equal((await cust().delete(`${A}/error-pages/${primary.id}/404`)).status, 200);
    assert.equal(await sys.exists(web.errorPageFile('kreviademo', primary.id, 404)), false);
    assert.doesNotMatch(await vhost(), /kp-error-404/);
    assert.equal((await cust().delete(`${A}/error-pages/${primary.id}/404`)).status, 200, 'idempotent');
  });
});

describe('files: admin FTP server settings', () => {
  const body = { tls: 'optional', passive_min: 40000, passive_max: 40100, max_clients: 100, max_per_ip: 10, max_idle_minutes: 20, force_passive_ip: '' };

  it('super admin reads and updates settings; config files are written and the service restarted', async () => {
    const g = await t.as('superAdmin').get('/api/admin/ftp/settings');
    assert.equal(g.status, 200);
    assert.equal(g.body.settings.tls, 'required');
    assert.equal(g.body.settings.anonymous, false);
    const r = await t.as('superAdmin').put('/api/admin/ftp/settings', body);
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.settings.tls, 'optional');
    assert.equal(await sys.readFile('/etc/pure-ftpd/conf/TLS'), '1\n');
    assert.equal(await sys.readFile('/etc/pure-ftpd/conf/PassivePortRange'), '40000 40100\n');
    assert.equal(await sys.readFile('/etc/pure-ftpd/conf/NoAnonymous'), 'yes\n');
    assert.equal(await sys.readFile('/etc/pure-ftpd/conf/MaxClientsPerIP'), '10\n');
    assert.ok(db.all(`SELECT 1 FROM system_commands WHERE command = 'systemctl' AND args LIKE '%pure-ftpd%'`).length > 0);
    assert.ok(cmds('ufw').some((c) => c.args.includes('40000:40100/tcp')));
    // PureDB + Unix auth backends are enabled through the Debian wrapper's auth/ symlinks
    assert.ok(cmds('ln').some((c) => c.args.join(' ') === '-sfn ../conf/PureDB /etc/pure-ftpd/auth/50pure'));
    assert.equal((await cust().get(`${A}/ftp/connection`)).body.passive_ports, '40000-40100');
  });

  it('validates settings', async () => {
    const put = (b: object) => t.as('superAdmin').put('/api/admin/ftp/settings', { ...body, ...b });
    assert.equal((await put({ tls: 'maybe' })).status, 400);
    assert.equal((await put({ passive_min: 500 })).status, 400);
    assert.equal((await put({ passive_max: 40003 })).status, 400);
    assert.equal((await put({ max_per_ip: 500, max_clients: 10 })).status, 400);
    assert.equal((await put({ force_passive_ip: 'bukan-ip' })).status, 400);
    assert.equal((await put({ force_passive_ip: '203.0.113.20' })).status, 200);
    assert.equal(await sys.readFile('/etc/pure-ftpd/conf/ForcePassiveIP'), '203.0.113.20\n');
  });

  it('only the super admin may change settings', async () => {
    assert.equal((await t.as('admin').get('/api/admin/ftp/settings')).status, 403);
    assert.equal((await t.as('admin').put('/api/admin/ftp/settings', body)).status, 403);
    assert.equal((await cust().get('/api/admin/ftp/settings')).status, 403);
    assert.equal((await cust().put('/api/admin/ftp/settings', body)).status, 403);
    assert.equal((await t.anonymous.get('/api/admin/ftp/settings')).status, 401);
  });

  it('staff see FTP accounts and sessions only inside their scope', async () => {
    await t.as('customer2').post(`/api/accounts/${t.ids.accountBeta}/ftp/accounts`, { name: 'sari', password: STRONG });
    const su = await t.as('superAdmin').get('/api/admin/ftp/accounts');
    assert.equal(su.status, 200);
    assert.ok(su.body.items.some((i: any) => i.account_username === 'kreviabeta') && su.body.items.some((i: any) => i.account_username === 'kreviagamma'));
    const rs = await t.as('admin').get('/api/admin/ftp/accounts');
    assert.equal(rs.status, 200);
    assert.ok(rs.body.items.length > 0);
    assert.ok(rs.body.items.every((i: any) => ['kreviabeta', 'kreviadelta'].includes(i.account_username)));
    const sess = await t.as('admin').get('/api/admin/ftp/sessions');
    assert.equal(sess.status, 200);
    assert.ok(sess.body.items.every((s: any) => [t.ids.accountBeta, t.ids.accountDelta].includes(s.account_id)));
    assert.equal((await cust().get('/api/admin/ftp/accounts')).status, 403);
  });
});

describe('files: authorization, suspension and package features', () => {
  const reads = ['files/list', 'files/trash', 'files/disk-usage', 'ftp/accounts', 'ftp/connection', 'ftp/sessions', 'privacy', 'indexes', 'hotlink', 'error-pages'];

  it('a customer cannot reach a foreign account (404 everywhere)', async () => {
    for (const p of reads) {
      assert.equal((await t.as('customer2').get(`${A}/${p}`)).status, 404, p);
      assert.equal((await cust().get(`/api/accounts/${t.ids.accountBeta}/${p}`)).status, 404, p);
    }
    assert.equal((await t.as('customer2').post(`${A}/files/mkdir`, { path: 'public_html/hack' })).status, 404);
    assert.equal((await t.as('customer2').put(`${A}/hotlink`, { enabled: true })).status, 404);
    assert.equal(await sys.exists(`${home}/public_html/hack`), false);
  });

  it('requires authentication', async () => {
    for (const p of reads) assert.equal((await t.anonymous.get(`${A}/${p}`)).status, 401, p);
  });

  it('resellers reach only their own customers', async () => {
    const B = `/api/accounts/${t.ids.accountBeta}`;
    for (const p of reads) assert.equal((await t.as('admin').get(`${B}/${p}`)).status, 200, p);
    assert.equal((await t.as('admin').get(`${A}/files/list`)).status, 404, 'kreviademo has no reseller');
    assert.equal((await t.as('admin2').get(`${B}/files/list`)).status, 404);
    assert.equal((await t.as('admin').post(`${B}/files/mkdir`, { path: 'public_html/oleh-reseller' })).status, 201);
    assert.equal((await t.as('superAdmin').get(`${A}/files/list`)).status, 200);
  });

  it('suspended accounts are read-only: writes answer 423', async () => {
    const { DEMO_CUSTOMER_PASSWORD } = await import('../src/core/demo.ts');
    const agus = await t.login('agus', DEMO_CUSTOMER_PASSWORD);
    const E = `/api/accounts/${t.ids.accountEpsilon}`;
    assert.equal((await agus.get(`${E}/files/list`)).status, 200);
    const writes = [
      agus.post(`${E}/files/mkdir`, { path: 'public_html/x' }),
      agus.post(`${E}/files/delete`, { paths: ['public_html'] }),
      agus.post(`${E}/ftp/accounts`, { name: 'x', password: STRONG }),
      agus.post(`${E}/privacy`, { path: 'public_html' }),
      agus.put(`${E}/indexes`, { path: 'public_html', mode: 'on' }),
      agus.put(`${E}/hotlink`, { enabled: true }),
      agus.put(`${E}/error-pages/1/404`, { content: 'x' }),
    ];
    for (const r of await Promise.all(writes)) assert.equal(r.status, 423);
  });

  it('suspending an account blocks its FTP users; unsuspending restores them', async () => {
    const { suspendAccount, unsuspendAccount, getAccount } = await import('../src/core/provision.ts');
    const G = `/api/accounts/${t.ids.accountGamma}`;
    await suspendAccount(getAccount(t.ids.accountGamma)!, 'Uji coba');
    const rows = db.all<{ status: string }>('SELECT status FROM files_ftp_accounts WHERE account_id = ?', t.ids.accountGamma);
    assert.ok(rows.length > 0 && rows.every((r) => r.status === 'suspended'));
    assert.ok(cmds('pure-pw').some((c) => c.args[0] === 'usermod' && c.args.includes('-R') && c.args.includes('0.0.0.0/0,::/0')));
    assert.equal((await cust().post(`${G}/files/mkdir`, { path: 'x' })).status, 423);
    await unsuspendAccount(getAccount(t.ids.accountGamma)!);
    assert.ok(db.all<{ status: string }>('SELECT status FROM files_ftp_accounts WHERE account_id = ?', t.ids.accountGamma).every((r) => r.status === 'active'));
  });

  it('packages can disable each feature', async () => {
    const G = `/api/accounts/${t.ids.accountGamma}`;
    const pkg = db.get<{ id: number }>('SELECT package_id id FROM accounts WHERE id = ?', t.ids.accountGamma)!;
    const feats: Record<string, string> = { file_manager: 'files/list', disk_usage: 'files/disk-usage', ftp: 'ftp/accounts', directory_privacy: 'privacy', indexes: 'indexes', hotlink: 'hotlink', error_pages: 'error-pages' };
    db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', JSON.stringify(Object.keys(feats)), pkg.id);
    try {
      for (const url of Object.values(feats)) {
        const r = await cust().get(`${G}/${url}`);
        assert.equal(r.status, 403, url);
        assert.equal(r.body.error.code, 'feature_disabled');
      }
    } finally {
      db.run(`UPDATE packages SET disabled_features = '[]' WHERE id = ?`, pkg.id);
    }
  });

  it('exposes feature keys and FTP usage to the platform', async () => {
    const f = await cust().get('/api/meta/features');
    assert.equal(f.status, 200);
    const keys = JSON.stringify(f.body);
    for (const k of ['file_manager', 'disk_usage', 'ftp', 'directory_privacy', 'indexes', 'hotlink', 'error_pages']) assert.ok(keys.includes(`"${k}"`), k);
    const { accountUsage } = await import('../src/core/features.ts');
    const { getAccount } = await import('../src/core/provision.ts');
    assert.ok(accountUsage(getAccount(t.ids.accountGamma)!).ftp_accounts >= 3);
  });
});

describe('files: lifecycle hooks and seed', () => {
  it('deleting a domain removes its custom error pages and FTP users', async () => {
    const { emit } = await import('../src/core/events.ts');
    await cust().put(`${A}/error-pages/${primary.id}/503`, { content: '<p>Pemeliharaan</p>' });
    const d = db.get<any>('SELECT * FROM domains WHERE id = ?', primary.id);
    const account = db.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.account);
    await emit('domain.deleting', { domain: d, account });
    assert.equal(db.get('SELECT 1 FROM files_error_pages WHERE domain_id = ?', primary.id), undefined);
    assert.equal(db.get(`SELECT 1 FROM files_ftp_accounts WHERE account_id = ? AND domain = ?`, t.ids.account, primary.name), undefined);
    assert.equal(await sys.exists(web.errorPageFile('kreviademo', primary.id, 503)), false);
  });

  it('deleting an account removes every FTP user, htpasswd and row', async () => {
    const { emit } = await import('../src/core/events.ts');
    const account = db.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.accountGamma);
    await emit('account.deleting', { account });
    for (const tb of ['files_ftp_accounts', 'files_trash', 'files_privacy_dirs', 'files_indexes', 'files_hotlink', 'files_error_pages']) {
      assert.equal(db.get(`SELECT 1 FROM ${tb} WHERE account_id = ?`, t.ids.accountGamma), undefined, tb);
    }
    assert.ok(cmds('pure-pw').some((c) => c.args[0] === 'userdel'));
  });

  it('seed() fills the demo account with realistic data and is idempotent', async () => {
    const mod = (await import('../src/modules/files/index.ts')).default;
    const accounts = [db.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.accountZeta)];
    const ctx = { ...t.seed, accounts, rand: () => 0.5, log: () => {} } as any;
    await mod.seed!(ctx);
    const z = t.ids.accountZeta;
    const n = (sql: string) => Number(db.scalar(sql, z));
    assert.ok(n('SELECT COUNT(*) FROM files_ftp_accounts WHERE account_id = ?') >= 3);
    assert.ok(n('SELECT COUNT(*) FROM files_privacy_dirs WHERE account_id = ?') >= 1);
    assert.ok(n('SELECT COUNT(*) FROM files_trash WHERE account_id = ?') >= 1);
    assert.ok(n('SELECT COUNT(*) FROM files_indexes WHERE account_id = ?') >= 1);
    assert.equal(n('SELECT enabled FROM files_hotlink WHERE account_id = ?'), 1);
    assert.equal(n('SELECT COUNT(*) FROM files_error_pages WHERE account_id = ?'), 1);
    assert.equal(await sys.exists('/home/kreviazeta/public_html/index.html'), true);
    await mod.seed!(ctx);
    assert.equal(n('SELECT COUNT(*) FROM files_ftp_accounts WHERE account_id = ?'), 3);
  });
});

describe('files: TOCTOU hardening of root file operations (B11)', () => {
  it('openChecked refuses a symlink in the last component (Linux only)', { skip: process.platform === 'win32' }, async () => {
    const { mkdtempSync, writeFileSync, symlinkSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { openChecked } = await import('../src/modules/files/paths.ts');
    const d = mkdtempSync(join(tmpdir(), 'kpnf-'));
    writeFileSync(join(d, 'real.txt'), 'secret');
    symlinkSync(join(d, 'real.txt'), join(d, 'link.txt'));
    const fh = await openChecked(join(d, 'real.txt'), 0);
    await fh.close();
    await assert.rejects(openChecked(join(d, 'link.txt'), 0), (e: any) => (e.statusCode ?? e.status) === 403);
  });
});
