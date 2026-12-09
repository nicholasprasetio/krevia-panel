/** Route helpers shared by the email route files. */
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { loadAccount } from '../../core/auth.ts';
import { get, run, scalar } from '../../core/db.ts';
import { HttpError, httpError, localeOf, parse as coreParse } from '../../core/http.ts';
import type { AccountRow } from '../../core/types.ts';
import { accountLimits } from '../../core/features.ts';
import { DEFAULT_QUOTA_MB, pct, usageMb, type MailboxRow } from './common.ts';
import { loadServerTimezone, rebuildMaps } from './provision.ts';

export const zId = z.coerce.number().int().positive();

/**
 * core `parse` + localisation of bilingual custom issue messages written as "Indonesia / English"
 * (used by this module and core validators), so a field error never shows both languages at once.
 */
export function parse<S extends z.ZodType>(schema: S, data: unknown, req?: FastifyRequest): z.infer<S> {
  try {
    return coreParse(schema, data, req);
  } catch (e) {
    const fields = (e instanceof HttpError ? (e.details as { fields?: Record<string, string> } | undefined)?.fields : undefined);
    if (fields) {
      const en = localeOf(req) === 'en';
      for (const [k, v] of Object.entries(fields)) {
        const parts = typeof v === 'string' ? v.split(' / ') : [];
        if (parts.length === 2) fields[k] = (en ? parts[1] : parts[0]).trim();
      }
    }
    throw e;
  }
}

/** Hosting account of the request (404 when the caller may not see it, 423 on writes when suspended). */
export function accountFor(req: FastifyRequest, feature: string, write = false): AccountRow {
  return loadAccount(req, (req.params as { accountId: string }).accountId, { feature, write });
}

export function paramId(req: FastifyRequest, name = 'id'): number {
  const n = Number((req.params as Record<string, string>)[name]);
  if (!Number.isInteger(n) || n <= 0) throw httpError.notFound();
  return n;
}

/**
 * Apply the live configuration; when that fails (files are already rolled back by provision.ts)
 * run `undo` so the database matches the files again, then rethrow.
 */
export async function commit<T = unknown>(undo: () => void | Promise<void>, apply: () => Promise<T> = rebuildMaps as () => Promise<T>): Promise<T> {
  try {
    return await apply();
  } catch (e) {
    try {
      await undo();
    } catch {
      /* the original error matters more */
    }
    throw e;
  }
}

/** Put a row back exactly as it was (UPDATE when it still exists, INSERT when it was deleted) — used by undo callbacks. */
export function reinsert(table: string, row: Record<string, unknown>) {
  const cols = Object.keys(row).filter((c) => c !== 'id');
  const vals = cols.map((c) => row[c]) as never[];
  const res = run(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...vals, row.id as never);
  if (res.changes === 0) {
    const all = ['id', ...cols];
    run(`INSERT INTO ${table} (${all.join(', ')}) VALUES (${all.map(() => '?').join(', ')})`, row.id as never, ...vals);
  }
}

export function mailboxOf(account: Pick<AccountRow, 'id'>, id: number): MailboxRow {
  const m = get<MailboxRow>('SELECT * FROM email_mailboxes WHERE id = ? AND account_id = ?', id, account.id);
  if (!m) throw httpError.notFound({ id: 'Kotak surat tidak ditemukan.', en: 'Mailbox not found.' });
  return m;
}

/** SQL columns that let mailboxView() skip its two per-row lookups on list pages (alias the mailbox table as `m`). */
export const MAILBOX_EXTRA_COLS = 'EXISTS(SELECT 1 FROM email_autoresponders r WHERE r.mailbox_id = m.id AND r.enabled = 1) AS has_ar, (SELECT COUNT(*) FROM email_filters f WHERE f.mailbox_id = m.id) AS filters_n';

export function mailboxView(m: MailboxRow & { has_ar?: number; filters_n?: number }) {
  return {
    id: m.id,
    address: m.address,
    local: m.local,
    domain: m.domain,
    domain_id: m.domain_id,
    quota_mb: m.quota_mb,
    usage_mb: usageMb(m.usage_bytes),
    usage_percent: pct(m.usage_bytes / 1048576, m.quota_mb),
    message_count: m.message_count,
    login_enabled: !!m.login_enabled,
    incoming_enabled: !!m.incoming_enabled,
    outgoing_enabled: !!m.outgoing_enabled,
    has_autoresponder: m.has_ar !== undefined ? !!m.has_ar : !!get('SELECT 1 FROM email_autoresponders WHERE mailbox_id = ? AND enabled = 1', m.id),
    filters_count: m.filters_n !== undefined ? Number(m.filters_n) : Number(scalar('SELECT COUNT(*) FROM email_filters WHERE mailbox_id = ?', m.id)),
    usage_updated_at: m.usage_updated_at,
    created_at: m.created_at,
    updated_at: m.updated_at,
  };
}

/** Per-mailbox quota rules of the package: `email_quota_mb` is the maximum (0 = unlimited). */
export function quotaRules(account: AccountRow): { cap: number; default: number } {
  const cap = accountLimits(account).email_quota_mb ?? 0;
  return { cap, default: cap > 0 ? Math.min(cap, DEFAULT_QUOTA_MB) : DEFAULT_QUOTA_MB };
}

export function assertQuota(account: AccountRow, quotaMb: number) {
  const { cap } = quotaRules(account);
  if (cap > 0 && (quotaMb === 0 || quotaMb > cap)) {
    throw httpError.badRequest({
      id: `Kuota kotak surat maksimal ${cap} MB sesuai paket hosting Anda.`,
      en: `The mailbox quota can be at most ${cap} MB on your hosting package.`,
    });
  }
}

/** 'YYYY-MM-DD HH:MM' (also accepts 'T' and seconds); null/'' -> null. */
export const zDateTime = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v, ctx) => {
    if (v === undefined || v === null || v.trim() === '') return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::\d{2})?$/.exec(v.trim());
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[3]) < 1 || Number(m[3]) > 31 || Number(m[4]) > 23 || Number(m[5]) > 59) {
      ctx.addIssue({ code: 'custom', message: 'Format tanggal dan jam: 2026-12-31 08:00. / Date-time format: 2026-12-31 08:00.' });
      return z.NEVER;
    }
    return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
  });

/** Current wall-clock time in the server timezone as 'YYYY-MM-DD HH:MM'. */
export function nowLocal(): string {
  return new Date().toLocaleString('sv-SE', { timeZone: loadServerTimezone() }).slice(0, 16);
}

export const zBoolish = z.preprocess((v) => (v === 'true' || v === '1' || v === 1 ? true : v === 'false' || v === '0' || v === 0 ? false : v), z.boolean());
