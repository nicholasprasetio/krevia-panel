/** Hosting-area routes: spam filter, deliverability (DKIM/SPF/DMARC) and delivery tracking for one account. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { loadAccount } from '../../core/auth.ts';
import { all, get, insert, paginate, run, tx } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, parse, type Msg } from '../../core/http.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { zEmail } from '../../core/validators.ts';
import { listMailboxes, listMailDomains } from '../email/service.ts';
import { DELIVERY_STATUSES, deliveryView, queryDeliveries, refreshDeliveries, type DeliveryRow, type DeliveryStatus } from './deliveries.ts';
import {
  dmarcConfigOf, enableDkim, disableDkim, publishDmarc, publishSpf, reportFor, repairDomain, spfConfigOf, zDmarcConfig, zSpfConfig, type DomainReport,
} from './deliverability.ts';
import { rebuildAllSpam, rebuildRspamd, rebuildSieve } from './rspamd.ts';
import {
  SPAM_DEFAULTS, THRESHOLD_MAX, THRESHOLD_MIN, effectiveSpam, matchList, normalizePattern, normalizeTarget, spamRows, type ListRow, type SpamValues,
} from './spam.ts';

const MAX_LIST = 500;
const id = (req: { params: unknown }, key: string) => String((req.params as Record<string, string>)[key]);

/** Re-render Rspamd + Sieve; on failure run `rollback` (restore DB state) and re-render the previous state. */
async function applyOrRollback(rollback: () => void) {
  try {
    await rebuildAllSpam();
  } catch (e) {
    rollback();
    await rebuildRspamd().catch(() => undefined);
    await rebuildSieve().catch(() => undefined);
    throw e;
  }
}

function mailDomain(account: AccountRow, domainId: string): DomainRow {
  const d = get<DomainRow>("SELECT * FROM domains WHERE id = ? AND account_id = ? AND type IN ('primary', 'addon')", Number(domainId) || 0, account.id);
  if (!d) throw httpError.notFound({ id: 'Domain tidak ditemukan di akun ini.', en: 'Domain not found in this account.' });
  return d;
}

const view = (v: SpamValues) => ({ enabled: v.enabled, threshold: v.threshold, move_to_junk: v.move_to_junk, auto_delete: v.auto_delete, auto_delete_score: v.auto_delete_score });

export function spamOverview(account: AccountRow) {
  const rows = spamRows(account.id);
  const exact = (t: string) => rows.some((r) => r.target.toLowerCase() === t.toLowerCase());
  const targets: Record<string, unknown>[] = [];
  const acc = effectiveSpam(rows, '');
  targets.push({ target: '', kind: 'account', label: { id: 'Seluruh akun', en: 'Whole account' }, ...view(acc), source: acc.source, custom: exact('') });
  for (const d of listMailDomains(account)) {
    const e = effectiveSpam(rows, `_@${d}`);
    targets.push({ target: `@${d.toLowerCase()}`, kind: 'domain', label: d, ...view(e), source: e.source, custom: exact(`@${d}`) });
  }
  for (const m of listMailboxes(account)) {
    const e = effectiveSpam(rows, m.address);
    targets.push({ target: m.address.toLowerCase(), kind: 'mailbox', label: m.address, ...view(e), source: e.source, custom: exact(m.address) });
  }
  const count = (kind: string) => Number(get<{ n: number }>('SELECT COUNT(*) n FROM mailops_spam_lists WHERE account_id = ? AND kind = ?', account.id, kind)?.n ?? 0);
  return {
    defaults: view(SPAM_DEFAULTS),
    limits: { threshold_min: THRESHOLD_MIN, threshold_max: THRESHOLD_MAX, list_max: MAX_LIST },
    targets,
    lists: { allow: count('allow'), deny: count('deny') },
  };
}

