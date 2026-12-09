import { ApiError } from '@/lib/api';
import { t, type Msg } from '@/lib/i18n';
import { adminPath, hostingPath } from '@/lib/modules';

export type TicketStatus = 'open' | 'answered' | 'customer-reply' | 'on-hold' | 'closed';
export type TicketPriority = 'low' | 'normal' | 'high' | 'urgent';
export type Area = 'hosting' | 'admin';

export interface Person { id: number; name: string | null; username?: string; email?: string; role?: string }

export interface Ticket {
  id: number;
  number: string;
  subject: string;
  status: TicketStatus;
  priority: TicketPriority;
  department: { id: number; name: string } | null;
  account: { id: number; username: string; primary_domain: string } | null;
  requester: Person;
  assignee: { id: number; name: string | null } | null;
  escalated: boolean;
  escalated_at: string | null;
  reply_count: number;
  last_reply_at: string | null;
  last_reply_by: 'customer' | 'staff' | 'system' | null;
  rating: number | null;
  rating_comment: string | null;
  rated_at: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Attachment { id: number; filename: string; mime: string; size: number; created_at: string }

export interface TicketMessage {
  id: number;
  author: { id: number; name: string | null } | null;
  author_role: 'customer' | 'staff' | 'system';
  body: string;
  internal: boolean;
  created_at: string;
  attachments: Attachment[];
}

export interface TicketEvent {
  id: number;
  type: 'status' | 'assign' | 'department' | 'priority' | 'escalate' | 'rating';
  user: { id: number; name: string | null } | null;
  detail: Record<string, any> | null;
  created_at: string;
}

export interface TicketCan {
  reply: boolean; internal_note: boolean; close: boolean; reopen: boolean; rate: boolean;
  assign: boolean; edit: boolean; escalate: boolean; delete: boolean;
}

export interface TicketDetail extends Ticket { messages: TicketMessage[]; events?: TicketEvent[]; can: TicketCan }

export interface Department { id: number; name: string; description: string | null; is_default: boolean }

export const STATUS_LABEL: Record<TicketStatus, Msg> = {
  open: { id: 'Terbuka', en: 'Open' },
  answered: { id: 'Sudah dijawab', en: 'Answered' },
  'customer-reply': { id: 'Balasan pelanggan', en: 'Customer reply' },
  'on-hold': { id: 'Ditunda', en: 'On hold' },
  closed: { id: 'Ditutup', en: 'Closed' },
};

export const PRIORITY_LABEL: Record<TicketPriority, Msg> = {
  low: { id: 'Rendah', en: 'Low' },
  normal: { id: 'Normal', en: 'Normal' },
  high: { id: 'Tinggi', en: 'High' },
  urgent: { id: 'Mendesak', en: 'Urgent' },
};

export const PRIORITIES: TicketPriority[] = ['low', 'normal', 'high', 'urgent'];
export const STATUSES: TicketStatus[] = ['open', 'answered', 'customer-reply', 'on-hold', 'closed'];

export function ticketUrl(area: Area, accountId: number | undefined, id: number | string) {
  return area === 'admin' ? adminPath(`support/tickets/${id}`) : hostingPath(accountId ?? 0, `support/tickets/${id}`);
}
export function ticketsUrl(area: Area, accountId?: number) {
  return area === 'admin' ? adminPath('support/tickets') : hostingPath(accountId ?? 0, 'support/tickets');
}
export function kbUrl(area: Area, accountId: number | undefined, slug?: string | number) {
  const p = slug === undefined ? 'support/kb' : `support/kb/${slug}`;
  return area === 'admin' ? adminPath(p) : hostingPath(accountId ?? 0, p);
}

/** Convert an input[type=datetime-local] value (WIB) to what the API accepts. */
export function wibToApi(v: string): string | null {
  if (!v) return null;
  return `${v.length === 16 ? `${v}:00` : v}+07:00`;
}
/** API UTC "YYYY-MM-DD HH:MM:SS" -> datetime-local value in WIB. */
export function apiToWib(v: string | null | undefined): string {
  if (!v) return '';
  const d = new Date(v.replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return '';
  const w = new Date(d.getTime() + 7 * 3600_000);
  return w.toISOString().slice(0, 16);
}

export function levelLabel(level: string): string {
  switch (level) {
    case 'success': return t('Kabar baik', 'Good news');
    case 'warning': return t('Perhatian', 'Warning');
    case 'danger': return t('Penting', 'Critical');
    default: return t('Info', 'Info');
  }
}

/** Show a 409 conflict (duplicate name/slug) under the field it is about instead of a toast; rethrows anything else. */
export function conflictTo(setError: (field: string, message: string) => void, field: string) {
  return (e: unknown): never => {
    if (e instanceof ApiError && e.status === 409 && !Object.keys(e.fields).length) {
      setError(field, e.message);
      throw Object.assign(new Error(e.message), { __toasted: true });
    }
    throw e;
  };
}
