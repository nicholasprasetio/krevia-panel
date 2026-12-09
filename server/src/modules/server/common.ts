/** Small helpers shared by the files of the server module. */
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { badRequest, localeOf, pickMsg, type Msg } from '../../core/http.ts';
import { sys } from '../../core/system.ts';

export const m = (id: string, en: string): { id: string; en: string } => ({ id, en });

export function fieldError(req: FastifyRequest | null, field: string, message: { id: string; en: string }): never {
  throw badRequest(m('Periksa kembali data yang Anda isi.', 'Please check the highlighted fields.'), {
    fields: { [field]: pickMsg(message, localeOf(req)) },
  });
}

/** Whole number in [min, max] with a friendly bilingual message ("Indonesia / English", localised by core `parse`). */
export function intIn(min: number, max: number) {
  const msg = `Isi angka bulat dari ${min} sampai ${max}. / Enter a whole number from ${min} to ${max}.`;
  return z.coerce.number({ error: msg }).int(msg).min(min, msg).max(max, msg);
}

export function tail(text: string, lines = 12): string {
  return text.trim().split('\n').slice(-lines).join('\n').slice(-1500);
}

export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export interface ManagedFile {
  path: string;
  content: string;
  mode?: number;
}

export interface ApplyResult {
  ok: boolean;
  output: string;
}

/**
 * Write config files, validate, and restore the previous content when validation fails.
 * Returns the validation result; the caller decides how to report a failure (files are already restored).
 */
export async function applyFiles(files: ManagedFile[], validate: () => Promise<ApplyResult>): Promise<ApplyResult> {
  const previous = new Map<string, string | null>();
  for (const f of files) previous.set(f.path, await sys.readFile(f.path));
  const restore = async () => {
    for (const f of files) {
      const old = previous.get(f.path) ?? null;
      if (old === null) await sys.remove(f.path).catch(() => {});
      else await sys.writeFile(f.path, old, { mode: f.mode ?? 0o644, mkdir: true }).catch(() => {});
    }
  };
  try {
    for (const f of files) await sys.writeFile(f.path, f.content, { mode: f.mode ?? 0o644, mkdir: true });
    const res = await validate();
    if (!res.ok) await restore();
    return res;
  } catch (err) {
    await restore();
    throw err;
  }
}

export const toMsg = (text: string): Msg => ({ id: text, en: text });

export function boolOf(v: unknown): boolean {
  return v === true || v === 1 || v === '1' || v === 'true';
}

const chains = new Map<string, Promise<unknown>>();

/** Run `fn` after every earlier call with the same key has settled (one writer per config file set). */
export function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const settled = next.catch(() => {});
  chains.set(key, settled);
  void settled.then(() => { if (chains.get(key) === settled) chains.delete(key); });
  return next;
}
