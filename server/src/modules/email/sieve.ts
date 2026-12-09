/**
 * Sieve script generation (pure functions, no I/O). One script per mailbox (filters + autoresponder)
 * and one per mailing list (fan-out). Scripts target Pigeonhole (Dovecot 2.4).
 */
import { json } from '../../core/db.ts';
import type { FilterRow, ListRow, ResponderRow } from './common.ts';

export type CondField = 'from' | 'to' | 'cc' | 'subject' | 'header' | 'body' | 'size';
export type CondOp = 'contains' | 'not_contains' | 'is' | 'is_not' | 'begins' | 'ends' | 'matches' | 'over' | 'under';
export interface FilterCondition {
  field: CondField;
  header?: string;
  op: CondOp;
  value: string;
}
export type ActionType = 'fileinto' | 'redirect' | 'discard' | 'reject' | 'markread' | 'stop';
export interface FilterAction {
  type: ActionType;
  value?: string;
  copy?: boolean;
}

export const COND_FIELDS: CondField[] = ['from', 'to', 'cc', 'subject', 'header', 'body', 'size'];
export const COND_OPS: CondOp[] = ['contains', 'not_contains', 'is', 'is_not', 'begins', 'ends', 'matches', 'over', 'under'];
export const ACTION_TYPES: ActionType[] = ['fileinto', 'redirect', 'discard', 'reject', 'markread', 'stop'];

/** Sieve quoted string. Control characters are dropped; backslash and quote escaped. */
export function q(s: string): string {
  // eslint-disable-next-line no-control-regex
  return `"${String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\r?\n/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Escape the wildcard characters of a :matches key so the value is matched literally. */
function wild(s: string): string {
  return s.replace(/[\\*?]/g, (c) => `\\${c}`);
}

/** Multi-line Sieve string (`text:` block) with dot-stuffing. */
export function textBlock(s: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  const lines = clean.split('\n').map((l) => (l.startsWith('.') ? `.${l}` : l));
  return `text:\n${lines.join('\n')}\n.\n`;
}

const HEADER_OF: Record<string, string> = { from: 'From', to: 'To', cc: 'Cc', subject: 'Subject' };

interface Ctx {
  req: Set<string>;
}

function matchTag(op: CondOp): string {
  if (op === 'contains' || op === 'not_contains') return ':contains';
  if (op === 'is' || op === 'is_not') return ':is';
  return ':matches';
}

function keyOf(c: FilterCondition): string {
  if (c.op === 'begins') return `${wild(c.value)}*`;
  if (c.op === 'ends') return `*${wild(c.value)}`;
  return c.value;
}

function testOf(c: FilterCondition, ctx: Ctx): string {
  if (c.field === 'size') {
    const kb = Math.max(0, Math.floor(Number(c.value) || 0));
    return `size :${c.op === 'under' ? 'under' : 'over'} ${kb}K`;
  }
  const neg = c.op === 'not_contains' || c.op === 'is_not';
  const key = q(keyOf(c));
  let test: string;
  if (c.field === 'body') {
    ctx.req.add('body');
    test = `body :text ${matchTag(c.op)} ${key}`;
  } else {
    const name = c.field === 'header' ? (c.header ?? 'X-Unknown') : HEADER_OF[c.field]!;
    test = `header ${matchTag(c.op)} ${q(name)} ${key}`;
  }
  return neg ? `not ${test}` : test;
}

function actionLines(actions: FilterAction[], ctx: Ctx): string[] {
  const out: string[] = [];
  for (const a of actions) {
    switch (a.type) {
      case 'markread':
        ctx.req.add('imap4flags');
        out.push('addflag "\\\\Seen";');
        break;
      case 'fileinto':
        ctx.req.add('fileinto').add('mailbox');
        if (a.copy) ctx.req.add('copy');
        out.push(`fileinto${a.copy ? ' :copy' : ''} :create ${q(a.value ?? 'INBOX')};`);
        break;
      case 'redirect':
        if (a.copy) ctx.req.add('copy');
        out.push(`redirect${a.copy ? ' :copy' : ''} ${q(a.value ?? '')};`);
        break;
      case 'reject':
        ctx.req.add('reject');
        out.push(`reject ${q(a.value ?? 'Pesan ditolak.')};`, 'stop;');
        break;
      case 'discard':
        out.push('discard;', 'stop;');
        break;
      case 'stop':
        out.push('stop;');
        break;
    }
  }
  return out;
}

/** "+07:00" offset of an IANA timezone right now. */
export function tzOffset(timezone: string): string {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'longOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+07:00';
    const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(part);
    if (m) return `${m[1]}${m[2]}:${m[3] ?? '00'}`;
    if (part === 'GMT') return '+00:00';
  } catch {
    /* fall through */
  }
  return '+07:00';
}

/** 'YYYY-MM-DD HH:MM' (or with T) -> ISO 8601 with the given offset. */
export function isoWithOffset(local: string, offset: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(local);
  return m ? `${m[1]}T${m[2]}:00${offset}` : local;
}

export interface MailboxSieveInput {
  address: string;
  filters: FilterRow[];
  responder: ResponderRow | null | undefined;
  timezone: string;
}

/** Sieve script for a mailbox, or null when there is nothing to run (the script file is then removed). */
export function buildMailboxSieve(input: MailboxSieveInput): string | null {
  const ctx: Ctx = { req: new Set() };
  const body: string[] = [];
  for (const f of [...input.filters].filter((x) => x.enabled).sort((a, b) => a.position - b.position || a.id - b.id)) {
    const conds = json<FilterCondition[]>(f.conditions, []);
    const actions = json<FilterAction[]>(f.actions, []);
    if (!conds.length || !actions.length) continue;
    const tests = conds.map((c) => testOf(c, ctx));
    const test = tests.length === 1 ? tests[0]! : `${f.match_mode === 'any' ? 'anyof' : 'allof'}(${tests.join(', ')})`;
    body.push(`# Filter: ${f.name.replace(/[\r\n]/g, ' ').slice(0, 80)}`, `if ${test} {`, ...actionLines(actions, ctx).map((l) => `  ${l}`), '}');
  }
  const r = input.responder;
  if (r && r.enabled) {
    ctx.req.add('vacation');
    const off = tzOffset(input.timezone);
    const tests: string[] = [];
    if (r.start_at || r.end_at) ctx.req.add('date').add('relational');
    if (r.start_at) tests.push(`currentdate :zone ${q(off.replace(':', ''))} :value "ge" "iso8601" ${q(isoWithOffset(r.start_at, off))}`);
    if (r.end_at) tests.push(`currentdate :zone ${q(off.replace(':', ''))} :value "le" "iso8601" ${q(isoWithOffset(r.end_at, off))}`);
    const vac = `vacation :days ${Math.min(30, Math.max(1, r.interval_days))} :subject ${q(r.subject)} :addresses [${q(input.address)}] ${textBlock(r.body)};`;
    body.push('# Autoresponder');
    // Never re-indent `vac`: a `text:` block ends only at a line that is exactly "." (RFC 5228 2.4.2).
    if (tests.length) body.push(`if ${tests.length === 1 ? tests[0]! : `allof(${tests.join(', ')})`} {`, vac, '}');
    else body.push(vac);
  }
  if (!body.length) return null;
  const req = [...ctx.req].sort();
  const out = ['# Dibuat otomatis oleh Krevia Panel. Jangan diedit manual - perubahan akan ditimpa.'];
  if (req.length) out.push(`require [${req.map(q).join(', ')}];`);
  return `${[...out, ...body].join('\n')}\n`;
}

