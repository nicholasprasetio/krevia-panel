/**
 * NicholAI integration — signed single sign-on link to https://nichol.ai.id (/sso/krevia).
 *
 * GET /api/integrations/nicholai/sso  (logged-in panel session only) -> 302 to a short-lived HMAC-signed NicholAI URL.
 * The shared secret is read from KREVIA_SSO_SECRET (/etc/krevia/krevia.env); it is never logged or sent to the browser.
 * Signature: hex HMAC-SHA256(secret, "v1\n"+email+"\n"+name+"\n"+ts+"\n"+nonce+"\n"+next), valid 120 s, nonce single use.
 */
import { createHmac, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../core/auth.ts';
import { HttpError } from '../core/http.ts';

const ORIGIN = (process.env.NICHOLAI_ORIGIN || 'https://nichol.ai.id').replace(/\/+$/, '');

export function signNicholaiLink(secret: string, user: { email: string; name: string }, next = '/', now = Date.now()): string {
  const p = {
    email: String(user.email || '').trim().toLowerCase(),
    name: String(user.name || '').slice(0, 80),
    ts: String(Math.floor(now / 1000)),
    nonce: randomBytes(16).toString('hex'),
    next,
  };
  const sig = createHmac('sha256', secret).update(['v1', p.email, p.name, p.ts, p.nonce, p.next].join('\n')).digest('hex');
  return ORIGIN + '/sso/krevia?' + new URLSearchParams({ ...p, sig }).toString();
}

export function registerNicholaiRoutes(app: FastifyInstance) {
  app.get('/api/integrations/nicholai/sso', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!req.user) return reply.redirect('/login', 302);
    const user = requireUser(req);
    if (req.apiToken) throw new HttpError(403, 'forbidden', { id: 'Hanya untuk sesi browser panel.', en: 'Browser panel sessions only.' });
    if (req.session?.impersonator_id)
      throw new HttpError(403, 'forbidden', { id: 'Tidak tersedia saat menyamar sebagai pengguna lain.', en: 'Not available while impersonating another user.' });
    if (String(req.headers['sec-fetch-site'] || '') === 'cross-site')
      throw new HttpError(403, 'forbidden', { id: 'Buka dari menu panel.', en: 'Open it from the panel menu.' });
    const secret = process.env.KREVIA_SSO_SECRET || '';
    if (secret.length < 32)
      throw new HttpError(503, 'not_configured', { id: 'Integrasi NicholAI belum dikonfigurasi.', en: 'The NicholAI integration is not configured.' });
    if (!/^[^@\s]{1,64}@[^@\s]{1,190}$/.test(String(user.email || '')))
      throw new HttpError(400, 'invalid_email', { id: 'Email akun panel tidak valid.', en: 'The panel account email is not valid.' });
    // Optional deep link into a NicholAI tool (?next=/tool/ssl-score). Same rule NicholAI applies to `next`:
    // a local path only, so the signed link can never be turned into an open redirect.
    const rawNext = (req.query as { next?: unknown } | undefined)?.next;
    const next = typeof rawNext === 'string' && rawNext ? rawNext : '/';
    if (!/^\/[A-Za-z0-9/_?=&%.-]{0,200}$/.test(next) || next.startsWith('//'))
      throw new HttpError(400, 'invalid_next', { id: 'Tujuan NicholAI tidak valid.', en: 'The NicholAI destination is not valid.' });
    const url = signNicholaiLink(secret, { email: user.email, name: user.name || user.username }, next);
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    return reply.redirect(url, 302);
  });
}
