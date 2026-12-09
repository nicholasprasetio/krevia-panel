/**
 * HTTP helpers: typed errors, bilingual messages, request validation.
 *
 * Every user-facing message is bilingual: pass either a plain string (used for both
 * languages) or { id: 'Bahasa Indonesia', en: 'English' }. The response picks the
 * language of the logged-in user (or the Accept-Language header).
 */
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

export type Msg = string | { id: string; en: string };
export type Locale = 'id' | 'en';

export class HttpError extends Error {
  status: number;
  code: string;
  msg: Msg;
  details?: unknown;
  constructor(status: number, code: string, msg: Msg, details?: unknown) {
    super(typeof msg === 'string' ? msg : msg.en);
    this.status = status;
    this.code = code;
    this.msg = msg;
    this.details = details;
  }
}

export const httpError = {
  badRequest: (msg: Msg, details?: unknown) => new HttpError(400, 'bad_request', msg, details),
  unauthorized: (msg: Msg = { id: 'Silakan masuk terlebih dahulu.', en: 'Please sign in first.' }) =>
    new HttpError(401, 'unauthorized', msg),
  forbidden: (msg: Msg = { id: 'Anda tidak memiliki akses untuk tindakan ini.', en: 'You do not have permission to do this.' }) =>
    new HttpError(403, 'forbidden', msg),
  notFound: (msg: Msg = { id: 'Data tidak ditemukan.', en: 'Not found.' }) => new HttpError(404, 'not_found', msg),
  conflict: (msg: Msg, details?: unknown) => new HttpError(409, 'conflict', msg, details),
  /** 400 `validation` for a rule zod cannot express: `fields` is keyed by the request's input name; each message may be bilingual and is localized by the error handler. */
  validation: (fields: Record<string, Msg>, msg: Msg = { id: 'Periksa kembali data yang Anda isi.', en: 'Please check the highlighted fields.' }) =>
    new HttpError(400, 'validation', msg, { fields }),
  limit: (msg: Msg) => new HttpError(403, 'limit_reached', msg),
  suspended: (msg: Msg = { id: 'Akun hosting ini sedang ditangguhkan. Hubungi penyedia layanan Anda.', en: 'This hosting account is suspended. Please contact your provider.' }) =>
    new HttpError(423, 'account_suspended', msg),
  featureDisabled: (msg: Msg = { id: 'Fitur ini tidak tersedia di paket hosting Anda.', en: 'This feature is not available in your hosting package.' }) =>
    new HttpError(403, 'feature_disabled', msg),
  tooMany: (msg: Msg = { id: 'Terlalu banyak percobaan. Coba lagi nanti.', en: 'Too many attempts. Please try again later.' }) =>
    new HttpError(429, 'too_many_requests', msg),
  server: (msg: Msg, details?: unknown) => new HttpError(500, 'server_error', msg, details),
};
// Short aliases
export const badRequest = httpError.badRequest;
export const forbidden = httpError.forbidden;
export const notFound = httpError.notFound;
export const conflict = httpError.conflict;

export function pickMsg(msg: Msg, locale: Locale): string {
  return typeof msg === 'string' ? msg : (msg[locale] ?? msg.en);
}

/**
 * Response language. The web client (x-kp-client header) sends its current UI language as
 * Accept-Language, which wins so messages always match the screen (the device language can differ
 * from the saved profile). Otherwise: the user's profile locale, then Accept-Language, then 'id'.
 */
export function localeOf(req?: FastifyRequest | null): Locale {
  const header = String(req?.headers?.['accept-language'] ?? '').toLowerCase();
  const headerLocale: Locale | null = header.startsWith('en') ? 'en' : header.startsWith('id') ? 'id' : null;
  if (headerLocale && req?.headers?.['x-kp-client']) return headerLocale;
  const userLocale = (req as any)?.user?.locale;
  if (userLocale === 'en' || userLocale === 'id') return userLocale;
  return headerLocale ?? 'id';
}

const zodId = z.locales.id();
const zodEn = z.locales.en();

type ZodIssueLike = {
  code?: string;
  origin?: string;
  expected?: string;
  input?: unknown;
  maximum?: number | bigint | Date;
  minimum?: number | bigint | Date;
  inclusive?: boolean;
  exact?: boolean;
  values?: unknown[];
};

