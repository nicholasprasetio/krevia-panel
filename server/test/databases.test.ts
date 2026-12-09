import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let dbm: typeof import('../src/core/db.ts');
let sysm: typeof import('../src/core/system.ts');
let libm: typeof import('../src/modules/databases/lib.ts');
let svc: typeof import('../src/modules/databases/service.ts');
let simm: typeof import('../src/modules/databases/sim.ts');
let agus: Awaited<ReturnType<TestContext['login']>>;

before(async () => {
  t = await setupTest({ only: ['databases'] });
  dbm = await import('../src/core/db.ts');
  sysm = await import('../src/core/system.ts');
  libm = await import('../src/modules/databases/lib.ts');
  svc = await import('../src/modules/databases/service.ts');
  simm = await import('../src/modules/databases/sim.ts');
  agus = await t.login('agus', 'Demo#2026');
});
after(async () => {
  await t.close();
});

const D = (id: number, p = '') => `/api/accounts/${id}/databases${p}`;
const ADM = (p = '') => `/api/admin/databases${p}`;
const cust = () => t.as('customer');
const PW = 'Sandi#Kuat2026';
const cmds = (command: string) => dbm.all<any>('SELECT * FROM system_commands WHERE command = ? ORDER BY id', command);
const allCmdText = () => dbm.all<any>('SELECT command, args, output FROM system_commands').map((c) => `${c.command} ${c.args} ${c.output ?? ''}`).join('\n');
const sqlOf = (command: string, needle: RegExp) => cmds(command).filter((c) => needle.test(c.args));
const redacted = (command: string) => cmds(command).filter((c) => c.args === '["[redacted]"]').length;
const account = (id: number) => dbm.get<any>('SELECT * FROM accounts WHERE id = ?', id)!;
const A = () => t.ids.account;