const zSpamBody = z.object({
  target: z.string().trim().max(254).optional().default(''),
  enabled: z.boolean().optional(),
  threshold: z.coerce.number().min(THRESHOLD_MIN).max(THRESHOLD_MAX).optional(),
  move_to_junk: z.boolean().optional(),
  auto_delete: z.boolean().optional(),
  auto_delete_score: z.coerce.number().min(THRESHOLD_MIN).max(100).optional(),
});

const zListBody = z.object({
  kind: z.enum(['allow', 'deny']),
  pattern: z.string().trim().min(1).max(254).optional(),
  patterns: z.array(z.string().trim().min(1).max(254)).min(1).max(50).optional(),
  note: z.string().trim().max(200).optional(),
});

const zLive = z.object({ live: z.enum(['0', '1']).optional() });

export const zQueryDelivery = z.object({
  status: z.string().optional(),
  direction: z.enum(['inbound', 'outbound', 'local']).optional(),
  domain: z.string().trim().max(253).optional(),
  from: z.string().regex(/^\d{4}-\d\d-\d\d([T ]\d\d:\d\d(:\d\d)?)?$/).optional(),
  to: z.string().regex(/^\d{4}-\d\d-\d\d([T ]\d\d:\d\d(:\d\d)?)?$/).optional(),
});

export function parseStatuses(v: string | undefined): DeliveryStatus[] | undefined {
  if (!v) return undefined;
  const list = v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const bad = list.filter((s) => !DELIVERY_STATUSES.includes(s as DeliveryStatus));
  if (bad.length) throw httpError.badRequest({ id: `Status tidak dikenal: ${bad.join(', ')}.`, en: `Unknown status: ${bad.join(', ')}.` });
  return list as DeliveryStatus[];
}

const external = (r: DomainReport): Msg | null =>
  r.zone.local ? null : { id: 'Domain ini memakai DNS di luar panel. Salin rekaman TXT di bawah ke pengelola DNS Anda.', en: 'This domain uses DNS outside the panel. Copy the TXT records below to your DNS provider.' };

