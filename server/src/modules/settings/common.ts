/** Small helpers shared by the settings module files. */
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { get } from '../../core/db.ts';
import { localeOf, parse, pickMsg, type Msg } from '../../core/http.ts';

export const m = (id: string, en: string): { id: string; en: string } => ({ id, en });
export const tr = (req: FastifyRequest, msg: Msg) => pickMsg(msg, localeOf(req));

export function tableExists(name: string): boolean {
  return !!get("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?", name);
}

/** YYYY-MM-DD */
const DAY_MSG = 'Format tanggal harus YYYY-MM-DD. / Date must be YYYY-MM-DD.';
export const zDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: DAY_MSG })
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, { message: DAY_MSG });

export function dayStart(day: string): string {
  return `${day} 00:00:00`;
}
export function dayEnd(day: string): string {
  return `${day} 23:59:59`;
}

const SECRET_KEY = /pass(word)?|secret|token|private|api[_-]?key|authorization|cookie|credential/i;

/** Deep copy that hides values of secret-looking keys (job payloads, command args, exports). */
export function redact<T>(value: T, depth = 0): T {
  if (depth > 8) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? '[redacted]' : redact(v, depth + 1);
    return out as T;
  }
  return value;
}

/** Mask `--password=xyz` style arguments in a stored command line. */
export function redactArgs(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (/^--?[\w-]*(pass(word)?|secret|token|key)[\w-]*=/i.test(a)) out.push(a.replace(/=.*/s, '=[redacted]'));
    else out.push(a);
    if (/^--?[\w-]*(pass(word)?|secret|token)$/i.test(a) && i + 1 < args.length) {
      out.push('[redacted]');
      i++;
    }
  }
  return out;
}

/** Quote a command line for display only (never executed). */
export function commandLine(cmd: string, args: string[]): string {
  return [cmd, ...args.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : JSON.stringify(a)))].join(' ');
}

function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  // CSV / spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 CSV with a UTF-8 BOM so Excel opens Indonesian text correctly. */
export function toCsv(headers: string[], rows: unknown[][]): string {
  return `\uFEFF${[headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function truncate(text: string | null | undefined, max: number): string {
  const s = text ?? '';
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export function clean(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
}

export const zText = (max: number, min = 0) =>
  z
    .string()
    .transform(clean)
    .pipe(z.string().min(min).max(max));

export const zPage = {
  page: z.coerce.number().int().min(1).max(100000).default(1),
  perPage: z.coerce.number().int().min(1).max(200).default(25),
};

export function pageMeta(total: number, page: number, perPage: number) {
  return { total, page, perPage, pages: Math.max(1, Math.ceil(total / perPage)) };
}

const zIdParams = z.object({ id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) });
/** Validated numeric `:id` route parameter (400 on anything else). */
export function idParam(req: FastifyRequest): number {
  return parse(zIdParams, req.params, req).id;
}

export function bool(v: unknown): boolean {
  return v === true || v === 1 || v === '1' || v === 'true';
}
