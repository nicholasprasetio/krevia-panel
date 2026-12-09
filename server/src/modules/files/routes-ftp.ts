/** FTP accounts, FTP connection info / sessions and the admin FTP server settings. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, loadAccount, requirePerm, requireRole } from '../../core/auth.ts';
import { all, get, paginate } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import type { AccountRow } from '../../core/types.ts';
import { zEmailLocal, zIp, zPassword } from '../../core/validators.ts';
import {
  accountSessions, applyFtpSettings, connectionInfo, createFtpAccount, deleteFtpAccount, fileZillaXml, ftpServiceStatus, ftpSettings, killSession,
  liveSessions, publicFtp, updateFtpAccount, type FtpRow, type FtpSettings,
} from './ftp.ts';
import { cleanRel, zId } from './paths.ts';

const idParam = (req: any) => (req.params as any).accountId;
const pFtp = z.object({ ftpId: zId }).passthrough();
const pPid = z.object({ pid: z.coerce.number().int().min(2, 'ID sesi tidak valid. / Invalid session id.').max(4_194_304) }).passthrough();

function loadFtp(account: AccountRow, id: unknown): FtpRow {
  const row = get<FtpRow>('SELECT * FROM files_ftp_accounts WHERE id = ? AND account_id = ?', Number(id), account.id);
  if (!row) throw httpError.notFound({ id: 'Akun FTP tidak ditemukan.', en: 'FTP account not found.' });
  return row;
}

const settingsSchema = z
  .object({
    tls: z.enum(['disabled', 'optional', 'required']),
    passive_min: z.coerce.number().int().min(1024).max(65535),
    passive_max: z.coerce.number().int().min(1024).max(65535),
    max_clients: z.coerce.number().int().min(1).max(5000),
    max_per_ip: z.coerce.number().int().min(1).max(500),
    max_idle_minutes: z.coerce.number().int().min(1).max(1440),
    force_passive_ip: z.union([zIp, z.literal('')]).default(''),
  })
  .refine((v) => v.passive_max >= v.passive_min && v.passive_max - v.passive_min >= 9, {
    path: ['passive_max'],
    message: 'Rentang port pasif minimal 10 port dan batas atas harus lebih besar. / Passive range must span at least 10 ports.',
  })
  .refine((v) => v.max_per_ip <= v.max_clients, { path: ['max_per_ip'], message: 'Batas per IP tidak boleh melebihi total koneksi. / Per-IP limit cannot exceed total clients.' });

export function registerFtpRoutes(app: FastifyInstance) {
  const base = '/accounts/:accountId/ftp';

  app.get(`${base}/accounts`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'ftp' });
    const lq = listQuery(req);
    const params: (string | number)[] = [account.id];
    let sql = 'SELECT * FROM files_ftp_accounts WHERE account_id = ?';
    if (lq.search) {
      sql += ` AND (login LIKE ? ESCAPE '\\' OR directory LIKE ? ESCAPE '\\')`;
      params.push(likeTerm(lq.search), likeTerm(lq.search));
    }
    const col = ['login', 'directory', 'quota_mb', 'created_at'].includes(lq.sort) ? lq.sort : 'login';
    const res = paginate<FtpRow>(sql, params, { page: lq.page, perPage: lq.perPage, orderBy: `${col} ${lq.order}` });
    return {
      ...res,
      items: res.items.map(publicFtp),
      main: { login: account.username, directory: '', quota_mb: 0, status: account.status === 'suspended' ? 'suspended' : 'active' },
    };
  });

  app.post(`${base}/accounts`, async (req, reply) => {
    const account = loadAccount(req, idParam(req), { feature: 'ftp', write: true });
    const body = parse(
      z.object({
        name: zEmailLocal,
        domain: z.string().trim().toLowerCase().optional(),
        password: zPassword,
        directory: z.string().max(1024).optional(),
        quota_mb: z.coerce.number().int().min(0).max(10_000_000).default(0),
      }),
      req.body,
      req,
    );
    const row = await createFtpAccount(account, body);
    audit(req, 'files.ftp_create', { accountId: account.id, target: row.login, details: { directory: row.directory, quota_mb: row.quota_mb } });
    reply.code(201);
    return publicFtp(row);
  });

  app.patch(`${base}/accounts/:ftpId`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'ftp', write: true });
    const row = loadFtp(account, parse(pFtp, req.params, req).ftpId);
    const body = parse(
      z.object({ password: zPassword.optional(), directory: z.string().max(1024).optional(), quota_mb: z.coerce.number().int().min(0).max(10_000_000).optional() }),
      req.body,
      req,
    );
    if (body.directory !== undefined) cleanRel(body.directory);
    const next = await updateFtpAccount(account, row, body);
    audit(req, 'files.ftp_update', { accountId: account.id, target: row.login, details: { password: !!body.password, directory: body.directory, quota_mb: body.quota_mb } });
    return publicFtp(next);
  });

  app.delete(`${base}/accounts/:ftpId`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'ftp', write: true });
    const row = loadFtp(account, parse(pFtp, req.params, req).ftpId);
    await deleteFtpAccount(account, row);
    audit(req, 'files.ftp_delete', { accountId: account.id, target: row.login });
    return { ok: true };
  });

  app.get(`${base}/connection`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'ftp' });
    return connectionInfo(account);
  });

  function sendXml(reply: any, account: AccountRow, login: string, directory: string) {
    reply.header('content-type', 'application/xml; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="filezilla-${login.replace(/[^A-Za-z0-9._-]/g, '_')}.xml"`);
    return fileZillaXml(account, login, directory);
  }
  app.get(`${base}/accounts/:ftpId/filezilla`, async (req, reply) => {
    const account = loadAccount(req, idParam(req), { feature: 'ftp' });
    const row = loadFtp(account, parse(pFtp, req.params, req).ftpId);
    return sendXml(reply, account, row.login, row.directory);
  });
  app.get(`${base}/main/filezilla`, async (req, reply) => {
    const account = loadAccount(req, idParam(req), { feature: 'ftp' });
    return sendXml(reply, account, account.username, '');
  });

  app.get(`${base}/sessions`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'ftp' });
    const items = await accountSessions(account);
    return { items, total: items.length };
  });

  app.delete(`${base}/sessions/:pid`, async (req) => {
    const account = loadAccount(req, idParam(req), { feature: 'ftp', write: true });
    const { pid } = parse(pPid, req.params, req);
    const s = await killSession(account, pid);
    audit(req, 'files.ftp_kill', { accountId: account.id, target: s.login, details: { pid, peer: s.peer } });
    return { ok: true };
  });

  // ------------------------------------------------------------------ admin
  app.get('/admin/ftp/settings', async (req) => {
    requireRole(req, 'super_admin');
    return { settings: ftpSettings(), status: await ftpServiceStatus() };
  });

  app.put('/admin/ftp/settings', async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(settingsSchema, req.body, req);
    const next: FtpSettings = { ...ftpSettings(), ...body, anonymous: false };
    const res = await applyFtpSettings(next);
    audit(req, 'files.ftp_settings', { details: { ...body } });
    return { settings: ftpSettings(), restarted: res.restarted };
  });

  app.get('/admin/ftp/accounts', async (req) => {
    const user = requirePerm(req, 'files.ftp');
    const lq = listQuery(req);
    const scope = accountScope(user, 'a');
    const params: (string | number)[] = [...scope.params];
    let sql = `SELECT f.*, a.username AS account_username FROM files_ftp_accounts f JOIN accounts a ON a.id = f.account_id WHERE ${scope.where}`;
    if (lq.search) {
      sql += ` AND (f.login LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\')`;
      params.push(likeTerm(lq.search), likeTerm(lq.search));
    }
    const res = paginate<FtpRow & { account_username: string }>(sql, params, { page: lq.page, perPage: lq.perPage, orderBy: 'f.login ASC' });
    return { ...res, items: res.items.map((r) => ({ ...publicFtp(r), account_id: r.account_id, account_username: r.account_username })) };
  });

  app.get('/admin/ftp/sessions', async (req) => {
    const user = requirePerm(req, 'files.ftp');
    const scope = accountScope(user, 'a');
    const owned = new Map<string, number>();
    for (const a of all<{ id: number; username: string }>(`SELECT a.id, a.username FROM accounts a WHERE ${scope.where}`, ...scope.params)) owned.set(a.username, a.id);
    for (const f of all<{ login: string; account_id: number }>(`SELECT f.login, f.account_id FROM files_ftp_accounts f JOIN accounts a ON a.id = f.account_id WHERE ${scope.where}`, ...scope.params)) owned.set(f.login, f.account_id);
    const items = (await liveSessions()).filter((s) => owned.has(s.login)).map((s) => ({ ...s, account_id: owned.get(s.login)! }));
    return { items, total: items.length };
  });

  app.delete('/admin/ftp/sessions/:pid', async (req) => {
    const user = requirePerm(req, 'files.ftp');
    const { pid } = parse(pPid, req.params, req);
    const s = (await liveSessions()).find((x) => x.pid === pid);
    const scope = accountScope(user, 'a');
    const accountId = s ? owned(s.login) : undefined;
    function owned(login: string): number | undefined {
      const a = get<{ id: number }>(`SELECT a.id FROM accounts a WHERE ${scope.where} AND (a.username = ? OR a.id = (SELECT account_id FROM files_ftp_accounts WHERE login = ?))`, ...scope.params, login, login);
      return a?.id;
    }
    if (!s || !accountId) throw httpError.notFound({ id: 'Sesi FTP tidak ditemukan atau sudah berakhir.', en: 'The FTP session was not found or has already ended.' });
    const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', accountId)!;
    await killSession(account, pid);
    audit(req, 'files.ftp_kill', { accountId, target: s.login, details: { pid, peer: s.peer } });
    return { ok: true };
  });
}
