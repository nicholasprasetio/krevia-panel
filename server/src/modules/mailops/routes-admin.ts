/** Admin-area routes (WHM-like): mail queue, mail server settings, outbound limits, Rspamd, logs, deliverability overview. */
import { open, stat } from 'node:fs/promises';
import { isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, requirePerm, requireRole } from '../../core/auth.ts';
import { all, get, insert, run, scalar } from '../../core/db.ts';
import { httpError, listQuery, parse } from '../../core/http.ts';
import { enqueue, getJob, registerJob } from '../../core/jobs.ts';
import { patchSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { normalizeDomain, zEmail, zPort } from '../../core/validators.ts';
import { MAIL_LOG, SETTING_DEFAULTS, mailopsSettings, type MailopsSettings } from './common.ts';
import { deliveryStats, pruneDeliveries, queryDeliveries, refreshDeliveries } from './deliveries.ts';
import { reportFor, repairDomain, type CheckStatus } from './deliverability.ts';
import { applyPostfix, readRelayPassword, relayHasPassword, rspamdInfo, setControllerPassword, systemChecks } from './postfix.ts';
import {
  QUEUE_NAMES, filterQueue, listQueue, purgeQueue, queueAction, queueCounts, flushQueue, viewMessage, assertQueueIds, type QueueAction,
} from './queue.ts';
import { applyState, limitOverrides, packageDomainLimits, rebuildAllSpam, rebuildRspamd, rebuildSieve } from './rspamd.ts';
import { parseStatuses, zQueryDelivery } from './routes-account.ts';

const hostOk = (v: string) => !!normalizeDomain(v) || isIP(v) !== 0;

const zRbl = z.object({
  name: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{2,30}$/, 'Nama hanya huruf kecil, angka, garis bawah. / Lowercase letters, digits, underscores only.'),
  host: z.string().trim().toLowerCase().refine((v) => !!normalizeDomain(v), 'Nama host RBL tidak valid. / Invalid RBL host.'),
  enabled: z.boolean(),
  weight: z.coerce.number().min(0.1).max(10),
});

const zSettings = z
  .object({
    greylisting: z.boolean(),
    greylist_score: z.coerce.number().min(1).max(30),
    add_header_score: z.coerce.number().min(1).max(50),
    reject_score: z.coerce.number().min(2).max(100),
    rbls: z.array(zRbl).max(20),
    max_message_size_mb: z.coerce.number().int().min(1).max(512),
    queue_lifetime_days: z.coerce.number().int().min(1).max(30),
    relay: z
      .object({
        enabled: z.boolean(),
        host: z.string().trim().toLowerCase().max(253).refine((v) => v === '' || hostOk(v), 'Host relay tidak valid. / Invalid relay host.'),
        port: zPort,
        username: z.string().trim().max(200).refine((v) => !/[\r\n\s:]/.test(v), 'Nama pengguna relay tidak boleh memuat spasi, titik dua atau baris baru. / Relay username must not contain spaces, colons or line breaks.'),
        password: z.string().max(200).refine((v) => !/[\r\n]/.test(v), 'Kata sandi tidak valid. / Invalid password.').nullable(),
        tls: z.enum(['encrypt', 'may', 'none']),
      })
      .partial(),
    outbound: z.object({ per_mailbox_per_hour: z.coerce.number().int().min(0).max(1_000_000), per_domain_per_hour: z.coerce.number().int().min(0).max(1_000_000), use_package_limits: z.boolean() }).partial(),
    auto_dkim: z.boolean(),
    dkim_bits: z.coerce.number().refine((b) => [1024, 2048, 4096].includes(b), 'Panjang kunci harus 1024, 2048 atau 4096. / Key length must be 1024, 2048 or 4096.'),
    dkim_grace_days: z.coerce.number().int().min(1).max(90),
    log_retention_days: z.coerce.number().int().min(7).max(365),
  })
  .partial();

export async function settingsView() {
  const s = mailopsSettings();
  return { ...s, relay: { ...s.relay, has_password: await relayHasPassword() }, defaults: SETTING_DEFAULTS };
}

