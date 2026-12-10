/** Postfix mail queue: list (postqueue -j), view (postcat -q), delete/hold/release/requeue (postsuper), flush. Sim mode keeps a table. */
import { all, get, run } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { getSetting } from '../../core/settings.ts';
import type { ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { addDays, sqlDate } from '../../core/util.ts';
import { MAIL_LOG, mailopsSettings } from './common.ts';
import { appendLogLines, refreshDeliveries, simRelay } from './deliveries.ts';

export const QUEUE_NAMES = ['incoming', 'active', 'deferred', 'hold', 'maildrop', 'corrupt'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];
export const QUEUE_ID_RE = /^[0-9A-Za-z]{6,24}$/;
const MAX_ITEMS = 50_000;

export interface QueueItem {
  queue_id: string;
  queue: QueueName | string;
  arrival: string;
  age_s: number;
  size: number;
  sender: string;
  recipients: { address: string; reason: string | null }[];
  recipient_count: number;
  reason: string | null;
}

interface SimRow { queue_id: string; queue_name: string; arrival_time: number; size: number; sender: string; recipients: string; body: string }

function toItem(queueId: string, queue: string, arrival: number, size: number, sender: string, recipients: { address: string; reason: string | null }[]): QueueItem {
  return {
    queue_id: queueId,
    queue,
    arrival: sqlDate(new Date(arrival * 1000)),
    age_s: Math.max(0, Math.floor(Date.now() / 1000 - arrival)),
    size,
    sender,
    recipients,
    recipient_count: recipients.length,
    reason: recipients.find((r) => r.reason)?.reason ?? null,
  };
}

/** Whole queue (newest first). */
export async function listQueue(): Promise<QueueItem[]> {
  if (sys.isSim) {
    return all<SimRow>('SELECT * FROM mailops_sim_queue ORDER BY arrival_time DESC').map((r) => {
      const rcpts = JSON.parse(r.recipients || '[]') as { address: string; delay_reason?: string }[];
      return toItem(r.queue_id, r.queue_name, r.arrival_time, r.size, r.sender, rcpts.map((c) => ({ address: c.address, reason: c.delay_reason ?? null })));
    });
  }
  const res = await sys.exec('postqueue', ['-j'], { timeoutMs: 60_000, allowFail: true });
  const items: QueueItem[] = [];
  for (const line of res.stdout.split('\n')) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line) as { queue_name: string; queue_id: string; arrival_time: number; message_size: number; sender: string; recipients?: { address: string; delay_reason?: string }[] };
      if (!QUEUE_ID_RE.test(String(j.queue_id))) continue;
      items.push(toItem(j.queue_id, j.queue_name, j.arrival_time, j.message_size, j.sender ?? '', (j.recipients ?? []).map((r) => ({ address: r.address, reason: r.delay_reason ?? null }))));
      if (items.length >= MAX_ITEMS) break;
    } catch {
      /* skip garbage */
    }
  }
  return items.sort((a, b) => (a.arrival < b.arrival ? 1 : -1));
}

export interface QueueFilter { queue?: string; search?: string; domain?: string; sort?: string; order?: 'ASC' | 'DESC' }

export function filterQueue(items: QueueItem[], f: QueueFilter): QueueItem[] {
  const s = f.search?.trim().toLowerCase();
  const dom = f.domain?.trim().toLowerCase();
  let out = items.filter((i) => {
    if (f.queue && f.queue !== 'all' && i.queue !== f.queue) return false;
    if (s && !(i.queue_id.toLowerCase().includes(s) || i.sender.toLowerCase().includes(s) || i.recipients.some((r) => r.address.toLowerCase().includes(s)) || (i.reason ?? '').toLowerCase().includes(s))) return false;
    if (dom && !(i.sender.toLowerCase().endsWith(`@${dom}`) || i.recipients.some((r) => r.address.toLowerCase().endsWith(`@${dom}`)))) return false;
    return true;
  });
  const dir = f.order === 'ASC' ? 1 : -1;
  const key = f.sort === 'size' ? (i: QueueItem) => i.size : f.sort === 'sender' ? (i: QueueItem) => i.sender : (i: QueueItem) => i.arrival;
  out = [...out].sort((a, b) => (key(a) < key(b) ? -dir : key(a) > key(b) ? dir : 0));
  return out;
}

export function queueCounts(items: QueueItem[]): Record<string, number> {
  const c: Record<string, number> = { total: items.length, incoming: 0, active: 0, deferred: 0, hold: 0, maildrop: 0, corrupt: 0 };
  for (const i of items) c[i.queue] = (c[i.queue] ?? 0) + 1;
  return c;
}

export function assertQueueIds(ids: string[]): string[] {
  const unique = [...new Set(ids.map((i) => i.trim()))];
  const bad = unique.filter((i) => !QUEUE_ID_RE.test(i));
  if (bad.length || !unique.length) {
    throw httpError.badRequest({ id: 'ID antrean tidak valid. Pilih pesan dari daftar antrean.', en: 'Invalid queue ID. Select messages from the queue list.' });
  }
  return unique;
}