async function mkdb(name: string, extra: Record<string, unknown> = {}, id = A(), who = cust()) {
  const res = await who.post(D(id), { name, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}
async function mkuser(username: string, extra: Record<string, unknown> = {}, id = A(), who = cust()) {
  const res = await who.post(D(id, '/users'), { username, password: PW, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}
const setFeatures = (packageId: number, disabled: string[]) => dbm.run('UPDATE packages SET disabled_features = ? WHERE id = ?', JSON.stringify(disabled), packageId);
const firstDb = async (qs: string) => (await cust().get(D(A(), `?${qs}`))).body.items[0];

describe('meta & name validation', () => {
  it('returns prefix, limits, engines and policy', async () => {
    const r = await cust().get(D(A(), '/meta'));
    assert.equal(r.status, 200);
    assert.equal(r.body.prefix, 'kreviademo_');
    assert.equal(r.body.limits.max_databases, 20);
    assert.deepEqual(r.body.engines.map((e: any) => e.engine), ['mysql', 'postgresql']);
    assert.ok(r.body.engines[0].privileges.includes('SELECT'));
    assert.equal(r.body.engines[0].port, 3306);
    assert.equal(r.body.engines[1].port, 5432);
    assert.equal(r.body.features.db_manager, true);
    assert.equal(typeof r.body.policy.allow_remote, 'boolean');
  });

  it('rejects unsafe or malformed names with a bilingual 400', async () => {
    for (const name of ['', 'Has Space', "x'; DROP DATABASE y;--", 'a-b', '../etc', 'x'.repeat(40), '`tick`', 'UPPER$']) {
      const r = await cust().post(D(A()), { name });
      assert.equal(r.status, 400, `name ${JSON.stringify(name)} -> ${r.status}`);
    }
    const r = await cust().post(D(A()), { name: 'a'.repeat(30) });
    assert.equal(r.status, 400);
    assert.match(JSON.stringify(r.body), /terlalu panjang/);
    // Messages are localised per request (core parse()); the client UI language comes as Accept-Language.
    const en = await cust().post(D(A()), { name: 'a'.repeat(30) }, { 'accept-language': 'en', 'x-kp-client': 'web' });
    assert.match(JSON.stringify(en.body), /too long/);
  });

  it('rejects unknown engine, charset and mismatched collation', async () => {
    assert.equal((await cust().post(D(A()), { name: 'x1', engine: 'oracle' })).status, 400);
    assert.equal((await cust().post(D(A()), { name: 'x1', charset: 'klingon' })).status, 400);
    assert.equal((await cust().post(D(A()), { name: 'x1', charset: 'latin1', collation: 'utf8mb4_bin' })).status, 400);
    assert.equal(dbm.all('SELECT * FROM db_databases').length, 0);
  });

  it('Linux manager connections stream rows and keep only max_rows in memory (fake drivers)', async () => {
    const { EventEmitter } = await import('node:events');
    const mgr = await import('../src/modules/databases/manager.ts');
    // mysql2: rows arrive as 'result' events; the promise connection exposes the callback connection as .connection
    const fakeMy = {
      connection: {
        query(opts: any) {
          const q = new EventEmitter();
          setImmediate(() => {
            if (/^SELECT/i.test(opts.sql)) {
              q.emit('fields', [{ name: 'id' }, { name: 'nama' }]);
              for (let i = 1; i <= 50; i++) q.emit('result', [i, 'baris ' + i], 0);
            } else {
              q.emit('fields', undefined);
              q.emit('result', { affectedRows: 3, insertId: 7 });
            }
            q.emit('end');
          });
          return q;
        },
      },
    };
    const my = new (mgr.MysqlConn as any)(fakeMy);
    const sel = await my.run('SELECT * FROM t', { maxRows: 10, timeoutMs: 1000 });
    assert.deepEqual(sel.columns, ['id', 'nama']);
    assert.equal(sel.rows.length, 10);
    assert.equal(sel.truncated, true);
    const upd = await my.run('UPDATE t SET a = 1', { maxRows: 10, timeoutMs: 1000 });
    assert.equal(upd.affected, 3);
    assert.equal(upd.insert_id, '7');
    // pg: rows arrive through the Query 'row' listener, so pg never accumulates them
    const fakePg = {
      query(q: any) {
        setImmediate(() => {
          for (let i = 1; i <= 30; i++) q.emit('row', [i]);
          q.emit('end', { fields: [{ name: 'id' }], rowCount: 30 });
        });
      },
      end: async () => {},
    };
    const pgc = new (mgr.PgConn as any)(fakePg);
    const r = await pgc.run('SELECT id FROM t', { maxRows: 5, timeoutMs: 1000 });
    assert.deepEqual(r.columns, ['id']);
    assert.deepEqual(r.rows, [[1], [2], [3], [4], [5]]);
    assert.equal(r.truncated, true);
  });

  it('strips DEFINER clauses from MariaDB dump statements before a confined restore', async () => {
    const r = await import('../src/modules/databases/restore.ts');
    assert.equal(r.stripDefiner('CREATE DEFINER=`root`@`localhost` TRIGGER t BEFORE INSERT ON x FOR EACH ROW SET @a = 1'), 'CREATE TRIGGER t BEFORE INSERT ON x FOR EACH ROW SET @a = 1');
    assert.equal(r.stripDefiner("/*!50013 DEFINER='a'@'%' SQL SECURITY DEFINER */"), '/*!50013 SQL SECURITY DEFINER */');
  });

  it('global search finds own databases only', async () => {
    const { search } = await import('../src/core/search.ts');
    const authm = await import('../src/core/auth.ts');
    const userOf = (id: number) => (authm as any).toSessionUser(dbm.get<any>('SELECT * FROM users WHERE id = ?', id));
    const created = await mkdb('carisaya');
    const mine = await search(userOf(t.ids.customer), 'carisaya');
    assert.ok(mine.some((i) => i.type === 'database' && i.title === 'kreviademo_carisaya'), JSON.stringify(mine));
    const owner2 = account(t.ids.accountBeta).owner_id;
    const theirs = await search(userOf(owner2), 'carisaya');
    assert.equal(theirs.filter((i) => i.type === 'database').length, 0);
    // LIKE wildcards are literal
    assert.equal((await search(userOf(t.ids.customer), 'cari%saya')).filter((i) => i.type === 'database').length, 0);
    assert.equal((await cust().delete(D(A(), `/${created.id}`))).status, 200);
  });

  it('assertSafeName and quoting helpers escape dangerous input', () => {
    assert.throws(() => libm.assertSafeName('kreviademo_x`; DROP'));
    assert.throws(() => libm.assertSafeName('nopfx'));
    assert.equal(libm.assertSafeName('kreviademo_shop_1'), 'kreviademo_shop_1');
    assert.equal(libm.myId('a`b'), '`a``b`');
    assert.equal(libm.pgId('a"b'), '"a""b"');
    assert.match(libm.mysqlNativeHash('x'), /^\*[0-9A-F]{40}$/);
    assert.ok(libm.isValidHash('postgresql', libm.scramVerifier('x')));
  });
});

describe('databases CRUD', () => {
  it('creates a MariaDB database: row, SQLite emulation, system command, audit', async () => {
    const db = await mkdb('toko', { charset: 'utf8mb4', collation: 'utf8mb4_bin' });
    assert.equal(db.name, 'kreviademo_toko');
    assert.equal(db.engine, 'mysql');
    assert.equal(db.collation, 'utf8mb4_bin');
    assert.equal(db.tables_count, 0);
    assert.ok(await sysm.sys.exists('/var/lib/krevia/sim-db/mysql/kreviademo_toko.sqlite'));
    const c = sqlOf('mariadb', /CREATE DATABASE `kreviademo_toko`/);
    assert.equal(c.length, 1);
    assert.match(c[0].args, /COLLATE utf8mb4_bin/);
    assert.equal(c[0].simulated, 1);
    assert.equal(c[0].account_id, A());
    assert.ok(dbm.get("SELECT 1 FROM audit_log WHERE action = 'databases.create' AND target = 'kreviademo_toko'"));
  });

  it('accepts the full name (prefix stripped) and rejects duplicates with 409', async () => {
    const r = await cust().post(D(A()), { name: 'KreviaDemo_Blog' });
    assert.equal(r.status, 201);
    assert.equal(r.body.name, 'kreviademo_blog');
    assert.equal((await cust().post(D(A()), { name: 'blog' })).status, 409);
  });

  it('lists with search, engine filter, sort and pagination', async () => {
    await mkdb('arsip', { engine: 'postgresql' });
    const all = await cust().get(D(A()));
    assert.equal(all.status, 200);
    assert.equal(all.body.total, 3);
    assert.deepEqual(all.body.items.map((d: any) => d.name), ['kreviademo_arsip', 'kreviademo_blog', 'kreviademo_toko']);
    assert.equal((await cust().get(D(A(), '?engine=postgresql'))).body.total, 1);
    assert.equal((await cust().get(D(A(), '?search=blo'))).body.items[0].name, 'kreviademo_blog');
    assert.equal((await cust().get(D(A(), '?search=%25'))).body.total, 0, 'LIKE wildcards are escaped');
    const p = await cust().get(D(A(), '?perPage=2&page=2&sort=name&order=desc'));
    assert.equal(p.body.items.length, 1);
    assert.equal(p.body.items[0].name, 'kreviademo_arsip');
  });

  it('gets one database with connection info; 404 for unknown ids', async () => {
    const list = (await cust().get(D(A()))).body.items;
    const d = await cust().get(D(A(), `/${list[0].id}`));
    assert.equal(d.status, 200);
    assert.equal(d.body.connection.host, 'localhost');
    assert.ok(d.body.connection.remote_port > 0);
    assert.equal((await cust().get(D(A(), '/99999'))).status, 404);
    assert.equal((await cust().get(D(A(), '/abc'))).status, 404);
  });

  it('PostgreSQL create runs the owner/CREATE DATABASE/schema scripts through psql', async () => {
    // scripts are piped to psql on stdin (not logged); the command log shows which database each one ran in
    assert.ok(sqlOf('psql', /"-d","postgres"/).length >= 2, 'owner role + CREATE DATABASE run in the maintenance database');
    assert.equal(sqlOf('psql', /"-d","kreviademo_arsip"/).length, 1, 'schema ownership script runs inside the new database');
    assert.ok(redacted('psql') >= 1, 'manager role carries a password verifier and is redacted');
    assert.ok(await sysm.sys.exists('/var/lib/krevia/sim-db/postgresql/kreviademo_arsip.sqlite'));
  });

  it('delete removes row, files and server objects', async () => {
    const d = await mkdb('sementara');
    assert.ok(await sysm.sys.exists('/var/lib/krevia/sim-db/mysql/kreviademo_sementara.sqlite'));
    const r = await cust().delete(D(A(), `/${d.id}`));
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.ok(!(await sysm.sys.exists('/var/lib/krevia/sim-db/mysql/kreviademo_sementara.sqlite')));
    assert.equal(sqlOf('mariadb', /DROP DATABASE IF EXISTS `kreviademo_sementara`/).length, 1);
    assert.equal((await cust().get(D(A(), `/${d.id}`))).status, 404);
    assert.ok(dbm.get("SELECT 1 FROM audit_log WHERE action = 'databases.delete' AND target = 'kreviademo_sementara'"));
  });

  it('refresh updates size and table count', async () => {
    const d = await firstDb('search=toko');
    const r = await cust().post(D(A(), `/${d.id}/refresh`), {});
    assert.equal(r.status, 200);
    assert.ok(r.body.size_bytes > 0);
  });
});

describe('package limits & features', () => {
  it('enforces max_databases of the package (403) and reports usage', async () => {
    const g = t.ids.accountGamma; // Starter: 3 databases
    for (const n of ['a1', 'a2', 'a3']) await mkdb(n, {}, g);
    const r = await cust().post(D(g), { name: 'a4' });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.match(JSON.stringify(r.body), /Batas paket/);
    assert.equal((await cust().get(D(g, '/meta'))).body.limits.used, 3);
    assert.equal(dbm.all('SELECT * FROM db_databases WHERE account_id = ?', g).length, 3);
    // unlimited package (Pro, max 0) has no cap
    const toko = await t.login('toko', 'Demo#2026');
    for (let i = 0; i < 4; i++) await mkdb(`p${i}`, {}, t.ids.accountZeta, toko);
  });

  it('disabled package features give 403 for customers', async () => {
    const g = t.ids.accountGamma;
    const pkg = account(g).package_id;
    setFeatures(pkg, ['postgresql']);
    try {
      assert.equal((await cust().post(D(g), { name: 'pg1', engine: 'postgresql' })).status, 403);
      assert.equal((await cust().post(D(g, '/users'), { username: 'u9', password: PW, engine: 'postgresql' })).status, 403);
      assert.equal((await cust().get(D(g, '/meta'))).body.engines[1].enabled, false);
    } finally {
      setFeatures(pkg, []);
    }
    setFeatures(pkg, ['db_manager', 'remote_mysql']);
    try {
      const d = (await cust().get(D(g))).body.items[0];
      assert.equal((await cust().get(D(g, `/${d.id}/manager/tables`))).status, 403);
      assert.equal((await cust().get(D(g, '/remote'))).status, 403);
      assert.equal((await cust().post(D(g, '/remote'), { host: '203.0.113.9' })).status, 403);
    } finally {
      setFeatures(pkg, []);
    }
    // MariaDB disabled but PostgreSQL enabled: the module stays available, MariaDB objects are refused
    setFeatures(pkg, ['databases']);
    try {
      assert.equal((await cust().get(D(g))).status, 200);
      assert.equal((await cust().post(D(g), { name: 'my9' })).status, 403);
      assert.equal((await cust().get(D(g, '/meta'))).body.engines[0].enabled, false);
    } finally {
      setFeatures(pkg, []);
    }
    // neither engine: the whole module is closed
    setFeatures(pkg, ['databases', 'postgresql']);
    try {
      assert.equal((await cust().get(D(g))).status, 403);
      assert.equal((await cust().get(D(g, '/meta'))).status, 403);
    } finally {
      setFeatures(pkg, []);
    }
  });

  it('read-only API tokens can read but never mutate', async () => {
    const token = 'kp_readonlytest_' + Date.now();
    const crypto = await import('node:crypto');
    dbm.run('INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, read_only) VALUES (?, ?, ?, ?, 1)', t.ids.customer, 'ro', crypto.createHash('sha256').update(token).digest('hex'), token.slice(0, 8));
    const headers = { authorization: `Bearer ${token}`, 'x-kp-client': 'test', 'content-type': 'application/json' };
    const get = await t.app.inject({ method: 'GET', url: D(A()), headers });
    assert.equal(get.statusCode, 200, get.body);
    const post = await t.app.inject({ method: 'POST', url: D(A()), headers, payload: JSON.stringify({ name: 'rotest' }) });
    assert.equal(post.statusCode, 403, post.body);
    assert.equal(dbm.get('SELECT 1 FROM db_databases WHERE name = ?', 'kreviademo_rotest'), undefined);
  });
});

describe('users & privileges', () => {
  it('creates a user: stores only an engine-native hash, never the password', async () => {
    const u = await mkuser('shop');
    assert.equal(u.username, 'kreviademo_shop');
    assert.equal(u.password, undefined);
    const row = dbm.get<any>("SELECT * FROM db_users WHERE username = 'kreviademo_shop'");
    assert.match(row.password_hash, /^\*[0-9A-F]{40}$/);
    assert.ok(!JSON.stringify(row).includes(PW));
    assert.ok(!allCmdText().includes(PW), 'plaintext password never reaches the command log');
    assert.ok(redacted('mariadb') >= 1, 'CREATE USER ... IDENTIFIED statements are redacted in the command log');
    assert.ok(!allCmdText().includes(row.password_hash), 'not even the hash is logged');
  });

  it('PostgreSQL user stores a SCRAM-SHA-256 verifier', async () => {
    await mkuser('pguser', { engine: 'postgresql' });
    const row = dbm.get<any>("SELECT * FROM db_users WHERE username = 'kreviademo_pguser'");
    assert.ok(libm.isValidHash('postgresql', row.password_hash));
  });

  it('validates passwords and rejects duplicate users', async () => {
    assert.equal((await cust().post(D(A(), '/users'), { username: 'weak', password: '123' })).status, 400);
    assert.equal((await cust().post(D(A(), '/users'), { username: 'shop', password: PW })).status, 409);
    assert.equal((await cust().post(D(A(), '/users'), { username: 'bad name', password: PW })).status, 400);
  });

  it('grants, updates and revokes privileges', async () => {
    const db = await firstDb('search=toko');
    const user = (await cust().get(D(A(), '/users?search=shop'))).body.items[0];
    const r = await cust().put(D(A(), `/${db.id}/privileges`), { user_id: user.id, privileges: ['select', 'INSERT', 'update'] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.privileges, ['INSERT', 'SELECT', 'UPDATE']);
    assert.equal(sqlOf('mariadb', /GRANT INSERT, SELECT, UPDATE ON `kreviademo.{1,4}toko`\..{1,3} TO 'kreviademo_shop'@'localhost'/).length, 1);
    const all = await cust().put(D(A(), `/${db.id}/privileges`), { user_id: user.id, privileges: ['ALL'] });
    assert.deepEqual(all.body.privileges, ['ALL']);
    assert.ok(sqlOf('mariadb', /GRANT ALL PRIVILEGES ON `kreviademo.{1,4}toko`/).length >= 1);
    const detail = await cust().get(D(A(), `/${db.id}`));
    assert.deepEqual(detail.body.users.map((u: any) => u.username), ['kreviademo_shop']);
    const urow = (await cust().get(D(A(), '/users?search=shop'))).body.items[0];
    assert.equal(urow.databases[0].name, 'kreviademo_toko');
    const full = await cust().put(D(A(), `/${db.id}/privileges`), { user_id: user.id, privileges: libm.MYSQL_PRIVS as unknown as string[] });
    assert.deepEqual(full.body.privileges, ['ALL'], 'every individual privilege collapses to ALL');
    const rv = await cust().delete(D(A(), `/${db.id}/privileges/${user.id}`));
    assert.equal(rv.status, 200);
    assert.equal(dbm.all('SELECT * FROM db_grants WHERE database_id = ?', db.id).length, 0);
    assert.ok(sqlOf('mariadb', /REVOKE ALL PRIVILEGES ON `kreviademo.{1,4}toko`.{1,6} FROM 'kreviademo_shop'@'localhost'/).length >= 1);
  });

  it('rejects unknown privileges, engine mismatch and unknown users', async () => {
    const db = await firstDb('search=toko');
    const user = (await cust().get(D(A(), '/users?search=shop'))).body.items[0];
    const pgUser = (await cust().get(D(A(), '/users?search=pguser'))).body.items[0];
    assert.equal((await cust().put(D(A(), `/${db.id}/privileges`), { user_id: user.id, privileges: ['SUPER'] })).status, 400);
    assert.equal((await cust().put(D(A(), `/${db.id}/privileges`), { user_id: user.id, privileges: [] })).status, 400);
    assert.equal((await cust().put(D(A(), `/${db.id}/privileges`), { user_id: pgUser.id, privileges: ['SELECT'] })).status, 404);
    assert.equal((await cust().put(D(A(), `/${db.id}/privileges`), { user_id: 99999, privileges: ['SELECT'] })).status, 404);
  });

  it('PostgreSQL grants are scoped to the one database', async () => {
    const db = await firstDb('engine=postgresql');
    const user = (await cust().get(D(A(), '/users?search=pguser'))).body.items[0];
    const r = await cust().put(D(A(), `/${db.id}/privileges`), { user_id: user.id, privileges: ['SELECT', 'INSERT'] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(sqlOf('psql', /"-d","kreviademo_arsip"/).length >= 2, 'grant script runs inside the database itself');
    const row = dbm.get<any>('SELECT privileges FROM db_grants g JOIN db_users u ON u.id = g.user_id WHERE u.username = ?', 'kreviademo_pguser');
    assert.deepEqual(JSON.parse(row.privileges), ['SELECT', 'INSERT']);
  });

  it('changes password (new hash, no plaintext), locks and unlocks', async () => {
    const user = (await cust().get(D(A(), '/users?search=shop'))).body.items[0];
    const before = dbm.get<any>('SELECT password_hash FROM db_users WHERE id = ?', user.id).password_hash;
    const NEW = 'BaruLagi#2027x';
    const r = await cust().post(D(A(), `/users/${user.id}/password`), { password: NEW });
    assert.equal(r.status, 200);
    const after = dbm.get<any>('SELECT password_hash FROM db_users WHERE id = ?', user.id).password_hash;
    assert.notEqual(before, after);
    assert.ok(!allCmdText().includes(NEW));
    assert.equal((await cust().post(D(A(), `/users/${user.id}/password`), { password: 'x' })).status, 400);
    const lk = await cust().post(D(A(), `/users/${user.id}/lock`), { locked: true });
    assert.equal(lk.body.locked, true);
    assert.ok(sqlOf('mariadb', /ALTER USER 'kreviademo_shop'@'localhost' ACCOUNT LOCK/).length >= 1);
    assert.equal((await cust().post(D(A(), `/users/${user.id}/lock`), { locked: false })).body.locked, false);
    assert.equal((await cust().post(D(A(), `/users/${user.id}/lock`), { locked: 'yes' })).status, 400);
  });

  it('deleting a user removes grants and server objects; drop_users on database delete', async () => {
    const d = await mkdb('gabung');
    const u = await mkuser('gabung');
    await cust().put(D(A(), `/${d.id}/privileges`), { user_id: u.id, privileges: ['ALL'] });
    const r = await cust().delete(D(A(), `/${d.id}?drop_users=1`));
    assert.deepEqual(r.body.dropped_users, ['kreviademo_gabung']);
    assert.equal(dbm.get("SELECT 1 FROM db_users WHERE username = 'kreviademo_gabung'"), undefined);
    const u2 = await mkuser('tmpuser');
    assert.equal((await cust().delete(D(A(), `/users/${u2.id}`))).status, 200);
    assert.ok(sqlOf('mariadb', /DROP USER IF EXISTS 'kreviademo_tmpuser'@'localhost'/).length >= 1);
    assert.equal((await cust().delete(D(A(), `/users/${u2.id}`))).status, 404);
  });
});

describe('wizard', () => {
  it('creates database + user + grant in one call', async () => {
    const r = await cust().post(D(A(), '/wizard'), { database: 'wiz', username: 'wiz', password: PW, privileges: ['SELECT', 'INSERT'] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.database.name, 'kreviademo_wiz');
    assert.equal(r.body.user.username, 'kreviademo_wiz');
    assert.deepEqual(r.body.database.users[0].privileges, ['INSERT', 'SELECT']);
    assert.equal(r.body.connection.port, 3306);
    assert.equal(JSON.stringify(r.body).includes(PW), false);
  });

  it('refuses an existing user name without leaving a database behind', async () => {
    const r = await cust().post(D(A(), '/wizard'), { database: 'wiz2', username: 'wiz', password: PW });
    assert.equal(r.status, 409);
    assert.equal(dbm.get("SELECT 1 FROM db_databases WHERE name = 'kreviademo_wiz2'"), undefined);
  });

  it('rolls back the database when the privileges are invalid', async () => {
    const r = await cust().post(D(A(), '/wizard'), { database: 'wiz3', username: 'wiz3', password: PW, privileges: ['NOPE'] });
    assert.equal(r.status, 400);
    assert.equal(dbm.get("SELECT 1 FROM db_databases WHERE name = 'kreviademo_wiz3'"), undefined);
    assert.equal(dbm.get("SELECT 1 FROM db_users WHERE username = 'kreviademo_wiz3'"), undefined);
    assert.ok(!(await sysm.sys.exists('/var/lib/krevia/sim-db/mysql/kreviademo_wiz3.sqlite')));
  });
});

describe('remote access', () => {
  before(async () => {
    // remote access is closed by default (listen on localhost only); the administrator opts in
    assert.equal((await t.as('superAdmin').get(ADM('/settings'))).body.policy.allow_remote, false);
    assert.equal((await t.as('superAdmin').put(ADM('/policy'), { allow_remote: true })).status, 200);
  });

  it('adds, lists and removes hosts (IP, CIDR) and fans out to MariaDB users', async () => {
    const r = await cust().post(D(A(), '/remote'), { host: '203.0.113.7', note: 'Kantor Jakarta' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.kind, 'ip');
    const redactedBefore = redacted('mariadb');
    assert.ok(redactedBefore >= 1);
    const cidr = await cust().post(D(A(), '/remote'), { host: '198.51.100.0/24' });
    assert.equal(cidr.status, 201);
    assert.ok(redacted('mariadb') > redactedBefore, 'a user is (re)created for the new host');
    const list = await cust().get(D(A(), '/remote'));
    assert.equal(list.body.items.length, 2);
    assert.equal(list.body.allowed, true);
    const rm = await cust().delete(D(A(), `/remote/${r.body.id}`));
    assert.equal(rm.status, 200);
    assert.ok(sqlOf('mariadb', /DROP USER IF EXISTS 'kreviademo_shop'@'203\.0\.113\.7'/).length >= 1);
    assert.equal((await cust().get(D(A(), '/remote'))).body.items.length, 1);
    assert.equal((await cust().delete(D(A(), `/remote/${r.body.id}`))).status, 404);
  });

  it('rejects duplicates, wildcards, wide ranges and garbage', async () => {
    assert.equal((await cust().post(D(A(), '/remote'), { host: '198.51.100.0/24' })).status, 409);
    for (const host of ['%', '0.0.0.0/0', '10.0.0.0/8', 'not a host!', '999.1.1.1', '']) {
      assert.equal((await cust().post(D(A(), '/remote'), { host })).status, 400, host);
    }
  });

  it('PostgreSQL remote hosts regenerate krevia_hba.conf, validate and reload', async () => {
    const r = await cust().post(D(A(), '/remote'), { engine: 'postgresql', host: '203.0.113.50' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const hba = await sysm.sys.readFile('/etc/postgresql/18/main/krevia_hba.conf');
    assert.ok(hba);
    assert.match(hba!, /host\s+"kreviademo_arsip"\s+"kreviademo_pguser"\s+203\.0\.113\.50\/32\s+scram-sha-256/);
    assert.ok(cmds('psql').length > 0);
    assert.ok(cmds('systemctl').some((c) => /reload/.test(c.args) && /postgresql/.test(c.args)));
  });

  it('switching remote access rewrites the listen addresses of both engines and asks for a restart', async () => {
    const sa = t.as('superAdmin');
    const off = await sa.put(ADM('/policy'), { allow_remote: false });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    assert.match((await sysm.sys.readFile('/etc/postgresql/18/main/conf.d/60-krevia.conf')) ?? '', /listen_addresses = 'localhost'/);
    const on = await sa.put(ADM('/policy'), { allow_remote: true });
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.equal(on.body.restart_required, true);
    assert.match((await sysm.sys.readFile('/etc/postgresql/18/main/conf.d/60-krevia.conf')) ?? '', /listen_addresses = '\*'/);
  });

  it('honours the admin policy: remote disabled, wildcard only when allowed, host cap', async () => {
    const sa = t.as('superAdmin');
    assert.equal((await sa.put(ADM('/policy'), { allow_remote: false })).status, 200);
    assert.equal((await cust().post(D(A(), '/remote'), { host: '203.0.113.99' })).status, 403);
    assert.equal((await sa.put(ADM('/policy'), { allow_remote: true, allow_any_host: true, max_remote_hosts: 2 })).status, 200);
    assert.equal((await cust().post(D(A(), '/remote'), { host: '%' })).status, 201);
    const over = await cust().post(D(A(), '/remote'), { host: '203.0.113.98' });
    assert.equal(over.status, 403);
    assert.match(JSON.stringify(over.body), /Maksimal 2/);
    await sa.put(ADM('/policy'), { allow_any_host: false, max_remote_hosts: 20 });
  });
});

describe('manager (sim: SQLite emulation)', () => {
  let dbId = 0;
  const M = (p = '') => D(A(), `/${dbId}/manager${p}`);
  before(async () => {
    dbId = (await firstDb('search=toko')).id;
  });

  it('runs DDL/DML scripts and reports per-statement results', async () => {
    const r = await cust().post(M('/query'), {
      sql: "CREATE TABLE produk (id INTEGER PRIMARY KEY AUTOINCREMENT, nama TEXT NOT NULL, harga INTEGER, ket TEXT);\nINSERT INTO produk (nama, harga) VALUES ('Kopi Gayo', 85000), ('Teh; Hitam', 28000), ('Madu', 130000);\nSELECT * FROM produk ORDER BY id;",
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    assert.equal(r.body.results.length, 3);
    assert.equal(r.body.results[1].affected, 3);
    assert.deepEqual(r.body.results[2].columns, ['id', 'nama', 'harga', 'ket']);
    assert.equal(r.body.results[2].rows.length, 3);
    assert.equal(r.body.results[2].rows[1][1], 'Teh; Hitam');
    assert.ok(dbm.get("SELECT 1 FROM audit_log WHERE action = 'databases.manager.query'"));
  });

  it('reports SQL errors per statement without throwing', async () => {
    const r = await cust().post(M('/query'), { sql: 'SELECT * FROM tidak_ada' });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, false);
    assert.ok(r.body.results[0].error);
    assert.equal((await cust().post(M('/query'), { sql: '' })).status, 400);
  });

  it('lists tables and shows the structure', async () => {
    const l = await cust().get(M('/tables'));
    assert.equal(l.status, 200);
    assert.ok(l.body.items.some((x: any) => x.name === 'produk' && x.rows === 3));
    const s = await cust().get(M('/tables/produk'));
    assert.equal(s.status, 200);
    assert.ok(s.body.columns.some((c: any) => c.name === 'id' && c.key === 'PRI'));
    assert.equal((await cust().get(M('/tables/tidak_ada'))).status, 404);
    assert.equal((await cust().get(M('/tables/' + encodeURIComponent('x"; DROP TABLE produk;--')))).status, 404);
  });

  it('browses rows with pagination, sorting and search', async () => {
    const r = await cust().get(M('/tables/produk/rows?perPage=2&page=2&sort=id&order=asc'));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, 3);
    assert.equal(r.body.rows.length, 1);
    const s = await cust().get(M('/tables/produk/rows?search=kopi'));
    assert.equal(s.body.total, 1);
    await cust().get(M('/tables/produk/rows?sort=' + encodeURIComponent('id; DROP TABLE produk')));
    assert.equal((await cust().post(M('/query'), { sql: 'SELECT COUNT(*) FROM produk' })).body.results[0].rows[0][0], 3, 'table survived the injection attempt');
  });

  it('exports a table to CSV with quoting', async () => {
    const r = await cust().get(M('/tables/produk/export.csv'));
    assert.equal(r.status, 200);
    assert.match(String(r.headers['content-type']), /text\/csv/);
    assert.match(String(r.headers['content-disposition']), /kreviademo_toko-produk\.csv/);
    const lines = r.raw.trim().split('\r\n');
    assert.equal(lines.length, 4);
    assert.equal(lines[0], 'id,nama,harga,ket');
  });

  it('is confined to the one database (cannot attach files or see siblings)', async () => {
    const other = await firstDb('search=blog');
    const q = await cust().post(M('/query'), { sql: "ATTACH DATABASE '/etc/passwd' AS x" });
    assert.equal(q.status, 200);
    assert.ok(q.body.results[0].error, 'ATTACH is refused');
    await cust().post(D(A(), `/${other.id}/manager/query`), { sql: "CREATE TABLE rahasia (v TEXT); INSERT INTO rahasia VALUES ('x')" });
    const tbl = await cust().get(M('/tables'));
    assert.ok(!tbl.body.items.some((x: any) => x.name === 'rahasia'));
  });

  it('PostgreSQL databases work in the manager too', async () => {
    const pg = await firstDb('engine=postgresql');
    const r = await cust().post(D(A(), `/${pg.id}/manager/query`), { sql: "CREATE TABLE arsip (id INTEGER PRIMARY KEY, judul TEXT); INSERT INTO arsip VALUES (1, 'Laporan 2026'); SELECT * FROM arsip" });
    assert.equal(r.body.ok, true, JSON.stringify(r.body));
    assert.equal(r.body.results[2].rows[0][1], 'Laporan 2026');
  });

  it('caps result rows by policy (truncated flag)', async () => {
    await t.as('superAdmin').put(ADM('/policy'), { manager_max_rows: 10 });
    const r = await cust().post(M('/query'), { sql: 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50) SELECT i FROM n' });
    assert.equal(r.body.results[0].rows.length, 10);
    assert.equal(r.body.results[0].truncated, true);
    await t.as('superAdmin').put(ADM('/policy'), { manager_max_rows: 1000 });
  });
});

describe('maintenance', () => {
  it('check / optimize on MariaDB; 400 on PostgreSQL; invalid action 400', async () => {
    const my = await firstDb('search=toko');
    const r = await cust().post(D(A(), `/${my.id}/maintenance`), { action: 'check' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.action, 'check');
    assert.ok(Array.isArray(r.body.results));
    assert.equal((await cust().post(D(A(), `/${my.id}/maintenance`), { action: 'optimize' })).status, 200);
    assert.equal((await cust().post(D(A(), `/${my.id}/maintenance`), { action: 'explode' })).status, 400);
    const pg = await firstDb('engine=postgresql');
    assert.equal((await cust().post(D(A(), `/${pg.id}/maintenance`), { action: 'check' })).status, 400);
  });
});

describe('backups, import & restore', () => {
  let dbId = 0;
  let backupId = 0;
  before(async () => {
    dbId = (await firstDb('search=toko')).id;
  });

  it('creates a backup through a job and writes a gzip file', async () => {
    const r = await cust().post(D(A(), `/${dbId}/backups`), { note: 'Sebelum update' });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.equal(r.body.backup.status, 'creating');
    const job = await t.waitForJob(r.body.job.id);
    assert.equal(job.status, 'done', JSON.stringify(job));
    backupId = r.body.backup.id;
    const list = await cust().get(D(A(), `/backups?database_id=${dbId}`));
    assert.equal(list.body.items[0].status, 'ready');
    assert.ok(list.body.items[0].size_bytes > 0);
    assert.equal(list.body.items[0].note, 'Sebelum update');
    assert.match(list.body.items[0].file_name, /^mysql-kreviademo_toko-.*\.sql\.gz$/);
    const row = dbm.get<any>('SELECT file FROM db_backups WHERE id = ?', backupId);
    assert.ok(await sysm.sys.exists(row.file));
    assert.match(row.file, new RegExp(`^/var/lib/krevia/db-backups/${A()}/`));
  });

  it('downloads the backup as gzip', async () => {
    const r = await cust().get(D(A(), `/backups/${backupId}/download`));
    assert.equal(r.status, 200);
    assert.match(String(r.headers['content-type']), /gzip/);
    assert.match(String(r.headers['content-disposition']), /attachment; filename="mysql-kreviademo_toko-/);
  });

  it('restores the backup, making a safety backup first', async () => {
    await cust().post(D(A(), `/${dbId}/manager/query`), { sql: 'DROP TABLE produk' });
    const r = await cust().post(D(A(), `/backups/${backupId}/restore`), { pre_backup: true });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    const job = await t.waitForJob(r.body.job.id);
    assert.equal(job.status, 'done', JSON.stringify(job));
    const q = await cust().post(D(A(), `/${dbId}/manager/query`), { sql: 'SELECT COUNT(*) FROM produk' });
    assert.equal(q.body.results[0].rows[0][0], 3);
    const kinds = dbm.all<any>('SELECT kind FROM db_backups WHERE database_id = ?', dbId).map((b) => b.kind);
    assert.ok(kinds.includes('pre-restore'));
  });

  const multipart = (boundary: string, parts: string) => ({ 'x-kp-client': 'test', cookie: cust().cookie, 'content-type': `multipart/form-data; boundary=${boundary}` });

  it('imports an uploaded .sql file via multipart', async () => {
    const boundary = '----kp' + Date.now();
    const sql = "CREATE TABLE impor (id INTEGER PRIMARY KEY, v TEXT);\nINSERT INTO impor VALUES (1, 'halo; dunia');\n";
    const body = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="pre_backup"\r\n\r\n0\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="dump.sql"\r\nContent-Type: application/sql\r\n\r\n${sql}\r\n--${boundary}--\r\n`);
    const res = await t.app.inject({ method: 'POST', url: D(A(), `/${dbId}/import`), headers: multipart(boundary, ''), payload: body });
    assert.equal(res.statusCode, 202, res.body);
    const job = await t.waitForJob(JSON.parse(res.body).job.id);
    assert.equal(job.status, 'done', JSON.stringify(job));
    const q = await cust().post(D(A(), `/${dbId}/manager/query`), { sql: 'SELECT v FROM impor' });
    assert.equal(q.body.results[0].rows[0][0], 'halo; dunia');
    let left = 0;
    try {
      left = readdirSync(sysm.sys.path(`/var/lib/krevia/db-uploads/${A()}`)).length;
    } catch {
      left = 0;
    }
    assert.equal(left, 0, 'staged upload is cleaned up');
  });

  it('an imported file is confined like the console (ATTACH refused, no file created outside)', async () => {
    const boundary = '----kp3' + Date.now();
    const evil = sysm.sys.path('/var/lib/krevia/sim-db/evil-attach.sqlite').replace(/'/g, "''");
    const sql = `ATTACH DATABASE '${evil}' AS x;\nCREATE TABLE x.pwn (a TEXT);\n`;
    const body = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="pre_backup"\r\n\r\n0\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="evil.sql"\r\n\r\n${sql}\r\n--${boundary}--\r\n`);
    const res = await t.app.inject({ method: 'POST', url: D(A(), `/${dbId}/import`), headers: multipart(boundary, ''), payload: body });
    assert.equal(res.statusCode, 202, res.body);
    const job = await t.waitForJob(JSON.parse(res.body).job.id);
    assert.equal(job.status, 'failed', JSON.stringify(job));
    assert.equal(await sysm.sys.exists('/var/lib/krevia/sim-db/evil-attach.sqlite'), false);
  });

  it('rejects wrong extension, bad gzip, empty and non-multipart imports', async () => {
    const boundary = '----kp2';
    const mk = (filename: string, content: string) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n\r\n${content}\r\n--${boundary}--\r\n`);
    const post = (p: Buffer) => t.app.inject({ method: 'POST', url: D(A(), `/${dbId}/import`), headers: multipart(boundary, ''), payload: p });
    assert.equal((await post(mk('evil.php', '<?php'))).statusCode, 400);
    assert.equal((await post(mk('bad.sql.gz', 'not gzip'))).statusCode, 400);
    assert.equal((await post(mk('empty.sql', ''))).statusCode, 400);
    assert.equal((await cust().post(D(A(), `/${dbId}/import`), {})).status, 400);
  });

  it('enforces backup_keep and deletes backups', async () => {
    await t.as('superAdmin').put(ADM('/policy'), { backup_keep: 1 });
    const r = await cust().post(D(A(), `/${dbId}/backups`), {});
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.match(JSON.stringify(r.body), /Batas cadangan/);
    await t.as('superAdmin').put(ADM('/policy'), { backup_keep: 5 });
    const file = dbm.get<any>('SELECT file FROM db_backups WHERE id = ?', backupId).file;
    assert.equal((await cust().delete(D(A(), `/backups/${backupId}`))).status, 200);
    assert.ok(!(await sysm.sys.exists(file)));
    assert.equal((await cust().delete(D(A(), `/backups/${backupId}`))).status, 404);
    assert.equal((await cust().get(D(A(), `/backups/${backupId}/download`))).status, 404);
  });
});

describe('authorization', () => {
  it('customer cannot touch an account they do not own (404)', async () => {
    const own = (await cust().get(D(A()))).body.items[0];
    const beta = t.ids.accountBeta; // owned by sari
    assert.equal((await cust().get(D(beta))).status, 404);
    assert.equal((await cust().post(D(beta), { name: 'hack' })).status, 404);
    assert.equal((await cust().get(D(beta, '/users'))).status, 404);
    assert.equal((await cust().get(D(beta, '/remote'))).status, 404);
    assert.equal((await cust().get(D(beta, '/backups'))).status, 404);
    // an id of one account is not reachable through another account's URL
    assert.equal((await cust().get(D(t.ids.accountGamma, `/${own.id}`))).status, 404);
    assert.equal((await cust().get(D(t.ids.accountGamma, `/${own.id}/manager/tables`))).status, 404);
    assert.equal((await cust().post(D(t.ids.accountGamma, `/${own.id}/manager/query`), { sql: 'SELECT 1' })).status, 404);
    assert.equal((await cust().delete(D(t.ids.accountGamma, `/${own.id}`))).status, 404);
    // sari's own account works for her
    assert.equal((await t.as('customer2').post(D(beta), { name: 'sari1' })).status, 201);
    assert.equal((await t.as('customer2').get(D(beta))).body.total, 1);
  });

  it('requires a login', async () => {
    assert.equal((await t.anonymous.get(D(A()))).status, 401);
    assert.equal((await t.anonymous.get(ADM())).status, 401);
  });

  it('customers get 403 on admin routes', async () => {
    for (const [m, p] of [['get', ADM()], ['get', ADM('/users')], ['get', ADM('/remote-hosts')], ['get', ADM('/health')], ['get', ADM('/settings')], ['put', ADM('/policy')], ['post', ADM('/sync')], ['get', ADM('/orphans')], ['post', ADM('/root-password')], ['post', ADM('/service/mysql/restart')]] as const) {
      const r = await (cust() as any)[m](p, m === 'get' ? undefined : {});
      assert.equal(r.status, 403, `${m} ${p}`);
    }
  });

  it('reseller scope: sees and deletes only databases of own customers', async () => {
    const mine = await t.as('admin').get(ADM());
    assert.equal(mine.status, 200);
    const names = mine.body.items.map((d: any) => d.name);
    assert.ok(names.some((n: string) => n.startsWith('kreviabeta_')));
    assert.ok(names.every((n: string) => !n.startsWith('kreviademo_')), 'reseller does not see unmanaged accounts');
    const demoDb = dbm.get<any>("SELECT id FROM db_databases WHERE name LIKE 'kreviademo_%'");
    assert.equal((await t.as('admin').delete(ADM(`/${demoDb.id}`))).status, 404);
    const all = await t.as('superAdmin').get(ADM());
    assert.ok(all.body.total > mine.body.total);
    assert.ok(all.body.totals.mysql.databases > 0);
    assert.equal((await t.as('admin').get(D(t.ids.accountBeta))).status, 200);
    assert.equal((await t.as('admin').get(D(A()))).status, 404);
    assert.equal((await t.as('admin2').get(D(t.ids.accountBeta))).status, 404);
    assert.ok((await t.as('superAdmin').get(ADM('?search=kreviademo&engine=postgresql'))).body.total >= 1);
    const users = await t.as('admin').get(ADM('/users'));
    assert.ok(users.body.items.every((u: any) => u.account_username !== 'kreviademo'));
    assert.equal((await t.as('admin').get(ADM('/remote-hosts'))).status, 200);
  });

  it('server-wide admin routes need super admin (reseller gets 403)', async () => {
    for (const [m, p] of [['get', ADM('/health')], ['get', ADM('/settings')], ['put', ADM('/policy')], ['post', ADM('/sync')], ['get', ADM('/orphans')]] as const) {
      const r = await (t.as('admin') as any)[m](p, m === 'get' ? undefined : {});
      assert.equal(r.status, 403, `${m} ${p}`);
    }
  });

  it('staff can use the hosting routes of accounts in scope and delete via admin', async () => {
    const d = await mkdb('viaadmin', {}, t.ids.accountBeta, t.as('admin'));
    const r = await t.as('admin').delete(ADM(`/${d.id}?drop_users=1`));
    assert.equal(r.status, 200);
    assert.equal(dbm.get('SELECT 1 FROM db_databases WHERE id = ?', d.id), undefined);
    assert.ok(dbm.get("SELECT 1 FROM audit_log WHERE action = 'databases.admin.delete'"));
  });
});

describe('suspended accounts', () => {
  it('reads work, every write returns 423', async () => {
    const e = t.ids.accountEpsilon;
    assert.equal(account(e).status, 'suspended');
    assert.equal((await agus.get(D(e))).status, 200);
    assert.equal((await agus.get(D(e, '/meta'))).status, 200);
    assert.equal((await agus.post(D(e), { name: 'x1' })).status, 423);
    assert.equal((await agus.post(D(e, '/users'), { username: 'x1', password: PW })).status, 423);
    assert.equal((await agus.post(D(e, '/wizard'), { database: 'x1', username: 'x1', password: PW })).status, 423);
    assert.equal((await agus.post(D(e, '/remote'), { host: '203.0.113.1' })).status, 423);
    assert.equal((await agus.post(D(e, '/1/manager/query'), { sql: 'SELECT 1' })).status, 423);
    assert.equal((await agus.post(D(e, '/1/backups'), {})).status, 423);
    assert.equal((await agus.delete(D(e, '/1'))).status, 423);
    assert.equal(dbm.all('SELECT * FROM db_databases WHERE account_id = ?', e).length, 0);
  });
});

describe('admin: settings, health, sync, orphans', () => {
  const sa = () => t.as('superAdmin');

  it('lists tunables and presets, writes validated config files', async () => {
    const s = await sa().get(ADM('/settings'));
    assert.equal(s.status, 200);
    assert.deepEqual(s.body.engines.map((e: any) => e.engine), ['mysql', 'postgresql']);
    assert.ok(s.body.presets.length >= 2);
    assert.ok(s.body.engines[0].tunables.length > 5);
    const r = await sa().put(ADM('/settings/mysql'), { preset: s.body.presets[0].key });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const conf = await sysm.sys.readFile('/etc/mysql/mariadb.conf.d/60-krevia.cnf');
    assert.ok(conf);
    assert.match(conf!, /\[mysqld\]/);
    assert.ok(cmds('mariadbd').length >= 1, 'candidate config validated before use');
    const r2 = await sa().put(ADM('/settings/postgresql'), { values: { max_connections: 150 } });
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    const pgconf = await sysm.sys.readFile('/etc/postgresql/18/main/conf.d/60-krevia.conf');
    assert.match(pgconf!, /max_connections\s*=\s*'?150'?/);
    assert.equal((await sa().put(ADM('/settings/mysql'), { preset: 'bogus' })).status, 400);
    assert.equal((await sa().put(ADM('/settings/oracle'), {})).status, 400);
  });

  it('policy: validates ranges and persists', async () => {
    assert.equal((await sa().put(ADM('/policy'), { backup_keep: 0 })).status, 400);
    assert.equal((await sa().put(ADM('/policy'), { max_upload_mb: 999999 })).status, 400);
    const r = await sa().put(ADM('/policy'), { max_upload_mb: 256 });
    assert.equal(r.body.policy.max_upload_mb, 256);
    assert.equal(r.body.policy.backup_keep, 5);
    await sa().put(ADM('/policy'), { max_upload_mb: 512 });
  });

  it('health, restart and root password (shown once, never logged)', async () => {
    const h = await sa().get(ADM('/health'));
    assert.equal(h.status, 200);
    assert.ok(h.body.mysql && h.body.postgresql);
    assert.equal((await sa().post(ADM('/service/mysql/restart'), {})).body.ok, true);
    assert.ok(cmds('systemctl').some((c) => /restart/.test(c.args) && /mariadb/.test(c.args)));
    const rp = await sa().post(ADM('/root-password'), { engine: 'mysql' });
    assert.equal(rp.status, 200);
    assert.equal(rp.body.user, 'root');
    assert.ok(rp.body.password.length >= 20);
    assert.ok(!allCmdText().includes(rp.body.password));
    assert.equal((await sa().post(ADM('/root-password'), { engine: 'nope' })).status, 400);
  });

  it('sync job and orphans', async () => {
    const r = await sa().post(ADM('/sync'), {});
    assert.equal(r.status, 202);
    const job = await t.waitForJob(r.body.job.id);
    assert.equal(job.status, 'done', JSON.stringify(job));
    const o = await sa().get(ADM('/orphans'));
    assert.equal(o.status, 200);
    assert.ok(Array.isArray(o.body.mysql) && Array.isArray(o.body.postgresql));
  });
});

describe('cross-module service contract', () => {
  it('createDatabaseWithUser / listAccountDatabases / dumpDatabase / restoreDatabase / dropDatabase', async () => {
    const acc = account(A());
    const c = await svc.createDatabaseWithUser(acc, { nameHint: 'wp' });
    assert.match(c.database, /^kreviademo_wp/);
    assert.equal(c.username, c.database);
    assert.equal(c.host, 'localhost');
    assert.equal(c.port, 3306);
    assert.ok(c.password.length >= 16);
    assert.ok(!allCmdText().includes(c.password), 'generated password stays out of the log');
    const again = await svc.createDatabaseWithUser(acc, { nameHint: 'wp' });
    assert.notEqual(again.database, c.database, 'names are made unique');
    assert.ok(svc.listAccountDatabases(acc).some((d) => d.name === c.database && d.engine === 'mysql'));
    const pg = await svc.createDatabaseWithUser(acc, { engine: 'postgresql', nameHint: 'app' });
    assert.equal(pg.port, 5432);

    const h = simm.simOpenInternal('mysql', c.database);
    h.exec("CREATE TABLE t (a TEXT); INSERT INTO t VALUES ('x')");
    h.close();
    const dump = '/var/lib/krevia/db-backups/test-dump.sql';
    await sysm.sys.mkdir('/var/lib/krevia/db-backups');
    await svc.dumpDatabase(acc, 'mysql', c.database, dump);
    const text = await sysm.sys.readFile(dump);
    assert.ok(text && text.length > 0);
    await svc.restoreDatabase(acc, 'mysql', `${acc.username}_restored`, dump);
    assert.ok(svc.listAccountDatabases(acc).some((d) => d.name === 'kreviademo_restored'));
    await assert.rejects(svc.restoreDatabase(acc, 'mysql', 'foreign_db', dump));
    await assert.rejects(svc.dumpDatabase(acc, 'mysql', 'kreviademo_nope', dump));

    await svc.dropDatabase(acc, 'mysql', c.database, { dropUsers: true });
    assert.ok(!svc.listAccountDatabases(acc).some((d) => d.name === c.database));
    assert.equal(dbm.get('SELECT 1 FROM db_users WHERE username = ?', c.database), undefined);
    await svc.dropDatabase(acc, 'mysql', 'does_not_exist'); // no-op
  });

  it('dropEverything (account.deleting hook) removes all objects of an account', async () => {
    const { dropEverything } = await import('../src/modules/databases/ops.ts');
    const g = account(t.ids.accountGamma);
    assert.ok(dbm.all('SELECT * FROM db_databases WHERE account_id = ?', g.id).length > 0);
    await dropEverything(g);
    assert.equal(dbm.all('SELECT * FROM db_databases WHERE account_id = ?', g.id).length, 0);
    assert.equal(dbm.all('SELECT * FROM db_users WHERE account_id = ?', g.id).length, 0);
  });
});