async function tailFile(file: string, bytes: number): Promise<{ text: string; size: number }> {
  const real = sys.path(file);
  const st = await stat(real).catch(() => null);
  if (!st) return { text: '', size: 0 };
  const fh = await open(real, 'r');
  try {
    const len = Math.min(st.size, bytes);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, st.size - len);
    return { text: buf.toString('utf8'), size: st.size };
  } finally {
    await fh.close();
  }
}

const RANK: Record<CheckStatus, number> = { ok: 0, external: 0, warning: 1, missing: 2, error: 3 };

const zQueueQuery = z.object({
  queue: z.enum(['all', ...QUEUE_NAMES], { error: 'Nama antrean tidak dikenal. / Unknown queue name.' }).optional(),
  domain: z.string().trim().max(253).optional(),
  sort: z.enum(['arrival', 'size', 'sender']).optional(),
});
const zDeliverabilityQuery = z.object({
  account_id: z.coerce.number().int().positive().optional(),
  status: z.string().regex(/^\s*(ok|warning|error|missing|external)(\s*,\s*(ok|warning|error|missing|external))*\s*$/, 'Status tidak dikenal. / Unknown status.').optional(),
});

registerJob<{ domainIds: number[] }>('mailops.repair', async (ctx) => {
  const ids = ctx.payload.domainIds ?? [];
  let fixed = 0;
  for (let i = 0; i < ids.length; i++) {
    const d = get<DomainRow>('SELECT * FROM domains WHERE id = ?', ids[i]);
    if (!d) continue;
    try {
      const r = await repairDomain({ id: d.account_id }, d);
      fixed += r.fixed.length;
      ctx.log(`${d.name}: ${r.fixed.length ? r.fixed.map((f) => f.item).join(', ') : 'OK'}`);
    } catch (e) {
      ctx.log(`${d.name}: GAGAL / FAILED - ${(e as Error).message}`);
    }
    ctx.progress(Math.round(((i + 1) / ids.length) * 100), `${i + 1}/${ids.length}`);
  }
  return { domains: ids.length, fixed };
});

