/** /api/admin/users/:id/contacts and /notes — internal contacts and staff notes on a panel user (staff only, never shown to the user). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { hasPerm, requireUser } from '../../core/auth.ts';
import { all, get, insert, run, update } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import type { SessionUser, UserRow } from '../../core/types.ts';
import { getUser, parseWith, truthy, zBool, zEmail, zOptText, zPersonName, zPhone } from './common.ts';

/** Super admin: any user. Admin with `customers.manage`: own customers only. Everybody else: 403/404. */
function loadSubject(req: FastifyRequest): { actor: SessionUser; subject: UserRow } {
  const actor = requireUser(req);
  if (actor.role === 'customer' || !hasPerm(actor, 'customers.manage')) throw httpError.forbidden();
  const subject = getUser(Number((req.params as any).id));
  if (!subject) throw httpError.notFound();
  if (actor.role === 'admin' && !(subject.role === 'customer' && subject.parent_id === actor.id)) throw httpError.notFound();
  return { actor, subject };
}

const zContact = z.object({
  name: zPersonName,
  email: z.union([zEmail, z.literal(''), z.null()]).optional().transform((v) => (v === undefined ? undefined : v === '' || v === null ? null : v)),
  phone: zPhone,
  role: z.enum(['owner', 'billing', 'technical', 'other']).optional(),
  notes: zOptText(1000),
});

const zNote = z.object({ body: z.string().trim().min(1, { message: 'Catatan tidak boleh kosong. / The note cannot be empty.' }).max(4000), pinned: zBool.optional() });

const contactDto = (c: any) => ({ id: c.id, name: c.name, email: c.email, phone: c.phone, role: c.role, notes: c.notes, created_at: c.created_at, updated_at: c.updated_at });
const noteDto = (n: any) => ({ id: n.id, body: n.body, pinned: !!n.pinned, author: n.author_id ? { id: n.author_id, name: n.author_name } : { id: null, name: n.author_name }, created_at: n.created_at, updated_at: n.updated_at });

export function registerNotes(app: FastifyInstance) {
  // ----------------------------------------------------------------------------- contacts
  app.get('/admin/users/:id/contacts', async (req) => {
    const { subject } = loadSubject(req);
    return { items: all('SELECT * FROM user_contacts WHERE user_id = ? ORDER BY role, name, id', subject.id).map(contactDto) };
  });

  app.post('/admin/users/:id/contacts', async (req, reply) => {
    const { subject } = loadSubject(req);
    const body = parseWith(zContact, req);
    const id = insert('user_contacts', { user_id: subject.id, name: body.name, email: body.email ?? null, phone: body.phone ?? null, role: body.role ?? 'other', notes: body.notes ?? null });
    audit(req, 'users.contact.create', { target: subject.username, details: { contact: body.name } });
    reply.code(201);
    return contactDto(get('SELECT * FROM user_contacts WHERE id = ?', id));
  });

  app.patch('/admin/users/:id/contacts/:contactId', async (req) => {
    const { subject } = loadSubject(req);
    const row = get('SELECT * FROM user_contacts WHERE id = ? AND user_id = ?', Number((req.params as any).contactId), subject.id);
    if (!row) throw httpError.notFound();
    const body = parseWith(zContact.partial(), req);
    update('user_contacts', (row as any).id, { name: body.name, email: body.email, phone: body.phone, role: body.role, notes: body.notes });
    audit(req, 'users.contact.update', { target: subject.username, details: { contact: (row as any).name } });
    return contactDto(get('SELECT * FROM user_contacts WHERE id = ?', (row as any).id));
  });

  app.delete('/admin/users/:id/contacts/:contactId', async (req) => {
    const { subject } = loadSubject(req);
    const row = get<{ id: number; name: string }>('SELECT id, name FROM user_contacts WHERE id = ? AND user_id = ?', Number((req.params as any).contactId), subject.id);
    if (!row) throw httpError.notFound();
    run('DELETE FROM user_contacts WHERE id = ?', row.id);
    audit(req, 'users.contact.delete', { target: subject.username, details: { contact: row.name } });
    return { ok: true };
  });

  // ----------------------------------------------------------------------------- notes
  app.get('/admin/users/:id/notes', async (req) => {
    const { subject } = loadSubject(req);
    return { items: all('SELECT * FROM user_notes WHERE user_id = ? ORDER BY pinned DESC, id DESC', subject.id).map(noteDto) };
  });

  app.post('/admin/users/:id/notes', async (req, reply) => {
    const { actor, subject } = loadSubject(req);
    const body = parseWith(zNote, req);
    const id = insert('user_notes', { user_id: subject.id, author_id: actor.id, author_name: actor.name || actor.username, body: body.body, pinned: truthy(body.pinned) });
    audit(req, 'users.note.create', { target: subject.username });
    reply.code(201);
    return noteDto(get('SELECT * FROM user_notes WHERE id = ?', id));
  });

  app.patch('/admin/users/:id/notes/:noteId', async (req) => {
    const { actor, subject } = loadSubject(req);
    const row = get<{ id: number; author_id: number | null }>('SELECT id, author_id FROM user_notes WHERE id = ? AND user_id = ?', Number((req.params as any).noteId), subject.id);
    if (!row) throw httpError.notFound();
    const body = parseWith(zNote.partial(), req);
    // only the author (or a super admin) rewrites the text; pinning is open to every staff member who can see the note
    if (body.body !== undefined && actor.role !== 'super_admin' && row.author_id !== actor.id) throw httpError.forbidden();
    update('user_notes', row.id, {
      body: body.body, pinned: body.pinned === undefined ? undefined : truthy(body.pinned),
    });
    audit(req, 'users.note.update', { target: subject.username });
    return noteDto(get('SELECT * FROM user_notes WHERE id = ?', row.id));
  });

  app.delete('/admin/users/:id/notes/:noteId', async (req) => {
    const { actor, subject } = loadSubject(req);
    const row = get<{ id: number; author_id: number | null }>('SELECT id, author_id FROM user_notes WHERE id = ? AND user_id = ?', Number((req.params as any).noteId), subject.id);
    if (!row) throw httpError.notFound();
    if (actor.role !== 'super_admin' && row.author_id !== actor.id) throw httpError.forbidden();
    run('DELETE FROM user_notes WHERE id = ?', row.id);
    audit(req, 'users.note.delete', { target: subject.username });
    return { ok: true };
  });
}
