/** Announcements: GET /api/announcements (everyone, audience-filtered) + staff management under /admin/support/announcements. */
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { audit } from '../../core/audit.ts';
import { requirePerm, requireUser } from '../../core/auth.ts';
import { all, get, insert, paginate, run, tx, update } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { notify } from '../../core/notify.ts';
import type { SessionUser, UserRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { zBool, zId } from '../../core/validators.ts';
import { m, toSqlDateTime } from './util.ts';

const AUDIENCES = ['all', 'customers', 'admins', 'reseller_customers'] as const;
const LEVELS = ['info', 'success', 'warning', 'danger'] as const;

interface AnnRow {
  id: number;
  author_id: number | null;
  audience: (typeof AUDIENCES)[number];
  reseller_id: number | null;
  title: string;
  body: string;
  level: (typeof LEVELS)[number];
  pinned: number;
  is_published: number;
  starts_at: string | null;
  ends_at: string | null;
  created_at: string;
  updated_at: string;
  author_name?: string | null;
  reseller_name?: string | null;
}

const ACTIVE_SQL = `a.is_published = 1 AND (a.starts_at IS NULL OR a.starts_at <= ?) AND (a.ends_at IS NULL OR a.ends_at > ?)`;
const FROM = `FROM support_announcements a LEFT JOIN users au ON au.id = a.author_id LEFT JOIN users ru ON ru.id = a.reseller_id`;
const COLS = `a.*, au.name AS author_name, ru.name AS reseller_name`;

/** SQL (alias a) selecting the announcements a user may see. */
function audienceSql(user: SessionUser): { where: string; params: (number | string)[] } {
  if (user.role === 'customer') {
    return { where: `(a.audience IN ('all', 'customers') OR (a.audience = 'reseller_customers' AND a.reseller_id IS NOT NULL AND a.reseller_id = ?))`, params: [user.parent_id ?? -1] };
  }
  return { where: `(a.audience IN ('all', 'admins'))`, params: [] };
}

function statusOf(a: AnnRow, now = sqlDate()): 'draft' | 'scheduled' | 'expired' | 'active' {
  if (!a.is_published) return 'draft';
  if (a.starts_at && a.starts_at > now) return 'scheduled';
  if (a.ends_at && a.ends_at <= now) return 'expired';
  return 'active';
}

const view = (a: AnnRow, extra: Record<string, unknown> = {}) => ({
  id: a.id,
  title: a.title,
  body: a.body,
  level: a.level,
  pinned: !!a.pinned,
  audience: a.audience,
  author: a.author_id ? { id: a.author_id, name: a.author_name ?? '' } : null,
  starts_at: a.starts_at,
  ends_at: a.ends_at,
  created_at: a.created_at,
  updated_at: a.updated_at,
  ...extra,
});
const adminView = (a: AnnRow) =>
  view(a, { is_published: !!a.is_published, status: statusOf(a), reseller: a.reseller_id ? { id: a.reseller_id, name: a.reseller_name ?? '' } : null });

const dt = z.string().trim().max(40).nullish();
const baseShape = z.object({
  title: z.string().trim().min(3, 'Judul minimal 3 karakter. / Title needs at least 3 characters.').max(200, 'Judul maksimal 200 karakter. / Title is at most 200 characters.'),
  body: z.string().transform((s) => s.replace(/\u0000/g, '').trim()).pipe(z.string().min(1, 'Isi pengumuman tidak boleh kosong. / The announcement cannot be empty.').max(20000, 'Maksimal 20000 karakter. / At most 20000 characters.')),
  audience: z.enum(AUDIENCES),
  reseller_id: zId.nullish(),
  level: z.enum(LEVELS),
  pinned: zBool,
  is_published: zBool,
  starts_at: dt,
  ends_at: dt,
  /** also push an in-app notification to everybody in the audience (on create / publish) */
  notify: zBool,
});

const baseSchema = baseShape.partial({ audience: true, level: true, pinned: true, is_published: true, notify: true, reseller_id: true, starts_at: true, ends_at: true });

function audienceUsers(a: Pick<AnnRow, 'audience' | 'reseller_id'>): UserRow[] {
  switch (a.audience) {
    case 'all': return all<UserRow>(`SELECT * FROM users WHERE status = 'active'`);
    case 'customers': return all<UserRow>(`SELECT * FROM users WHERE status = 'active' AND role = 'customer'`);
    case 'admins': return all<UserRow>(`SELECT * FROM users WHERE status = 'active' AND role IN ('super_admin', 'admin')`);
    case 'reseller_customers': return all<UserRow>(`SELECT * FROM users WHERE status = 'active' AND role = 'customer' AND parent_id = ?`, a.reseller_id);
  }
}

function pushNotifications(a: AnnRow, authorId: number) {
  const level = a.level;
  const body = a.body.replace(/\s+/g, ' ').slice(0, 200);
  // one transaction: thousands of rows on a big server would otherwise mean thousands of fsyncs
  tx(() => {
    for (const u of audienceUsers(a)) {
      if (u.id === authorId) continue;
      notify(u.id, { level, title: a.title, body, link: u.role === 'customer' ? '/hosting' : '/admin' });
    }
  });
}

/** Normalise audience/reseller rules for the actor. Throws 400/403. */
function resolveAudience(user: SessionUser, audience: AnnRow['audience'], resellerId: number | null | undefined): { audience: AnnRow['audience']; reseller_id: number | null } {
  if (user.role === 'admin') {
    if (audience !== 'reseller_customers' && audience !== 'all') {
      throw httpError.forbidden(m('Reseller hanya dapat mengumumkan kepada pelanggannya sendiri.', 'A reseller can only announce to his own customers.'));
    }
    return { audience: 'reseller_customers', reseller_id: user.id };
  }
  if (audience === 'reseller_customers') {
    const r = resellerId ? get<UserRow>(`SELECT * FROM users WHERE id = ? AND role = 'admin'`, resellerId) : undefined;
    if (!r) throw httpError.badRequest(m('Pilih reseller yang pelanggannya akan menerima pengumuman ini.', 'Pick the reseller whose customers should receive this announcement.'));
    return { audience, reseller_id: r.id };
  }
  return { audience, reseller_id: null };
}

export function registerAnnouncementRoutes(app: FastifyInstance) {
  // ---- everyone: active, audience-filtered
  app.get('/announcements', async (req) => {
    const user = requireUser(req);
    const q = req.query as { include_dismissed?: string; limit?: string };
    const now = sqlDate();
    const aud = audienceSql(user);
    const limit = Math.min(50, Math.max(1, Number(q.limit) || 20));
    const rows = all<AnnRow & { dismissed: number }>(
      `SELECT ${COLS}, (SELECT COUNT(*) FROM support_announcement_dismissals d WHERE d.announcement_id = a.id AND d.user_id = ?) AS dismissed ${FROM}
       WHERE ${ACTIVE_SQL} AND ${aud.where} ORDER BY a.pinned DESC, COALESCE(a.starts_at, a.created_at) DESC, a.id DESC`,
      user.id, now, now, ...aud.params,
    );
    const items = rows.filter((r) => q.include_dismissed === '1' || !r.dismissed || r.pinned).slice(0, limit);
    return { items: items.map((r) => view(r, { dismissed: !!r.dismissed })) };
  });

  app.post('/announcements/:id/dismiss', async (req) => {
    const user = requireUser(req);
    const aud = audienceSql(user);
    const now = sqlDate();
    const a = get<AnnRow>(`SELECT a.* ${FROM} WHERE a.id = ? AND ${ACTIVE_SQL} AND ${aud.where}`, Number((req.params as any).id), now, now, ...aud.params);
    if (!a) throw httpError.notFound(m('Pengumuman tidak ditemukan.', 'Announcement not found.'));
    run('INSERT OR IGNORE INTO support_announcement_dismissals (announcement_id, user_id) VALUES (?, ?)', a.id, user.id);
    return { ok: true };
  });

  // ---- staff management
  const scopeSql = (user: SessionUser) => (user.role === 'super_admin' ? { where: '1=1', params: [] as number[] } : { where: 'a.author_id = ?', params: [user.id] });
  const loadOwn = (user: SessionUser, id: unknown): AnnRow => {
    const s = scopeSql(user);
    const a = get<AnnRow>(`SELECT ${COLS} ${FROM} WHERE a.id = ? AND ${s.where}`, Number(id), ...s.params);
    if (!a) throw httpError.notFound(m('Pengumuman tidak ditemukan.', 'Announcement not found.'));
    return a;
  };

  app.get('/admin/support/announcements', async (req) => {
    const user = requirePerm(req, 'support.manage');
    const lq = listQuery(req);
    const s = scopeSql(user);
    const where = [s.where];
    const params: any[] = [...s.params];
    const now = sqlDate();
    if (lq.status === 'draft') where.push('a.is_published = 0');
    else if (lq.status === 'active') { where.push(ACTIVE_SQL); params.push(now, now); }
    else if (lq.status === 'scheduled') { where.push('a.is_published = 1 AND a.starts_at > ?'); params.push(now); }
    else if (lq.status === 'expired') { where.push('a.is_published = 1 AND a.ends_at IS NOT NULL AND a.ends_at <= ?'); params.push(now); }
    if (lq.search) {
      where.push(`(a.title LIKE ? ESCAPE '\\' OR a.body LIKE ? ESCAPE '\\')`);
      params.push(likeTerm(lq.search), likeTerm(lq.search));
    }
    const page = paginate<AnnRow>(`SELECT ${COLS} ${FROM} WHERE ${where.join(' AND ')}`, params, { page: lq.page, perPage: lq.perPage, orderBy: 'a.pinned DESC, a.created_at DESC, a.id DESC' });
    return { ...page, items: page.items.map(adminView) };
  });

  app.get('/admin/support/announcements/:id', async (req) => adminView(loadOwn(requirePerm(req, 'support.manage'), (req.params as any).id)));

  app.post('/admin/support/announcements', async (req, reply) => {
    const user = requirePerm(req, 'support.manage');
    const b = { audience: 'all' as const, level: 'info' as const, pinned: false, is_published: true, notify: false, ...parse(baseSchema, req.body, req) };
    const target = resolveAudience(user, b.audience, b.reseller_id);
    const starts = toSqlDateTime(b.starts_at, 'starts_at');
    const ends = toSqlDateTime(b.ends_at, 'ends_at');
    if (starts && ends && ends <= starts) throw httpError.badRequest(m('Waktu berakhir harus setelah waktu mulai.', 'The end time must be after the start time.'));
    const id = insert('support_announcements', {
      author_id: user.id, audience: target.audience, reseller_id: target.reseller_id, title: b.title, body: b.body, level: b.level,
      pinned: b.pinned, is_published: b.is_published, starts_at: starts, ends_at: ends,
    });
    const row = loadOwn(user, id);
    if (b.notify && b.is_published && statusOf(row) === 'active') pushNotifications(row, user.id);
    audit(req, 'support.announcement.create', { target: b.title, details: { id, audience: target.audience, pinned: b.pinned } });
    reply.code(201);
    return adminView(row);
  });

  app.patch('/admin/support/announcements/:id', async (req) => {
    const user = requirePerm(req, 'support.manage');
    const a = loadOwn(user, (req.params as any).id);
    const b = parse(baseShape.partial(), req.body, req);
    const target = b.audience !== undefined || b.reseller_id !== undefined
      ? resolveAudience(user, b.audience ?? a.audience, b.reseller_id === undefined ? a.reseller_id : b.reseller_id)
      : { audience: a.audience, reseller_id: a.reseller_id };
    const starts = b.starts_at === undefined ? a.starts_at : toSqlDateTime(b.starts_at, 'starts_at');
    const ends = b.ends_at === undefined ? a.ends_at : toSqlDateTime(b.ends_at, 'ends_at');
    if (starts && ends && ends <= starts) throw httpError.badRequest(m('Waktu berakhir harus setelah waktu mulai.', 'The end time must be after the start time.'));
    update('support_announcements', a.id, {
      audience: target.audience, reseller_id: target.reseller_id, title: b.title ?? a.title, body: b.body ?? a.body, level: b.level ?? a.level,
      pinned: b.pinned ?? !!a.pinned, is_published: b.is_published ?? !!a.is_published, starts_at: starts, ends_at: ends, updated_at: sqlDate(),
    });
    const row = loadOwn(user, a.id);
    if (b.notify && row.is_published && !a.is_published && statusOf(row) === 'active') pushNotifications(row, user.id);
    audit(req, 'support.announcement.update', { target: row.title, details: { id: a.id } });
    return adminView(row);
  });

  app.delete('/admin/support/announcements/:id', async (req) => {
    const user = requirePerm(req, 'support.manage');
    const a = loadOwn(user, (req.params as any).id);
    run('DELETE FROM support_announcements WHERE id = ?', a.id);
    audit(req, 'support.announcement.delete', { target: a.title, details: { id: a.id } });
    return { ok: true };
  });
}
