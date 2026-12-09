import type { FastifyRequest } from 'fastify';
import { HttpError, localeOf, pickMsg } from '../../core/http.ts';
import type { Bi } from './catalog.ts';

/** 400 with per-field messages in the same shape core `parse()` produces. */
export function validationError(req: FastifyRequest, errors: Record<string, Bi>, extra: Record<string, unknown> = {}) {
  const locale = localeOf(req);
  const fields = Object.fromEntries(Object.entries(errors).map(([k, m]) => [k, pickMsg(m, locale)]));
  return new HttpError(400, 'validation', { id: 'Periksa kembali data yang Anda isi.', en: 'Please check the highlighted fields.' }, { fields, ...extra });
}