export function registerAccountRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------------------- spam filter
  app.get('/accounts/:accountId/spam', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'spam_filter' });
    return spamOverview(account);
  });

  app.put('/accounts/:accountId/spam', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'spam_filter', write: true });
    const body = parse(zSpamBody, req.body, req);
    const target = normalizeTarget(account, body.target);
    const rows = spamRows(account.id);
    const cur = effectiveSpam(rows, target === '' ? '' : target.startsWith('@') ? `_${target}` : target);
    const next: SpamValues = {
      enabled: body.enabled ?? cur.enabled,
      threshold: Math.round((body.threshold ?? cur.threshold) * 10) / 10,
      move_to_junk: body.move_to_junk ?? cur.move_to_junk,
      auto_delete: body.auto_delete ?? cur.auto_delete,
      auto_delete_score: Math.round((body.auto_delete_score ?? cur.auto_delete_score) * 10) / 10,
    };
    if (next.auto_delete && next.auto_delete_score <= next.threshold) {
      throw httpError.badRequest({ id: 'Skor hapus otomatis harus lebih tinggi daripada ambang spam.', en: 'The auto-delete score must be higher than the spam threshold.' });
    }
    const before = rows.find((r) => r.target.toLowerCase() === target.toLowerCase());
    run(
      `INSERT INTO mailops_spam_settings (account_id, target, enabled, threshold, move_to_junk, auto_delete, auto_delete_score)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, target) DO UPDATE SET enabled = excluded.enabled, threshold = excluded.threshold, move_to_junk = excluded.move_to_junk,
         auto_delete = excluded.auto_delete, auto_delete_score = excluded.auto_delete_score, updated_at = datetime('now')`,
      account.id, target, next.enabled ? 1 : 0, next.threshold, next.move_to_junk ? 1 : 0, next.auto_delete ? 1 : 0, next.auto_delete_score,
    );
    await applyOrRollback(() => {
      if (before) {
        run('UPDATE mailops_spam_settings SET enabled = ?, threshold = ?, move_to_junk = ?, auto_delete = ?, auto_delete_score = ? WHERE account_id = ? AND target = ?', before.enabled, before.threshold, before.move_to_junk, before.auto_delete, before.auto_delete_score, account.id, target);
      } else run('DELETE FROM mailops_spam_settings WHERE account_id = ? AND target = ?', account.id, target);
    });
    audit(req, 'mailops.spam.update', { accountId: account.id, target: target || '(akun)', details: { ...next } });
    return spamOverview(account);
  });

  app.delete('/accounts/:accountId/spam', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'spam_filter', write: true });
    const q = parse(z.object({ target: z.string().trim().max(254).optional() }), req.query, req);
    const target = normalizeTarget(account, q.target);
    const before = spamRows(account.id).find((r) => r.target.toLowerCase() === target.toLowerCase());
    if (!before) return spamOverview(account);
    run('DELETE FROM mailops_spam_settings WHERE id = ?', before.id);
    await applyOrRollback(() => {
      run('INSERT OR REPLACE INTO mailops_spam_settings (id, account_id, target, enabled, threshold, move_to_junk, auto_delete, auto_delete_score) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', before.id, account.id, before.target, before.enabled, before.threshold, before.move_to_junk, before.auto_delete, before.auto_delete_score);
    });
    audit(req, 'mailops.spam.reset', { accountId: account.id, target: target || '(akun)' });
    return spamOverview(account);
  });

  app.get('/accounts/:accountId/spam/lists', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'spam_filter' });
    const q = listQuery(req);
    const { kind } = parse(z.object({ kind: z.enum(['allow', 'deny', 'all']).optional() }), req.query, req);
    let sql = 'SELECT * FROM mailops_spam_lists WHERE account_id = ?';
    const params: (string | number)[] = [account.id];
    if (kind === 'allow' || kind === 'deny') { sql += ' AND kind = ?'; params.push(kind); }
    if (q.search) { sql += " AND (pattern LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')"; params.push(likeTerm(q.search), likeTerm(q.search)); }
    return paginate<ListRow>(sql, params, { page: q.page, perPage: q.perPage, orderBy: `pattern ${q.order}` });
  });

  app.post('/accounts/:accountId/spam/lists', async (req, reply) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'spam_filter', write: true });
    const body = parse(zListBody, req.body, req);
    const raw = body.patterns ?? (body.pattern ? [body.pattern] : []);
    if (!raw.length) throw httpError.badRequest({ id: 'Isi alamat email atau domain yang ingin ditambahkan.', en: 'Enter the email address or domain to add.' });
    const normalized: string[] = [];
    const invalid: string[] = [];
    for (const r of raw) {
      const n = normalizePattern(r);
      if (n) normalized.push(n);
      else invalid.push(r);
    }
    if (invalid.length) throw httpError.badRequest({ id: `Alamat atau domain tidak valid: ${invalid.join(', ')}.`, en: `Invalid address or domain: ${invalid.join(', ')}.` });
    const own = listMailDomains(account).map((d) => d.toLowerCase());
    const skipped: string[] = [];
    const toAdd: string[] = [];
    // Validate everything first so a rejected request never leaves half of the entries behind.
    for (const pattern of [...new Set(normalized)]) {
      if (body.kind === 'deny' && own.includes(pattern.replace(/^.*@/, ''))) {
        throw httpError.badRequest({ id: `${pattern} milik akun ini dan tidak dapat diblokir.`, en: `${pattern} belongs to this account and cannot be blocked.` });
      }
      const exist = get<ListRow>('SELECT * FROM mailops_spam_lists WHERE account_id = ? AND pattern = ?', account.id, pattern);
      if (exist) {
        if (exist.kind !== body.kind) {
          throw httpError.conflict({ id: `${pattern} sudah ada di daftar ${exist.kind === 'allow' ? 'izin' : 'blokir'}. Hapus dulu entri tersebut.`, en: `${pattern} is already in the ${exist.kind === 'allow' ? 'allow' : 'block'} list. Remove that entry first.` });
        }
        skipped.push(pattern);
        continue;
      }
      toAdd.push(pattern);
    }
    const count = Number(get<{ n: number }>('SELECT COUNT(*) n FROM mailops_spam_lists WHERE account_id = ?', account.id)?.n ?? 0);
    if (toAdd.length && count + toAdd.length > MAX_LIST) {
      throw httpError.limit({ id: `Daftar penuh (maksimal ${MAX_LIST} entri, tersisa ${Math.max(0, MAX_LIST - count)}).`, en: `The list is full (maximum ${MAX_LIST} entries, ${Math.max(0, MAX_LIST - count)} left).` });
    }
    const created: ListRow[] = tx(() =>
      toAdd.map((pattern) => get<ListRow>('SELECT * FROM mailops_spam_lists WHERE id = ?', insert('mailops_spam_lists', { account_id: account.id, kind: body.kind, pattern, note: body.note ?? null }))!),
    );
    if (created.length) {
      await applyOrRollback(() => {
        for (const c of created) run('DELETE FROM mailops_spam_lists WHERE id = ?', c.id);
      });
      audit(req, 'mailops.list.add', { accountId: account.id, target: created.map((c) => c.pattern).join(', '), details: { kind: body.kind } });
    }
    if (!body.patterns) {
      if (created[0]) {
        reply.code(201);
        return created[0];
      }
      return { ...get<ListRow>('SELECT * FROM mailops_spam_lists WHERE account_id = ? AND pattern = ?', account.id, normalized[0]), existing: true };
    }
    reply.code(created.length ? 201 : 200);
    return { items: created, skipped };
  });

  app.delete('/accounts/:accountId/spam/lists/:listId', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'spam_filter', write: true });
    const row = get<ListRow>('SELECT * FROM mailops_spam_lists WHERE id = ? AND account_id = ?', Number(id(req, 'listId')) || 0, account.id);
    if (!row) throw httpError.notFound({ id: 'Entri daftar tidak ditemukan.', en: 'List entry not found.' });
    run('DELETE FROM mailops_spam_lists WHERE id = ?', row.id);
    await applyOrRollback(() => {
      run('INSERT OR REPLACE INTO mailops_spam_lists (id, account_id, kind, pattern, note, created_at) VALUES (?, ?, ?, ?, ?, ?)', row.id, row.account_id, row.kind, row.pattern, row.note, row.created_at);
    });
    audit(req, 'mailops.list.remove', { accountId: account.id, target: row.pattern, details: { kind: row.kind } });
    return { ok: true };
  });

  /** "What would happen to mail from X to Y?" */
  app.post('/accounts/:accountId/spam/test', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'spam_filter' });
    const body = parse(z.object({ sender: z.string().trim().min(3).max(254), recipient: z.string().trim().max(254).optional() }), req.body, req);
    const sender = normalizePattern(body.sender);
    if (!sender || sender.startsWith('@') && !body.sender.includes('@')) {
      throw httpError.badRequest({ id: 'Alamat pengirim tidak valid.', en: 'Invalid sender address.' });
    }
    const senderAddr = zEmail.safeParse(body.sender.trim().toLowerCase()).success ? body.sender.trim().toLowerCase() : `anyone${sender}`;
    const rcpt = body.recipient ? normalizeTarget(account, body.recipient) : '';
    const rows = spamRows(account.id);
    const settings = effectiveSpam(rows, rcpt === '' ? '' : rcpt.startsWith('@') ? `_${rcpt}` : rcpt);
    const entries = all<ListRow>('SELECT * FROM mailops_spam_lists WHERE account_id = ?', account.id);
    const hit = matchList(entries, senderAddr);
    let outcome: 'disabled' | 'allowed' | 'blocked' | 'filtered';
    let message: Msg;
    if (!settings.enabled) { outcome = 'disabled'; message = { id: 'Filter spam nonaktif, semua email diterima apa adanya.', en: 'The spam filter is off, all mail is accepted as is.' }; }
    else if (hit?.kind === 'allow') { outcome = 'allowed'; message = { id: `Pengirim cocok dengan daftar izin (${hit.pattern}), email selalu diterima.`, en: `The sender matches the allow list (${hit.pattern}); mail is always accepted.` }; }
    else if (hit?.kind === 'deny') { outcome = 'blocked'; message = { id: `Pengirim cocok dengan daftar blokir (${hit.pattern}), email ditolak atau ditandai spam.`, en: `The sender matches the block list (${hit.pattern}); mail is rejected or marked as spam.` }; }
    else {
      outcome = 'filtered';
      message = {
        id: `Email dinilai oleh filter. Skor ${settings.threshold} atau lebih dianggap spam${settings.move_to_junk ? ' dan dipindahkan ke folder Junk' : ''}${settings.auto_delete ? `; skor ${settings.auto_delete_score} atau lebih dihapus otomatis` : ''}.`,
        en: `The mail is scored by the filter. A score of ${settings.threshold} or more counts as spam${settings.move_to_junk ? ' and is moved to Junk' : ''}${settings.auto_delete ? `; ${settings.auto_delete_score} or more is deleted automatically` : ''}.`,
      };
    }
    return { outcome, message, list_match: hit, settings: { ...view(settings), source: settings.source } };
  });

  // ------------------------------------------------------------------------------ deliverability
  app.get('/accounts/:accountId/deliverability', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'email_deliverability' });
    const live = parse(zLive, req.query, req).live === '1';
    const names = listMailDomains(account);
    const domains = names.map((n) => get<DomainRow>('SELECT * FROM domains WHERE account_id = ? AND name = ?', account.id, n)).filter((d): d is DomainRow => !!d);
    const items = await Promise.all(domains.map((d) => reportFor(d, { live })));
    return { items };
  });

  app.get('/accounts/:accountId/deliverability/:domainId', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'email_deliverability' });
    const d = mailDomain(account, id(req, 'domainId'));
    return reportFor(d, { live: parse(zLive, req.query, req).live !== '0' });
  });

  app.put('/accounts/:accountId/deliverability/:domainId/spf', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'email_deliverability', write: true });
    const d = mailDomain(account, id(req, 'domainId'));
    const cfg = parse(zSpfConfig, req.body, req);
    const r = await publishSpf(d, cfg);
    audit(req, 'mailops.spf.update', { accountId: account.id, target: d.name, details: { value: r.value, published: r.published } });
    const report = await reportFor(d);
    return { value: r.value, published: r.published, note: external(report), report };
  });

  app.put('/accounts/:accountId/deliverability/:domainId/dmarc', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'email_deliverability', write: true });
    const d = mailDomain(account, id(req, 'domainId'));
    const cfg = parse(zDmarcConfig, req.body, req);
    const r = await publishDmarc(d, cfg);
    audit(req, 'mailops.dmarc.update', { accountId: account.id, target: d.name, details: { value: r.value, published: r.published } });
    const report = await reportFor(d);
    return { value: r.value, published: r.published, note: external(report), report };
  });

  const zDkim = z.object({ bits: z.coerce.number().refine((b) => [1024, 2048, 4096].includes(b), { message: 'Panjang kunci harus 1024, 2048 atau 4096. / Key length must be 1024, 2048 or 4096.' }).optional(), selector: z.string().trim().toLowerCase().max(32).optional() });

  app.post('/accounts/:accountId/deliverability/:domainId/dkim', async (req, reply) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'email_deliverability', write: true });
    const d = mailDomain(account, id(req, 'domainId'));
    const body = parse(zDkim, req.body ?? {}, req);
    const r = await enableDkim(account, d, { selector: body.selector, bits: body.bits });
    audit(req, 'mailops.dkim.enable', { accountId: account.id, target: d.name, details: { selector: r.key.selector, bits: r.key.bits, published: r.published } });
    const report = await reportFor(d);
    reply.code(201);
    return { key: { selector: r.key.selector, bits: r.key.bits, host: report.dkim.host, value: r.key.dns_value }, published: r.published, note: external(report), report };
  });

  app.post('/accounts/:accountId/deliverability/:domainId/dkim/rotate', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'email_deliverability', write: true });
    const d = mailDomain(account, id(req, 'domainId'));
    const body = parse(zDkim, req.body ?? {}, req);
    const r = await enableDkim(account, d, { selector: body.selector, bits: body.bits, rotate: true });
    audit(req, 'mailops.dkim.rotate', { accountId: account.id, target: d.name, details: { selector: r.key.selector, previous: r.previous?.selector ?? null } });
    const report = await reportFor(d);
    return { key: { selector: r.key.selector, bits: r.key.bits, host: report.dkim.host, value: r.key.dns_value }, previous: r.previous ? { selector: r.previous.selector, retire_after: get<{ retire_after: string }>('SELECT retire_after FROM mailops_dkim_keys WHERE id = ?', r.previous.id)?.retire_after ?? null } : null, published: r.published, note: external(report), report };
  });

  app.delete('/accounts/:accountId/deliverability/:domainId/dkim', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'email_deliverability', write: true });
    const d = mailDomain(account, id(req, 'domainId'));
    const removed = await disableDkim(d.name);
    audit(req, 'mailops.dkim.disable', { accountId: account.id, target: d.name, details: { removed } });
    return { ok: true, removed };
  });

  app.post('/accounts/:accountId/deliverability/:domainId/repair', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'email_deliverability', write: true });
    const d = mailDomain(account, id(req, 'domainId'));
    const r = await repairDomain(account, d);
    audit(req, 'mailops.repair', { accountId: account.id, target: d.name, details: { fixed: r.fixed.map((f) => f.item) } });
    return { fixed: r.fixed, note: external(r.report), report: r.report };
  });

  // ---------------------------------------------------------------------------- track delivery
  const trackScope = (account: AccountRow) => ({ sql: '(d.sender_account_id = ? OR d.recipient_account_id = ?)', params: [account.id, account.id] });

  app.get('/accounts/:accountId/track-delivery', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'track_delivery' });
    const q = listQuery(req);
    const f = parse(zQueryDelivery, req.query, req);
    await refreshDeliveries().catch(() => undefined);
    return queryDeliveries({
      scope: trackScope(account),
      status: parseStatuses(f.status ?? (q.status || undefined)),
      direction: f.direction,
      search: q.search || undefined,
      domain: f.domain,
      from: f.from,
      to: f.to,
      page: q.page,
      perPage: q.perPage,
      order: (req.query as Record<string, string>).order ? q.order : 'DESC',
    });
  });

  app.get('/accounts/:accountId/track-delivery/:rowId', async (req) => {
    const account = loadAccount(req, id(req, 'accountId'), { feature: 'track_delivery' });
    const scope = trackScope(account);
    const row = get<DeliveryRow>(`SELECT d.* FROM mailops_deliveries d WHERE d.id = ? AND ${scope.sql}`, Number(id(req, 'rowId')) || 0, ...scope.params);
    if (!row) throw httpError.notFound({ id: 'Catatan pengiriman tidak ditemukan.', en: 'Delivery record not found.' });
    const related = all<DeliveryRow>(`SELECT d.* FROM mailops_deliveries d WHERE d.queue_id = ? AND d.id != ? AND ${scope.sql} ORDER BY d.recipient`, row.queue_id, row.id, ...scope.params);
    return { ...deliveryView(row), related: related.map(deliveryView) };
  });
}

