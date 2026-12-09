/** Departments, canned replies and module settings. */
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { audit } from '../../core/audit.ts';
import { requirePerm, requireRole, requireUser } from '../../core/auth.ts';
import { all, get, insert, run, scalar, tx, update } from '../../core/db.ts';
import { httpError, parse } from '../../core/http.ts';
import { patchSetting } from '../../core/settings.ts';
import { sqlDate } from '../../core/util.ts';
import { zBool, zEmail, zId } from '../../core/validators.ts';
import { m, SUPPORT_DEFAULTS, supportSettings, type SupportSettings } from './util.ts';

interface DeptRow {
  id: number;
  name: string;
  description: string;
  email: string | null;
  is_active: number;
  is_default: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export const DEFAULT_DEPARTMENTS = [
  { name: 'Dukungan Teknis', description: 'Kendala website, email, database, DNS, SSL, dan layanan hosting lainnya.', is_default: 1, sort_order: 1 },
  { name: 'Tagihan & Pembayaran', description: 'Pertanyaan seputar invoice, pembayaran, dan perpanjangan layanan.', is_default: 0, sort_order: 2 },
  { name: 'Penjualan', description: 'Konsultasi paket hosting, upgrade, dan layanan tambahan.', is_default: 0, sort_order: 3 },
  { name: 'Laporan Penyalahgunaan (Abuse)', description: 'Laporan spam, malware, phishing, atau penyalahgunaan layanan.', is_default: 0, sort_order: 4 },
];

/** Called from init(): a fresh install always has at least the standard departments. */
export function ensureDefaultDepartments() {
  if (Number(scalar('SELECT COUNT(*) FROM support_departments')) > 0) return;
  for (const d of DEFAULT_DEPARTMENTS) insert('support_departments', { ...d, is_active: 1 });
}

const deptView = (d: DeptRow, counts?: { tickets: number; open: number }) => ({
  id: d.id,
  name: d.name,
  description: d.description,
  email: d.email,
  is_active: !!d.is_active,
  is_default: !!d.is_default,
  sort_order: d.sort_order,
  created_at: d.created_at,
  ...(counts ? { ticket_count: counts.tickets, open_count: counts.open } : {}),
});

const zName = z.string().trim().min(2, 'Nama minimal 2 karakter. / Name needs at least 2 characters.').max(80, 'Nama maksimal 80 karakter. / Name is at most 80 characters.');
const deptSchema = z.object({
  name: zName,
  description: z.string().trim().max(500, 'Maksimal 500 karakter. / At most 500 characters.'),
  email: z.union([zEmail, z.literal('')]).nullish(),
  is_active: zBool,
  is_default: zBool,
  sort_order: z.coerce.number().int().min(0).max(1000),
});

function deptOr404(id: unknown): DeptRow {
  const d = get<DeptRow>('SELECT * FROM support_departments WHERE id = ?', Number(id));
  if (!d) throw httpError.notFound(m('Departemen tidak ditemukan.', 'Department not found.'));
  return d;
}
const nameTaken = (name: string, exceptId = 0) => !!get('SELECT id FROM support_departments WHERE name = ? AND id != ?', name, exceptId);
const ensureOneDefault = () => {
  if (get('SELECT id FROM support_departments WHERE is_default = 1 AND is_active = 1')) return;
  const first = get<{ id: number }>('SELECT id FROM support_departments WHERE is_active = 1 ORDER BY sort_order, id LIMIT 1');
  if (first) run('UPDATE support_departments SET is_default = 1 WHERE id = ?', first.id);
};

// ---- canned replies --------------------------------------------------------------------------------------

interface CannedRow {
  id: number;
  owner_id: number | null;
  title: string;
  body: string;
  department_id: number | null;
  created_at: string;
  updated_at: string;
}
const cannedSchema = z.object({
  title: z.string().trim().min(2, 'Judul minimal 2 karakter. / Title needs at least 2 characters.').max(120, 'Judul maksimal 120 karakter. / Title is at most 120 characters.'),
  body: z.string().transform((s) => s.replace(/\u0000/g, '').trim()).pipe(z.string().min(1, 'Isi balasan tidak boleh kosong. / The reply cannot be empty.').max(10000, 'Maksimal 10000 karakter. / At most 10000 characters.')),
  department_id: zId.nullish(),
  /** super admin only: share with every staff member */
  shared: zBool.optional(),
});
const cannedView = (c: CannedRow, userId: number) => ({
  id: c.id, title: c.title, body: c.body, department_id: c.department_id, shared: c.owner_id === null, mine: c.owner_id === userId, updated_at: c.updated_at,
});

export function registerDepartmentRoutes(app: FastifyInstance) {
  // ---- departments
  app.get('/support/departments', async (req) => {
    requireUser(req);
    const rows = all<DeptRow>('SELECT * FROM support_departments WHERE is_active = 1 ORDER BY sort_order, name');
    return { items: rows.map((d) => ({ id: d.id, name: d.name, description: d.description, is_default: !!d.is_default })) };
  });

  app.get('/admin/support/departments', async (req) => {
    requireRole(req, 'super_admin');
    const rows = all<DeptRow>('SELECT * FROM support_departments ORDER BY sort_order, name');
    const counts = new Map(all<{ department_id: number; n: number; o: number }>(`SELECT department_id, COUNT(*) n, SUM(status != 'closed') o FROM support_tickets GROUP BY department_id`).map((r) => [r.department_id, r]));
    return { items: rows.map((d) => deptView(d, { tickets: counts.get(d.id)?.n ?? 0, open: counts.get(d.id)?.o ?? 0 })) };
  });

  app.post('/admin/support/departments', async (req, reply) => {
    requireRole(req, 'super_admin');
    const b = { description: '', is_active: true, is_default: false, sort_order: 0, ...parse(deptSchema.partial({ description: true, is_active: true, is_default: true, sort_order: true, email: true }), req.body, req) };
    if (!b.name) throw httpError.badRequest(m('Nama departemen wajib diisi.', 'The department name is required.'));
    if (nameTaken(b.name)) throw httpError.conflict(m('Nama departemen sudah dipakai.', 'That department name is already in use.'));
    if (b.is_default && !b.is_active) throw httpError.badRequest(m('Departemen bawaan harus aktif.', 'The default department must be active.'));
    const id = tx(() => {
      if (b.is_default) run('UPDATE support_departments SET is_default = 0');
      return insert('support_departments', { ...b, email: b.email || null });
    });
    ensureOneDefault();
    audit(req, 'support.department.create', { target: b.name });
    reply.code(201);
    return deptView(deptOr404(id));
  });

  app.patch('/admin/support/departments/:id', async (req) => {
    requireRole(req, 'super_admin');
    const d = deptOr404((req.params as any).id);
    const b = parse(deptSchema.partial(), req.body, req);
    if (b.name && nameTaken(b.name, d.id)) throw httpError.conflict(m('Nama departemen sudah dipakai.', 'That department name is already in use.'));
    const next = { ...d, ...b, email: b.email === undefined ? d.email : b.email || null };
    if (b.is_default && !next.is_active) throw httpError.badRequest(m('Departemen bawaan harus aktif.', 'The default department must be active.'));
    if (b.is_active === false && d.is_active) {
      if (Number(scalar('SELECT COUNT(*) FROM support_departments WHERE is_active = 1 AND id != ?', d.id)) === 0) {
        throw httpError.conflict(m('Minimal harus ada satu departemen aktif.', 'At least one department must stay active.'));
      }
    }
    tx(() => {
      if (b.is_default) run('UPDATE support_departments SET is_default = 0');
      update('support_departments', d.id, {
        name: next.name, description: next.description, email: next.email, is_active: next.is_active ? 1 : 0, is_default: b.is_default ? 1 : b.is_active === false ? 0 : d.is_default,
        sort_order: next.sort_order, updated_at: sqlDate(),
      });
    });
    ensureOneDefault();
    audit(req, 'support.department.update', { target: d.name, details: b });
    return deptView(deptOr404(d.id));
  });

  app.delete('/admin/support/departments/:id', async (req) => {
    requireRole(req, 'super_admin');
    const d = deptOr404((req.params as any).id);
    const q = req.query as { move_to?: string };
    const used = Number(scalar('SELECT COUNT(*) FROM support_tickets WHERE department_id = ?', d.id));
    if (Number(scalar('SELECT COUNT(*) FROM support_departments WHERE id != ?', d.id)) === 0) {
      throw httpError.conflict(m('Departemen terakhir tidak dapat dihapus.', 'The last department cannot be deleted.'));
    }
    let target: DeptRow | undefined;
    if (used > 0) {
      target = q.move_to ? deptOr404(q.move_to) : undefined;
      if (!target || target.id === d.id || !target.is_active) {
        throw httpError.conflict(m(`Departemen ini dipakai ${used} tiket. Pilih departemen tujuan (move_to) yang aktif untuk memindahkannya.`, `This department is used by ${used} tickets. Pick an active destination department (move_to) to move them.`));
      }
    }
    tx(() => {
      if (target) run('UPDATE support_tickets SET department_id = ? WHERE department_id = ?', target.id, d.id);
      run('DELETE FROM support_departments WHERE id = ?', d.id);
    });
    ensureOneDefault();
    audit(req, 'support.department.delete', { target: d.name, details: { moved: used, to: target?.id ?? null } });
    return { ok: true, moved: used };
  });

  // ---- canned replies (staff)
  app.get('/admin/support/canned-replies', async (req) => {
    const user = requirePerm(req, 'support.manage');
    const rows = all<CannedRow>('SELECT * FROM support_canned_replies WHERE owner_id = ? OR owner_id IS NULL ORDER BY title COLLATE NOCASE', user.id);
    return { items: rows.map((c) => cannedView(c, user.id)) };
  });

  app.post('/admin/support/canned-replies', async (req, reply) => {
    const user = requirePerm(req, 'support.manage');
    const b = parse(cannedSchema, req.body, req);
    if (b.shared && user.role !== 'super_admin') throw httpError.forbidden(m('Hanya administrator yang dapat membuat balasan bersama.', 'Only the administrator can create shared replies.'));
    if (b.department_id && !get('SELECT id FROM support_departments WHERE id = ?', b.department_id)) throw httpError.badRequest(m('Departemen tidak ditemukan.', 'Department not found.'));
    const id = insert('support_canned_replies', { owner_id: b.shared ? null : user.id, title: b.title, body: b.body, department_id: b.department_id ?? null });
    audit(req, 'support.canned.create', { target: b.title });
    reply.code(201);
    return cannedView(get<CannedRow>('SELECT * FROM support_canned_replies WHERE id = ?', id)!, user.id);
  });

  const cannedFor = (req: any, userId: number, role: string): CannedRow => {
    const c = get<CannedRow>('SELECT * FROM support_canned_replies WHERE id = ? AND (owner_id = ? OR owner_id IS NULL)', Number(req.params.id), userId);
    if (!c) throw httpError.notFound(m('Balasan tersimpan tidak ditemukan.', 'Canned reply not found.'));
    if (c.owner_id === null && role !== 'super_admin') throw httpError.forbidden(m('Balasan bersama hanya dapat diubah administrator.', 'Shared replies can only be changed by the administrator.'));
    return c;
  };

  app.patch('/admin/support/canned-replies/:id', async (req) => {
    const user = requirePerm(req, 'support.manage');
    const c = cannedFor(req, user.id, user.role);
    const b = parse(cannedSchema.partial().omit({ shared: true }), req.body, req);
    if (b.department_id && !get('SELECT id FROM support_departments WHERE id = ?', b.department_id)) throw httpError.badRequest(m('Departemen tidak ditemukan.', 'Department not found.'));
    update('support_canned_replies', c.id, {
      title: b.title ?? c.title, body: b.body ?? c.body, department_id: b.department_id === undefined ? c.department_id : b.department_id, updated_at: sqlDate(),
    });
    audit(req, 'support.canned.update', { target: c.title });
    return cannedView(get<CannedRow>('SELECT * FROM support_canned_replies WHERE id = ?', c.id)!, user.id);
  });

  app.delete('/admin/support/canned-replies/:id', async (req) => {
    const user = requirePerm(req, 'support.manage');
    const c = cannedFor(req, user.id, user.role);
    run('DELETE FROM support_canned_replies WHERE id = ?', c.id);
    audit(req, 'support.canned.delete', { target: c.title });
    return { ok: true };
  });

  // ---- settings (super admin)
  app.get('/admin/support/settings', async (req) => {
    requireRole(req, 'super_admin');
    return supportSettings();
  });
  app.put('/admin/support/settings', async (req) => {
    const user = requireRole(req, 'super_admin');
    const b = parse(
      z.object({
        max_open_tickets: z.coerce.number().int().min(0).max(1000),
        auto_close_days: z.coerce.number().int().min(0).max(365),
        reopen_days: z.coerce.number().int().min(0).max(3650),
        scan_attachments: zBool,
        email_notifications: zBool,
      }).partial(),
      req.body,
      req,
    );
    const next = patchSetting<SupportSettings>('support', b);
    audit(req, 'support.settings.update', { details: { ...b, by: user.id } });
    return { ...SUPPORT_DEFAULTS, ...next };
  });
}