export function registerAdminRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------------------------ overview
  app.get('/admin/mail/overview', async (req) => {
    requireRole(req, 'super_admin');
    await refreshDeliveries().catch(() => undefined);
    const [checks, queue] = await Promise.all([systemChecks(), listQueue().then(queueCounts)]);
    const domains = Number(scalar("SELECT COUNT(*) FROM domains WHERE type IN ('primary', 'addon')"));
    const withDkim = Number(scalar("SELECT COUNT(DISTINCT domain) FROM mailops_dkim_keys WHERE status = 'active'"));
    return {
      mode: sys.mode,
      checks,
      queue,
      deliveries_24h: deliveryStats({ sql: '1=1', params: [] }, 24),
      dkim: { domains, with_dkim: withDkim },
      applied: { ...applyState },
      rspamd_url: (await rspamdInfo()).web_url,
    };
  });

  app.get('/admin/mail/settings', async (req) => {
    requireRole(req, 'super_admin');
    return { settings: await settingsView(), applied: { ...applyState } };
  });

  app.put('/admin/mail/settings', async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(zSettings, req.body, req);
    const before = mailopsSettings();
    const next: MailopsSettings = {
      ...before,
      ...(body as Partial<MailopsSettings>),
      relay: { ...before.relay, ...(body.relay ?? {}) },
      outbound: { ...before.outbound, ...(body.outbound ?? {}) },
      rbls: body.rbls ?? before.rbls,
    } as MailopsSettings;
    delete (next.relay as Record<string, unknown>).password;
    if (new Set(next.rbls.map((r) => r.name)).size !== next.rbls.length) throw httpError.badRequest({ id: 'Nama RBL harus unik.', en: 'RBL names must be unique.' });
    if (next.add_header_score >= next.reject_score) throw httpError.badRequest({ id: 'Skor tolak harus lebih tinggi daripada skor tandai spam.', en: 'The reject score must be higher than the mark-as-spam score.' });
    if (next.greylist_score > next.add_header_score) throw httpError.badRequest({ id: 'Skor greylisting tidak boleh lebih tinggi daripada skor tandai spam.', en: 'The greylisting score must not be higher than the mark-as-spam score.' });
    if (next.relay.enabled && !next.relay.host) throw httpError.badRequest({ id: 'Isi host relay (smarthost) terlebih dahulu.', en: 'Enter the relay (smarthost) host first.' });
    const password = body.relay && 'password' in body.relay ? body.relay.password : undefined;
    const oldPassword = password !== undefined ? await readRelayPassword() : null;
    patchSetting('mailops', next);
    try {
      await rebuildRspamd();
      await applyPostfix({ relayPassword: password === '' ? null : password });
    } catch (e) {
      patchSetting('mailops', before);
      await rebuildRspamd().catch(() => undefined);
      await applyPostfix({ relayPassword: password !== undefined ? oldPassword : undefined }).catch(() => undefined);
      throw e;
    }
    audit(req, 'mailops.settings.update', { target: 'mail', details: { fields: Object.keys(body), relay_password_changed: password !== undefined } });
    return { settings: await settingsView(), applied: { ...applyState } };
  });

  app.post('/admin/mail/apply', async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(z.object({ force: z.boolean().optional() }), req.body ?? {}, req);
    const force = !!body.force;
    const changed = [...(await rebuildRspamd({ force })), ...(await rebuildSieve()), ...(await applyPostfix({ force }))];
    audit(req, 'mailops.apply', { target: 'mail', details: { force, changed } });
    return { ok: true, changed, applied: { ...applyState } };
  });

  // ---------------------------------------------------------------------------------------- queue
  app.get('/admin/mail/queue', async (req) => {
    requireRole(req, 'super_admin');
    const q = listQuery(req);
    const query = parse(zQueueQuery, req.query, req);
    const all_ = await listQueue();
    const items = filterQueue(all_, { queue: query.queue, search: q.search, domain: query.domain, sort: q.sort, order: q.sort ? q.order : 'DESC' });
    const perPage = q.perPage;
    const pages = Math.max(1, Math.ceil(items.length / perPage));
    const page = Math.min(q.page, pages);
    return { items: items.slice((page - 1) * perPage, page * perPage), total: items.length, page, perPage, pages, counts: queueCounts(all_) };
  });

  app.get('/admin/mail/queue/:queueId', async (req) => {
    const user = requireRole(req, 'super_admin');
    const queueId = (req.params as Record<string, string>).queueId;
    const message = await viewMessage(queueId);
    const item = (await listQueue()).find((i) => i.queue_id === message.queue_id) ?? null;
    audit(req, 'mailops.queue.view', { target: message.queue_id, details: { by: user.username } });
    return { ...message, item };
  });

  const zActions = z.object({
    action: z.enum(['delete', 'hold', 'release', 'requeue', 'deliver']),
    ids: z.array(z.string().trim().min(1).max(30)).max(5000).optional(),
    matching: z.object({ queue: z.string().optional(), search: z.string().max(200).optional(), domain: z.string().max(253).optional() }).optional(),
  });

  app.post('/admin/mail/queue/actions', async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(zActions, req.body, req);
    let ids = body.ids ?? [];
    if (!ids.length && body.matching) {
      const found = filterQueue(await listQueue(), body.matching);
      ids = found.slice(0, 5000).map((i) => i.queue_id);
      if (!ids.length) return { done: [], failed: [], matched: 0 };
    }
    assertQueueIds(ids);
    const r = await queueAction(body.action as QueueAction, ids);
    audit(req, `mailops.queue.${body.action}`, { target: ids.length > 3 ? `${ids.length} pesan` : ids.join(','), details: { done: r.done.length, failed: r.failed.length } });
    return { ...r, matched: ids.length };
  });

  app.post('/admin/mail/queue/flush', async (req) => {
    requireRole(req, 'super_admin');
    const r = await flushQueue();
    audit(req, 'mailops.queue.flush', { target: 'deferred' });
    return { ok: true, ...r };
  });

  app.post('/admin/mail/queue/purge', async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(z.object({ queue: z.enum(['deferred', 'hold', 'all']), confirm: z.literal(true, { error: 'Konfirmasi diperlukan. / Confirmation required.' }) }), req.body, req);
    const r = await purgeQueue(body.queue);
    audit(req, 'mailops.queue.purge', { target: body.queue, details: { removed: r.removed } });
    return { ok: true, ...r };
  });

  // ------------------------------------------------------------------------- outbound limits
  app.get('/admin/mail/limits', async (req) => {
    requireRole(req, 'super_admin');
    const names = new Map(all<{ id: number; username: string }>('SELECT id, username FROM accounts').map((a) => [a.id, a.username]));
    return {
      defaults: mailopsSettings().outbound,
      overrides: limitOverrides(),
      package_limits: packageDomainLimits().map((p) => ({ ...p, account: names.get(p.account_id) ?? null })),
    };
  });

  app.put('/admin/mail/limits', async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(z.object({ scope: z.enum(['mailbox', 'domain']), target: z.string().trim().toLowerCase().min(3).max(254), per_hour: z.coerce.number().int().min(0).max(1_000_000), note: z.string().trim().max(200).optional() }), req.body, req);
    let target: string;
    if (body.scope === 'mailbox') {
      const e = zEmail.safeParse(body.target);
      if (!e.success) throw httpError.badRequest({ id: 'Alamat email tidak valid.', en: 'Invalid email address.' });
      target = e.data;
      if (!get('SELECT 1 FROM email_mailboxes WHERE address = ? COLLATE NOCASE', target)) throw httpError.notFound({ id: 'Kotak surat tidak ditemukan.', en: 'Mailbox not found.' });
    } else {
      const d = normalizeDomain(body.target);
      if (!d || !get('SELECT 1 FROM domains WHERE name = ? COLLATE NOCASE', d)) throw httpError.notFound({ id: 'Domain tidak ditemukan di server ini.', en: 'Domain not found on this server.' });
      target = d;
    }
    const before = get<{ id: number; per_hour: number; note: string | null }>('SELECT * FROM mailops_limit_overrides WHERE scope = ? AND target = ?', body.scope, target);
    run(
      `INSERT INTO mailops_limit_overrides (scope, target, per_hour, note) VALUES (?, ?, ?, ?)
       ON CONFLICT(scope, target) DO UPDATE SET per_hour = excluded.per_hour, note = excluded.note`,
      body.scope, target, body.per_hour, body.note ?? null,
    );
    try {
      await rebuildRspamd();
    } catch (e) {
      if (before) run('UPDATE mailops_limit_overrides SET per_hour = ?, note = ? WHERE id = ?', before.per_hour, before.note, before.id);
      else run('DELETE FROM mailops_limit_overrides WHERE scope = ? AND target = ?', body.scope, target);
      await rebuildRspamd().catch(() => undefined);
      throw e;
    }
    audit(req, 'mailops.limit.set', { target: `${body.scope}:${target}`, details: { per_hour: body.per_hour } });
    return get('SELECT * FROM mailops_limit_overrides WHERE scope = ? AND target = ?', body.scope, target);
  });

  app.delete('/admin/mail/limits/:limitId', async (req) => {
    requireRole(req, 'super_admin');
    const row = get<{ id: number; scope: string; target: string; per_hour: number; note: string | null }>('SELECT * FROM mailops_limit_overrides WHERE id = ?', Number((req.params as Record<string, string>).limitId) || 0);
    if (!row) throw httpError.notFound({ id: 'Batas tidak ditemukan.', en: 'Limit not found.' });
    run('DELETE FROM mailops_limit_overrides WHERE id = ?', row.id);
    try {
      await rebuildRspamd();
    } catch (e) {
      insert('mailops_limit_overrides', { scope: row.scope, target: row.target, per_hour: row.per_hour, note: row.note });
      await rebuildRspamd().catch(() => undefined);
      throw e;
    }
    audit(req, 'mailops.limit.remove', { target: `${row.scope}:${row.target}` });
    return { ok: true };
  });

  // -------------------------------------------------------------------------- Rspamd + logs
  app.get('/admin/mail/rspamd', async (req) => {
    requireRole(req, 'super_admin');
    return rspamdInfo();
  });

  app.post('/admin/mail/rspamd/password', async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(z.object({ password: z.string().min(1).max(128) }), req.body, req);
    await setControllerPassword(body.password);
    audit(req, 'mailops.rspamd.password', { target: 'rspamd' });
    return { ok: true };
  });

  app.get('/admin/mail/log', async (req) => {
    requireRole(req, 'super_admin');
    const query = parse(
      z.object({ lines: z.coerce.number().int().min(10).max(2000).default(200), search: z.string().max(200).optional(), level: z.enum(['all', 'problems']).default('all'), program: z.string().regex(/^[\w-]{1,30}$/).optional() }),
      req.query,
      req,
    );
    const { text, size } = await tailFile(MAIL_LOG, 2 * 1024 * 1024);
    let lines = text.split('\n').filter(Boolean);
    if (query.program) lines = lines.filter((l) => l.includes(`postfix/${query.program}[`) || l.includes(` ${query.program}[`) || l.includes(`/${query.program}[`));
    if (query.level === 'problems') lines = lines.filter((l) => /\b(warning|error|fatal|panic|reject|bounced|deferred|expired)\b/i.test(l));
    if (query.search) {
      const s = query.search.toLowerCase();
      lines = lines.filter((l) => l.toLowerCase().includes(s));
    }
    return { file: MAIL_LOG, size, lines: lines.slice(-query.lines) };
  });

  app.post('/admin/mail/log/refresh', async (req) => {
    requirePerm(req, 'mailops.manage');
    const r = await refreshDeliveries();
    return { ...r, pruned: pruneDeliveries() };
  });

  // ------------------------------------------------------------------- deliveries (all accounts)
  const staffScope = (req: Parameters<typeof requirePerm>[0]) => {
    const user = requirePerm(req, 'mailops.manage');
    if (user.role === 'super_admin') return { sql: '1=1', params: [] as (string | number)[] };
    const s = accountScope(user, 'a');
    return { sql: `(d.sender_account_id IN (SELECT a.id FROM accounts a WHERE ${s.where}) OR d.recipient_account_id IN (SELECT a.id FROM accounts a WHERE ${s.where}))`, params: [...s.params, ...s.params] as (string | number)[] };
  };

  app.get('/admin/mail/deliveries', async (req) => {
    const scope = staffScope(req);
    const q = listQuery(req);
    const query = parse(zQueryDelivery.extend({ account_id: z.coerce.number().int().positive().optional() }), req.query, req);
    await refreshDeliveries().catch(() => undefined);
    return queryDeliveries({
      scope,
      status: parseStatuses(query.status),
      direction: query.direction,
      search: q.search || undefined,
      domain: query.domain,
      accountId: query.account_id,
      from: query.from,
      to: query.to,
      page: q.page,
      perPage: q.perPage,
      order: (req.query as Record<string, string>).order ? q.order : 'DESC',
    });
  });

  // ---------------------------------------------------------------------- deliverability overview
  async function scopedDomains(req: Parameters<typeof requirePerm>[0]) {
    const user = requirePerm(req, 'mailops.manage');
    const q = listQuery(req);
    const s = accountScope(user, 'a');
    let sql = `SELECT d.*, a.username AS account_username FROM domains d JOIN accounts a ON a.id = d.account_id WHERE d.type IN ('primary', 'addon') AND ${s.where}`;
    const params: (string | number)[] = [...s.params];
    if (q.search) {
      sql += " AND (d.name LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\')";
      const t = `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      params.push(t, t);
    }
    const accountId = parse(zDeliverabilityQuery, req.query, req).account_id ?? 0;
    if (accountId) { sql += ' AND d.account_id = ?'; params.push(accountId); }
    return { q, rows: all<DomainRow & { account_username: string }>(`${sql} ORDER BY d.name LIMIT 5000`, ...params) };
  }

  app.get('/admin/mail/deliverability', async (req) => {
    const { q, rows } = await scopedDomains(req);
    const wanted = (parse(zDeliverabilityQuery, req.query, req).status ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const reports: { account_username: string; report: Awaited<ReturnType<typeof reportFor>> }[] = [];
    for (let i = 0; i < rows.length; i += 50) {
      const part = await Promise.all(rows.slice(i, i + 50).map(async (d) => ({ account_username: d.account_username, report: await reportFor(d) })));
      reports.push(...part);
    }
    const summary = { ok: 0, warning: 0, error: 0, missing: 0 };
    for (const r of reports) {
      const k = RANK[r.report.overall] >= 3 ? 'error' : RANK[r.report.overall] === 2 ? 'missing' : RANK[r.report.overall] === 1 ? 'warning' : 'ok';
      summary[k]++;
    }
    const filtered = wanted.length ? reports.filter((r) => wanted.includes(r.report.overall)) : reports;
    const perPage = q.perPage;
    const pages = Math.max(1, Math.ceil(filtered.length / perPage));
    const page = Math.min(q.page, pages);
    const items = filtered.slice((page - 1) * perPage, page * perPage).map((r) => ({
      domain_id: r.report.domain_id,
      domain: r.report.domain,
      account_id: r.report.account_id,
      account_username: r.account_username,
      overall: r.report.overall,
      dkim: { status: r.report.dkim.status, selector: r.report.dkim.selector },
      spf: { status: r.report.spf.status },
      dmarc: { status: r.report.dmarc.status },
      zone_local: r.report.zone.local,
    }));
    return { items, total: filtered.length, page, perPage, pages, summary };
  });

  app.post('/admin/mail/deliverability/repair', async (req, reply) => {
    const user = requirePerm(req, 'mailops.manage');
    const body = parse(z.object({ domain_ids: z.array(z.coerce.number().int().positive()).max(5000).optional() }), req.body ?? {}, req);
    const { rows } = await scopedDomains(req);
    const allowed = new Set(rows.map((r) => r.id));
    let ids = body.domain_ids?.length ? body.domain_ids.filter((i) => allowed.has(i)) : [];
    if (!body.domain_ids?.length) {
      for (const d of rows) if ((await reportFor(d)).overall !== 'ok') ids.push(d.id);
    }
    ids = [...new Set(ids)];
    if (!ids.length) return { ok: true, queued: 0 };
    const jobId = enqueue('mailops.repair', { domainIds: ids }, { title: `Perbaiki deliverabilitas ${ids.length} domain`, userId: user.id });
    audit(req, 'mailops.repair.bulk', { target: `${ids.length} domain` });
    reply.code(202);
    return { queued: ids.length, job: getJob(jobId)! };
  });

  app.post('/admin/mail/deliverability/:domainId/repair', async (req) => {
    const user = requirePerm(req, 'mailops.manage');
    const s = accountScope(user, 'a');
    const d = get<DomainRow & { reseller_id: number | null }>(
      `SELECT d.* FROM domains d JOIN accounts a ON a.id = d.account_id WHERE d.id = ? AND d.type IN ('primary', 'addon') AND ${s.where}`,
      Number((req.params as Record<string, string>).domainId) || 0, ...s.params,
    );
    if (!d) throw httpError.notFound({ id: 'Domain tidak ditemukan.', en: 'Domain not found.' });
    const r = await repairDomain({ id: d.account_id } as Pick<AccountRow, 'id'>, d);
    audit(req, 'mailops.repair', { accountId: d.account_id, target: d.name, details: { fixed: r.fixed.map((f) => f.item) } });
    return r;
  });
}