function fmtBound(v: number | bigint | Date | undefined, locale: Locale): string {
  if (v instanceof Date) return v.toLocaleDateString(locale === 'id' ? 'id-ID' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' });
  if (typeof v === 'number' || typeof v === 'bigint') return v.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US');
  return String(v);
}

/**
 * Natural Indonesian / English messages for the generic zod issues users actually see
 * (numeric bounds, text length, list size, wrong or missing type, enum choice). Everything else
 * falls back to zod's built-in locale. Explicit `message`s on a schema still win (zod applies them first).
 */
export function zodMessage(issue: ZodIssueLike, locale: Locale): string | undefined {
  const L = (id: string, en: string) => (locale === 'id' ? id : en);
  const missing = issue.input === undefined || issue.input === null;
  switch (issue.code) {
    case 'too_big':
    case 'too_small': {
      const big = issue.code === 'too_big';
      const raw = big ? issue.maximum : issue.minimum;
      const n = fmtBound(raw, locale);
      const count = typeof raw === 'number' ? raw : Number(raw);
      const inclusive = issue.inclusive !== false;
      switch (issue.origin) {
        case 'number':
        case 'int':
        case 'bigint':
          if (big) return inclusive ? L(`Maksimal ${n}`, `Must be ${n} or less`) : L(`Harus kurang dari ${n}`, `Must be less than ${n}`);
          return inclusive ? L(`Minimal ${n}`, `Must be ${n} or more`) : L(`Harus lebih dari ${n}`, `Must be more than ${n}`);
        case 'string': {
          const chars = L('karakter', count === 1 ? 'character' : 'characters');
          if (issue.exact) return L(`Harus tepat ${n} ${chars}`, `Must be exactly ${n} ${chars}`);
          if (big) return L(`Maksimal ${n} ${chars}`, `At most ${n} ${chars}`);
          if (count <= 1 && inclusive) return L('Wajib diisi', 'Required');
          return L(`Minimal ${n} ${chars}`, `At least ${n} ${chars}`);
        }
        case 'array':
        case 'set':
        case 'file': {
          const items = issue.origin === 'file' ? L('byte', count === 1 ? 'byte' : 'bytes') : L('item', count === 1 ? 'item' : 'items');
          if (issue.exact) return L(`Harus tepat ${n} ${items}`, `Must have exactly ${n} ${items}`);
          if (big) return L(`Maksimal ${n} ${items}`, `At most ${n} ${items}`);
          if (count <= 1 && inclusive) return L('Isi minimal satu', 'Add at least one');
          return L(`Minimal ${n} ${items}`, `At least ${n} ${items}`);
        }
        case 'date':
          return big ? L(`Tanggal paling lambat ${n}`, `Date must be on or before ${n}`) : L(`Tanggal paling awal ${n}`, `Date must be on or after ${n}`);
      }
      return undefined;
    }
    case 'invalid_type': {
      if (missing) return L('Wajib diisi', 'Required');
      switch (issue.expected) {
        case 'number':
          return L('Harus berupa angka', 'Must be a number');
        case 'int':
          return L('Harus berupa bilangan bulat', 'Must be a whole number');
        case 'bigint':
          return L('Harus berupa bilangan bulat', 'Must be a whole number');
        case 'string':
          return L('Harus berupa teks', 'Must be text');
        case 'boolean':
          return L('Harus bernilai ya atau tidak', 'Must be true or false');
        case 'array':
          return L('Harus berupa daftar', 'Must be a list');
        case 'object':
        case 'record':
          return L('Format data tidak valid', 'Invalid data format');
        case 'date':
          return L('Tanggal tidak valid', 'Invalid date');
      }
      return L('Jenis isian tidak valid', 'Invalid value type');
    }
    case 'invalid_value': {
      const vals = (issue.values ?? []).map((v) => String(v));
      if (!vals.length) return undefined;
      if (vals.length === 1) return L(`Harus bernilai ${vals[0]}`, `Must be ${vals[0]}`);
      if (vals.length <= 8) return L(`Pilih salah satu: ${vals.join(', ')}`, `Choose one of: ${vals.join(', ')}`);
      return L('Pilihan tidak valid', 'Invalid option');
    }
  }
  return undefined;
}

const zodLocaleError = (locale: Locale) => {
  const base = (locale === 'id' ? zodId : zodEn).localeError as (issue: any) => any;
  return (issue: any) => zodMessage(issue, locale) ?? base(issue);
};
const zodErrorMaps: Record<Locale, (issue: any) => any> = { id: zodLocaleError('id'), en: zodLocaleError('en') };

/**
 * Custom validation messages (core/validators.ts, module refines) are written bilingually as
 * "Indonesia / English". Return only the half for `locale`; messages without exactly one
 * " / " separator are returned unchanged.
 */
export function localizeBilingual(message: string, locale: Locale): string {
  const parts = message.split(' / ');
  if (parts.length !== 2 || !parts[0]!.trim() || !parts[1]!.trim()) return message;
  return (locale === 'en' ? parts[1]! : parts[0]!).trim();
}

/**
 * Validate `data` with a zod schema. Throws a 400 HttpError with per-field messages:
 *   { error: { code: 'validation', message, fields: { 'path.to.field': 'message' } } }
 * Bilingual "Indonesia / English" issue messages are reduced to the request locale (localeOf(req)).
 */
export function parse<S extends z.ZodType>(schema: S, data: unknown, req?: FastifyRequest): z.infer<S> {
  const locale = localeOf(req);
  const result = schema.safeParse(data ?? {}, { error: zodErrorMaps[locale] as any });
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.join('.') || '_';
    if (!fields[key]) fields[key] = localizeBilingual(issue.message, locale);
  }
  throw new HttpError(
    400,
    'validation',
    { id: 'Periksa kembali data yang Anda isi.', en: 'Please check the highlighted fields.' },
    { fields },
  );
}

