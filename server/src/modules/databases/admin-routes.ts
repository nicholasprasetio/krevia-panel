/** Admin-area routes: /api/admin/databases/… (WHM-like). Reseller-capable ones are scoped, server-wide ones need super admin. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, requirePerm, requireRole } from '../../core/auth.ts';
import { all, get, paginate } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, parse, sortColumn } from '../../core/http.ts';
import { enqueue, getJob } from '../../core/jobs.ts';
import { patchSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { randomPassword } from '../../core/util.ts';
import { zPassword } from '../../core/validators.ts';
import { getPolicy, type DbPolicy } from './admin.ts';
import { ENGINES, zEngine, type DbEngine } from './lib.ts';
import { dropDatabaseRow, rebuildPgHba, type DbRec } from './ops.ts';
import { MYSQL_TUNABLES, PG_TUNABLES, PRESETS, applyTuning, getTuning, health, normalizeValues, rotateAdminPassword, saveTuning, untrackedDatabases } from './tuning.ts';

const tunables = { mysql: MYSQL_TUNABLES, postgresql: PG_TUNABLES };

export function registerAdminRoutes(app: FastifyInstance): void {
  const A = '/admin/databases';

  app.get(A, async (req) => {
    const user = requirePerm(req, 'databases.manage');
    const s = accountScope(user, 'a');
    const q = listQuery(req);
    const engine = ENGINES.find((e) => e === (req.query as any).engine);
    const where = [s.where];
    const params: (string | number)[] = [...(s.params as (string | number)[])];
    if (engine) (where.push('d.engine = ?'), params.push(engine));
    if (q.search) {
      where.push("(d.name LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\' OR a.primary_domain LIKE ? ESCAPE '\\')");
      params.push(likeTerm(q.search), likeTerm(q.search), likeTerm(q.search));
    }
    const base = `FROM db_databases d JOIN accounts a ON a.id = d.account_id LEFT JOIN users ou ON ou.id = a.owner_id WHERE ${where.join(' AND ')}`;
    const orderCol = sortColumn(q.sort, { name: 'd.name', size: 'd.size_bytes', created: 'd.created_at', account: 'a.username', engine: 'd.engine' }, 'd.name');
    const page = paginate<any>(`SELECT d.id, d.engine, d.name, d.charset, d.collation, d.size_bytes, d.tables_count, d.size_updated_at, d.created_at, d.account_id, a.username AS account_username, a.primary_domain, ou.username AS owner_username ${base}`, params, {
      page: q.page,
      perPage: q.perPage,
      orderBy: `${orderCol} ${q.order}, d.id`,
    });
    const totals = all<any>(`SELECT d.engine, COUNT(*) AS databases, COALESCE(SUM(d.size_bytes), 0) AS size_bytes ${base} GROUP BY d.engine`, ...params);
    return { ...page, totals: Object.fromEntries(ENGINES.map((e) => [e, { databases: Number(totals.find((t) => t.engine === e)?.databases ?? 0), size_bytes: Number(totals.find((t) => t.engine === e)?.size_bytes ?? 0) }])) };
  });

  app.get(`${A}/users`, async (req) => {
    const user = requirePerm(req, 'databases.manage');
    const s = accountScope(user, 'a');
    const q = listQuery(req);
    const engine = ENGINES.find((e) => e === (req.query as any).engine);
    const where = [s.where];
    const params: (string | number)[] = [...(s.params as (string | number)[])];
    if (engine) (where.push('u.engine = ?'), params.push(engine));
    if (q.search) (where.push("(u.username LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\')"), params.push(likeTerm(q.search), likeTerm(q.search)));
    const page = paginate<any>(
      `SELECT u.id, u.engine, u.username, u.locked, u.created_at, u.password_changed_at, u.account_id, a.username AS account_username,
              (SELECT COUNT(*) FROM db_grants g WHERE g.user_id = u.id) AS databases
         FROM db_users u JOIN accounts a ON a.id = u.account_id WHERE ${where.join(' AND ')}`,
      params,
      { page: q.page, perPage: q.perPage, orderBy: `u.username ${q.order}` },
    );
    return { ...page, items: page.items.map((u) => ({ ...u, locked: !!u.locked })) };
  });

  app.get(`${A}/remote-hosts`, async (req) => {
    const user = requirePerm(req, 'databases.manage');
    const s = accountScope(user, 'a');
    const q = listQuery(req);
    const page = paginate<any>(
      `SELECT h.id, h.engine, h.host, h.note, h.created_at, h.account_id, a.username AS account_username FROM db_remote_hosts h JOIN accounts a ON a.id = h.account_id WHERE ${s.where}${q.search ? " AND (h.host LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\')" : ''}`,
      [...(s.params as (string | number)[]), ...(q.search ? [likeTerm(q.search), likeTerm(q.search)] : [])],
      { page: q.page, perPage: q.perPage, orderBy: 'h.id DESC' },
    );
    return page;
  });

  app.delete(`${A}/:dbId`, async (req) => {
    const user = requirePerm(req, 'databases.manage');
    const s = accountScope(user, 'a');
    const id = Number((req.params as any).dbId);
    const db = Number.isInteger(id) ? get<DbRec>(`SELECT d.* FROM db_databases d JOIN accounts a ON a.id = d.account_id WHERE d.id = ? AND ${s.where}`, id, ...s.params) : undefined;
    if (!db) throw httpError.notFound({ id: 'Database tidak ditemukan.', en: 'Database not found.' });
    const q = parse(z.object({ drop_users: z.enum(['0', '1', 'true', 'false']).optional() }), req.query, req);
    const res = await dropDatabaseRow(db, { dropUsers: q.drop_users === '1' || q.drop_users === 'true' });
    audit(req, 'databases.admin.delete', { accountId: db.account_id, target: db.name, details: { engine: db.engine, dropped_users: res.droppedUsers } });
    return { ok: true, dropped_users: res.droppedUsers };
  });

  // ---- server-wide (super admin) ------------------------------------------------------------
  app.get(`${A}/health`, async (req) => {
    requireRole(req, 'super_admin');
    const sums = all<any>('SELECT engine, COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS size FROM db_databases GROUP BY engine');
    const t = (e: DbEngine) => ({ databases: Number(sums.find((r) => r.engine === e)?.n ?? 0), size: Number(sums.find((r) => r.engine === e)?.size ?? 0) });
    const [mysql, postgresql] = await Promise.all([health('mysql', t('mysql')), health('postgresql', t('postgresql'))]);
    return { mysql, postgresql, checked_at: new Date().toISOString().slice(0, 19).replace('T', ' ') };
  });

  const settingsView = () => {
    const tuning = getTuning();
    return {
      policy: getPolicy(),
      presets: PRESETS,
      engines: ENGINES.map((e) => ({
        engine: e,
        preset: tuning[e].preset,
        values: tuning[e].values,
        tunables: tunables[e].map((tb) => ({ ...tb, value: tuning[e].values[tb.key] ?? null })),
      })),
    };
  };
  app.get(`${A}/settings`, async (req) => {
    requireRole(req, 'super_admin');
    return settingsView();
  });

  app.put(`${A}/settings/:engine`, async (req) => {
    requireRole(req, 'super_admin');
    const engine = parse(zEngine, (req.params as any).engine, req);
    const body = parse(z.object({ preset: z.string().max(20).optional(), values: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional() }), req.body, req);
    const current = getTuning()[engine];
    let preset = current.preset;
    let values = { ...current.values };
    if (body.preset && body.preset !== 'custom') {
      const p = PRESETS.find((x) => x.key === body.preset);
      if (!p) throw httpError.badRequest({ id: 'Preset tidak dikenal.', en: 'Unknown preset.' });
      values = { ...values, ...p[engine] };
      preset = p.key;
    }
    if (body.values) {
      values = { ...values, ...normalizeValues(engine, body.values) };
      preset = 'custom';
    }
    const result = await applyTuning(engine, values);
    saveTuning(engine, { preset, values });
    audit(req, 'databases.settings', { target: engine, details: { preset, keys: result.applied } });
    return { ...settingsView().engines.find((e) => e.engine === engine)!, restart_required: result.restart_required, restart_keys: result.restart_keys };
  });

  /** Whole number in [min, max] with a bilingual message instead of zod's generic "Too small" text. */
  const intRange = (min: number, max: number) => {
    const msg = `Isi angka bulat dari ${min.toLocaleString('id-ID')} sampai ${max.toLocaleString('id-ID')}. / Enter a whole number from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}.`;
    return z.coerce.number({ message: msg }).int({ message: msg }).min(min, { message: msg }).max(max, { message: msg });
  };
  app.put(`${A}/policy`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(
      z.object({
        allow_remote: z.boolean(),
        allow_any_host: z.boolean(),
        max_remote_hosts: intRange(1, 500),
        backup_keep: intRange(1, 50),
        max_upload_mb: intRange(1, 10240),
        manager_max_rows: intRange(10, 100_000),
        manager_timeout_s: intRange(1, 600),
        export_max_rows: intRange(100, 50_000_000),
      }).partial(),
      req.body,
      req,
    );
    const before = getPolicy();
    patchSetting<DbPolicy>('databases', body);
    let restart = false;
    if (body.allow_remote !== undefined && body.allow_remote !== before.allow_remote) {
      const tuning = getTuning();
      restart = (await applyTuning('mysql', tuning.mysql.values)).restart_required;
      restart = (await applyTuning('postgresql', tuning.postgresql.values)).restart_required || restart;
      await rebuildPgHba();
    }
    audit(req, 'databases.policy', { details: body });
    return { policy: getPolicy(), restart_required: restart };
  });

  app.post(`${A}/service/:engine/restart`, async (req) => {
    requireRole(req, 'super_admin');
    const engine = parse(zEngine, (req.params as any).engine, req);
    await sys.service(engine === 'mysql' ? 'mariadb' : 'postgresql', 'restart');
    audit(req, 'databases.service.restart', { target: engine });
    return { ok: true };
  });

  app.post(`${A}/root-password`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(z.object({ engine: zEngine, password: zPassword.optional() }), req.body, req);
    const password = body.password ?? randomPassword(24);
    await rotateAdminPassword(body.engine, password);
    audit(req, 'databases.root_password', { target: body.engine });
    return { engine: body.engine, user: body.engine === 'mysql' ? 'root' : 'postgres', password, note: { id: 'Simpan kata sandi ini sekarang; tidak akan ditampilkan lagi. Panel tetap terhubung lewat socket Unix.', en: 'Store this password now; it will not be shown again. The panel keeps using the Unix socket.' } };
  });

  app.post(`${A}/sync`, async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    const id = enqueue('databases.sync', {}, { title: 'Sinkronkan database dengan server', userId: user.id });
    audit(req, 'databases.sync');
    reply.code(202);
    return { job: getJob(id)! };
  });

  app.get(`${A}/orphans`, async (req) => {
    requireRole(req, 'super_admin');
    const tracked = (e: DbEngine) => all<{ name: string }>('SELECT name FROM db_databases WHERE engine = ?', e).map((r) => r.name);
    return { mysql: await untrackedDatabases('mysql', tracked('mysql')), postgresql: await untrackedDatabases('postgresql', tracked('postgresql')) };
  });
}
