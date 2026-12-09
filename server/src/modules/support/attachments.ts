/**
 * Ticket attachments. Files live under <dataDir>/attachments/ (mode 0700, never inside the web root, never served
 * by nginx). Upload first (POST /support/attachments, multipart field "file") -> id; then pass the ids when
 * creating a ticket or reply. Download only through the authorised route.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { config } from '../../config.ts';
import { audit, auditSystem } from '../../core/audit.ts';
import { requireUser } from '../../core/auth.ts';
import { all, get, insert, run, scalar } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import { sqlDate } from '../../core/util.ts';
import { canHandle, m, requestScope, supportSettings } from './util.ts';

export const ATTACH_DIR = path.join(config.dataDir, 'attachments');
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_FILES_PER_MESSAGE = 5;
const MAX_ORPHANS_PER_USER = 20;

type Kind = 'png' | 'jpg' | 'gif' | 'webp' | 'pdf' | 'zip' | 'gz' | 'ole' | 'text';
const TYPES: Record<string, { mime: string; kind: Kind }> = {
  png: { mime: 'image/png', kind: 'png' },
  jpg: { mime: 'image/jpeg', kind: 'jpg' },
  jpeg: { mime: 'image/jpeg', kind: 'jpg' },
  gif: { mime: 'image/gif', kind: 'gif' },
  webp: { mime: 'image/webp', kind: 'webp' },
  pdf: { mime: 'application/pdf', kind: 'pdf' },
  zip: { mime: 'application/zip', kind: 'zip' },
  gz: { mime: 'application/gzip', kind: 'gz' },
  tgz: { mime: 'application/gzip', kind: 'gz' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'zip' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', kind: 'zip' },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', kind: 'zip' },
  odt: { mime: 'application/vnd.oasis.opendocument.text', kind: 'zip' },
  ods: { mime: 'application/vnd.oasis.opendocument.spreadsheet', kind: 'zip' },
  doc: { mime: 'application/msword', kind: 'ole' },
  xls: { mime: 'application/vnd.ms-excel', kind: 'ole' },
  txt: { mime: 'text/plain', kind: 'text' },
  log: { mime: 'text/plain', kind: 'text' },
  csv: { mime: 'text/csv', kind: 'text' },
  json: { mime: 'application/json', kind: 'text' },
  md: { mime: 'text/markdown', kind: 'text' },
  sql: { mime: 'application/sql', kind: 'text' },
};
export const ALLOWED_EXTENSIONS = Object.keys(TYPES);
const INLINE_KINDS = new Set<Kind>(['png', 'jpg', 'gif', 'webp']);

export interface AttachmentRow {
  id: number;
  ticket_id: number | null;
  message_id: number | null;
  user_id: number;
  filename: string;
  mime: string;
  size: number;
  stored_name: string;
  sha256: string;
  created_at: string;
}
export const attachmentView = (a: Pick<AttachmentRow, 'id' | 'filename' | 'mime' | 'size' | 'created_at'>) => ({ id: a.id, filename: a.filename, mime: a.mime, size: a.size, created_at: a.created_at });

export function cleanFilename(raw: string): string {
  const base = (raw.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim().replace(/^\.+/, '');
  if (base.length <= 150) return base;
  const ext = path.extname(base);
  return base.slice(0, 150 - ext.length) + ext;
}

function sniffOk(kind: Kind, head: Buffer): boolean {
  const startsWith = (...bytes: number[]) => bytes.every((b, i) => head[i] === b);
  switch (kind) {
    case 'png': return startsWith(0x89, 0x50, 0x4e, 0x47);
    case 'jpg': return startsWith(0xff, 0xd8, 0xff);
    case 'gif': return head.subarray(0, 4).toString('latin1') === 'GIF8';
    case 'webp': return head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP';
    case 'pdf': return head.subarray(0, 1024).includes('%PDF');
    case 'zip': return startsWith(0x50, 0x4b, 0x03, 0x04) || startsWith(0x50, 0x4b, 0x05, 0x06);
    case 'gz': return startsWith(0x1f, 0x8b);
    case 'ole': return startsWith(0xd0, 0xcf, 0x11, 0xe0);
    case 'text': return !head.includes(0);
  }
}

async function scanFile(file: string): Promise<void> {
  if (!supportSettings().scan_attachments) return;
  if (!(await sys.which('clamdscan'))) return;
  // exit 0 clean, 1 infected, 2 scanner problem (daemon down): fail open on 2 so support stays reachable
  const res = await sys.exec('clamdscan', ['--no-summary', '--fdpass', '--', file], {
    allowFail: true,
    simulate: () => ({ code: 0, stdout: `${file}: OK\n` }),
  });
  if (res.code === 1 || / FOUND$/m.test(res.stdout)) {
    throw httpError.badRequest(m('Berkas ditolak karena terdeteksi mengandung virus.', 'The file was rejected because a virus was detected.'));
  }
  // clamdscan 1.5 exits 0 (!) without scanning when clamd.conf is unreadable, and 2 when the daemon is down:
  // only "<file>: OK" proves a scan happened. Fail open, but leave a trace for the administrator.
  if (res.code !== 0 || !/: OK$/m.test(res.stdout)) {
    auditSystem('support.attachment.scan_failed', { details: { code: res.code, error: (res.stderr || res.stdout).trim().slice(0, 300) } });
  }
}

export function removeStored(stored: string) {
  try {
    unlinkSync(path.join(ATTACH_DIR, stored));
  } catch {
    /* already gone */
  }
}
export function removeAttachmentFiles(rows: Pick<AttachmentRow, 'stored_name'>[]) {
  for (const r of rows) removeStored(r.stored_name);
}

