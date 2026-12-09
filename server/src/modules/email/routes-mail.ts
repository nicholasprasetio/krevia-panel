/** Hosting-area routes: overview, mailboxes, usage, webmail and device configuration. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { all, get, insert, paginate, run, scalar, tx } from '../../core/db.ts';
import { upsertManagedRecord } from '../../core/dns.ts';
import { accountHasFeature, accountLimits, accountUsage, assertLimit } from '../../core/features.ts';
import { httpError, likeTerm, listQuery, sortColumn } from '../../core/http.ts';
import { randomPassword } from '../../core/util.ts';
import { zDomain, zEmailLocal, zPassword } from '../../core/validators.ts';
import { clientSettings, mobileconfig, outlookXml, thunderbirdXml } from './clientconfig.ts';
import {
  accountMailDomains, addressTaken, addressTakenError, effectiveRouting, mailDomainOrFail, maildirOf, pct, usageMb,
  type EmailDomainRow, type MailboxRow,
} from './common.ts';
import { hashMailPassword } from './hash.ts';
import { MAILBOX_EXTRA_COLS, accountFor, assertQuota, commit, mailboxOf, mailboxView, paramId, quotaRules, reinsert, zBoolish, parse } from './helpers.ts';
import { assertNoSymlinks, ensureMaildir, rebuildMaps, removeMaildir } from './provision.ts';
import { ensureEmailDomain, mailServerHost, refreshUsage, webmailBase } from './service.ts';

/** Create autoconfig/autodiscover CNAMEs so mail clients find the settings (best effort, never fatal). */
async function publishDiscoveryDns(domain: string) {
  try {
    for (const name of ['autoconfig', 'autodiscover']) {
      await upsertManagedRecord(domain, 'email', { name, type: 'CNAME', content: `${mailServerHost()}.` });
    }
  } catch {
    /* DNS conflicts (customer-defined record) are not an error for mail */
  }
}

const createSchema = z
  .object({
    local: zEmailLocal,
    domain: zDomain,
    password: zPassword.optional(),
    generate: zBoolish.optional(),
    quota_mb: z.coerce.number().int().min(0).max(1_000_000).optional(),
  })
  .refine((v) => v.password || v.generate, { message: 'Isi kata sandi atau pilih buat otomatis. / Provide a password or choose generate.', path: ['password'] });

