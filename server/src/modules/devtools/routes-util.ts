/** devtools — small helpers shared by the route files. */
import type { FastifyRequest } from 'fastify';
import { httpError } from '../../core/http.ts';
import { getJob, serializeJob, type JobRow } from '../../core/jobs.ts';

/** Numeric route parameter; anything else answers 404 (never leaks whether an id exists). */
export function pid(req: FastifyRequest, name = 'id'): number {
  const n = Number((req.params as Record<string, string>)[name]);
  if (!Number.isInteger(n) || n <= 0) throw httpError.notFound();
  return n;
}

export function jobBody(id: number) {
  return serializeJob(getJob(id) as JobRow);
}

export const flag = (v: unknown, fallback = false): boolean => (v === undefined ? fallback : v === true || v === 1 || v === '1' || v === 'true');

/** Query string value as clamped integer. */
export function intQuery(v: unknown, def: number, min: number, max: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : def;
}

export function clientIp(req: FastifyRequest): string {
  return String(req.ip ?? '');
}