/** Attach previously uploaded (orphan) files of `userId` to a message. Validates ownership, count and state. */
export function claimAttachments(ids: number[], userId: number, ticketId: number, messageId: number): AttachmentRow[] {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  if (unique.length > MAX_FILES_PER_MESSAGE) {
    throw httpError.badRequest(m(`Maksimal ${MAX_FILES_PER_MESSAGE} lampiran per pesan.`, `At most ${MAX_FILES_PER_MESSAGE} attachments per message.`));
  }
  const rows = all<AttachmentRow>(`SELECT * FROM support_attachments WHERE id IN (${unique.map(() => '?').join(',')}) AND user_id = ? AND message_id IS NULL`, ...unique, userId);
  if (rows.length !== unique.length) throw httpError.badRequest(m('Salah satu lampiran tidak ditemukan atau sudah dipakai.', 'One of the attachments was not found or is already in use.'));
  for (const r of rows) run('UPDATE support_attachments SET ticket_id = ?, message_id = ? WHERE id = ?', ticketId, messageId, r.id);
  return rows;
}

/** Validate attachment ids before any write happens (so a bad id cannot leave a half-created ticket behind). */
export function assertClaimable(ids: number[], userId: number) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  if (unique.length > MAX_FILES_PER_MESSAGE) throw httpError.badRequest(m(`Maksimal ${MAX_FILES_PER_MESSAGE} lampiran per pesan.`, `At most ${MAX_FILES_PER_MESSAGE} attachments per message.`));
  const n = scalar(`SELECT COUNT(*) FROM support_attachments WHERE id IN (${unique.map(() => '?').join(',')}) AND user_id = ? AND message_id IS NULL`, ...unique, userId);
  if (Number(n) !== unique.length) throw httpError.badRequest(m('Salah satu lampiran tidak ditemukan atau sudah dipakai.', 'One of the attachments was not found or is already in use.'));
}

/** Remove uploads that were never attached to a message (older than `hours`) plus stray files without a row. */
export function cleanupOrphans(hours = 24): number {
  const cutoff = sqlDate(new Date(Date.now() - hours * 3600_000));
  const rows = all<AttachmentRow>('SELECT * FROM support_attachments WHERE message_id IS NULL AND created_at < ?', cutoff);
  removeAttachmentFiles(rows);
  run('DELETE FROM support_attachments WHERE message_id IS NULL AND created_at < ?', cutoff);
  let stray = 0;
  try {
    const known = new Set(all<{ stored_name: string }>('SELECT stored_name FROM support_attachments').map((r) => r.stored_name));
    for (const f of readdirSync(ATTACH_DIR)) {
      if (known.has(f)) continue;
      const age = Date.now() - statSync(path.join(ATTACH_DIR, f)).mtimeMs;
      if (age > hours * 3600_000) {
        removeStored(f);
        stray++;
      }
    }
  } catch {
    /* directory not created yet */
  }
  return rows.length + stray;
}

function contentDisposition(name: string, inline: boolean): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