export type QueueAction = 'delete' | 'hold' | 'release' | 'requeue' | 'deliver';
const FLAG: Record<Exclude<QueueAction, 'deliver'>, { flag: string; verb: string }> = {
  delete: { flag: '-d', verb: 'removed' },
  hold: { flag: '-h', verb: 'placed on hold' },
  release: { flag: '-H', verb: 'released from hold' },
  requeue: { flag: '-r', verb: 'requeued' },
};
const NOT_FOUND = { id: 'Pesan tidak ditemukan di antrean (mungkin sudah terkirim).', en: 'Message not found in the queue (it may already be delivered).' };

export interface ActionResult { done: string[]; failed: { queue_id: string; error: { id: string; en: string } }[] }

/** Make the simulated queue behave like Postfix after a delivery attempt. Deterministic per queue id. */
async function simDeliver(row: SimRow): Promise<boolean> {
  const odd = parseInt(row.queue_id.slice(-1), 36) % 2 === 1;
  if (odd) return false;
  const rcpts = JSON.parse(row.recipients || '[]') as { address: string }[];
  const host = getSetting<ServerSettings>('server').hostname || 'server1.krevia.id';
  const now = new Date();
  const lines: string[] = [];
  const ts = (d: Date) => d.toISOString().replace('Z', '+00:00');
  lines.push(`${ts(new Date(now.getTime() - 100))} ${host} postfix/qmgr[1201]: ${row.queue_id}: from=<${row.sender}>, size=${row.size}, nrcpt=${rcpts.length} (queue active)`);
  for (const r of rcpts) {
    const relay = simRelay(r.address.split('@')[1] ?? 'example.com');
    lines.push(`${ts(now)} ${host} postfix/smtp[1202]: ${row.queue_id}: to=<${r.address}>, relay=${relay.mx}[${relay.ip}]:25, delay=${Math.max(1, Math.floor(Date.now() / 1000 - row.arrival_time))}, delays=1/0.01/0.5/0.5, dsn=2.0.0, status=sent (250 2.0.0 OK)`);
  }
  lines.push(`${ts(now)} ${host} postfix/qmgr[1201]: ${row.queue_id}: removed`);
  await appendLogLines(lines);
  run('DELETE FROM mailops_sim_queue WHERE queue_id = ?', row.queue_id);
  return true;
}

export async function queueAction(action: QueueAction, ids: string[]): Promise<ActionResult> {
  const list = assertQueueIds(ids);
  const result: ActionResult = { done: [], failed: [] };
  if (action === 'deliver') {
    for (const id of list) {
      if (sys.isSim) {
        const row = get<SimRow>('SELECT * FROM mailops_sim_queue WHERE queue_id = ?', id);
        await sys.exec('postqueue', ['-i', id]);
        if (!row) result.failed.push({ queue_id: id, error: NOT_FOUND });
        else {
          await simDeliver(row);
          result.done.push(id);
        }
        continue;
      }
      const r = await sys.exec('postqueue', ['-i', id], { allowFail: true, timeoutMs: 60_000 });
      if (r.code === 0) result.done.push(id);
      else result.failed.push({ queue_id: id, error: NOT_FOUND });
    }
    if (sys.isSim) await refreshDeliveries();
    return result;
  }
  const spec = FLAG[action];
  const r = await sys.exec('postsuper', [spec.flag, '-'], {
    input: `${list.join('\n')}\n`,
    allowFail: true,
    timeoutMs: 120_000,
    simulate: () => ({
      stderr: list
        .filter((id) => get('SELECT 1 FROM mailops_sim_queue WHERE queue_id = ?', id))
        .map((id) => `postsuper: ${id}: ${spec.verb}`)
        .join('\n'),
    }),
  });
  const text = `${r.stderr}\n${r.stdout}`;
  for (const id of list) {
    if (text.includes(`${id}: ${spec.verb}`)) result.done.push(id);
    else result.failed.push({ queue_id: id, error: NOT_FOUND });
  }
  if (sys.isSim) {
    for (const id of result.done) {
      if (action === 'delete') run('DELETE FROM mailops_sim_queue WHERE queue_id = ?', id);
      else run('UPDATE mailops_sim_queue SET queue_name = ? WHERE queue_id = ?', action === 'hold' ? 'hold' : 'deferred', id);
    }
  }
  return result;
}

/** Try every deferred message now (postqueue -f). Returns how many were delivered in sim mode. */
export async function flushQueue(): Promise<{ delivered: number | null }> {
  await sys.exec('postqueue', ['-f'], { timeoutMs: 60_000 });
  if (!sys.isSim) return { delivered: null };
  let delivered = 0;
  for (const row of all<SimRow>("SELECT * FROM mailops_sim_queue WHERE queue_name = 'deferred'")) if (await simDeliver(row)) delivered++;
  if (delivered) await refreshDeliveries();
  return { delivered };
}

