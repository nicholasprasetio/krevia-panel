/** Delivery tracking: Postfix mail.log parser, incremental ingestion, queries and the simulated traffic generator. */
import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { all, get, run, tx, type Param } from '../../core/db.ts';
import { likeTerm, type Msg } from '../../core/http.ts';
import { getSetting } from '../../core/settings.ts';
import type { ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { addDays, seededRandom, sqlDate } from '../../core/util.ts';
import { MAIL_LOG, mailopsSettings, stateGet, stateSet } from './common.ts';

export type DeliveryStatus = 'sent' | 'deferred' | 'bounced' | 'rejected' | 'expired';
export const DELIVERY_STATUSES: DeliveryStatus[] = ['sent', 'deferred', 'bounced', 'rejected', 'expired'];

export type ParsedLine =
  | { kind: 'message'; queueId: string; time: string; sender: string; size: number }
  | { kind: 'messageId'; queueId: string; time: string; messageId: string }
  | { kind: 'delivery'; queueId: string; time: string; to: string; origTo: string | null; relay: string; delay: number; dsn: string; status: string; reason: string }
  | { kind: 'expired'; queueId: string; time: string; sender: string }
  | { kind: 'reject'; queueId: string; time: string; client: string; dsn: string; reason: string; sender: string; to: string };

const LINE_RE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?|[A-Z][a-z]{2}\s+\d{1,2}\s+\d\d:\d\d:\d\d)\s+\S+\s+postfix(?:\/[\w-]+)*\/([\w-]+)\[\d+\]:\s+(.*)$/;
const DELIVERY_RE = /^([0-9A-Za-z]+): to=<([^>]*)>,(?: orig_to=<([^>]*)>,)? relay=([^,]*),(?: conn_use=\d+,)? delay=([\d.]+), delays=[\d./]+, dsn=(\d\.\d+\.\d+), status=(\w+) \((.*)\)\s*$/;
const MESSAGE_RE = /^([0-9A-Za-z]+): from=<([^>]*)>, size=(\d+), nrcpt=\d+/;
const EXPIRED_RE = /^([0-9A-Za-z]+): from=<([^>]*)>, status=expired, returned to sender/;
const MESSAGE_ID_RE = /^([0-9A-Za-z]+): message-id=<?([^>\s]*)>?\s*$/;
// smtpd: "RCPT from host[1.2.3.4]: 550 ...; from=<a> to=<b> proto=..."; postscreen: "RCPT from [1.2.3.4]:5678: 550 ...; from=<a>, to=<b>, proto=..."
const REJECT_RE = /^NOQUEUE: (?:milter-)?reject: [\w-]+ from (\S*\[[^\]]*\](?::\d+)?): (\d{3}) (\d\.\d+\.\d+) (.*?); from=<([^>]*)>,? to=<([^>]*)>/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Convert a syslog timestamp (RFC3339 or the classic "Dec  7 12:00:01") to an SQL UTC timestamp. */
export function parseLogTime(ts: string, now = new Date()): string | null {
  let d: Date;
  if (ts.includes('T')) d = new Date(ts);
  else {
    const m = /^([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d\d):(\d\d):(\d\d)$/.exec(ts);
    if (!m) return null;
    const month = MONTHS.indexOf(m[1]);
    if (month < 0) return null;
    d = new Date(now.getFullYear(), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
    if (d.getTime() > now.getTime() + 86_400_000) d.setFullYear(d.getFullYear() - 1);
  }
  return Number.isNaN(d.getTime()) ? null : sqlDate(d);
}

export function parseLine(line: string, now = new Date()): ParsedLine | null {
  const m = LINE_RE.exec(line);
  if (!m) return null;
  const time = parseLogTime(m[1], now);
  if (!time) return null;
  const prog = m[2];
  const body = m[3];
  if (prog === 'smtpd' || prog === 'postscreen') {
    const r = REJECT_RE.exec(body);
    if (!r) return null;
    const queueId = `NOQ${createHash('sha1').update(`${time}|${r[1]}|${r[6]}|${r[4]}`).digest('hex').slice(0, 10).toUpperCase()}`;
    return { kind: 'reject', queueId, time, client: r[1], dsn: r[3], reason: `${r[2]} ${r[3]} ${r[4]}`.trim(), sender: r[5], to: r[6] };
  }
  if (prog === 'qmgr') {
    const e = EXPIRED_RE.exec(body);
    if (e) return { kind: 'expired', queueId: e[1], time, sender: e[2] };
    const f = MESSAGE_RE.exec(body);
    if (f) return { kind: 'message', queueId: f[1], time, sender: f[2], size: Number(f[3]) };
    return null;
  }
  if (prog === 'cleanup') {
    const c = MESSAGE_ID_RE.exec(body);
    return c ? { kind: 'messageId', queueId: c[1], time, messageId: c[2] } : null;
  }
  if (['smtp', 'lmtp', 'local', 'virtual', 'error', 'relay', 'pipe'].includes(prog)) {
    const d = DELIVERY_RE.exec(body);
    if (!d) return null;
    return { kind: 'delivery', queueId: d[1], time, to: d[2], origTo: d[3] || null, relay: d[4], delay: Number(d[5]), dsn: d[6], status: d[7], reason: d[8] };
  }
  return null;
}

const domainOf = (addr: string | null | undefined) => {
  const a = (addr ?? '').toLowerCase();
  const i = a.lastIndexOf('@');
  return i < 0 ? '' : a.slice(i + 1);
};

/** "mx.google.com[1.2.3.4]:25" -> "mx.google.com" */
const relayName = (relay: string) => relay.replace(/\[[^\]]*\](:\d+)?$/, '').replace(/:\d+$/, '') || relay;

export function ingestLines(lines: string[], now = new Date()): { parsed: number; stored: number } {
  const domains = new Map<string, number>();
  for (const d of all<{ name: string; account_id: number }>('SELECT name, account_id FROM domains')) domains.set(d.name.toLowerCase(), d.account_id);
  let parsed = 0;
  let stored = 0;
  tx(() => {
    for (const line of lines) {
      const p = parseLine(line, now);
      if (!p) continue;
      parsed++;
      if (p.kind === 'message') {
        run(
          'INSERT INTO mailops_messages (queue_id, sender, size, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT(queue_id) DO UPDATE SET sender = excluded.sender, size = excluded.size',
          p.queueId, p.sender, p.size, p.time,
        );
      } else if (p.kind === 'messageId') {
        run(
          'INSERT INTO mailops_messages (queue_id, message_id, seen_at) VALUES (?, ?, ?) ON CONFLICT(queue_id) DO UPDATE SET message_id = excluded.message_id',
          p.queueId, p.messageId, p.time,
        );
      } else if (p.kind === 'expired') {
        stored += run("UPDATE mailops_deliveries SET status = 'expired', logged_at = ?, reason = COALESCE(reason, '') || ' [kedaluwarsa / expired]' WHERE queue_id = ? AND status = 'deferred'", p.time, p.queueId).changes;
      } else if (p.kind === 'delivery') {
        const status = p.status === 'sent' || p.status === 'deferred' || p.status === 'bounced' ? p.status : null;
        if (!status) continue;
        const msgRow = get<{ sender: string | null; size: number | null; message_id: string | null }>('SELECT sender, size, message_id FROM mailops_messages WHERE queue_id = ?', p.queueId);
        const sender = msgRow?.sender ? msgRow.sender.toLowerCase() : null;
        const to = p.to.toLowerCase();
        const origTo = p.origTo?.toLowerCase() ?? null;
        const senderAcc = domains.get(domainOf(sender)) ?? null;
        const rcptAcc = domains.get(domainOf(origTo ?? to)) ?? domains.get(domainOf(to)) ?? null;
        const direction = senderAcc && rcptAcc ? 'local' : senderAcc ? 'outbound' : rcptAcc ? 'inbound' : 'outbound';
        const existing = get<{ id: number; status: string; attempts: number }>('SELECT id, status, attempts FROM mailops_deliveries WHERE queue_id = ? AND recipient = ?', p.queueId, to);
        if (existing) {
          if (existing.status === 'sent' && status !== 'sent') continue;
          run(
            `UPDATE mailops_deliveries SET status = ?, logged_at = ?, relay = ?, delay_s = ?, dsn = ?, reason = ?, attempts = ?, sender = COALESCE(sender, ?), message_id = COALESCE(message_id, ?) WHERE id = ?`,
            status, p.time, relayName(p.relay), p.delay, p.dsn, p.reason.slice(0, 600), existing.attempts + 1, sender, msgRow?.message_id ?? null, existing.id,
          );
        } else {
          run(
            `INSERT INTO mailops_deliveries (queue_id, message_id, logged_at, direction, sender, recipient, orig_to, sender_domain, recipient_domain, sender_account_id, recipient_account_id, status, relay, delay_s, dsn, reason, size)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            p.queueId, msgRow?.message_id ?? null, p.time, direction, sender, to, origTo, domainOf(sender) || null, domainOf(origTo ?? to) || null, senderAcc, rcptAcc,
            status, relayName(p.relay), p.delay, p.dsn, p.reason.slice(0, 600), msgRow?.size ?? null,
          );
        }
        stored++;
      } else if (p.kind === 'reject') {
        const sender = p.sender ? p.sender.toLowerCase() : null;
        const to = p.to.toLowerCase();
        const senderAcc = domains.get(domainOf(sender)) ?? null;
        const rcptAcc = domains.get(domainOf(to)) ?? null;
        const r = run(
          `INSERT OR IGNORE INTO mailops_deliveries (queue_id, logged_at, direction, sender, recipient, sender_domain, recipient_domain, sender_account_id, recipient_account_id, status, relay, dsn, reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'rejected', ?, ?, ?)`,
          p.queueId, p.time, rcptAcc ? 'inbound' : 'outbound', sender, to, domainOf(sender) || null, domainOf(to) || null, senderAcc, rcptAcc, p.client, p.dsn, p.reason.slice(0, 600),
        );
        stored += r.changes;
      }
    }
  });
  return { parsed, stored };
}

// ---------------------------------------------------------------------------------------------
// Incremental log reading
// ---------------------------------------------------------------------------------------------

const CHUNK = 8 * 1024 * 1024;
const MAX_CHUNKS = 4;

async function readRange(file: string, from: number, len: number): Promise<{ text: string; consumed: number }> {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, from);
    const slice = buf.subarray(0, bytesRead);
    const nl = slice.lastIndexOf(10);
    if (nl < 0) return { text: '', consumed: bytesRead === len ? bytesRead : 0 };
    return { text: slice.subarray(0, nl).toString('utf8'), consumed: nl + 1 };
  } finally {
    await fh.close();
  }
}

export interface RefreshResult { lines: number; parsed: number; stored: number; rotated: boolean }
let refreshing: Promise<RefreshResult> | null = null;

/** Read what is new in the mail log and store it (safe to call often; concurrent calls share one run). */
export function refreshDeliveries(): Promise<RefreshResult> {
  refreshing ??= doRefresh().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function doRefresh(): Promise<RefreshResult> {
  const out: RefreshResult = { lines: 0, parsed: 0, stored: 0, rotated: false };
  const file = sys.path(MAIL_LOG);
  const st = await stat(file).catch(() => null);
  if (!st) return out;
  const known = stateGet('log_offset') !== null;
  let offset = known ? Number(stateGet('log_offset')) : Math.max(0, st.size - CHUNK * MAX_CHUNKS);
  const prevIno = stateGet('log_ino');
  const ino = String(st.ino);
  const rotated = known && (st.size < offset || (!!prevIno && ino !== '0' && prevIno !== '0' && prevIno !== ino));
  const feed = (text: string) => {
    const lines = text.split('\n').filter(Boolean);
    out.lines += lines.length;
    const r = ingestLines(lines);
    out.parsed += r.parsed;
    out.stored += r.stored;
  };
  if (rotated) {
    out.rotated = true;
    const old = await stat(`${file}.1`).catch(() => null);
    if (old && old.size > offset) {
      let o = offset;
      for (let i = 0; i < MAX_CHUNKS && o < old.size; i++) {
        const { text, consumed } = await readRange(`${file}.1`, o, CHUNK);
        if (!consumed) break;
        feed(text);
        o += consumed;
      }
    }
    offset = 0;
  }
  for (let i = 0; i < MAX_CHUNKS && offset < st.size; i++) {
    const { text, consumed } = await readRange(file, offset, CHUNK);
    if (!consumed) break;
    feed(text);
    offset += consumed;
  }
  stateSet('log_offset', String(offset));
  stateSet('log_ino', ino);
  return out;
}

/** Delete old deliveries / message facts according to the retention setting. */
export function pruneDeliveries(): number {
  const keep = sqlDate(addDays(new Date(), -mailopsSettings().log_retention_days));
  const n = run('DELETE FROM mailops_deliveries WHERE logged_at < ?', keep).changes;
  run('DELETE FROM mailops_messages WHERE seen_at < ?', sqlDate(addDays(new Date(), -7)));
  return n;
}

// ---------------------------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------------------------

export interface DeliveryRow {
  id: number; queue_id: string; message_id: string | null; logged_at: string; direction: 'inbound' | 'outbound' | 'local';
  sender: string | null; recipient: string; orig_to: string | null; sender_domain: string | null; recipient_domain: string | null;
  sender_account_id: number | null; recipient_account_id: number | null; status: DeliveryStatus; relay: string | null;
  delay_s: number | null; dsn: string | null; reason: string | null; size: number | null; attempts: number;
}

const m = (id: string, en: string): Msg => ({ id, en });

/** Friendly explanation of a delivery result (null when nothing needs explaining). */
export function explainReason(dsn: string | null, reason: string | null, status: string): Msg | null {
  if (status === 'sent') return null;
  const r = reason ?? '';
  const d = dsn ?? '';
  if (/greylist/i.test(r)) return m('Server tujuan meminta pengiriman diulang (greylisting). Biasanya berhasil sendiri dalam beberapa menit.', 'The destination asked the sender to retry later (greylisting). It usually succeeds on its own within minutes.');
  if (/spamhaus|blocked using|blacklist|blocklist|\brbl\b|listed at|block list/i.test(r)) return m('Alamat IP pengirim masuk daftar blokir (RBL). Periksa IP server dan ajukan penghapusan dari daftar tersebut.', 'The sending IP address is on a blocklist (RBL). Check the server IP and request delisting.');
  if (/\b(spf|dmarc|dkim)\b|authentication required|not authenticated/i.test(r) || /^5\.7\./.test(d) && /policy|authenticat/i.test(r)) return m('Ditolak karena SPF/DKIM/DMARC belum benar. Buka Deliverabilitas Email dan tekan Perbaiki.', 'Rejected because SPF/DKIM/DMARC is not right. Open Email Deliverability and press Repair.');
  if (/spam/i.test(r)) return m('Pesan ditolak karena dinilai spam oleh filter.', 'The message was rejected because the filter judged it to be spam.');
  if (/relay access denied|relaying denied/i.test(r)) return m('Server menolak meneruskan email untuk domain ini. Pastikan domain penerima benar.', 'The server refused to relay mail for this domain. Check the recipient domain.');
  if (d === '5.1.1' || /user unknown|does not exist|no such user|unknown user|recipient address rejected/i.test(r)) return m('Alamat email tujuan tidak ditemukan. Periksa penulisan alamat penerima.', 'The recipient address does not exist. Check how the address is spelled.');
  if (/^[45]\.2\.2$/.test(d) || /mailbox full|over quota|quota exceeded/i.test(r)) return m('Kotak surat penerima penuh.', 'The recipient mailbox is full.');
  if (/timed out|connection refused|no route to host|host not found|name service error|network is unreachable/i.test(r)) return m('Server penerima tidak dapat dihubungi. Sistem akan mencoba lagi secara otomatis.', 'The receiving server cannot be reached. The system will retry automatically.');
  if (/too many|rate limit|limit exceeded|throttl/i.test(r)) return m('Batas kecepatan pengiriman tercapai. Pesan akan dicoba lagi nanti.', 'A sending rate limit was reached. The message will be retried later.');
  if (status === 'expired') return m('Pesan tidak terkirim sampai batas waktu antrean habis, lalu dikembalikan ke pengirim.', 'The message could not be delivered before the queue lifetime ended and was returned to the sender.');
  if (status === 'deferred') return m('Pengiriman ditunda dan akan dicoba lagi otomatis.', 'Delivery was postponed and will be retried automatically.');
  if (status === 'bounced') return m('Pesan ditolak server tujuan dan dikembalikan ke pengirim.', 'The message was refused by the destination server and returned to the sender.');
  if (status === 'rejected') return m('Pesan ditolak saat diterima server.', 'The message was refused when the server received it.');
  return null;
}

export function deliveryView(r: DeliveryRow) {
  return {
    id: r.id,
    queue_id: r.queue_id,
    message_id: r.message_id,
    time: r.logged_at,
    direction: r.direction,
    from: r.sender,
    to: r.recipient,
    orig_to: r.orig_to,
    status: r.status,
    relay: r.relay,
    delay: r.delay_s,
    dsn: r.dsn,
    reason: r.reason,
    hint: explainReason(r.dsn, r.reason, r.status),
    size: r.size,
    attempts: r.attempts,
    sender_account_id: r.sender_account_id,
    recipient_account_id: r.recipient_account_id,
  };
}

export interface DeliveryFilter {
  /** SQL fragment restricting rows to what the viewer may see (alias d). */
  scope: { sql: string; params: Param[] };
  status?: DeliveryStatus[];
  direction?: string;
  search?: string;
  domain?: string;
  accountId?: number;
  from?: string;
  to?: string;
  page: number;
  perPage: number;
  order?: 'ASC' | 'DESC';
}

const startOf = (v: string) => (v.length <= 10 ? `${v} 00:00:00` : v.replace('T', ' ').slice(0, 19));
const endOf = (v: string) => (v.length <= 10 ? sqlDate(addDays(new Date(`${v}T00:00:00Z`), 1)) : v.replace('T', ' ').slice(0, 19));

export function queryDeliveries(f: DeliveryFilter) {
  const where: string[] = [f.scope.sql];
  const params: Param[] = [...f.scope.params];
  if (f.direction) { where.push('d.direction = ?'); params.push(f.direction); }
  if (f.search) {
    const t = likeTerm(f.search);
    where.push("(d.sender LIKE ? ESCAPE '\\' OR d.recipient LIKE ? ESCAPE '\\' OR d.orig_to LIKE ? ESCAPE '\\' OR d.reason LIKE ? ESCAPE '\\' OR d.queue_id LIKE ? ESCAPE '\\' OR d.message_id LIKE ? ESCAPE '\\')");
    params.push(t, t, t, t, t, t);
  }
  if (f.domain) { where.push('(d.sender_domain = ? COLLATE NOCASE OR d.recipient_domain = ? COLLATE NOCASE)'); params.push(f.domain.toLowerCase(), f.domain.toLowerCase()); }
  if (f.accountId) { where.push('(d.sender_account_id = ? OR d.recipient_account_id = ?)'); params.push(f.accountId, f.accountId); }
  if (f.from) { where.push('d.logged_at >= ?'); params.push(startOf(f.from)); }
  if (f.to) { where.push('d.logged_at < ?'); params.push(endOf(f.to)); }
  const base = where.join(' AND ');
  const summaryRows = all<{ status: string; n: number }>(`SELECT d.status, COUNT(*) n FROM mailops_deliveries d WHERE ${base} GROUP BY d.status`, ...params);
  const summary: Record<string, number> = { sent: 0, deferred: 0, bounced: 0, rejected: 0, expired: 0 };
  for (const r of summaryRows) summary[r.status] = r.n;
  let filtered = base;
  const fparams = [...params];
  if (f.status?.length) {
    filtered += ` AND d.status IN (${f.status.map(() => '?').join(',')})`;
    fparams.push(...f.status);
  }
  const total = Number(get<{ n: number }>(`SELECT COUNT(*) n FROM mailops_deliveries d WHERE ${filtered}`, ...fparams)?.n ?? 0);
  const perPage = Math.min(Math.max(f.perPage, 1), 200);
  const pages = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(Math.max(f.page, 1), pages);
  const rows = all<DeliveryRow>(
    `SELECT d.* FROM mailops_deliveries d WHERE ${filtered} ORDER BY d.logged_at ${f.order === 'ASC' ? 'ASC' : 'DESC'}, d.id ${f.order === 'ASC' ? 'ASC' : 'DESC'} LIMIT ? OFFSET ?`,
    ...fparams, perPage, (page - 1) * perPage,
  );
  return { items: rows.map(deliveryView), total, page, perPage, pages, summary };
}

// ---------------------------------------------------------------------------------------------
// Simulated traffic (sim mode): realistic Postfix log lines are written to the sandboxed mail.log
// and parsed by exactly the same code as on a real server.
// ---------------------------------------------------------------------------------------------

// Remote mail systems and people are fictional: reserved names (RFC 2606) and documentation addresses (RFC 5737), the
// same ones the queue seed in index.ts uses, so a public demo never shows a real company's mail server or a real person.
const PEERS = [
  { domain: 'surel-gratis.example', mx: 'mx1.surel-gratis.example', ip: '198.51.100.61', tail: 'sg' },
  { domain: 'webmail-nusantara.example', mx: 'mta5.webmail-nusantara.example', ip: '198.51.100.62', tail: 'wn' },
  { domain: 'kotakpos.example', mx: 'inbound.kotakpos.example', ip: '198.51.100.63', tail: 'kp' },
  { domain: 'media-berita.example', mx: 'mx.media-berita.example', ip: '198.51.100.25', tail: 'mb' },
  { domain: 'pasar-daring.example', mx: 'aspmx.pasar-daring.example', ip: '198.51.100.64', tail: 'pd' },
  { domain: 'bank-contoh.example', mx: 'mail.bank-contoh.example', ip: '198.51.100.67', tail: 'bk' },
  { domain: 'operator-seluler.example', mx: 'mx.operator-seluler.example', ip: '198.51.100.53', tail: 'os' },
  { domain: 'pt-maju-jaya.example', mx: 'mail.pt-maju-jaya.example', ip: '198.51.100.40', tail: 'mj' },
];
/** Mail server of a simulated delivery: the peer above for a known domain, else mx.<domain> at a third-party address
 * (198.51.100.0/24, never the hosting company's own 203.0.113.0/24). */
export function simRelay(domain: string): { mx: string; ip: string } {
  const peer = PEERS.find((p) => p.domain === domain);
  return peer ? { mx: peer.mx, ip: peer.ip } : { mx: `mx.${domain}`, ip: '198.51.100.250' };
}
const PEOPLE = ['budi.santoso', 'siti.rahayu', 'agus.wijaya', 'dewi.anggraini', 'rizky.pratama', 'ani.kusuma', 'eko.prasetyo', 'putri.anggraini', 'hendra.saputra', 'rina.wulandari'];
const DEFER_REASONS = [
  (p: { mx: string; ip: string }) => `host ${p.mx}[${p.ip}] said: 451 4.7.1 Greylisted, please try again in 300 seconds (in reply to RCPT TO command)`,
  (p: { mx: string; ip: string }) => `connect to ${p.mx}[${p.ip}]:25: Connection timed out`,
  (p: { mx: string; ip: string }) => `host ${p.mx}[${p.ip}] said: 421 4.7.0 Try again later, closing connection. (in reply to MAIL FROM command)`,
];

export interface SimOptions { from?: Date; to?: Date; count?: number; seed?: number }

const stamp = (t: Date) => t.toISOString().replace('Z', '+00:00');

interface Target { domain: string; locals: string[] }

function mailTargets(): Target[] {
  const domains = all<{ name: string }>("SELECT name FROM domains WHERE type IN ('primary', 'addon') AND status = 'active' ORDER BY id").map((d) => d.name.toLowerCase());
  let boxes: { local: string; domain: string }[] = [];
  try {
    boxes = all<{ local: string; domain: string }>('SELECT local, domain FROM email_mailboxes');
  } catch {
    /* email module not loaded */
  }
  return domains.map((d) => ({ domain: d, locals: [...new Set(boxes.filter((b) => b.domain.toLowerCase() === d).map((b) => b.local.toLowerCase()))].concat(['info']).filter((v, i, a) => a.indexOf(v) === i) }));
}

export async function appendLogLines(lines: string[]) {
  if (!lines.length) return;
  await sys.appendFile(MAIL_LOG, `${lines.join('\n')}\n`);
}

export function simQueueBody(sender: string, rcpt: string, subject: string, when: Date, host: string): string {
  return [
    `Received: by ${host} (Postfix, from userid 1001)`,
    `\tid ${createHash('md5').update(subject + rcpt).digest('hex').slice(0, 10).toUpperCase()}; ${when.toUTCString()}`,
    `From: ${sender}`,
    `To: ${rcpt}`,
    `Subject: ${subject}`,
    `Date: ${when.toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    'Halo,',
    '',
    'Terlampir pembaruan terbaru untuk proyek kita. Mohon dicek dan kabari jika ada yang perlu diubah.',
    '',
    'Terima kasih,',
    sender.split('@')[0].replace(/[._]/g, ' '),
    '',
  ].join('\n');
}

const SUBJECTS = ['Penawaran harga terbaru', 'Invoice bulan ini', 'Konfirmasi pesanan #', 'Jadwal rapat mingguan', 'Laporan penjualan', 'Re: Pertanyaan produk', 'Pengiriman barang', 'Undangan webinar'];

/** Generate Postfix log lines for [from, to], append them to the mail log and fill the simulated queue. Returns the number of lines. */
export async function simulateTraffic(opts: SimOptions = {}): Promise<number> {
  const to = opts.to ?? new Date();
  const from = opts.from ?? new Date(to.getTime() - 3600_000);
  const count = opts.count ?? 20;
  const targets = mailTargets();
  if (!targets.length || count <= 0 || to <= from) return 0;
  const rand = seededRandom(opts.seed ?? Math.floor(Date.now() / 1000));
  const pick = <T>(a: T[]): T => a[Math.floor(rand() * a.length) % a.length];
  const hex = (n: number) => Array.from({ length: n }, () => '0123456789ABCDEF'[Math.floor(rand() * 16)]).join('');
  const host = getSetting<ServerSettings>('server').hostname || 'server1.krevia.id';
  const span = to.getTime() - from.getTime();
  const lines: { t: number; text: string }[] = [];
  const log = (t: number, prog: string, text: string) => lines.push({ t, text: `${stamp(new Date(t))} ${host} postfix/${prog}[${1000 + Math.floor(rand() * 30000)}]: ${text}` });
  const nearEnd = (t: number) => to.getTime() - t < 3 * 3600_000;
  const ext = () => {
    const p = pick(PEERS);
    return { ...p, addr: `${pick(PEOPLE)}@${p.domain}` };
  };
  for (let i = 0; i < count; i++) {
    let t = from.getTime() + rand() * span;
    for (let k = 0; k < 3; k++) {
      const hour = (new Date(t).getUTCHours() + 7) % 24;
      if (hour >= 8 && hour <= 20) break;
      t = from.getTime() + rand() * span;
    }
    const tg = pick(targets);
    const local = `${pick(tg.locals)}@${tg.domain}`;
    const size = 1500 + Math.floor(rand() * 180_000);
    const q = hex(10) + (rand() < 0.3 ? 'A' : '');
    const r = rand();
    const mid = `<${hex(12).toLowerCase()}@${tg.domain}>`;
    const head = (sender: string, auth: boolean, at: number) => {
      if (auth) log(at - 400, 'submission/smtpd', `${q}: client=unknown[${pick(['198.51.100.81', '198.51.100.82', '198.51.100.83', '198.51.100.84'])}], sasl_method=PLAIN, sasl_username=${sender}`);
      else log(at - 400, 'smtpd', `${q}: client=mail-${pick(['qv1', 'ed1', 'wm1', 'pf1'])}-f${Math.floor(rand() * 200)}.${pick(PEERS).mx}[${pick(PEERS).ip}]`);
      log(at - 300, 'cleanup', `${q}: message-id=${mid}`);
      log(at - 200, 'qmgr', `${q}: from=<${sender}>, size=${size}, nrcpt=1 (queue active)`);
    };
    const delays = (total: number) => {
      const a = total * 0.1; const b = total * 0.02; const c = total * 0.3; const d = total - a - b - c;
      return `delays=${a.toFixed(2)}/${b.toFixed(2)}/${c.toFixed(2)}/${d.toFixed(2)}`;
    };
    if (r < 0.34) {
      const p = ext();
      head(local, true, t);
      const dl = 0.6 + rand() * 2.5;
      log(t, 'smtp', `${q}: to=<${p.addr}>, relay=${p.mx}[${p.ip}]:25, delay=${dl.toFixed(1)}, ${delays(dl)}, dsn=2.0.0, status=sent (250 2.0.0 OK ${Math.floor(t / 1000)} ${hex(8).toLowerCase()}.${Math.floor(rand() * 90)} - ${p.tail})`);
      log(t + 50, 'qmgr', `${q}: removed`);
    } else if (r < 0.62) {
      const p = ext();
      head(p.addr, false, t);
      const dl = 0.05 + rand() * 0.4;
      log(t, 'lmtp', `${q}: to=<${local}>, relay=${host}[private/dovecot-lmtp], delay=${dl.toFixed(2)}, ${delays(dl)}, dsn=2.0.0, status=sent (250 2.0.0 <${local}> ${hex(10).toLowerCase()} Saved)`);
      log(t + 50, 'qmgr', `${q}: removed`);
    } else if (r < 0.67) {
      const other = `${pick(tg.locals)}@${tg.domain}`;
      head(local, true, t);
      log(t, 'lmtp', `${q}: to=<${other}>, relay=${host}[private/dovecot-lmtp], delay=0.08, delays=0.03/0.01/0.01/0.03, dsn=2.0.0, status=sent (250 2.0.0 <${other}> ${hex(10).toLowerCase()} Saved)`);
      log(t + 50, 'qmgr', `${q}: removed`);
    } else if (r < 0.74) {
      const p = ext();
      head(local, true, t);
      log(t, 'smtp', `${q}: to=<${p.addr}>, relay=${p.mx}[${p.ip}]:25, delay=2.1, delays=0.2/0.01/1.2/0.69, dsn=4.7.1, status=deferred (${pick(DEFER_REASONS)(p)})`);
      if (nearEnd(t) && rand() < 0.6) {
        const subject = pick(SUBJECTS);
        run(
          'INSERT OR IGNORE INTO mailops_sim_queue (queue_id, queue_name, arrival_time, size, sender, recipients, body) VALUES (?, ?, ?, ?, ?, ?, ?)',
          q, 'deferred', Math.floor(t / 1000), size, local,
          JSON.stringify([{ address: p.addr, delay_reason: pick(DEFER_REASONS)(p) }]),
          simQueueBody(local, p.addr, subject, new Date(t), host),
        );
      } else {
        const t2 = t + (300 + rand() * 900) * 1000;
        const dl = (t2 - t) / 1000 + 2;
        log(t2, 'smtp', `${q}: to=<${p.addr}>, relay=${p.mx}[${p.ip}]:25, delay=${dl.toFixed(0)}, ${delays(dl)}, dsn=2.0.0, status=sent (250 2.0.0 OK ${Math.floor(t2 / 1000)} ${hex(8).toLowerCase()} - ${p.tail})`);
        log(t2 + 50, 'qmgr', `${q}: removed`);
      }
    } else if (r < 0.79) {
      const p = ext();
      head(local, true, t);
      log(t, 'smtp', `${q}: to=<${pick(PEOPLE).split('.')[0]}${Math.floor(rand() * 99)}@${p.domain}>, relay=${p.mx}[${p.ip}]:25, delay=1.8, ${delays(1.8)}, dsn=5.1.1, status=bounced (host ${p.mx}[${p.ip}] said: 550-5.1.1 The email account that you tried to reach does not exist. Please try double-checking the recipient's email address for typos or unnecessary spaces. (in reply to RCPT TO command))`);
      log(t + 60, 'bounce', `${q}: sender non-delivery notification: ${hex(10)}`);
      log(t + 70, 'qmgr', `${q}: removed`);
    } else {
      const ip = `192.0.2.${1 + Math.floor(rand() * 254)}`; // RFC 5737: no real host is shown as a blocked spam source
      const sender = `${pick(['promo', 'info', 'noreply', 'admin'])}@${pick(['murah-banget-shop.example', 'cepat-kaya.example', 'big-sale-mail.example', 'seo-boost.example'])}`;
      const kind = rand();
      if (kind < 0.4) log(t, 'smtpd', `NOQUEUE: reject: RCPT from unknown[${ip}]: 550 5.1.1 <${pick(['sales', 'contact', 'ceo', 'admin'])}@${tg.domain}>: Recipient address rejected: User unknown in virtual mailbox table; from=<${sender}> to=<${pick(['sales', 'contact', 'ceo', 'admin'])}@${tg.domain}> proto=ESMTP helo=<mail.${sender.split('@')[1]}>`);
      else if (kind < 0.75) log(t, 'smtpd', `NOQUEUE: reject: RCPT from unknown[${ip}]: 554 5.7.1 Service unavailable; Client host [${ip}] blocked using zen.spamhaus.org; from=<${sender}> to=<${local}> proto=ESMTP helo=<mail.${sender.split('@')[1]}>`);
      else log(t, 'smtpd', `NOQUEUE: milter-reject: END-OF-MESSAGE from unknown[${ip}]: 550 5.7.1 Spam message rejected; from=<${sender}> to=<${local}> proto=ESMTP helo=<mail.${sender.split('@')[1]}>`);
    }
  }
  lines.sort((a, b) => a.t - b.t);
  await appendLogLines(lines.map((l) => l.text));
  return lines.length;
}

/** Sim mode: generate the traffic that "happened" since the last call (rate depends on the number of mailboxes). */
export async function simulateSince(): Promise<number> {
  if (!sys.isSim) return 0;
  const now = Date.now();
  const last = Number(stateGet('sim_clock') ?? 0);
  stateSet('sim_clock', String(now));
  if (!last) return 0;
  const hours = Math.min((now - last) / 3600_000, 6);
  const boxes = mailTargets().reduce((n, t) => n + t.locals.length, 0);
  const rate = Math.max(4, boxes * 3);
  const count = Math.floor(hours * rate + (Math.random() < (hours * rate) % 1 ? 1 : 0));
  if (!count) return 0;
  return simulateTraffic({ from: new Date(last), to: new Date(now), count, seed: Math.floor(now / 1000) });
}

export function deliveryStats(scope: { sql: string; params: Param[] }, sinceHours = 24) {
  const since = sqlDate(new Date(Date.now() - sinceHours * 3600_000));
  const rows = all<{ status: string; n: number }>(`SELECT d.status, COUNT(*) n FROM mailops_deliveries d WHERE ${scope.sql} AND d.logged_at >= ? GROUP BY d.status`, ...scope.params, since);
  const out: Record<string, number> = { sent: 0, deferred: 0, bounced: 0, rejected: 0, expired: 0 };
  for (const r of rows) out[r.status] = r.n;
  return out;
}

