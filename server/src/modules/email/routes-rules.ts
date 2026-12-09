/** Hosting-area routes: forwarders, default address, routing, autoresponders and filters. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { all, get, insert, json, paginate, run, scalar, tx } from '../../core/db.ts';
import { assertLimit } from '../../core/features.ts';
import { httpError, likeTerm, listQuery } from '../../core/http.ts';
import type { DomainRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { zDomain, zEmail, zEmailLocal } from '../../core/validators.ts';
import {
  MAX_FILTERS_PER_MAILBOX, MAX_FORWARD_DESTINATIONS, accountMailDomains, addressTaken, addressTakenError, destinationsOf, effectiveRouting,
  mailDomainOrFail, type EmailDomainRow, type FilterRow, type ForwarderRow, type MailboxRow, type ResponderRow,
} from './common.ts';
import { accountFor, commit, mailboxOf, nowLocal, paramId, reinsert, zBoolish, zDateTime, zId, parse } from './helpers.ts';
import { loadServerTimezone, syncMailboxSieve } from './provision.ts';
import { detectRouting } from './routing.ts';
import { ACTION_TYPES, COND_FIELDS, COND_OPS, buildMailboxSieve, type FilterAction, type FilterCondition } from './sieve.ts';
import { ensureEmailDomain } from './service.ts';

const FOLDER_RE = /^[\p{L}\p{N}][\p{L}\p{N} _\-/]{0,98}$/u;

function wouldLoop(source: string, dests: string[], ignoreId?: number): boolean {
  const seen = new Set<string>();
  const stack = [...dests];
  while (stack.length) {
    const d = stack.pop()!.toLowerCase();
    if (d === source.toLowerCase()) return true;
    if (seen.has(d)) continue;
    seen.add(d);
    const f = get<ForwarderRow>('SELECT * FROM email_forwarders WHERE address = ? COLLATE NOCASE', d);
    if (f && f.id !== ignoreId) stack.push(...destinationsOf(f));
  }
  return false;
}

function forwarderView(f: ForwarderRow) {
  const dests = destinationsOf(f);
  const isDomain = f.local === '';
  return {
    id: f.id,
    type: isDomain ? 'domain' : 'address',
    source: f.address,
    domain: f.domain,
    local: f.local,
    destinations: isDomain ? [] : dests,
    target_domain: isDomain ? (dests[0] ?? '').replace(/^@/, '') : null,
    created_at: f.created_at,
  };
}

const forwarderCreate = z
  .object({
    type: z.enum(['address', 'domain']).default('address'),
    local: zEmailLocal.optional(),
    domain: zDomain,
    destinations: z.array(zEmail).min(1).max(MAX_FORWARD_DESTINATIONS).optional(),
    target_domain: zDomain.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'address') {
      if (!v.local) ctx.addIssue({ code: 'custom', path: ['local'], message: 'Nama alamat wajib diisi. / The address name is required.' });
      if (!v.destinations?.length) ctx.addIssue({ code: 'custom', path: ['destinations'], message: 'Isi minimal satu alamat tujuan. / Add at least one destination.' });
    } else if (!v.target_domain) ctx.addIssue({ code: 'custom', path: ['target_domain'], message: 'Domain tujuan wajib diisi. / The target domain is required.' });
    else if (v.target_domain === v.domain) ctx.addIssue({ code: 'custom', path: ['target_domain'], message: 'Domain tujuan harus berbeda. / The target domain must be different.' });
  });

const filterCondition = z
  .object({
    field: z.enum(COND_FIELDS as [string, ...string[]]),
    header: z.string().regex(/^[A-Za-z0-9-]{1,60}$/, 'Nama header hanya huruf, angka dan tanda minus. / Header names allow letters, digits and dashes only.').optional(),
    op: z.enum(COND_OPS as [string, ...string[]]),
    value: z.string().trim().min(1).max(500),
  })
  .superRefine((c, ctx) => {
    if (c.field === 'header' && !c.header) ctx.addIssue({ code: 'custom', path: ['header'], message: 'Nama header wajib diisi. / Header name is required.' });
    if (c.field === 'size') {
      if (c.op !== 'over' && c.op !== 'under') ctx.addIssue({ code: 'custom', path: ['op'], message: 'Ukuran memakai "lebih dari" atau "kurang dari". / Size uses over or under.' });
      if (!/^\d{1,9}$/.test(c.value)) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Ukuran dalam KB, angka saja. / Size in KB, digits only.' });
    } else if (c.op === 'over' || c.op === 'under') ctx.addIssue({ code: 'custom', path: ['op'], message: 'Operator ini hanya untuk ukuran. / This operator is only for size.' });
  });

const filterAction = z
  .object({ type: z.enum(ACTION_TYPES as [string, ...string[]]), value: z.string().trim().max(300).optional(), copy: zBoolish.optional() })
  .superRefine((a, ctx) => {
    if (a.type === 'fileinto' && !(a.value && FOLDER_RE.test(a.value) && !a.value.includes('//') && !a.value.endsWith('/'))) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'Nama folder tidak valid (huruf, angka, spasi, - _ dan / untuk subfolder). / Invalid folder name.' });
    }
    if (a.type === 'redirect' && !zEmail.safeParse(a.value).success) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Alamat tujuan tidak valid. / Invalid destination address.' });
    if (a.type === 'reject' && !a.value) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Pesan penolakan wajib diisi. / A rejection message is required.' });
  });

const filterFields = z.object({
  mailbox_id: zId,
  name: z.string().trim().min(1).max(80),
  match_mode: z.enum(['all', 'any']).default('all'),
  enabled: zBoolish.default(true),
  conditions: z.array(filterCondition).min(1).max(10),
  actions: z.array(filterAction).min(1).max(8),
});
const noRejectMix = (v: { actions: { type: string }[] }, ctx: z.RefinementCtx) => {
  if (v.actions.some((a) => a.type === 'reject') && v.actions.some((a) => a.type === 'fileinto' || a.type === 'redirect')) {
    ctx.addIssue({ code: 'custom', path: ['actions'], message: 'Tolak tidak dapat digabung dengan pindah folder atau teruskan. / Reject cannot be combined with move or redirect.' });
  }
};
const filterBody = filterFields.superRefine(noRejectMix);
const filterUpdate = filterFields.extend({ mailbox_id: zId.optional() }).superRefine(noRejectMix);

function normalizeActions(actions: z.infer<typeof filterAction>[]): FilterAction[] {
  return actions.map((a) => ({ type: a.type as FilterAction['type'], ...(a.value ? { value: a.value } : {}), ...(a.copy && (a.type === 'redirect' || a.type === 'fileinto') ? { copy: true } : {}) }));
}

const responderFields = z.object({
  mailbox_id: zId,
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(5000),
  interval_days: z.coerce.number().int().min(1).max(30).default(1),
  start_at: zDateTime,
  end_at: zDateTime,
  enabled: zBoolish.default(true),
});
const endAfterStart = (v: { start_at: string | null; end_at: string | null }) => !v.start_at || !v.end_at || v.end_at > v.start_at;
const endMsg = { path: ['end_at'], message: 'Waktu selesai harus setelah waktu mulai. / The end must be after the start.' };
const responderBody = responderFields.refine(endAfterStart, endMsg);
const responderUpdate = responderFields.extend({ mailbox_id: zId.optional() }).refine(endAfterStart, endMsg);

function responderStatus(r: ResponderRow): 'active' | 'scheduled' | 'expired' | 'disabled' {
  if (!r.enabled) return 'disabled';
  const now = nowLocal();
  if (r.start_at && now < r.start_at) return 'scheduled';
  if (r.end_at && now > r.end_at) return 'expired';
  return 'active';
}

export function registerRuleRoutes(app: FastifyInstance) {
  const base = '/accounts/:accountId/email';

  // -------------------------------------------------------------- forwarders
  app.get(`${base}/forwarders`, async (req) => {
    const account = accountFor(req, 'email_forwarders');
    const q = listQuery(req);
    const type = String((req.query as Record<string, string>).type ?? '');
    let sql = 'SELECT * FROM email_forwarders WHERE account_id = ?';
    const params: (string | number)[] = [account.id];
    if (q.search) {
      sql += " AND (address LIKE ? ESCAPE '\\' OR destinations LIKE ? ESCAPE '\\')";
      params.push(likeTerm(q.search), likeTerm(q.search));
    }
    if (type === 'domain') sql += " AND local = ''";
    if (type === 'address') sql += " AND local <> ''";
    const page = paginate<ForwarderRow>(sql, params, { page: q.page, perPage: q.perPage, orderBy: `address ${q.order}` });
    return { ...page, items: page.items.map(forwarderView) };
  });

  app.post(`${base}/forwarders`, async (req, reply) => {
    const account = accountFor(req, 'email_forwarders', true);
    const body = parse(forwarderCreate, req.body, req);
    const domain = mailDomainOrFail(account, body.domain);
    assertLimit(account, 'max_email_forwarders', Number(scalar('SELECT COUNT(*) FROM email_forwarders WHERE account_id = ?', account.id)));
    const isDomain = body.type === 'domain';
    const address = isDomain ? `@${domain.name}` : `${body.local}@${domain.name}`;
    if (addressTaken(address)) throw addressTakenError(address);
    let dests: string[];
    if (isDomain) {
      if (get<EmailDomainRow>("SELECT * FROM email_domains WHERE domain_id = ? AND default_action = 'forward'", domain.id)) {
        throw httpError.conflict({ id: 'Domain ini sudah memiliki alamat bawaan (catch-all) yang meneruskan email. Ubah dulu pengaturannya.', en: 'This domain already has a catch-all that forwards mail. Change that first.' });
      }
      dests = [`@${body.target_domain}`];
    } else {
      dests = [...new Set(body.destinations!)];
      if (wouldLoop(address, dests)) throw httpError.badRequest({ id: 'Forwarder ini akan membuat perputaran email (loop). Periksa alamat tujuan.', en: 'This forwarder would create a mail loop. Check the destinations.' });
    }
    const id = insert('email_forwarders', { account_id: account.id, domain_id: domain.id, domain: domain.name, local: isDomain ? '' : body.local!, address, destinations: dests });
    ensureEmailDomain(domain);
    await commit(() => { run('DELETE FROM email_forwarders WHERE id = ?', id); });
    audit(req, 'email.forwarder.create', { accountId: account.id, target: address, details: { destinations: dests } });
    reply.code(201);
    return forwarderView(get<ForwarderRow>('SELECT * FROM email_forwarders WHERE id = ?', id)!);
  });

  const forwarderOf = (accountId: number, id: number) => {
    const f = get<ForwarderRow>('SELECT * FROM email_forwarders WHERE id = ? AND account_id = ?', id, accountId);
    if (!f) throw httpError.notFound({ id: 'Forwarder tidak ditemukan.', en: 'Forwarder not found.' });
    return f;
  };

  app.get(`${base}/forwarders/:id`, async (req) => forwarderView(forwarderOf(accountFor(req, 'email_forwarders').id, paramId(req))));

  app.put(`${base}/forwarders/:id`, async (req) => {
    const account = accountFor(req, 'email_forwarders', true);
    const f = forwarderOf(account.id, paramId(req));
    const isDomain = f.local === '';
    const body = parse(z.object({ destinations: z.array(zEmail).min(1).max(MAX_FORWARD_DESTINATIONS).optional(), target_domain: zDomain.optional() }), req.body, req);
    let dests: string[];
    if (isDomain) {
      if (!body.target_domain || body.target_domain === f.domain) throw httpError.badRequest({ id: 'Isi domain tujuan yang berbeda dari domain asal.', en: 'Provide a target domain different from the source domain.' });
      dests = [`@${body.target_domain}`];
    } else {
      if (!body.destinations?.length) throw httpError.badRequest({ id: 'Isi minimal satu alamat tujuan.', en: 'Add at least one destination.' });
      dests = [...new Set(body.destinations)];
      if (wouldLoop(f.address, dests, f.id)) throw httpError.badRequest({ id: 'Forwarder ini akan membuat perputaran email (loop). Periksa alamat tujuan.', en: 'This forwarder would create a mail loop. Check the destinations.' });
    }
    run("UPDATE email_forwarders SET destinations = ?, updated_at = datetime('now') WHERE id = ?", JSON.stringify(dests), f.id);
    await commit(() => { reinsert('email_forwarders', f as unknown as Record<string, unknown>); });
    audit(req, 'email.forwarder.update', { accountId: account.id, target: f.address, details: { destinations: dests } });
    return forwarderView(forwarderOf(account.id, f.id));
  });

  app.delete(`${base}/forwarders/:id`, async (req) => {
    const account = accountFor(req, 'email_forwarders', true);
    const f = forwarderOf(account.id, paramId(req));
    run('DELETE FROM email_forwarders WHERE id = ?', f.id);
    await commit(() => { reinsert('email_forwarders', f as unknown as Record<string, unknown>); });
    audit(req, 'email.forwarder.delete', { accountId: account.id, target: f.address });
    return { ok: true };
  });

  // ---------------------------------------------------------- default address
  const defaultView = (d: DomainRow) => {
    const ed = ensureEmailDomain(d);
    return {
      domain_id: d.id,
      domain: d.name,
      action: ed.default_action,
      target: ed.default_target,
      message: ed.default_message,
      domain_forwarder: !!get('SELECT 1 FROM email_forwarders WHERE domain_id = ? AND local = \'\'', d.id),
    };
  };

  app.get(`${base}/default-address`, async (req) => {
    const account = accountFor(req, 'email_forwarders');
    for (const d of accountMailDomains(account)) ensureEmailDomain(d);
    return { items: accountMailDomains(account).map(defaultView) };
  });

  app.put(`${base}/default-address/:domainId`, async (req) => {
    const account = accountFor(req, 'email_forwarders', true);
    const domainId = paramId(req, 'domainId');
    const domain = accountMailDomains(account).find((d) => d.id === domainId);
    if (!domain) throw httpError.notFound({ id: 'Domain tidak ditemukan.', en: 'Domain not found.' });
    const body = parse(
      z.object({ action: z.enum(['reject', 'forward', 'discard']), target: zEmail.optional(), message: z.string().trim().max(200).optional() }),
      req.body,
      req,
    );
    const before = ensureEmailDomain(domain);
    if (body.action === 'forward') {
      if (!body.target) throw httpError.badRequest({ id: 'Isi alamat tujuan untuk meneruskan email.', en: 'Provide the address to forward to.' });
      if (get('SELECT 1 FROM email_forwarders WHERE domain_id = ? AND local = \'\'', domain.id)) {
        throw httpError.conflict({ id: 'Domain ini memiliki forwarder domain. Hapus dulu forwarder domain tersebut.', en: 'This domain has a domain forwarder. Remove it first.' });
      }
      const [tl, td] = body.target.split('@');
      if (td === domain.name && !get('SELECT 1 FROM email_mailboxes WHERE address = ? COLLATE NOCASE', body.target) && !get('SELECT 1 FROM email_lists WHERE address = ? COLLATE NOCASE', body.target) && !get('SELECT 1 FROM email_forwarders WHERE address = ? COLLATE NOCASE', body.target)) {
        throw httpError.badRequest({ id: `Alamat ${tl}@${td} belum ada. Buat kotak surat atau forwarder-nya terlebih dahulu.`, en: `The address ${body.target} does not exist yet. Create the mailbox or forwarder first.` });
      }
    }
    run("UPDATE email_domains SET default_action = ?, default_target = ?, default_message = ?, updated_at = datetime('now') WHERE id = ?", body.action, body.action === 'forward' ? body.target! : null, body.action === 'reject' ? (body.message ?? null) : null, before.id);
    await commit(() => { reinsert('email_domains', before as unknown as Record<string, unknown>); });
    audit(req, 'email.default_address.update', { accountId: account.id, target: domain.name, details: { action: body.action, target: body.target } });
    return defaultView(domain);
  });

  // ------------------------------------------------------------------ routing
  const routingView = (d: DomainRow) => {
    const ed = ensureEmailDomain(d);
    return {
      domain_id: d.id,
      domain: d.name,
      routing: ed.routing,
      detected: ed.detected_routing,
      detected_at: ed.detected_at,
      effective: effectiveRouting(ed),
      mailboxes: Number(scalar('SELECT COUNT(*) FROM email_mailboxes WHERE domain_id = ?', d.id)),
    };
  };

  app.get(`${base}/routing`, async (req) => {
    const account = accountFor(req, 'email_routing');
    return { items: accountMailDomains(account).map(routingView) };
  });

  async function applyRouting(account: ReturnType<typeof accountFor>, domainId: number, routing: EmailDomainRow['routing'] | null, redetect: boolean) {
    const domain = accountMailDomains(account).find((d) => d.id === domainId);
    if (!domain) throw httpError.notFound({ id: 'Domain tidak ditemukan.', en: 'Domain not found.' });
    const before = ensureEmailDomain(domain);
    let detection: Awaited<ReturnType<typeof detectRouting>> | null = null;
    if (redetect || routing === 'auto') detection = await detectRouting(domain, account);
    run(
      "UPDATE email_domains SET routing = ?, detected_routing = ?, detected_at = ?, updated_at = datetime('now') WHERE id = ?",
      routing ?? before.routing, detection?.routing ?? before.detected_routing, detection ? sqlDate() : before.detected_at, before.id,
    );
    await commit(() => { reinsert('email_domains', before as unknown as Record<string, unknown>); });
    return { domain, detection, view: routingView(domain) };
  }

  app.put(`${base}/routing/:domainId`, async (req) => {
    const account = accountFor(req, 'email_routing', true);
    const body = parse(z.object({ routing: z.enum(['auto', 'local', 'remote', 'backup']) }), req.body, req);
    const r = await applyRouting(account, paramId(req, 'domainId'), body.routing, false);
    audit(req, 'email.routing.update', { accountId: account.id, target: r.domain.name, details: { routing: body.routing } });
    return r.view;
  });

  app.post(`${base}/routing/:domainId/detect`, async (req) => {
    const account = accountFor(req, 'email_routing', true);
    const r = await applyRouting(account, paramId(req, 'domainId'), null, true);
    audit(req, 'email.routing.detect', { accountId: account.id, target: r.domain.name, details: { detected: r.detection?.routing } });
    return { ...r.view, mx: r.detection?.mx ?? [], source: r.detection?.source ?? 'default' };
  });

  // ------------------------------------------------------------ autoresponders
  const responderView = (r: ResponderRow) => {
    const m = get<MailboxRow>('SELECT address FROM email_mailboxes WHERE id = ?', r.mailbox_id);
    return {
      id: r.id, mailbox_id: r.mailbox_id, address: m?.address ?? '', enabled: !!r.enabled, status: responderStatus(r), subject: r.subject, body: r.body,
      interval_days: r.interval_days, start_at: r.start_at, end_at: r.end_at, created_at: r.created_at, updated_at: r.updated_at,
    };
  };
  const responderOf = (accountId: number, id: number) => {
    const r = get<ResponderRow>('SELECT * FROM email_autoresponders WHERE id = ? AND account_id = ?', id, accountId);
    if (!r) throw httpError.notFound({ id: 'Autoresponder tidak ditemukan.', en: 'Autoresponder not found.' });
    return r;
  };

  app.get(`${base}/autoresponders`, async (req) => {
    const account = accountFor(req, 'autoresponders');
    const q = listQuery(req);
    let sql = 'SELECT r.* FROM email_autoresponders r JOIN email_mailboxes m ON m.id = r.mailbox_id WHERE r.account_id = ?';
    const params: (string | number)[] = [account.id];
    if (q.search) {
      sql += " AND (m.address LIKE ? ESCAPE '\\' OR r.subject LIKE ? ESCAPE '\\')";
      params.push(likeTerm(q.search), likeTerm(q.search));
    }
    const page = paginate<ResponderRow>(sql, params, { page: q.page, perPage: q.perPage, orderBy: 'm.address' });
    return { ...page, items: page.items.map(responderView) };
  });

  app.post(`${base}/autoresponders`, async (req, reply) => {
    const account = accountFor(req, 'autoresponders', true);
    const body = parse(responderBody, req.body, req);
    const m = mailboxOf(account, body.mailbox_id);
    if (get('SELECT 1 FROM email_autoresponders WHERE mailbox_id = ?', m.id)) {
      throw httpError.conflict({ id: `${m.address} sudah memiliki autoresponder. Ubah yang sudah ada.`, en: `${m.address} already has an autoresponder. Edit the existing one.` });
    }
    const id = insert('email_autoresponders', { account_id: account.id, mailbox_id: m.id, enabled: body.enabled, subject: body.subject, body: body.body, interval_days: body.interval_days, start_at: body.start_at, end_at: body.end_at });
    await commit(() => { run('DELETE FROM email_autoresponders WHERE id = ?', id); }, async () => { await syncMailboxSieve(account, m); });
    audit(req, 'email.autoresponder.create', { accountId: account.id, target: m.address, details: { start_at: body.start_at, end_at: body.end_at } });
    reply.code(201);
    return responderView(responderOf(account.id, id));
  });

  app.get(`${base}/autoresponders/:id`, async (req) => responderView(responderOf(accountFor(req, 'autoresponders').id, paramId(req))));

  app.put(`${base}/autoresponders/:id`, async (req) => {
    const account = accountFor(req, 'autoresponders', true);
    const r = responderOf(account.id, paramId(req));
    const body = parse(responderUpdate, req.body, req);
    if (body.mailbox_id && body.mailbox_id !== r.mailbox_id) throw httpError.badRequest({ id: 'Autoresponder tidak dapat dipindahkan ke kotak surat lain.', en: 'An autoresponder cannot be moved to another mailbox.' });
    const m = mailboxOf(account, r.mailbox_id);
    run("UPDATE email_autoresponders SET enabled = ?, subject = ?, body = ?, interval_days = ?, start_at = ?, end_at = ?, updated_at = datetime('now') WHERE id = ?", body.enabled ? 1 : 0, body.subject, body.body, body.interval_days, body.start_at, body.end_at, r.id);
    await commit(() => { reinsert('email_autoresponders', r as unknown as Record<string, unknown>); }, async () => { await syncMailboxSieve(account, m); });
    audit(req, 'email.autoresponder.update', { accountId: account.id, target: m.address });
    return responderView(responderOf(account.id, r.id));
  });

  app.delete(`${base}/autoresponders/:id`, async (req) => {
    const account = accountFor(req, 'autoresponders', true);
    const r = responderOf(account.id, paramId(req));
    const m = mailboxOf(account, r.mailbox_id);
    run('DELETE FROM email_autoresponders WHERE id = ?', r.id);
    await commit(() => { reinsert('email_autoresponders', r as unknown as Record<string, unknown>); }, async () => { await syncMailboxSieve(account, m); });
    audit(req, 'email.autoresponder.delete', { accountId: account.id, target: m.address });
    return { ok: true };
  });

  // ------------------------------------------------------------------ filters
  const filterView = (f: FilterRow) => ({
    id: f.id, mailbox_id: f.mailbox_id, name: f.name, position: f.position, enabled: !!f.enabled, match_mode: f.match_mode,
    conditions: json<FilterCondition[]>(f.conditions, []), actions: json<FilterAction[]>(f.actions, []), created_at: f.created_at, updated_at: f.updated_at,
  });
  const filterOf = (accountId: number, id: number) => {
    const f = get<FilterRow>('SELECT * FROM email_filters WHERE id = ? AND account_id = ?', id, accountId);
    if (!f) throw httpError.notFound({ id: 'Filter tidak ditemukan.', en: 'Filter not found.' });
    return f;
  };
  const mailboxFilter = (req: { query: unknown }) => {
    const v = Number((req.query as Record<string, string>).mailbox_id);
    return Number.isInteger(v) && v > 0 ? v : null;
  };

  app.get(`${base}/filters`, async (req) => {
    const account = accountFor(req, 'email_filters');
    const mid = mailboxFilter(req);
    if (mid) mailboxOf(account, mid);
    const rows = mid
      ? all<FilterRow>('SELECT * FROM email_filters WHERE account_id = ? AND mailbox_id = ? ORDER BY position, id', account.id, mid)
      : all<FilterRow>('SELECT * FROM email_filters WHERE account_id = ? ORDER BY mailbox_id, position, id', account.id);
    return { items: rows.map(filterView) };
  });

  app.get(`${base}/filters/script`, async (req) => {
    const account = accountFor(req, 'email_filters');
    const mid = mailboxFilter(req);
    if (!mid) throw httpError.badRequest({ id: 'Pilih kotak surat (mailbox_id).', en: 'Select a mailbox (mailbox_id).' });
    const m = mailboxOf(account, mid);
    const script = buildMailboxSieve({
      address: m.address,
      filters: all<FilterRow>('SELECT * FROM email_filters WHERE mailbox_id = ? ORDER BY position, id', m.id),
      responder: get<ResponderRow>('SELECT * FROM email_autoresponders WHERE mailbox_id = ?', m.id),
      timezone: loadServerTimezone(),
    });
    return { script };
  });

  app.post(`${base}/filters`, async (req, reply) => {
    const account = accountFor(req, 'email_filters', true);
    const body = parse(filterBody, req.body, req);
    const m = mailboxOf(account, body.mailbox_id);
    const count = Number(scalar('SELECT COUNT(*) FROM email_filters WHERE mailbox_id = ?', m.id));
    if (count >= MAX_FILTERS_PER_MAILBOX) throw httpError.limit({ id: `Maksimal ${MAX_FILTERS_PER_MAILBOX} filter per kotak surat.`, en: `At most ${MAX_FILTERS_PER_MAILBOX} filters per mailbox.` });
    for (const a of body.actions) if (a.type === 'redirect' && a.value?.toLowerCase() === m.address) throw httpError.badRequest({ id: 'Tidak bisa meneruskan ke alamat kotak surat itu sendiri.', en: 'Cannot redirect to the mailbox itself.' });
    const position = Number(scalar('SELECT COALESCE(MAX(position), -1) + 1 FROM email_filters WHERE mailbox_id = ?', m.id));
    const id = insert('email_filters', {
      account_id: account.id, mailbox_id: m.id, name: body.name, position, enabled: body.enabled, match_mode: body.match_mode,
      conditions: body.conditions as unknown as object, actions: normalizeActions(body.actions),
    });
    await commit(() => { run('DELETE FROM email_filters WHERE id = ?', id); }, async () => { await syncMailboxSieve(account, m); });
    audit(req, 'email.filter.create', { accountId: account.id, target: m.address, details: { name: body.name } });
    reply.code(201);
    return filterView(filterOf(account.id, id));
  });

  app.put(`${base}/filters/:id`, async (req) => {
    const account = accountFor(req, 'email_filters', true);
    const f = filterOf(account.id, paramId(req));
    const body = parse(filterUpdate, req.body, req);
    if (body.mailbox_id && body.mailbox_id !== f.mailbox_id) throw httpError.badRequest({ id: 'Filter tidak dapat dipindahkan ke kotak surat lain.', en: 'A filter cannot be moved to another mailbox.' });
    const m = mailboxOf(account, f.mailbox_id);
    for (const a of body.actions) if (a.type === 'redirect' && a.value?.toLowerCase() === m.address) throw httpError.badRequest({ id: 'Tidak bisa meneruskan ke alamat kotak surat itu sendiri.', en: 'Cannot redirect to the mailbox itself.' });
    run("UPDATE email_filters SET name = ?, enabled = ?, match_mode = ?, conditions = ?, actions = ?, updated_at = datetime('now') WHERE id = ?",
      body.name, body.enabled ? 1 : 0, body.match_mode, JSON.stringify(body.conditions), JSON.stringify(normalizeActions(body.actions)), f.id);
    await commit(() => { reinsert('email_filters', f as unknown as Record<string, unknown>); }, async () => { await syncMailboxSieve(account, m); });
    audit(req, 'email.filter.update', { accountId: account.id, target: m.address, details: { name: body.name } });
    return filterView(filterOf(account.id, f.id));
  });

  app.post(`${base}/filters/reorder`, async (req) => {
    const account = accountFor(req, 'email_filters', true);
    const body = parse(z.object({ mailbox_id: zId, order: z.array(zId).min(1).max(MAX_FILTERS_PER_MAILBOX) }), req.body, req);
    const m = mailboxOf(account, body.mailbox_id);
    const current = all<FilterRow>('SELECT * FROM email_filters WHERE mailbox_id = ? ORDER BY position, id', m.id);
    const ids = new Set(current.map((f) => f.id));
    if (body.order.length !== ids.size || body.order.some((i) => !ids.has(i)) || new Set(body.order).size !== ids.size) {
      throw httpError.badRequest({ id: 'Urutan filter tidak lengkap atau mengandung filter lain.', en: 'The order must list every filter of this mailbox exactly once.' });
    }
    tx(() => body.order.forEach((id, i) => run('UPDATE email_filters SET position = ? WHERE id = ?', i, id)));
    await commit(() => tx(() => { for (const f of current) run('UPDATE email_filters SET position = ? WHERE id = ?', f.position, f.id); }), async () => { await syncMailboxSieve(account, m); });
    audit(req, 'email.filter.reorder', { accountId: account.id, target: m.address });
    return { items: all<FilterRow>('SELECT * FROM email_filters WHERE mailbox_id = ? ORDER BY position, id', m.id).map(filterView) };
  });

  app.delete(`${base}/filters/:id`, async (req) => {
    const account = accountFor(req, 'email_filters', true);
    const f = filterOf(account.id, paramId(req));
    const m = mailboxOf(account, f.mailbox_id);
    run('DELETE FROM email_filters WHERE id = ?', f.id);
    await commit(() => { reinsert('email_filters', f as unknown as Record<string, unknown>); }, async () => { await syncMailboxSieve(account, m); });
    audit(req, 'email.filter.delete', { accountId: account.id, target: m.address, details: { name: f.name } });
    return { ok: true };
  });
}

