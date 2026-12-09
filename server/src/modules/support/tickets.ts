/** Ticket routes: list/create/reply/assign/close/rate. Shared by customers, resellers and the super admin (scoped). */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { audit } from '../../core/audit.ts';
import { canManageUser, loadAccount, requireRole, requireUser } from '../../core/auth.ts';
import { all, get, insert, json, paginate, run, scalar, tx, update } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { sendMail } from '../../core/notify.ts';
import type { AccountRow, SessionUser, UserRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { zId } from '../../core/validators.ts';
import { assertClaimable, attachmentView, claimAttachments, removeAttachmentFiles, type AttachmentRow } from './attachments.ts';
import {
  PERM_MANAGE, PRIORITIES, STATUSES, TICKET_COLUMNS, TICKET_FROM, canHandle, handlersOf, loadTicket, logEvent, m, parseTicketRef,
  requestScope, supportSettings, tell, ticketNumber, ticketScope, ticketView, type TicketRow, type TicketStatus,
} from './util.ts';

const text = (max: number, empty: string) =>
  z.string().transform((s) => s.replace(/\u0000/g, '').trim()).pipe(z.string().min(1, empty).max(max, `Maksimal ${max} karakter. / At most ${max} characters.`));
const zMessage = text(20000, 'Pesan tidak boleh kosong. / The message cannot be empty.');
const zSubject = z
  .string()
  .transform((s) => s.replace(/[\u0000-\u001f]/g, ' ').trim())
  .pipe(z.string().min(3, 'Subjek minimal 3 karakter. / Subject needs at least 3 characters.').max(200, 'Subjek maksimal 200 karakter. / Subject is at most 200 characters.'));
const zAttachments = z.array(zId).max(5, 'Maksimal 5 lampiran. / At most 5 attachments.').default([]);

const createSchema = z.object({
  subject: zSubject,
  message: zMessage,
  department_id: zId.optional(),
  priority: z.enum(PRIORITIES).default('normal'),
  account_id: zId.nullish(),
  attachments: zAttachments,
  /** staff only: open the ticket on behalf of this customer */
  user_id: zId.optional(),
});
const replySchema = z.object({
  message: zMessage,
  attachments: zAttachments,
  internal: z.boolean().default(false),
  status: z.enum(['open', 'answered', 'on-hold', 'closed']).optional(),
});
const patchSchema = z.object({
  subject: zSubject.optional(),
  department_id: zId.optional(),
  priority: z.enum(PRIORITIES).optional(),
  status: z.enum(['open', 'answered', 'on-hold', 'closed']).optional(),
  assignee_id: zId.nullable().optional(),
});

const zFlag = z.enum(['0', '1']).optional();
const listFilterSchema = z.object({
  priority: z.enum(PRIORITIES).optional(),
  department_id: zId.optional(),
  account_id: zId.optional(),
  requester_id: zId.optional(),
  assignee: z.union([z.enum(['me', 'none']), zId]).optional(),
  escalated: zFlag,
  mine: zFlag,
});

/** Staff acting on a ticket of somebody else (a reseller is a plain requester on his own tickets). */
const isHandlerOf = (user: SessionUser, t: Pick<TicketRow, 'user_id'>) => canHandle(user) && (user.role === 'super_admin' || t.user_id !== user.id);
const forbidden = () => httpError.forbidden(m('Anda tidak berhak melakukan tindakan ini pada tiket ini.', 'You are not allowed to do this on this ticket.'));
const ts = (s: string) => Date.parse(`${s.replace(' ', 'T')}Z`);
const getUser = (id: number) => get<UserRow>('SELECT * FROM users WHERE id = ?', id)!;

// ---- detail ----------------------------------------------------------------------------------------------

function ticketDetail(user: SessionUser, id: number) {
  const scope = ticketScope(user);
  const row = get(`SELECT ${TICKET_COLUMNS} ${TICKET_FROM} WHERE t.id = ? AND ${scope.where}`, id, ...scope.params)!;
  const handler = isHandlerOf(user, row as any);
  const msgs = all(
    `SELECT sm.*, u.name AS author_name, u.username AS author_username FROM support_messages sm LEFT JOIN users u ON u.id = sm.user_id
     WHERE sm.ticket_id = ? ${handler ? '' : 'AND sm.is_internal = 0'} ORDER BY sm.id`,
    id,
  );
  const files = all<AttachmentRow>('SELECT * FROM support_attachments WHERE ticket_id = ? ORDER BY id', id);
  const messages = msgs.map((x) => ({
    id: x.id as number,
    author: x.user_id ? { id: x.user_id as number, name: (x.author_name || x.author_username) as string } : null,
    author_role: x.author_role as string,
    body: x.body as string,
    internal: !!x.is_internal,
    created_at: x.created_at as string,
    attachments: files.filter((f) => f.message_id === x.id).map(attachmentView),
  }));
  const events = handler
    ? all('SELECT e.*, u.name AS user_name FROM support_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.ticket_id = ? ORDER BY e.id', id).map((e) => ({
        id: e.id as number,
        type: e.type as string,
        user: e.user_id ? { id: e.user_id as number, name: e.user_name as string } : null,
        detail: json<Record<string, unknown>>(e.detail, {}),
        created_at: e.created_at as string,
      }))
    : undefined;
  const closed = row.status === 'closed';
  const days = supportSettings().reopen_days;
  const withinWindow = !closed || !days || !row.closed_at || Date.now() - ts(String(row.closed_at)) <= days * 86400_000;
  return {
    ...ticketView(row),
    messages,
    ...(events ? { events } : {}),
    can: {
      reply: handler || withinWindow,
      internal_note: handler,
      close: !closed,
      reopen: closed && (handler || withinWindow),
      rate: user.id === row.user_id && (row.status === 'answered' || closed),
      assign: handler,
      edit: handler,
      escalate: handler && user.role === 'admin' && !row.escalated_at,
      delete: user.role === 'super_admin',
    },
  };
}

// ---- list ------------------------------------------------------------------------------------------------

const SORTS: Record<string, string> = {
  created: 't.created_at',
  updated: 't.updated_at',
  last_reply: 't.last_reply_at',
  subject: 't.subject COLLATE NOCASE',
  status: 't.status',
  priority: `CASE t.priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'normal' THEN 2 ELSE 1 END`,
};

function listTickets(req: FastifyRequest, user: SessionUser, forcedAccountId?: number) {
  const q = req.query as Record<string, string | undefined>;
  const f = parse(listFilterSchema, Object.fromEntries(Object.entries(q).filter(([, v]) => v !== '')), req);
  const lq = listQuery(req);
  const scope = requestScope(req, user);
  const where = [scope.where];
  const params: any[] = [...scope.params];
  const status = lq.status;
  if (status === 'active') where.push(`t.status != 'closed'`);
  else if (status === 'awaiting') where.push(`t.status IN ('open', 'customer-reply')`);
  else if (status && status !== 'all') {
    if (!(STATUSES as readonly string[]).includes(status)) throw httpError.badRequest(m('Status tiket tidak dikenal.', 'Unknown ticket status.'));
    where.push('t.status = ?');
    params.push(status);
  }
  if (f.priority) {
    where.push('t.priority = ?');
    params.push(f.priority);
  }
  if (f.department_id) {
    where.push('t.department_id = ?');
    params.push(f.department_id);
  }
  const accountId = forcedAccountId ?? f.account_id;
  if (accountId) {
    where.push('t.account_id = ?');
    params.push(accountId);
  }
  if (f.requester_id) {
    where.push('t.user_id = ?');
    params.push(f.requester_id);
  }
  if (f.assignee === 'me') {
    where.push('t.assignee_id = ?');
    params.push(user.id);
  } else if (f.assignee === 'none') where.push('t.assignee_id IS NULL');
  else if (typeof f.assignee === 'number') {
    where.push('t.assignee_id = ?');
    params.push(f.assignee);
  }
  if (f.escalated === '1') where.push('t.escalated_at IS NOT NULL');
  if (f.mine === '1') {
    where.push('t.user_id = ?');
    params.push(user.id);
  }
  if (lq.search) {
    const like = likeTerm(lq.search);
    const ref = parseTicketRef(lq.search);
    const parts = ['t.subject', 'tu.name', 'tu.username', 'tu.email', 'a.primary_domain'].map((c) => `${c} LIKE ? ESCAPE '\\'`);
    params.push(like, like, like, like, like);
    if (ref) {
      parts.push('t.id = ?');
      params.push(ref);
    }
    where.push(`(${parts.join(' OR ')})`);
  }
  const col = SORTS[lq.sort] ?? SORTS.last_reply;
  const dir = q.order ? lq.order : 'DESC';
  const page = paginate(`SELECT ${TICKET_COLUMNS} ${TICKET_FROM} WHERE ${where.join(' AND ')}`, params, {
    page: lq.page,
    perPage: lq.perPage,
    orderBy: `${col} ${dir}, t.id DESC`,
  });
  const counts: Record<string, number> = { total: 0 };
  for (const s of STATUSES) counts[s] = 0;
  for (const r of all<{ status: string; c: number }>(
    `SELECT t.status, COUNT(*) c ${TICKET_FROM} WHERE ${scope.where}${forcedAccountId ? ' AND t.account_id = ?' : ''} GROUP BY t.status`,
    ...scope.params,
    ...(forcedAccountId ? [forcedAccountId] : []),
  )) {
    counts[r.status] = r.c;
    counts.total += r.c;
  }
  return { ...page, items: page.items.map(ticketView), counts };
}

// ---- create ----------------------------------------------------------------------------------------------

interface Dept {
  id: number;
  name: string;
  email: string | null;
  is_active: number;
}

function createTicket(req: FastifyRequest, user: SessionUser, opts: { accountId?: number; write?: boolean } = {}) {
  // a token bound to one hosting account always files tickets against that account
  const forced = opts.accountId ?? req.apiToken?.account_id ?? undefined;
  const given = (req.body ?? {}) as { account_id?: unknown };
  const raw = forced && (opts.accountId || given.account_id === undefined || given.account_id === null) ? { ...given, account_id: forced } : req.body;
  const body = parse(createSchema, raw, req);
  let requester: UserRow = getUser(user.id);
  let onBehalf = false;
  if (body.user_id && body.user_id !== user.id) {
    if (!canHandle(user)) throw forbidden();
    const target = get<UserRow>('SELECT * FROM users WHERE id = ?', body.user_id);
    if (!target || !canManageUser(user, target)) throw httpError.notFound(m('Pengguna tidak ditemukan.', 'User not found.'));
    requester = target;
    onBehalf = true;
  }
  let account: AccountRow | null = null;
  if (body.account_id) {
    account = loadAccount(req, body.account_id, { feature: 'support', write: opts.write });
    if (onBehalf && account.owner_id !== requester.id) {
      throw httpError.badRequest(m('Akun hosting itu bukan milik pelanggan yang dipilih.', 'That hosting account does not belong to the selected customer.'));
    }
  }
  const department = body.department_id
    ? get<Dept>('SELECT * FROM support_departments WHERE id = ?', body.department_id)
    : get<Dept>('SELECT * FROM support_departments WHERE is_active = 1 ORDER BY is_default DESC, sort_order, id LIMIT 1');
  if (!department || !department.is_active) throw httpError.badRequest(m('Departemen tidak tersedia. Pilih departemen lain.', 'The department is not available. Choose another one.'));
  const max = supportSettings().max_open_tickets;
  if (max > 0 && Number(scalar(`SELECT COUNT(*) FROM support_tickets WHERE user_id = ? AND status != 'closed'`, requester.id)) >= max) {
    throw httpError.limit(m(`Batas ${max} tiket aktif tercapai. Tunggu balasan atau tutup tiket yang sudah selesai.`, `The limit of ${max} active tickets was reached. Wait for replies or close finished tickets.`));
  }
  assertClaimable(body.attachments, user.id);
  const id = tx(() => {
    const tid = insert('support_tickets', {
      user_id: requester.id,
      account_id: account?.id ?? null,
      department_id: department.id,
      subject: body.subject,
      priority: body.priority,
      status: onBehalf ? 'answered' : 'open',
      last_reply_by: onBehalf ? 'staff' : 'customer',
      assignee_id: onBehalf ? user.id : null,
    });
    const mid = insert('support_messages', { ticket_id: tid, user_id: user.id, author_role: onBehalf ? 'staff' : 'customer', body: body.message });
    claimAttachments(body.attachments, user.id, tid, mid);
    return tid;
  });
  const no = ticketNumber(id);
  audit(req, 'support.ticket.create', {
    accountId: account?.id ?? null,
    target: no,
    details: { subject: body.subject, department: department.name, priority: body.priority, on_behalf_of: onBehalf ? requester.id : undefined },
  });
  if (onBehalf) {
    tell([requester], {
      ticketId: id, email: true, excerpt: body.message,
      title: m(`Tiket baru dari tim support: ${body.subject}`, `New ticket from support: ${body.subject}`),
      body: m(`Tim kami membuka tiket ${no} untuk Anda.`, `Our team opened ticket ${no} for you.`),
    }, user.id);
  } else {
    tell(handlersOf({ user_id: requester.id, assignee_id: null, escalated_at: null }), {
      ticketId: id, level: body.priority === 'urgent' ? 'danger' : 'info', email: true, excerpt: body.message,
      title: m(`Tiket baru ${no}: ${body.subject}`, `New ticket ${no}: ${body.subject}`),
      body: m(`${requester.name} membuka tiket di departemen ${department.name} (prioritas ${body.priority}).`, `${requester.name} opened a ticket in ${department.name} (priority ${body.priority}).`),
    }, user.id);
    if (department.email) {
      sendMail({ to: department.email, subject: `[${no}] ${body.subject}`, text: `${requester.name} (${requester.email})\n${department.name} / ${body.priority}\n\n${body.message.slice(0, 2000)}\n` }).catch(() => {});
    }
  }
  return ticketDetail(user, id);
}

// ---- status helpers --------------------------------------------------------------------------------------

function setStatus(ticket: Pick<TicketRow, 'id' | 'status'>, status: TicketStatus, actorId: number | null) {
  if (ticket.status === status) return;
  const now = sqlDate();
  run('UPDATE support_tickets SET status = ?, closed_at = ?, updated_at = ? WHERE id = ?', status, status === 'closed' ? now : null, now, ticket.id);
  logEvent(ticket.id, actorId, 'status', { from: ticket.status, to: status });
}

function assertReopenWindow(ticket: TicketRow) {
  const days = supportSettings().reopen_days;
  if (days && ticket.closed_at && Date.now() - ts(ticket.closed_at) > days * 86400_000) {
    throw httpError.conflict(m(`Tiket ini sudah ditutup lebih dari ${days} hari. Silakan buat tiket baru.`, `This ticket has been closed for more than ${days} days. Please open a new ticket.`));
  }
}

const closedMsg = (t: Pick<TicketRow, 'id' | 'subject'>) => ({
  title: m(`Tiket ${ticketNumber(t.id)} ditutup`, `Ticket ${ticketNumber(t.id)} was closed`),
  body: m(`Tiket "${t.subject}" telah diselesaikan. Mohon beri penilaian layanan kami.`, `Ticket "${t.subject}" was resolved. Please rate our support.`),
});

/** Answered tickets without a customer reply are closed after `auto_close_days` (timer + tests). Returns the count. */
export function autoCloseTickets(now = new Date()): number {
  const days = supportSettings().auto_close_days;
  if (!days) return 0;
  const cutoff = sqlDate(new Date(now.getTime() - days * 86400_000));
  const rows = all<TicketRow>(`SELECT * FROM support_tickets WHERE status = 'answered' AND last_reply_by = 'staff' AND last_reply_at < ?`, cutoff);
  for (const t of rows) {
    tx(() => {
      insert('support_messages', {
        ticket_id: t.id, user_id: null, author_role: 'system',
        body: `Tiket ditutup otomatis karena tidak ada balasan selama ${days} hari. / Ticket closed automatically after ${days} days without a reply.`,
      });
      setStatus(t, 'closed', null);
      run(`UPDATE support_tickets SET last_reply_by = 'system' WHERE id = ?`, t.id);
    });
    const requester = get<UserRow>('SELECT * FROM users WHERE id = ?', t.user_id);
    if (requester) {
      tell([requester], {
        ticketId: t.id,
        title: m(`Tiket ${ticketNumber(t.id)} ditutup otomatis`, `Ticket ${ticketNumber(t.id)} closed automatically`),
        body: m(`Tiket "${t.subject}" ditutup karena tidak ada balasan selama ${days} hari. Anda bisa membukanya kembali.`, `Ticket "${t.subject}" was closed after ${days} days without a reply. You can reopen it.`),
      });
    }
  }
  return rows.length;
}

// ---- routes ----------------------------------------------------------------------------------------------

export function registerTicketRoutes(app: FastifyInstance) {
  app.get('/support/summary', async (req) => {
    const user = requireUser(req);
    const scope = requestScope(req, user);
    const by: Record<string, number> = {};
    for (const s of STATUSES) by[s] = 0;
    for (const r of all<{ status: string; c: number }>(`SELECT t.status, COUNT(*) c ${TICKET_FROM} WHERE ${scope.where} GROUP BY t.status`, ...scope.params)) by[r.status] = r.c;
    const one = (extra: string, ...p: any[]) => Number(scalar(`SELECT COUNT(*) ${TICKET_FROM} WHERE ${scope.where} AND ${extra}`, ...scope.params, ...p));
    const rating = get<{ avg: number | null; n: number }>(`SELECT AVG(t.rating) avg, COUNT(t.rating) n ${TICKET_FROM} WHERE ${scope.where} AND t.rating IS NOT NULL`, ...scope.params);
    return {
      by_status: by,
      total: Object.values(by).reduce((a, b) => a + b, 0),
      active: by.open + by.answered + by['customer-reply'] + by['on-hold'],
      awaiting_staff: by.open + by['customer-reply'],
      ...(canHandle(user)
        ? {
            unassigned: one(`t.assignee_id IS NULL AND t.status != 'closed'`),
            assigned_to_me: one(`t.assignee_id = ? AND t.status != 'closed'`, user.id),
            escalated: one(`t.escalated_at IS NOT NULL AND t.status != 'closed'`),
            urgent: one(`t.priority = 'urgent' AND t.status != 'closed'`),
            satisfaction: { average: rating?.avg ? Math.round(rating.avg * 10) / 10 : null, count: rating?.n ?? 0 },
          }
        : {}),
    };
  });

  app.get('/support/tickets', async (req) => listTickets(req, requireUser(req)));
  app.post('/support/tickets', async (req, reply) => {
    const result = createTicket(req, requireUser(req));
    reply.code(201);
    return result;
  });

  // cPanel-like entry points scoped to one hosting account (the account needs the `support` feature)
  app.get('/accounts/:accountId/support/tickets', async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: 'support' });
    return listTickets(req, requireUser(req), account.id);
  });
  app.post('/accounts/:accountId/support/tickets', async (req, reply) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: 'support', write: true });
    const result = createTicket(req, requireUser(req), { accountId: account.id, write: true });
    reply.code(201);
    return result;
  });

  app.get('/support/staff', async (req) => {
    const user = requireUser(req);
    if (!canHandle(user)) throw httpError.forbidden();
    const rows =
      user.role === 'super_admin'
        ? all<UserRow>(`SELECT * FROM users WHERE status = 'active' AND role IN ('super_admin', 'admin') ORDER BY role, name`).filter(
            (u) => u.role === 'super_admin' || json<string[]>(u.permissions, []).includes(PERM_MANAGE),
          )
        : [getUser(user.id)];
    return { items: rows.map((u) => ({ id: u.id, name: u.name || u.username, username: u.username, role: u.role })) };
  });

  app.get('/support/tickets/:id', async (req) => {
    const { user, ticket } = loadTicket(req, (req.params as any).id);
    return ticketDetail(user, ticket.id);
  });

  app.post('/support/tickets/:id/replies', async (req, reply) => {
    const { user, ticket } = loadTicket(req, (req.params as any).id);
    const body = parse(replySchema, req.body, req);
    const handler = isHandlerOf(user, ticket);
    if (body.internal && !handler) throw forbidden();
    if (!handler && body.status && body.status !== 'closed') throw forbidden();
    if (ticket.status === 'closed' && !handler) assertReopenWindow(ticket);
    assertClaimable(body.attachments, user.id);
    let messageId = 0;
    tx(() => {
      messageId = insert('support_messages', { ticket_id: ticket.id, user_id: user.id, author_role: handler ? 'staff' : 'customer', body: body.message, is_internal: body.internal });
      claimAttachments(body.attachments, user.id, ticket.id, messageId);
      if (body.internal) return; // internal notes never change status, counters or "last reply"
      const now = sqlDate();
      run('UPDATE support_tickets SET reply_count = reply_count + 1, last_reply_at = ?, last_reply_by = ?, updated_at = ? WHERE id = ?', now, handler ? 'staff' : 'customer', now, ticket.id);
      setStatus(ticket, body.status ?? (handler ? 'answered' : 'customer-reply'), user.id);
      if (handler && !ticket.assignee_id) {
        run('UPDATE support_tickets SET assignee_id = ? WHERE id = ?', user.id, ticket.id);
        logEvent(ticket.id, user.id, 'assign', { to: user.id, auto: true });
      }
    });
    audit(req, body.internal ? 'support.ticket.note' : 'support.ticket.reply', { accountId: ticket.account_id, target: ticketNumber(ticket.id), details: { message_id: messageId, status: body.status } });
    if (!body.internal) {
      const no = ticketNumber(ticket.id);
      if (handler) {
        tell([getUser(ticket.user_id)], {
          ticketId: ticket.id, email: true, excerpt: body.message,
          title: m(`Balasan baru untuk tiket ${no}`, `New reply on ticket ${no}`),
          body: m(`Tim support membalas tiket "${ticket.subject}".`, `Support replied to your ticket "${ticket.subject}".`),
        }, user.id);
      } else {
        tell(handlersOf(get<TicketRow>('SELECT * FROM support_tickets WHERE id = ?', ticket.id)!), {
          ticketId: ticket.id, email: true, excerpt: body.message,
          title: m(`Pelanggan membalas tiket ${no}`, `Customer replied to ticket ${no}`),
          body: m(`${user.name} membalas "${ticket.subject}".`, `${user.name} replied to "${ticket.subject}".`),
        }, user.id);
      }
    }
    reply.code(201);
    return ticketDetail(user, ticket.id);
  });

  app.patch('/support/tickets/:id', async (req) => {
    const { user, ticket, row } = loadTicket(req, (req.params as any).id);
    if (!isHandlerOf(user, ticket)) throw forbidden();
    const body = parse(patchSchema, req.body, req);
    const changes: Record<string, unknown> = {};
    const fields: Record<string, unknown> = {};
    tx(() => {
      if (body.subject !== undefined && body.subject !== ticket.subject) fields.subject = changes.subject = body.subject;
      if (body.priority && body.priority !== ticket.priority) {
        fields.priority = changes.priority = body.priority;
        logEvent(ticket.id, user.id, 'priority', { from: ticket.priority, to: body.priority });
      }
      if (body.department_id && body.department_id !== ticket.department_id) {
        const d = get<Dept>('SELECT * FROM support_departments WHERE id = ?', body.department_id);
        if (!d || !d.is_active) throw httpError.badRequest(m('Departemen tidak tersedia.', 'The department is not available.'));
        fields.department_id = changes.department_id = d.id;
        logEvent(ticket.id, user.id, 'department', { from: ticket.department_id, to: d.id, name: d.name });
      }
      if (body.assignee_id !== undefined && body.assignee_id !== ticket.assignee_id) {
        if (body.assignee_id !== null) {
          const a = get<UserRow>(`SELECT * FROM users WHERE id = ? AND status = 'active'`, body.assignee_id);
          const staff = !!a && (a.role === 'super_admin' || (a.role === 'admin' && json<string[]>(a.permissions, []).includes(PERM_MANAGE) && (a.id === row.requester_parent_id || a.id === user.id)));
          if (!a || !staff || (user.role === 'admin' && a.id !== user.id)) throw httpError.badRequest(m('Staf itu tidak dapat menangani tiket ini.', 'That staff member cannot handle this ticket.'));
        }
        fields.assignee_id = changes.assignee_id = body.assignee_id;
        logEvent(ticket.id, user.id, 'assign', { from: ticket.assignee_id, to: body.assignee_id });
      }
      if (Object.keys(fields).length) update('support_tickets', ticket.id, { ...fields, updated_at: sqlDate() });
      if (body.status && body.status !== ticket.status) {
        setStatus(ticket, body.status, user.id);
        changes.status = body.status;
      }
    });
    if (Object.keys(changes).length) audit(req, 'support.ticket.update', { accountId: ticket.account_id, target: ticketNumber(ticket.id), details: changes });
    if (typeof changes.assignee_id === 'number' && changes.assignee_id !== user.id) {
      tell([getUser(changes.assignee_id)], {
        ticketId: ticket.id, email: true,
        title: m(`Tiket ${ticketNumber(ticket.id)} ditugaskan kepada Anda`, `Ticket ${ticketNumber(ticket.id)} was assigned to you`),
        body: m(`"${ticket.subject}" kini menjadi tanggung jawab Anda.`, `"${ticket.subject}" is now yours to handle.`),
      }, user.id);
    }
    if (changes.status === 'closed') tell([getUser(ticket.user_id)], { ticketId: ticket.id, level: 'success', email: true, ...closedMsg(ticket) }, user.id);
    return ticketDetail(user, ticket.id);
  });

  app.post('/support/tickets/:id/close', async (req) => {
    const { user, ticket } = loadTicket(req, (req.params as any).id);
    if (ticket.status === 'closed') throw httpError.conflict(m('Tiket sudah ditutup.', 'The ticket is already closed.'));
    setStatus(ticket, 'closed', user.id);
    audit(req, 'support.ticket.close', { accountId: ticket.account_id, target: ticketNumber(ticket.id) });
    if (isHandlerOf(user, ticket)) tell([getUser(ticket.user_id)], { ticketId: ticket.id, level: 'success', email: true, ...closedMsg(ticket) }, user.id);
    return ticketDetail(user, ticket.id);
  });

  app.post('/support/tickets/:id/reopen', async (req) => {
    const { user, ticket } = loadTicket(req, (req.params as any).id);
    if (ticket.status !== 'closed') throw httpError.conflict(m('Tiket ini belum ditutup.', 'The ticket is not closed.'));
    const handler = isHandlerOf(user, ticket);
    if (!handler) assertReopenWindow(ticket);
    setStatus(ticket, handler ? 'open' : 'customer-reply', user.id);
    audit(req, 'support.ticket.reopen', { accountId: ticket.account_id, target: ticketNumber(ticket.id) });
    if (!handler) {
      tell(handlersOf(ticket), {
        ticketId: ticket.id, email: true,
        title: m(`Tiket ${ticketNumber(ticket.id)} dibuka kembali`, `Ticket ${ticketNumber(ticket.id)} was reopened`),
        body: m(`${user.name} membuka kembali "${ticket.subject}".`, `${user.name} reopened "${ticket.subject}".`),
      }, user.id);
    }
    return ticketDetail(user, ticket.id);
  });

  app.post('/support/tickets/:id/rating', async (req) => {
    const { user, ticket } = loadTicket(req, (req.params as any).id);
    if (ticket.user_id !== user.id) throw httpError.forbidden(m('Hanya pembuat tiket yang dapat memberi penilaian.', 'Only the ticket requester can rate it.'));
    if (ticket.status !== 'answered' && ticket.status !== 'closed') throw httpError.conflict(m('Penilaian dapat diberikan setelah tiket dijawab atau ditutup.', 'You can rate once the ticket was answered or closed.'));
    const body = parse(
      z.object({
        rating: z.coerce.number().int().min(1, 'Nilai 1 sampai 5. / Rating is 1 to 5.').max(5, 'Nilai 1 sampai 5. / Rating is 1 to 5.'),
        comment: z.string().transform((s) => s.replace(/\u0000/g, '').trim()).pipe(z.string().max(1000, 'Maksimal 1000 karakter. / At most 1000 characters.')).optional(),
      }),
      req.body,
      req,
    );
    const now = sqlDate();
    run('UPDATE support_tickets SET rating = ?, rating_comment = ?, rated_at = ?, updated_at = ? WHERE id = ?', body.rating, body.comment || null, now, now, ticket.id);
    logEvent(ticket.id, user.id, 'rating', { rating: body.rating });
    audit(req, 'support.ticket.rate', { accountId: ticket.account_id, target: ticketNumber(ticket.id), details: { rating: body.rating } });
    if (body.rating <= 2) {
      const quote = body.comment ? ` "${body.comment.slice(0, 200)}"` : '';
      tell(handlersOf(ticket), {
        ticketId: ticket.id, level: 'warning',
        title: m(`Penilaian rendah untuk ${ticketNumber(ticket.id)}`, `Low rating for ${ticketNumber(ticket.id)}`),
        body: m(`${user.name} memberi nilai ${body.rating}/5.${quote}`, `${user.name} rated it ${body.rating}/5.${quote}`),
      }, user.id);
    }
    return ticketDetail(user, ticket.id);
  });

  app.post('/support/tickets/:id/escalate', async (req) => {
    const { user, ticket } = loadTicket(req, (req.params as any).id);
    if (user.role !== 'admin' || !isHandlerOf(user, ticket)) {
      throw httpError.forbidden(m('Hanya reseller yang dapat mengeskalasi tiket pelanggannya ke administrator.', 'Only a reseller can escalate a customer ticket to the administrator.'));
    }
    if (ticket.escalated_at) throw httpError.conflict(m('Tiket ini sudah dieskalasi.', 'This ticket is already escalated.'));
    const body = parse(z.object({ note: z.string().trim().max(2000, 'Maksimal 2000 karakter. / At most 2000 characters.').optional() }), req.body, req);
    const now = sqlDate();
    run('UPDATE support_tickets SET escalated_at = ?, updated_at = ? WHERE id = ?', now, now, ticket.id);
    if (body.note) insert('support_messages', { ticket_id: ticket.id, user_id: user.id, author_role: 'staff', body: body.note, is_internal: 1 });
    logEvent(ticket.id, user.id, 'escalate', { note: body.note ?? null });
    audit(req, 'support.ticket.escalate', { accountId: ticket.account_id, target: ticketNumber(ticket.id) });
    tell(handlersOf({ ...ticket, escalated_at: now }), {
      ticketId: ticket.id, level: 'warning', email: true, excerpt: body.note,
      title: m(`Tiket ${ticketNumber(ticket.id)} dieskalasi`, `Ticket ${ticketNumber(ticket.id)} escalated`),
      body: m(`Reseller ${user.name} meminta bantuan administrator untuk "${ticket.subject}".`, `Reseller ${user.name} asks the administrator for help with "${ticket.subject}".`),
    }, user.id);
    return ticketDetail(user, ticket.id);
  });

  app.delete('/support/tickets/:id', async (req) => {
    const user = requireRole(req, 'super_admin');
    const { ticket } = loadTicket(req, (req.params as any).id);
    const files = all<AttachmentRow>('SELECT * FROM support_attachments WHERE ticket_id = ?', ticket.id);
    run('DELETE FROM support_tickets WHERE id = ?', ticket.id);
    removeAttachmentFiles(files);
    audit(req, 'support.ticket.delete', { accountId: ticket.account_id, target: ticketNumber(ticket.id), details: { subject: ticket.subject, by: user.id } });
    return { ok: true };
  });
}