const patchSchema = z
  .object({
    quota_mb: z.coerce.number().int().min(0).max(1_000_000).optional(),
    login_enabled: zBoolish.optional(),
    incoming_enabled: zBoolish.optional(),
    outgoing_enabled: zBoolish.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Tidak ada perubahan. / Nothing to change.' });

export function registerMailRoutes(app: FastifyInstance) {
  const base = '/accounts/:accountId/email';

  // ---------------------------------------------------------------- overview
  app.get(`${base}/overview`, async (req) => {
    const account = accountFor(req, 'email');
    const limits = accountLimits(account);
    const usage = accountUsage(account);
    const domains = accountMailDomains(account).map((d) => {
      const ed = get<EmailDomainRow>('SELECT * FROM email_domains WHERE domain_id = ?', d.id);
      return {
        domain_id: d.id,
        domain: d.name,
        type: d.type,
        routing: ed?.routing ?? 'auto',
        effective_routing: effectiveRouting(ed),
        mailboxes: Number(scalar('SELECT COUNT(*) FROM email_mailboxes WHERE domain_id = ?', d.id)),
        forwarders: Number(scalar('SELECT COUNT(*) FROM email_forwarders WHERE domain_id = ?', d.id)),
        lists: Number(scalar('SELECT COUNT(*) FROM email_lists WHERE domain_id = ?', d.id)),
      };
    });
    const totals = get<{ used: number; quota: number }>('SELECT COALESCE(SUM(usage_bytes),0) used, COALESCE(SUM(quota_mb),0) quota FROM email_mailboxes WHERE account_id = ?', account.id)!;
    return {
      mailboxes: { used: usage.email_accounts ?? 0, limit: limits.max_email_accounts ?? 0 },
      forwarders: { used: usage.email_forwarders ?? 0, limit: limits.max_email_forwarders ?? 0 },
      lists: { used: usage.mailing_lists ?? 0, limit: limits.max_mailing_lists ?? 0 },
      autoresponders: Number(scalar('SELECT COUNT(*) FROM email_autoresponders WHERE account_id = ? AND enabled = 1', account.id)),
      filters: Number(scalar('SELECT COUNT(*) FROM email_filters WHERE account_id = ?', account.id)),
      quota_per_mailbox_max_mb: limits.email_quota_mb ?? 0,
      default_quota_mb: quotaRules(account).default,
      disk_used_mb: usageMb(totals.used),
      disk_allocated_mb: totals.quota,
      domains,
      features: {
        forwarders: accountHasFeature(account, 'email_forwarders'),
        autoresponders: accountHasFeature(account, 'autoresponders'),
        filters: accountHasFeature(account, 'email_filters'),
        lists: accountHasFeature(account, 'mailing_lists'),
        routing: accountHasFeature(account, 'email_routing'),
      },
      webmail_url: webmailBase(),
      mail_host: mailServerHost(),
    };
  });

  // --------------------------------------------------------------- mailboxes
  app.get(`${base}/mailboxes`, async (req) => {
    const account = accountFor(req, 'email');
    const q = listQuery(req);
    const dom = String((req.query as Record<string, string>).domain ?? '').toLowerCase();
    let sql = `SELECT m.*, ${MAILBOX_EXTRA_COLS} FROM email_mailboxes m WHERE m.account_id = ?`;
    const params: (string | number)[] = [account.id];
    if (q.search) {
      sql += " AND m.address LIKE ? ESCAPE '\\'";
      params.push(likeTerm(q.search));
    }
    if (dom) {
      sql += ' AND m.domain = ? COLLATE NOCASE';
      params.push(dom);
    }
    const orderBy = `${sortColumn(q.sort, { address: 'm.address', quota: 'm.quota_mb', usage: 'm.usage_bytes', created: 'm.created_at' }, 'm.address')} ${q.order}`;
    const page = paginate<MailboxRow>(sql, params, { page: q.page, perPage: q.perPage, orderBy });
    return { ...page, items: page.items.map(mailboxView) };
  });

  app.post(`${base}/mailboxes`, async (req, reply) => {
    const account = accountFor(req, 'email', true);
    const body = parse(createSchema, req.body, req);
    const domain = mailDomainOrFail(account, body.domain);
    assertLimit(account, 'max_email_accounts', Number(scalar('SELECT COUNT(*) FROM email_mailboxes WHERE account_id = ?', account.id)));
    const quota = body.quota_mb ?? quotaRules(account).default;
    assertQuota(account, quota);
    const address = `${body.local}@${domain.name}`;
    if (addressTaken(address)) throw addressTakenError(address);
    const password = body.password ?? randomPassword(16);
    const firstOfDomain = !scalar('SELECT COUNT(*) FROM email_mailboxes WHERE domain_id = ?', domain.id);
    ensureEmailDomain(domain);
    const id = insert('email_mailboxes', {
      account_id: account.id, domain_id: domain.id, domain: domain.name, local: body.local, address,
      password_hash: hashMailPassword(password), quota_mb: quota,
    });
    await commit(() => { run('DELETE FROM email_mailboxes WHERE id = ?', id); }, async () => {
      await ensureMaildir(account, domain.name, body.local);
      await rebuildMaps();
    });
    if (firstOfDomain) await publishDiscoveryDns(domain.name);
    audit(req, 'email.mailbox.create', { accountId: account.id, target: address, details: { quota_mb: quota } });
    reply.code(201);
    return { ...mailboxView(mailboxOf(account, id)), ...(body.password ? {} : { password }) };
  });

  app.get(`${base}/mailboxes/:id`, async (req) => {
    const account = accountFor(req, 'email');
    return mailboxView(mailboxOf(account, paramId(req)));
  });

  app.patch(`${base}/mailboxes/:id`, async (req) => {
    const account = accountFor(req, 'email', true);
    const m = mailboxOf(account, paramId(req));
    const body = parse(patchSchema, req.body, req);
    if (body.quota_mb !== undefined) assertQuota(account, body.quota_mb);
    const changes: Record<string, number> = {};
    if (body.quota_mb !== undefined) changes.quota_mb = body.quota_mb;
    for (const k of ['login_enabled', 'incoming_enabled', 'outgoing_enabled'] as const) if (body[k] !== undefined) changes[k] = body[k] ? 1 : 0;
    const cols = Object.keys(changes);
    run(`UPDATE email_mailboxes SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...Object.values(changes), m.id);
    await commit(() => { reinsert('email_mailboxes', m as unknown as Record<string, unknown>); });
    audit(req, 'email.mailbox.update', { accountId: account.id, target: m.address, details: changes });
    return mailboxView(mailboxOf(account, m.id));
  });

  app.post(`${base}/mailboxes/:id/password`, async (req) => {
    const account = accountFor(req, 'email', true);
    const m = mailboxOf(account, paramId(req));
    const body = parse(z.object({ password: zPassword.optional(), generate: zBoolish.optional() }).refine((v) => v.password || v.generate, { message: 'Isi kata sandi atau pilih buat otomatis. / Provide a password or choose generate.', path: ['password'] }), req.body, req);
    const password = body.password ?? randomPassword(16);
    run("UPDATE email_mailboxes SET password_hash = ?, updated_at = datetime('now') WHERE id = ?", hashMailPassword(password), m.id);
    await commit(() => { reinsert('email_mailboxes', m as unknown as Record<string, unknown>); });
    audit(req, 'email.mailbox.password', { accountId: account.id, target: m.address });
    return { ok: true, ...(body.password ? {} : { password }) };
  });

  app.delete(`${base}/mailboxes/:id`, async (req) => {
    const account = accountFor(req, 'email', true);
    const m = mailboxOf(account, paramId(req));
    const deleteData = (req.query as Record<string, string>).delete_data !== 'false' && (req.query as Record<string, string>).delete_data !== '0';
    if (deleteData) await assertNoSymlinks(account, maildirOf(account, m.domain, m.local)); // refuse before anything is deleted
    const filters = all('SELECT * FROM email_filters WHERE mailbox_id = ?', m.id);
    const responders = all('SELECT * FROM email_autoresponders WHERE mailbox_id = ?', m.id);
    run('DELETE FROM email_mailboxes WHERE id = ?', m.id);
    await commit(() => tx(() => {
      reinsert('email_mailboxes', m as unknown as Record<string, unknown>);
      for (const f of filters) reinsert('email_filters', f);
      for (const r of responders) reinsert('email_autoresponders', r);
    }));
    if (deleteData) await removeMaildir(account, m.domain, m.local);
    audit(req, 'email.mailbox.delete', { accountId: account.id, target: m.address, details: { deleted_data: deleteData } });
    return { ok: true };
  });

  // ------------------------------------------------------------ usage / disk
  const usageView = (accountId: number) => {
    const items = all<MailboxRow>('SELECT * FROM email_mailboxes WHERE account_id = ? ORDER BY usage_bytes DESC, address', accountId).map((m) => ({
      id: m.id, address: m.address, usage_mb: usageMb(m.usage_bytes), quota_mb: m.quota_mb,
      usage_percent: pct(m.usage_bytes / 1048576, m.quota_mb), message_count: m.message_count, updated_at: m.usage_updated_at,
    }));
    return { items, total_mb: Math.round(items.reduce((s, i) => s + i.usage_mb, 0) * 100) / 100, quota_total_mb: items.reduce((s, i) => s + i.quota_mb, 0) };
  };
  app.get(`${base}/usage`, async (req) => usageView(accountFor(req, 'email').id));
  app.post(`${base}/usage/refresh`, async (req) => {
    const account = accountFor(req, 'email');
    const updated = await refreshUsage(account.id);
    return { updated, ...usageView(account.id) };
  });

  // -------------------------------------------------------- webmail & devices
  app.get(`${base}/mailboxes/:id/webmail`, async (req) => {
    const account = accountFor(req, 'email');
    const m = mailboxOf(account, paramId(req));
    return { url: `${webmailBase()}?_user=${encodeURIComponent(m.address)}`, address: m.address };
  });

  app.get(`${base}/mailboxes/:id/client-config`, async (req) => {
    const account = accountFor(req, 'email');
    const m = mailboxOf(account, paramId(req));
    return { ...clientSettings(m.address), downloads: ['thunderbird', 'outlook', 'apple'].map((kind) => ({ kind, url: `/api/accounts/${account.id}/email/mailboxes/${m.id}/client-config/${kind}` })) };
  });

  app.get(`${base}/mailboxes/:id/client-config/:kind`, async (req, reply) => {
    const account = accountFor(req, 'email');
    const m = mailboxOf(account, paramId(req));
    const parsedKind = z.enum(['thunderbird', 'outlook', 'apple']).safeParse((req.params as { kind: string }).kind);
    if (!parsedKind.success) throw httpError.notFound();
    const kind = parsedKind.data;
    if (kind === 'thunderbird') {
      return reply.header('content-type', 'application/xml; charset=utf-8').header('content-disposition', 'attachment; filename="config-v1.1.xml"').send(thunderbirdXml(m.domain, m.address));
    }
    if (kind === 'outlook') {
      return reply.header('content-type', 'application/xml; charset=utf-8').header('content-disposition', 'attachment; filename="autodiscover.xml"').send(outlookXml(m.address));
    }
    if (kind === 'apple') {
      return reply.header('content-type', 'application/x-apple-aspen-config; charset=utf-8').header('content-disposition', `attachment; filename="${m.domain}-${m.local}.mobileconfig"`).send(mobileconfig(m.address, m.local));
    }
    throw httpError.notFound();
  });
}
