// Regression check for N17 (docs/STATUS.md). TEST SERVERS ONLY: run as root after deploy/update.sh:
//   cd /opt/krevia-panel && KP_ENV_FILE=/etc/krevia/krevia.env node deploy/checks/n17-tenant-symlink.ts
// It creates one throwaway hosting account (n17t....), plants symlinks to /etc as that user, tries every root-run
// file helper and the document-root flows through them, then terminates the account. Exit code 1 when a check fails.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const APP = '/opt/krevia-panel/server/src';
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
  asUser('mkdir', '-p', `${home}/in`);
  asUser('ln', '-s', `${home}/in`, `${home}/inlink`);

  // core sys.* refusals
  ok('sys.mkdir through link refused', (await throws(() => sys.mkdir(`${home}/x/n17evil`, { mode: 0o777, owner: user }))) !== '' && !existsSync('/etc/n17evil'));
  ok('sys.writeFile through link refused', (await throws(() => sys.writeFile(`${home}/x/n17evil.txt`, 'x', { owner: user }))) !== '' && !existsSync('/etc/n17evil.txt'));
  ok('sys.chown of a link refused', (await throws(() => sys.chown(`${home}/x`, user))) !== '' && sig('/etc') === etcBefore);
  ok('sys.chmod of a link refused', (await throws(() => sys.chmod(`${home}/x`, 0o777))) !== '' && sig('/etc') === etcBefore);
  ok('sys.readFile through link gives null', (await sys.readFile(`${home}/x/shadow`)) === null && (await sys.readFile(`${home}/x/hostname`)) === null);
  ok('sys.remove through link cannot delete', (await throws(() => sys.remove(`${home}/x/hostname`))) !== '' && existsSync('/etc/hostname'));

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
  await terminateAccount(get('SELECT * FROM accounts WHERE id = ?', account.id) as any).catch((e: any) => results.push(`WARN terminate: ${e?.message}`));
}
ok('/etc unchanged at the end', sig('/etc') === etcBefore, sig('/etc'));
ok('test user removed', !existsSync(home));
console.log(results.join('\n'));
console.log(failed ? `N17 CHECK: ${failed} FAILED` : 'N17 CHECK: ALL PASS');
process.exit(failed ? 1 : 0);
