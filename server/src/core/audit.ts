/**
 * Audit trail. Call audit() after every state-changing action:
 *   audit(req, 'email.account.create', { accountId: acc.id, target: 'info@site.com' })
 */
import type { FastifyRequest } from 'fastify';
import { insert } from './db.ts';

export interface AuditOptions {
  accountId?: number | null;
  target?: string | null;
  details?: Record<string, unknown>;
}

const SECRET_KEYS = /pass(word)?|secret|token|key|pem|private/i;

function scrub(details: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!details) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(details)) out[k] = SECRET_KEYS.test(k) ? '[redacted]' : v;
  return out;
}

export function audit(req: FastifyRequest | null, action: string, opts: AuditOptions = {}) {
  const user = (req as any)?.user;
  const session = (req as any)?.session;
  try {
    insert('audit_log', {
      user_id: user?.id ?? null,
      username: user?.username ?? 'system',
      impersonator_id: session?.impersonator_id ?? null,
      account_id: opts.accountId ?? null,
      action,
      target: opts.target ?? null,
      details: scrub(opts.details),
      ip: req?.ip ?? null,
    });
  } catch (err) {
    console.error('audit failed', err);
  }
}

/** Audit entry written by background code (jobs, timers). */
export function auditSystem(action: string, opts: AuditOptions = {}) {
  audit(null, action, opts);
}
