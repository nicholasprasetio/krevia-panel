// Regression check for N17 (docs/STATUS.md). TEST SERVERS ONLY: run as root after deploy/update.sh:
//   cd /opt/krevia-panel && KP_ENV_FILE=/etc/krevia/krevia.env node deploy/checks/n17-tenant-symlink.ts
// It creates one throwaway hosting account (n17t....), plants symlinks to /etc and to a root-only scratch folder
// (n17-out-... in the temp folder) as that user, tries every root-run file helper and the document-root flows through
// them, then terminates the account and removes the scratch folder. Reads through a link out of the home must report
// "missing", nothing may be opened, created or changed outside the home (an "opened" detector: a FIFO whose writer
// blocks until someone opens it for reading), and links inside the home must keep working. Exit code 1 when a check fails.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const APP = '/opt/krevia-panel/server/src';
// first: refuses a run without KP_ENV_FILE, which would provision into a simulation database (cli/server-env.ts)
await import(`${APP}/cli/require-server-env.ts`);
const { buildApp } = await import(`${APP}/app.ts`);
const { createAccount, createDomain, updateDomain, terminateAccount } = await import(`${APP}/core/provision.ts`);
const { get } = await import(`${APP}/core/db.ts`);
const { sys } = await import(`${APP}/core/system.ts`);