/** Delete every message of a queue ("deferred", "hold") or the whole queue ("all"). */
export async function purgeQueue(which: 'deferred' | 'hold' | 'all'): Promise<{ removed: number | null }> {
  const before = sys.isSim ? Number(get<{ n: number }>(which === 'all' ? 'SELECT COUNT(*) n FROM mailops_sim_queue' : 'SELECT COUNT(*) n FROM mailops_sim_queue WHERE queue_name = ?', ...(which === 'all' ? [] : [which]))?.n ?? 0) : null;
  const r = await sys.exec('postsuper', ['-d', 'ALL', ...(which === 'all' ? [] : [which])], { allowFail: true, timeoutMs: 300_000 });
  if (sys.isSim) {
    if (which === 'all') run('DELETE FROM mailops_sim_queue');
    else run('DELETE FROM mailops_sim_queue WHERE queue_name = ?', which);
    return { removed: before };
  }
  const n = /Deleted:\s*(\d+)/.exec(`${r.stderr}\n${r.stdout}`);
  return { removed: n ? Number(n[1]) : null };
}

/** Sim: messages older than the queue lifetime are returned to the sender ("expired"). */
export async function expireSimQueue(): Promise<number> {
  if (!sys.isSim) return 0;
  const limit = Math.floor(addDays(new Date(), -mailopsSettings().queue_lifetime_days).getTime() / 1000);
  const old = all<SimRow>('SELECT * FROM mailops_sim_queue WHERE arrival_time < ? AND queue_name != ?', limit, 'hold');
  const host = getSetting<ServerSettings>('server').hostname || 'server1.krevia.id';
  const lines = old.map((r) => `${new Date().toISOString().replace('Z', '+00:00')} ${host} postfix/qmgr[1201]: ${r.queue_id}: from=<${r.sender}>, status=expired, returned to sender`);
  for (const r of old) run('DELETE FROM mailops_sim_queue WHERE queue_id = ?', r.queue_id);
  await appendLogLines(lines);
  if (old.length) await refreshDeliveries();
  return old.length;
}

export interface QueueMessage {
  queue_id: string;
  headers: { name: string; value: string }[];
  body: string;
  truncated: boolean;
  envelope: string;
  size: number | null;
}

const BODY_LIMIT = 64 * 1024;

export function parseHeaders(raw: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && out.length) out[out.length - 1].value += ` ${line.trim()}`;
    else {
      const i = line.indexOf(':');
      if (i > 0) out.push({ name: line.slice(0, i), value: line.slice(i + 1).trim() });
    }
  }
  return out;
}

/** postcat -q output -> headers / body / envelope. */
export function parsePostcat(text: string, queueId: string): QueueMessage {
  const envM = /\*\*\* ENVELOPE RECORDS[^\n]*\n([\s\S]*?)(?=\*\*\* MESSAGE CONTENTS|$)/.exec(text);
  const msgM = /\*\*\* MESSAGE CONTENTS[^\n]*\n([\s\S]*?)(?=\*\*\* HEADER EXTRACTED|$)/.exec(text);
  const content = msgM?.[1] ?? '';
  const split = content.search(/\r?\n\r?\n/);
  const rawHeaders = split < 0 ? content : content.slice(0, split);
  let body = split < 0 ? '' : content.slice(split).replace(/^\r?\n\r?\n/, '');
  const truncated = body.length > BODY_LIMIT;
  if (truncated) body = body.slice(0, BODY_LIMIT);
  const size = /message_size:\s+(\d+)/.exec(envM?.[1] ?? '');
  return { queue_id: queueId, headers: parseHeaders(rawHeaders), body, truncated, envelope: (envM?.[1] ?? '').trim(), size: size ? Number(size[1]) : null };
}

export async function viewMessage(queueId: string): Promise<QueueMessage> {
  const [id] = assertQueueIds([queueId]);
  if (sys.isSim) {
    const row = get<SimRow>('SELECT * FROM mailops_sim_queue WHERE queue_id = ?', id);
    if (!row) throw httpError.notFound(NOT_FOUND);
    const rcpts = JSON.parse(row.recipients || '[]') as { address: string }[];
    const text = [
      `*** ENVELOPE RECORDS ${row.queue_name}/${id.slice(0, 1)}/${id} ***`,
      `message_size:           ${row.size}`,
      `named_attribute: rewrite_context=remote`,
      `sender: ${row.sender}`,
      ...rcpts.map((r) => `original_recipient: ${r.address}\nrecipient: ${r.address}`),
      '',
      `*** MESSAGE CONTENTS ${row.queue_name}/${id.slice(0, 1)}/${id} ***`,
      row.body,
      `*** HEADER EXTRACTED ${row.queue_name}/${id.slice(0, 1)}/${id} ***`,
    ].join('\n');
    await sys.exec('postcat', ['-q', id], { simulate: () => ({ stdout: text }) });
    return parsePostcat(text, id);
  }
  const r = await sys.exec('postcat', ['-q', id], { allowFail: true, timeoutMs: 30_000 });
  if (r.code !== 0 || !r.stdout.includes('*** ENVELOPE RECORDS')) throw httpError.notFound(NOT_FOUND);
  return parsePostcat(r.stdout, id);
}

export { MAIL_LOG };
