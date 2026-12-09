/** Shared helpers of the support module: messages, settings, scoping, notifications, ticket serialisation. */
import type { FastifyRequest } from 'fastify';
import { config } from '../../config.ts';
import { hasPerm, requireUser } from '../../core/auth.ts';
import { all, get, insert, json } from '../../core/db.ts';
import { httpError, pickMsg, type Msg } from '../../core/http.ts';
import { escapeHtml, mailLayout, notify, sendMail, type Level } from '../../core/notify.ts';
import { getSetting } from '../../core/settings.ts';
import type { SessionUser, UserRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';

export const m = (id: string, en: string): Msg => ({ id, en });

export const PERM_MANAGE = 'support.manage';
export const STATUSES = ['open', 'answered', 'customer-reply', 'on-hold', 'closed'] as const;
export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type TicketStatus = (typeof STATUSES)[number];
export type Priority = (typeof PRIORITIES)[number];

export interface SupportSettings {
  /** open (not closed) tickets one user may have at the same time; 0 = unlimited */
  max_open_tickets: number;
  /** answered tickets without a customer reply are closed after N days; 0 = never */
  auto_close_days: number;
  /** a customer may reply to a closed ticket for N days; afterwards a new ticket is required; 0 = always */
  reopen_days: number;
  /** scan uploads with ClamAV when available */
  scan_attachments: boolean;
  /** send an email next to the in-app notification */
  email_notifications: boolean;
}
export const SUPPORT_DEFAULTS: SupportSettings = {
  max_open_tickets: 20,
  auto_close_days: 7,
  reopen_days: 14,
  scan_attachments: true,
  email_notifications: true,
};
export const supportSettings = (): SupportSettings => ({ ...SUPPORT_DEFAULTS, ...getSetting<Partial<SupportSettings>>('support', {}) });

export interface TicketRow {
  id: number;
  user_id: number;
  account_id: number | null;
  department_id: number | null;
  subject: string;
  priority: Priority;
  status: TicketStatus;
  assignee_id: number | null;
  escalated_at: string | null;
  rating: number | null;
  rating_comment: string | null;
  rated_at: string | null;
  reply_count: number;
  last_reply_at: string;
  last_reply_by: 'customer' | 'staff' | 'system';
  closed_at: string | null;
  created_at: string;
  updated_at: string;
}

export const ticketNumber = (id: number) => `KP-${String(id).padStart(6, '0')}`;
/** "KP-000123", "kp123", "123" -> 123 */
export function parseTicketRef(ref: string): number | null {
  const mt = /^(?:kp-?)?0*(\d{1,9})$/i.exec(ref.trim());
  return mt ? Number(mt[1]) : null;
}

/** Super admin, or a reseller (admin) who has the `support.manage` privilege. */
export const canHandle = (user: SessionUser) => user.role === 'super_admin' || (user.role === 'admin' && hasPerm(user, PERM_MANAGE));
export const isRequesterOnly = (user: SessionUser) => !canHandle(user);

/** SQL filter for tickets (alias t, requester joined as tu, account as a). */
export function ticketScope(user: SessionUser): { where: string; params: number[] } {
  if (user.role === 'super_admin') return { where: '1=1', params: [] };
  if (canHandle(user)) return { where: '(t.user_id = ? OR tu.parent_id = ? OR a.reseller_id = ?)', params: [user.id, user.id, user.id] };
  return { where: 't.user_id = ?', params: [user.id] };
}

/**
 * ticketScope + the API-token account restriction: a token bound to one hosting account (api_tokens.account_id)
 * only reaches tickets linked to that account.
 */
export function requestScope(req: FastifyRequest, user: SessionUser): { where: string; params: number[] } {
  const s = ticketScope(user);
  const acc = req.apiToken?.account_id;
  return acc ? { where: `${s.where} AND t.account_id = ?`, params: [...s.params, acc] } : s;
}

export const TICKET_FROM = `FROM support_tickets t
  JOIN users tu ON tu.id = t.user_id
  LEFT JOIN accounts a ON a.id = t.account_id
  LEFT JOIN support_departments d ON d.id = t.department_id
  LEFT JOIN users asg ON asg.id = t.assignee_id`;
export const TICKET_COLUMNS = `t.*, tu.name AS requester_name, tu.username AS requester_username, tu.email AS requester_email,
  tu.role AS requester_role, tu.parent_id AS requester_parent_id, a.username AS account_username, a.primary_domain AS account_domain,
  d.name AS department_name, asg.name AS assignee_name, asg.username AS assignee_username`;

export function ticketView(r: Record<string, any>) {
  return {
    id: r.id as number,
    number: ticketNumber(r.id),
    subject: r.subject as string,
    status: r.status as TicketStatus,
    priority: r.priority as Priority,
    department: r.department_id ? { id: r.department_id as number, name: (r.department_name ?? '') as string } : null,
    account: r.account_id ? { id: r.account_id as number, username: r.account_username as string, primary_domain: r.account_domain as string } : null,
    requester: { id: r.user_id as number, name: r.requester_name as string, username: r.requester_username as string, email: r.requester_email as string, role: r.requester_role as string },
    assignee: r.assignee_id ? { id: r.assignee_id as number, name: (r.assignee_name || r.assignee_username) as string } : null,
    escalated: !!r.escalated_at,
    escalated_at: (r.escalated_at ?? null) as string | null,
    reply_count: r.reply_count as number,
    last_reply_at: r.last_reply_at as string,
    last_reply_by: r.last_reply_by as string,
    rating: (r.rating ?? null) as number | null,
    rating_comment: (r.rating_comment ?? null) as string | null,
    rated_at: (r.rated_at ?? null) as string | null,
    closed_at: (r.closed_at ?? null) as string | null,
    created_at: r.created_at as string,
    updated_at: r.updated_at as string,
  };
}

/** Load a ticket the user may see, or 404. */
export function loadTicket(req: FastifyRequest, id: unknown): { user: SessionUser; ticket: TicketRow; row: Record<string, any> } {
  const user = requireUser(req);
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw httpError.notFound(m('Tiket tidak ditemukan.', 'Ticket not found.'));
  const scope = requestScope(req, user);
  const row = get(`SELECT ${TICKET_COLUMNS} ${TICKET_FROM} WHERE t.id = ? AND ${scope.where}`, n, ...scope.params);
  if (!row) throw httpError.notFound(m('Tiket tidak ditemukan.', 'Ticket not found.'));
  return { user, ticket: row as unknown as TicketRow, row };
}

export function logEvent(ticketId: number, userId: number | null, type: string, detail: Record<string, unknown> = {}) {
  insert('support_events', { ticket_id: ticketId, user_id: userId, type, detail });
}

/** SQL datetime (UTC) from an ISO / "YYYY-MM-DD[ HH:MM[:SS]]" string; null/'' -> null. Throws 400 when invalid. */
export function toSqlDateTime(value: string | null | undefined, field: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  let s = value.trim().replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += 'T00:00:00';
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) s += 'Z';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw httpError.badRequest(m(`Tanggal "${field}" tidak valid.`, `The "${field}" date is invalid.`));
  return sqlDate(d);
}