export function registerAttachmentRoutes(app: FastifyInstance) {
  app.get('/support/attachment-rules', async (req) => {
    requireUser(req);
    return { max_bytes: MAX_ATTACHMENT_BYTES, max_per_message: MAX_FILES_PER_MESSAGE, extensions: ALLOWED_EXTENSIONS };
  });

  app.post('/support/attachments', async (req, reply) => {
    const user = requireUser(req);
    if (!req.isMultipart()) throw httpError.badRequest(m('Kirim berkas dengan multipart/form-data (kolom "file").', 'Send the file as multipart/form-data (field "file").'));
    if (Number(scalar('SELECT COUNT(*) FROM support_attachments WHERE user_id = ? AND message_id IS NULL', user.id)) >= MAX_ORPHANS_PER_USER) {
      throw httpError.tooMany(m('Terlalu banyak lampiran yang belum dikirim. Kirim pesan Anda atau hapus lampiran yang tidak dipakai.', 'Too many unsent attachments. Send your message or remove unused attachments.'));
    }
    const part = await (req as any).file({ limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1 } });
    if (!part) throw httpError.badRequest(m('Berkas belum dipilih.', 'No file was selected.'));
    const filename = cleanFilename(String(part.filename ?? ''));
    const ext = path.extname(filename).slice(1).toLowerCase();
    const type = TYPES[ext];
    if (!filename || !type) {
      part.file.resume();
      throw httpError.badRequest(m(`Jenis berkas tidak diizinkan. Yang boleh: ${ALLOWED_EXTENSIONS.join(', ')}.`, `This file type is not allowed. Allowed: ${ALLOWED_EXTENSIONS.join(', ')}.`));
    }
    mkdirSync(ATTACH_DIR, { recursive: true, mode: 0o700 });
    const stored = randomBytes(24).toString('hex');
    const file = path.join(ATTACH_DIR, stored);
    try {
      await pipeline(part.file, createWriteStream(file, { mode: 0o600 }));
      if (part.file.truncated) throw httpError.badRequest(m('Ukuran berkas melebihi batas 10 MB.', 'The file is larger than the 10 MB limit.'));
      const size = statSync(file).size;
      if (!size) throw httpError.badRequest(m('Berkas kosong.', 'The file is empty.'));
      const fh = await open(file, 'r');
      const head = Buffer.alloc(8192);
      const { bytesRead } = await fh.read(head, 0, 8192, 0).finally(() => fh.close());
      if (!sniffOk(type.kind, head.subarray(0, bytesRead))) {
        throw httpError.badRequest(m(`Isi berkas tidak cocok dengan ekstensi .${ext}.`, `The file content does not match the .${ext} extension.`));
      }
      await scanFile(file);
      const hash = createHash('sha256');
      await pipeline(createReadStream(file), hash);
      const id = insert('support_attachments', { user_id: user.id, filename, mime: type.mime, size, stored_name: stored, sha256: hash.digest('hex') });
      audit(req, 'support.attachment.upload', { target: filename, details: { id, size } });
      reply.code(201);
      return attachmentView(get<AttachmentRow>('SELECT * FROM support_attachments WHERE id = ?', id)!);
    } catch (e) {
      removeStored(stored);
      throw e;
    }
  });

  app.delete('/support/attachments/:id', async (req) => {
    const user = requireUser(req);
    const row = get<AttachmentRow>('SELECT * FROM support_attachments WHERE id = ? AND user_id = ? AND message_id IS NULL', Number((req.params as any).id), user.id);
    if (!row) throw httpError.notFound(m('Lampiran tidak ditemukan.', 'Attachment not found.'));
    removeStored(row.stored_name);
    run('DELETE FROM support_attachments WHERE id = ?', row.id);
    audit(req, 'support.attachment.delete', { target: row.filename });
    return { ok: true };
  });

  app.get('/support/attachments/:id/download', async (req, reply) => {
    const user = requireUser(req);
    const id = Number((req.params as any).id);
    const row = Number.isInteger(id) ? get<AttachmentRow>('SELECT * FROM support_attachments WHERE id = ?', id) : undefined;
    const notFound = httpError.notFound(m('Lampiran tidak ditemukan.', 'Attachment not found.'));
    if (!row) throw notFound;
    if (!row.message_id) {
      if (row.user_id !== user.id) throw notFound; // not sent yet: only the uploader
    } else {
      const scope = requestScope(req, user);
      const msg = get<{ is_internal: number; requester_id: number }>(
        `SELECT sm.is_internal, t.user_id AS requester_id FROM support_messages sm JOIN support_tickets t ON t.id = sm.ticket_id JOIN users tu ON tu.id = t.user_id LEFT JOIN accounts a ON a.id = t.account_id
         WHERE sm.id = ? AND ${scope.where}`,
        row.message_id, ...scope.params,
      );
      const handler = canHandle(user) && (user.role === 'super_admin' || msg?.requester_id !== user.id);
      if (!msg || (msg.is_internal && !handler)) throw notFound;
    }
    const ext = path.extname(row.filename).slice(1).toLowerCase();
    const kind = TYPES[ext]?.kind;
    const inline = (req.query as any).inline === '1' && !!kind && INLINE_KINDS.has(kind);
    let size: number;
    try {
      size = statSync(path.join(ATTACH_DIR, row.stored_name)).size;
    } catch {
      throw httpError.notFound(m('Berkas lampiran sudah tidak ada di server.', 'The attachment file no longer exists on the server.'));
    }
    reply
      .header('content-type', inline ? row.mime : 'application/octet-stream')
      .header('content-length', size)
      .header('content-disposition', contentDisposition(row.filename, inline))
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'private, no-store');
    return reply.send(createReadStream(path.join(ATTACH_DIR, row.stored_name)));
  });
}
