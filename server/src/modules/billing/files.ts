/**
 * Uploads of the billing module: payment proofs and the QRIS image. Files live under <dataDir>/billing/
 * (mode 0700, never inside a web root, never served by nginx) and are only streamed through authorised routes.
 */
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, rmSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../../config.ts';
import { httpError } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import { m } from './util.ts';

export const PROOF_DIR = path.join(config.dataDir, 'billing', 'proofs');
export const QRIS_DIR = path.join(config.dataDir, 'billing', 'qris');
export const MAX_PROOF_BYTES = 5 * 1024 * 1024;
export const MAX_QRIS_BYTES = 2 * 1024 * 1024;

type Kind = 'png' | 'jpg' | 'webp' | 'pdf';
const TYPES: Record<string, { mime: string; kind: Kind }> = {
  png: { mime: 'image/png', kind: 'png' },
  jpg: { mime: 'image/jpeg', kind: 'jpg' },
  jpeg: { mime: 'image/jpeg', kind: 'jpg' },
  webp: { mime: 'image/webp', kind: 'webp' },
  pdf: { mime: 'application/pdf', kind: 'pdf' },
};
export const PROOF_EXTENSIONS = Object.keys(TYPES);
export const QRIS_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'];

function sniffOk(kind: Kind, head: Buffer): boolean {
  const starts = (...b: number[]) => b.every((x, i) => head[i] === x);
  switch (kind) {
    case 'png': return starts(0x89, 0x50, 0x4e, 0x47);
    case 'jpg': return starts(0xff, 0xd8, 0xff);
    case 'webp': return head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP';
    case 'pdf': return head.subarray(0, 1024).includes('%PDF');
  }
}

export function cleanFilename(raw: string): string {
  const base = (raw.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim().replace(/^\.+/, '');
  if (base.length <= 120) return base;
  const ext = path.extname(base);
  return base.slice(0, 120 - ext.length) + ext;
}

export interface StoredUpload {
  stored: string;
  name: string;
  mime: string;
  size: number;
}
export interface MultipartResult {
  fields: Record<string, string>;
  file: StoredUpload | null;
}

/** Read a multipart body: text fields + at most one file (field "file") written to `dir` after type + content checks. */
export async function readMultipart(
  req: FastifyRequest,
  opts: { dir: string; maxBytes: number; extensions: string[]; prefix?: string },
): Promise<MultipartResult> {
  if (!req.isMultipart()) {
    throw httpError.badRequest(m('Kirim data dengan multipart/form-data (berkas pada kolom "file").', 'Send the data as multipart/form-data (file in field "file").'));
  }
  mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
  const fields: Record<string, string> = {};
  let file: StoredUpload | null = null;
  let stray: string | null = null;
  const discard = () => {
    if (stray) rmSync(stray, { force: true });
    if (file) rmSync(path.join(opts.dir, file.stored), { force: true });
  };
  try {
    for await (const part of (req as any).parts({ limits: { fileSize: opts.maxBytes, files: 1, fields: 20, fieldSize: 4096 } })) {
      if (part.type !== 'file') {
        fields[part.fieldname] = String(part.value ?? '');
        continue;
      }
      if (part.fieldname !== 'file' || file) {
        part.file.resume();
        continue;
      }
      const name = cleanFilename(String(part.filename ?? ''));
      const ext = path.extname(name).slice(1).toLowerCase();
      const type = opts.extensions.includes(ext) ? TYPES[ext] : undefined;
      if (!name || !type) {
        part.file.resume();
        throw httpError.badRequest(m(`Jenis berkas tidak diizinkan. Yang boleh: ${opts.extensions.join(', ')}.`, `This file type is not allowed. Allowed: ${opts.extensions.join(', ')}.`));
      }
      const stored = `${opts.prefix ?? ''}${randomBytes(20).toString('hex')}.${type.kind === 'jpg' ? 'jpg' : ext}`;
      const target = path.join(opts.dir, stored);
      stray = target;
      await pipeline(part.file, createWriteStream(target, { mode: 0o600 }));
      if (part.file.truncated) {
        throw httpError.badRequest(m(`Ukuran berkas melebihi batas ${Math.round(opts.maxBytes / 1048576)} MB.`, `The file is larger than the ${Math.round(opts.maxBytes / 1048576)} MB limit.`));
      }
      const size = statSync(target).size;
      if (!size) throw httpError.badRequest(m('Berkas kosong.', 'The file is empty.'));
      const fh = await open(target, 'r');
      const head = Buffer.alloc(2048);
      const { bytesRead } = await fh.read(head, 0, 2048, 0).finally(() => fh.close());
      if (!sniffOk(type.kind, head.subarray(0, bytesRead))) {
        throw httpError.badRequest(m(`Isi berkas tidak cocok dengan ekstensi .${ext}.`, `The file content does not match the .${ext} extension.`));
      }
      await scanFile(target);
      file = { stored, name, mime: type.mime, size };
      stray = null;
    }
  } catch (e) {
    discard();
    throw e;
  }
  return { fields, file };
}

async function scanFile(file: string): Promise<void> {
  if (!(await sys.which('clamdscan'))) return;
  const res = await sys.exec('clamdscan', ['--no-summary', '--fdpass', '--', file], { allowFail: true, simulate: () => ({ code: 0, stdout: `${file}: OK\n` }) });
  if (res.code === 1) {
    rmSync(file, { force: true });
    throw httpError.badRequest(m('Berkas ditolak karena terdeteksi mengandung virus.', 'The file was rejected because a virus was detected.'));
  }
}

export const removeStored = (dir: string, stored: string | null | undefined) => {
  if (!stored || stored !== path.basename(stored)) return;
  rmSync(path.join(dir, stored), { force: true });
};

/** Stream a stored file as an attachment/inline image with locked-down headers. */
export function sendStored(reply: FastifyReply, dir: string, stored: string, name: string, mime: string, inline: boolean) {
  if (stored !== path.basename(stored)) throw httpError.notFound();
  const file = path.join(dir, stored);
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    throw httpError.notFound(m('Berkas sudah tidak ada di server.', 'The file no longer exists on the server.'));
  }
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  reply
    .header('content-type', inline ? mime : 'application/octet-stream')
    .header('content-length', size)
    .header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`)
    .header('x-content-type-options', 'nosniff')
    .header('content-security-policy', "default-src 'none'; sandbox")
    .header('cache-control', 'private, no-store');
  return reply.send(createReadStream(file));
}