// ---- notifications ----------------------------------------------------------------------------------------

const activeUser = (id: number | null | undefined) => (id ? get<UserRow>(`SELECT * FROM users WHERE id = ? AND status = 'active'`, id) : undefined);
const hasManage = (u: UserRow) => u.role === 'super_admin' || (u.role === 'admin' && json<string[]>(u.permissions, []).includes(PERM_MANAGE));
const superAdmins = () => all<UserRow>(`SELECT * FROM users WHERE role = 'super_admin' AND status = 'active'`);

/** Staff that should hear about activity on a ticket: assignee, else the customer's reseller, else every super admin. */
export function handlersOf(ticket: Pick<TicketRow, 'user_id' | 'assignee_id' | 'escalated_at'>): UserRow[] {
  const out = new Map<number, UserRow>();
  const assignee = activeUser(ticket.assignee_id);
  if (assignee) out.set(assignee.id, assignee);
  if (!assignee) {
    const requester = get<UserRow>('SELECT * FROM users WHERE id = ?', ticket.user_id);
    const parent = requester ? activeUser(requester.parent_id) : undefined;
    if (parent && parent.role === 'admin' && hasManage(parent) && !ticket.escalated_at) out.set(parent.id, parent);
    if (!out.size || ticket.escalated_at) for (const s of superAdmins()) out.set(s.id, s);
  }
  return [...out.values()];
}

export const panelUrl = () => `https://${getSetting<{ hostname: string }>('server').hostname || 'localhost'}${config.publicPort === 443 ? '' : `:${config.publicPort}`}`;
/**
 * Base of the support pages in a customer's hosting area (`/hosting/:accountId/support`): the given account, else the
 * customer's first account. `null` when the customer has no account (the web then only offers `/hosting`).
 */
export function customerSupportBase(userId: number, accountId?: number | null): string | null {
  const id = accountId ?? get<{ id: number }>('SELECT id FROM accounts WHERE owner_id = ? ORDER BY id LIMIT 1', userId)?.id;
  return id ? `/hosting/${id}/support` : null;
}

/** Web route of a ticket for this user (customers: inside the hosting area of the linked account). */
export function ticketLink(user: Pick<UserRow, 'id' | 'role'>, id: number): string {
  if (user.role !== 'customer') return `/admin/support/tickets/${id}`;
  const ticket = get<{ account_id: number | null; user_id: number }>('SELECT account_id, user_id FROM support_tickets WHERE id = ?', id);
  // Only use the linked account when it is the customer's own (staff may link a ticket to an account they manage).
  const own = ticket?.account_id ? get<{ id: number }>('SELECT id FROM accounts WHERE id = ? AND owner_id = ?', ticket.account_id, user.id)?.id : undefined;
  const base = customerSupportBase(user.id, own);
  return base ? `${base}/tickets/${id}` : '/hosting';
}

export interface TellInput {
  title: Msg;
  body: Msg;
  level?: Level;
  ticketId: number;
  /** also send an email */
  email?: boolean;
  /** quoted message excerpt for the email */
  excerpt?: string;
}

/** In-app notification + optional email, in each recipient's own language. The actor never notifies himself. */
export function tell(users: Pick<UserRow, 'id' | 'role' | 'email' | 'locale'>[], input: TellInput, actorId?: number | null) {
  const mail = input.email && supportSettings().email_notifications;
  for (const u of users) {
    if (actorId && u.id === actorId) continue;
    const locale = u.locale === 'en' ? 'en' : 'id';
    const link = ticketLink(u, input.ticketId);
    const title = pickMsg(input.title, locale);
    const body = pickMsg(input.body, locale);
    notify(u.id, { level: input.level ?? 'info', title, body, link });
    if (mail && u.email) {
      const url = `${panelUrl()}${link}`;
      const quote = input.excerpt ? `\n\n"${input.excerpt.slice(0, 600)}"\n` : '\n';
      const html = mailLayout(title, `<p>${escapeHtml(body)}</p>${input.excerpt ? `<blockquote>${escapeHtml(input.excerpt.slice(0, 600)).replace(/\n/g, '<br>')}</blockquote>` : ''}<p><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`);
      sendMail({ to: u.email, subject: title, text: `${body}${quote}\n${url}\n`, html }).catch(() => {});
    }
  }
}