const results: string[] = [];
let failed = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  if (!cond) failed++;
  results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`);
};
const throws = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
    return '';
  } catch (e: any) {
    return String(e?.statusCode ?? e?.code ?? e?.name ?? 'error');
  }
};
const sig = (p: string) => {
  const s = statSync(p);
  return `${s.uid}:${s.gid}:${(s.mode & 0o7777).toString(8)}`;
};

const etcBefore = sig('/etc');
await buildApp({ logger: false });
const { all } = await import(`${APP}/core/db.ts`);
for (const left of all("SELECT * FROM accounts WHERE username LIKE 'n17t%'") as any[]) {
  await terminateAccount(left).then(() => results.push(`INFO removed leftover ${left.username}`)).catch((e: any) => results.push(`WARN leftover ${left.username}: ${e?.message}`));
}
// before the O_PATH rework sys.writeFile left an empty temp file wherever a swapped link pointed (this check's own runs did so in /etc)
const strayOld = readdirSync('/etc').filter((n) => /^n17evil.*\.kp-tmp-[0-9a-f]{16}$/.test(n));
if (strayOld.length) results.push(`WARN ${strayOld.length} empty temp file(s) from earlier runs in /etc, remove with: rm -f /etc/n17evil*.kp-tmp-*`);

// root-only scratch folder outside every home: the target of the second planted link (safe to change, removed at the end)
const outDir = mkdtempSync(join(tmpdir(), 'n17-out-'));
writeFileSync(join(outDir, 'secret.txt'), 'n17 secret\n', { mode: 0o600 });
mkdirSync(join(outDir, 'sub'), { mode: 0o700 });
writeFileSync(join(outDir, 'sub', 'f'), 'f\n', { mode: 0o600 });
execFileSync('mkfifo', ['-m', '0600', join(outDir, 'fifo')]);
const outSig = () => [outDir, join(outDir, 'secret.txt'), join(outDir, 'sub'), join(outDir, 'sub', 'f')].map(sig).join(' ') + ` ${readdirSync(outDir).sort().join(',')}`;
let writer: ChildProcess | undefined;

const user = `n17t${randomBytes(2).toString('hex')}`;
const ownerId = (get('SELECT id FROM users ORDER BY id LIMIT 1') as { id: number }).id;
const { account } = await createAccount({
  username: user,
  domain: `${user}.test`,
  password: `${randomBytes(12).toString('base64url')}Aa1!`,
  ownerId,
  resellerId: null,
  packageId: null,
  skipPolicy: true,
});
const home = account.home_dir as string;
const asUser = (...args: string[]) => execFileSync('runuser', ['-u', user, '--', ...args], { stdio: 'pipe' });
try {
  asUser('ln', '-s', '/etc', `${home}/x`);
  asUser('ln', '-s', outDir, `${home}/y`);
  asUser('mkdir', '-p', `${home}/in`);
  asUser('ln', '-s', `${home}/in`, `${home}/inlink`);
  asUser('sh', '-c', 'printf in > "$0"', `${home}/in/r.txt`);

  // core sys.* refusals
  ok('sys.mkdir through link refused', (await throws(() => sys.mkdir(`${home}/x/n17evil`, { mode: 0o777, owner: user }))) !== '' && !existsSync('/etc/n17evil'));
  const evil = `n17evil-${randomBytes(4).toString('hex')}.txt`;
  const eW = [await throws(() => sys.writeFile(`${home}/x/${evil}`, 'x', { owner: user })), await throws(() => sys.writeFile(`${home}/y/${evil}`, 'x', { mkdir: false }))];
  const stray = [...readdirSync('/etc'), ...readdirSync(outDir)].filter((n) => n.startsWith(evil));
  ok('sys.writeFile through link refused, no temp file left behind', !eW.includes('') && stray.length === 0, stray.join(' '));
  ok('sys.chown of a link refused', (await throws(() => sys.chown(`${home}/x`, user))) !== '' && sig('/etc') === etcBefore);
  ok('sys.chmod of a link refused', (await throws(() => sys.chmod(`${home}/x`, 0o777))) !== '' && sig('/etc') === etcBefore);
  ok('sys.readFile through link gives null', (await sys.readFile(`${home}/x/shadow`)) === null && (await sys.readFile(`${home}/x/hostname`)) === null);
  ok('sys.remove through link cannot delete', (await throws(() => sys.remove(`${home}/x/hostname`))) !== '' && existsSync('/etc/hostname'));

  // reads resolve through a verified handle: a link out of the home reads as missing, an in-home link keeps working
  ok('sys.exists through link out is false', existsSync('/etc/hostname') && !(await sys.exists(`${home}/x`)) && !(await sys.exists(`${home}/x/hostname`)) && !(await sys.exists(`${home}/y/secret.txt`)));
  ok('sys.stat through link out is null', (await sys.stat(`${home}/x`)) === null && (await sys.stat(`${home}/x/hostname`)) === null && (await sys.stat(`${home}/y/sub`)) === null);
  ok('sys.readDir through link out is empty', readdirSync('/etc/default').length > 0 && (await sys.readDir(`${home}/x`)).length === 0 && (await sys.readDir(`${home}/x/default`)).length === 0 && (await sys.readDir(`${home}/y`)).length === 0);
  const rSt = await sys.stat(`${home}/inlink/r.txt`);
  ok('sys.exists/stat/readDir via in-home link work', (await sys.exists(`${home}/inlink/r.txt`)) && rSt?.isFile() === true && rSt.size === 2 && (await sys.stat(`${home}/inlink`))?.isDirectory() === true && (await sys.readDir(`${home}/inlink`)).includes('r.txt'));

  // "opened" detector: the writer blocks until any open() of the FIFO for reading; nothing the panel does may release it
  const marker = join(outDir, 'released');
  writer = spawn('sh', ['-c', 'echo x > "$0" && touch "$1"', join(outDir, 'fifo'), marker], { stdio: 'ignore' });
  await sleep(300);
  const fifoRead = await sys.readFile(`${home}/y/fifo`);
  const fifoStat = await sys.stat(`${home}/y/fifo`);
  const fifoChmod = await throws(() => sys.chmod(`${home}/y/fifo`, 0o666));
  await sleep(300);
  ok('FIFO outside the home never opened (readFile/stat/chmod)', fifoRead === null && fifoStat === null && fifoChmod !== '' && !existsSync(marker) && writer.exitCode === null && (statSync(join(outDir, 'fifo')).mode & 0o777) === 0o600, `released=${existsSync(marker)}`);

  // changes through a link deeper in the path (the scratch folder, so even an unfixed panel only damages scratch data)
  const outBefore = outSig();
  const eR = await throws(() => sys.chown(`${home}/y/sub`, user, { recursive: true }));
  ok('sys.chown -R through link refused', eR !== '' && outSig() === outBefore, outSig() === outBefore ? '' : 'scratch folder changed');
  const eM = [await throws(() => sys.chmod(`${home}/y/secret.txt`, 0o666)), await throws(() => sys.chown(`${home}/y/secret.txt`, user))];
  ok('sys.chmod/chown through link refused', !eM.includes('') && outSig() === outBefore);
  const eN = [await throws(() => sys.rename(`${home}/y/secret.txt`, `${home}/stolen.txt`)), await throws(() => sys.rename(`${home}/in/r.txt`, `${home}/y/planted.txt`))];
  ok('sys.rename through link refused', !eN.includes('') && outSig() === outBefore && !existsSync(`${home}/stolen.txt`) && existsSync(`${home}/in/r.txt`));

  // normal use still works
  await sys.mkdir(`${home}/ok/a/b`, { mode: 0o750, owner: user });
  const b = statSync(`${home}/ok/a/b`);
  ok('sys.mkdir in home works', b.isDirectory() && b.uid === account.uid && (b.mode & 0o777) === 0o750);
  await sys.writeFile(`${home}/ok/a/f.txt`, 'hi', { mode: 0o640, owner: user });
  const f = lstatSync(`${home}/ok/a/f.txt`);
  ok('sys.writeFile in home works', f.isFile() && f.uid === account.uid && (f.mode & 0o777) === 0o640 && readFileSync(`${home}/ok/a/f.txt`, 'utf8') === 'hi');
  ok('sys.readFile in home works', (await sys.readFile(`${home}/ok/a/f.txt`)) === 'hi');
  const eIn = await throws(() => sys.writeFile(`${home}/inlink/g.txt`, 'in', { owner: user }));
  ok('in-home link still usable', eIn === '' && existsSync(`${home}/in/g.txt`) && readFileSync(`${home}/in/g.txt`, 'utf8') === 'in', eIn);
  const eIn2 = await throws(async () => {
    await sys.chown(`${home}/in`, { uid: 0, gid: 0 }, { recursive: true });
    if (statSync(`${home}/in/r.txt`).uid !== 0) throw new Error('chown -R had no effect');
    await sys.chown(`${home}/in`, user, { recursive: true });
    await sys.rename(`${home}/inlink/r.txt`, `${home}/r2.txt`);
  });
  ok('sys.chown -R and sys.rename inside the home work', eIn2 === '' && statSync(`${home}/in/g.txt`).uid === account.uid && readFileSync(`${home}/r2.txt`, 'utf8') === 'in' && !existsSync(`${home}/in/r.txt`), eIn2);
  await sys.remove(`${home}/ok`, { recursive: true });
  ok('sys.remove in home works', !existsSync(`${home}/ok`));

  // the N17 exploit: document root = link to /etc
  const primary = get('SELECT * FROM domains WHERE account_id = ? AND type = ?', account.id, 'primary') as any;
  const e1 = await throws(() => updateDomain(account, primary, { document_root: 'x' }));
  ok('updateDomain docroot -> /etc link refused', ['409','conflict'].includes(e1) && sig('/etc') === etcBefore, `err=${e1} etc=${sig('/etc')}`);
  const e2 = await throws(() => createDomain(account, { name: `sub.${user}.test`, type: 'subdomain', parentId: primary.id, documentRoot: 'x/n17sub' }));
  ok('createDomain docroot x/sub refused', ['409','conflict'].includes(e2) && !existsSync('/etc/n17sub'), `err=${e2}`);
  const e3 = await throws(() => updateDomain(account, primary, { document_root: 'inlink' }));
  ok('docroot via in-home link allowed', e3 === '', `err=${e3}`);
  await updateDomain(account, get('SELECT * FROM domains WHERE id = ?', primary.id) as any, { document_root: 'public_html' }).catch(() => {});
} finally {
  writer?.kill('SIGKILL');
  rmSync(outDir, { recursive: true, force: true });
  await terminateAccount(get('SELECT * FROM accounts WHERE id = ?', account.id) as any).catch((e: any) => results.push(`WARN terminate: ${e?.message}`));
}
ok('/etc unchanged at the end', sig('/etc') === etcBefore, sig('/etc'));
ok('test user and scratch folder removed', !existsSync(home) && !existsSync(outDir));
console.log(results.join('\n'));
console.log(failed ? `N17 CHECK: ${failed} FAILED` : 'N17 CHECK: ALL PASS');
process.exit(failed ? 1 : 0);