export interface ListSieveInput {
  list: ListRow;
  members: string[];
}

/** Sieve script of a mailing list: policy checks, header rewriting and fan-out. */
export function buildListSieve({ list, members }: ListSieveInput): string {
  const head = '# Dibuat otomatis oleh Krevia Panel (milis). Jangan diedit manual.';
  if (!list.enabled || !members.length) return `${head}\ndiscard;\n`;
  const req = new Set(['envelope', 'editheader', 'variables']);
  const lines: string[] = [head, ''];
  lines.push(
    `if header :contains "X-Krevia-List" ${q(list.address)} { discard; stop; }`,
    'if envelope :is "from" "" { discard; stop; }',
    'if header :contains "Auto-Submitted" "auto-" { discard; stop; }',
  );
  if (list.post_policy === 'members') {
    const allowed = [...new Set([...members, list.owner_email].map((m) => m.toLowerCase()))];
    lines.push(`if not address :is :all "from" [${allowed.map(q).join(', ')}] { discard; stop; }`);
  } else if (list.post_policy === 'owner') {
    lines.push(`if not address :is :all "from" ${q(list.owner_email.toLowerCase())} { discard; stop; }`);
  }
  lines.push(`addheader "X-Krevia-List" ${q(list.address)};`, `addheader "List-Id" ${q(`${list.title ? `${list.title.replace(/[<>"\r\n]/g, '')} ` : ''}<${list.local}.${list.domain}>`)};`, `addheader "List-Post" ${q(`<mailto:${list.address}>`)};`);
  if (list.reply_to === 'list') lines.push('deleteheader "Reply-To";', `addheader "Reply-To" ${q(list.address)};`);
  const prefix = list.subject_prefix.trim();
  if (prefix) {
    lines.push(
      `if not header :contains "Subject" ${q(`[${prefix}]`)} {`,
      '  if header :matches "Subject" "*" { set "orig_subject" "${1}"; } else { set "orig_subject" ""; }',
      '  deleteheader "Subject";',
      `  addheader "Subject" "[${prefix}] \${orig_subject}";`,
      '}',
    );
  }
  for (const m of members) lines.push(`redirect ${q(m)};`);
  lines.push('discard;');
  return `${head}\nrequire [${[...req].sort().map(q).join(', ')}];\n${lines.slice(2).join('\n')}\n`;
}