/** Fastify error handler producing a consistent JSON shape. */
export function errorHandler(error: FastifyError | HttpError | Error, req: FastifyRequest, reply: FastifyReply) {
  const locale = localeOf(req);
  if (error instanceof HttpError) {
    const body: any = { error: { code: error.code, message: pickMsg(error.msg, locale) } };
    if (error.details && typeof error.details === 'object') Object.assign(body.error, error.details);
    if (error.code === 'validation' && body.error.fields && typeof body.error.fields === 'object') {
      body.error.fields = Object.fromEntries(Object.entries(body.error.fields as Record<string, Msg>).map(([k, v]) => [k, pickMsg(v, locale)]));
    }
    else if (error.details !== undefined) body.error.details = error.details;
    return reply.status(error.status).send(body);
  }
  const fe = error as FastifyError;
  if (fe.validation) {
    return reply.status(400).send({ error: { code: 'validation', message: fe.message } });
  }
  if (fe.statusCode && fe.statusCode < 500) {
    return reply.status(fe.statusCode).send({ error: { code: fe.code ?? 'error', message: fe.message } });
  }
  req.log.error({ err: error }, 'Unhandled error');
  return reply.status(500).send({
    error: {
      code: 'server_error',
      message: pickMsg({ id: 'Terjadi kesalahan pada server. Silakan coba lagi.', en: 'Something went wrong on the server. Please try again.' }, locale),
      ...(process.env.NODE_ENV !== 'production' ? { debug: error.message } : {}),
    },
  });
}

/** Read pagination/sort/search query params in one place. */
export function listQuery(req: FastifyRequest) {
  const q = (req.query ?? {}) as Record<string, string | undefined>;
  return {
    page: Math.max(1, Number(q.page) || 1),
    perPage: Math.min(200, Math.max(1, Number(q.perPage ?? q.per_page) || 25)),
    search: (q.search ?? q.q ?? '').trim(),
    sort: q.sort ?? '',
    order: ((q.order ?? 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC') as 'ASC' | 'DESC',
    status: q.status ?? '',
  };
}

/** Escape a user search term for SQL LIKE (use with ESCAPE '\\'). */
export function likeTerm(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Pick a whitelisted sort column (returns the SQL expression). */
export function sortColumn(sort: string, allowed: Record<string, string>, fallback: string): string {
  return allowed[sort] ?? fallback;
}
