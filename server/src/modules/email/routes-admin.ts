/** Admin-area (WHM-like) routes and the public mail-client auto-configuration endpoints. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { accountScope, requirePerm, requireRole } from '../../core/auth.ts';
import { audit } from '../../core/audit.ts';
import { get, paginate, scalar } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, sortColumn } from '../../core/http.ts';
import { enqueue } from '../../core/jobs.ts';
import { sys } from '../../core/system.ts';
import { zEmail } from '../../core/validators.ts';
import { outlookXml, thunderbirdXml } from './clientconfig.ts';
import { DOVECOT_PASSWD, POSTFIX_FILES, effectiveRouting, pct, usageMb, type EmailDomainRow, type MailboxRow } from './common.ts';
import { MAILBOX_EXTRA_COLS, mailboxView, parse } from './helpers.ts';
import { rebuildState } from './provision.ts';
import { refreshUsage } from './service.ts';

/** Is `domain` a locally hosted mail domain of an active account? */
function hostedDomain(domain: string): boolean {
  const d = get<{ id: number }>(
    "SELECT d.id FROM domains d JOIN accounts a ON a.id = d.account_id WHERE d.name = ? COLLATE NOCASE AND d.type IN ('primary', 'addon') AND a.status <> 'provisioning'",
    domain.toLowerCase(),
  );
  if (!d) return false;
  return effectiveRouting(get<EmailDomainRow>('SELECT * FROM email_domains WHERE domain_id = ?', d.id)) !== 'remote';
}

export function registerAdminRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ admin
  app.get('/admin/email/mailboxes', async (req) => {
    const user = requirePerm(req, 'email.manage');
    const q = listQuery(req);
    const query = req.query as Record<string, string>;
    const scope = accountScope(user, 'a');
    let sql = `SELECT m.*, ${MAILBOX_EXTRA_COLS}, a.username AS account_username, a.primary_domain AS account_domain FROM email_mailboxes m JOIN accounts a ON a.id = m.account_id WHERE ${scope.where}`;
    const params: (string | number)[] = [...scope.params];
    if (q.search) {
      sql += " AND (m.address LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\')";
      params.push(likeTerm(q.search), likeTerm(q.search));
    }
    if (query.account_id && Number(query.account_id) > 0) {
      sql += ' AND m.account_id = ?';
      params.push(Number(query.account_id));
    }
    if (query.domain) {
      sql += ' AND m.domain = ? COLLATE NOCASE';
      params.push(query.domain.toLowerCase());
    }
    const orderBy = `${sortColumn(q.sort, { address: 'm.address', account: 'a.username', quota: 'm.quota_mb', usage: 'm.usage_bytes', created: 'm.created_at' }, 'm.address')} ${q.order}`;
    const page = paginate<MailboxRow & { account_username: string; account_domain: string }>(sql, params, { page: q.page, perPage: q.perPage, orderBy });
    return { ...page, items: page.items.map((m) => ({ ...mailboxView(m), account_id: m.account_id, account_username: m.account_username, account_domain: m.account_domain })) };
  });

  app.get('/admin/email/accounts', async (req) => {
    const user = requirePerm(req, 'email.manage');
    const q = listQuery(req);
    const scope = accountScope(user, 'a');
    let sql = `SELECT a.id AS account_id, a.username, a.primary_domain,
      (SELECT COUNT(*) FROM email_mailboxes m WHERE m.account_id = a.id) AS mailboxes,
      (SELECT COALESCE(SUM(m.usage_bytes), 0) FROM email_mailboxes m WHERE m.account_id = a.id) AS usage_bytes,
      (SELECT COALESCE(SUM(m.quota_mb), 0) FROM email_mailboxes m WHERE m.account_id = a.id) AS quota_mb,
      (SELECT COUNT(*) FROM email_forwarders f WHERE f.account_id = a.id) AS forwarders,
      (SELECT COUNT(*) FROM email_lists l WHERE l.account_id = a.id) AS lists
      FROM accounts a WHERE ${scope.where}`;
    const params: (string | number)[] = [...scope.params];
    if (q.search) {
      sql += " AND (a.username LIKE ? ESCAPE '\\' OR a.primary_domain LIKE ? ESCAPE '\\')";
      params.push(likeTerm(q.search), likeTerm(q.search));
    }
    const orderBy = `${sortColumn(q.sort, { username: 'a.username', mailboxes: 'mailboxes', usage: 'usage_bytes' }, 'a.username')} ${q.order}`;
    const page = paginate<{ account_id: number; username: string; primary_domain: string; mailboxes: number; usage_bytes: number; quota_mb: number; forwarders: number; lists: number }>(sql, params, { page: q.page, perPage: q.perPage, orderBy });
    return {
      ...page,
      items: page.items.map((r) => ({
        account_id: r.account_id, username: r.username, primary_domain: r.primary_domain, mailboxes: r.mailboxes, forwarders: r.forwarders, lists: r.lists,
        usage_mb: usageMb(r.usage_bytes), quota_mb: r.quota_mb, usage_percent: pct(r.usage_bytes / 1048576, r.quota_mb),
      })),
    };
  });

  app.get('/admin/email/status', async (req) => {
    requireRole(req, 'super_admin');
    const files = [] as { path: string; exists: boolean; bytes: number }[];
    for (const p of [...Object.values(POSTFIX_FILES), DOVECOT_PASSWD]) {
      const st = await sys.stat(p);
      files.push({ path: p, exists: !!st, bytes: st?.size ?? 0 });
    }
    const services: Record<string, string> = {};
    for (const svc of ['postfix', 'dovecot']) {
      const r = await sys.service(svc, 'is-active', { allowFail: true, simulate: () => ({ stdout: 'active\n' }) }).catch(() => null);
      services[svc] = r ? r.stdout.trim() || (r.code === 0 ? 'active' : 'inactive') : 'unknown';
    }
    return {
      services,
      files,
      totals: {
        mailboxes: Number(scalar('SELECT COUNT(*) FROM email_mailboxes')),
        forwarders: Number(scalar('SELECT COUNT(*) FROM email_forwarders')),
        lists: Number(scalar('SELECT COUNT(*) FROM email_lists')),
        domains: Number(scalar('SELECT COUNT(DISTINCT domain_id) FROM email_mailboxes')),
        usage_mb: usageMb(Number(scalar('SELECT COALESCE(SUM(usage_bytes), 0) FROM email_mailboxes'))),
      },
      last_rebuild: { at: rebuildState.at, error: rebuildState.error, changed: rebuildState.changed },
      mode: sys.mode,
    };
  });

  app.post('/admin/email/rebuild', async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    const jobId = enqueue('email.rebuild', {}, { title: 'Membangun ulang konfigurasi email', userId: user.id });
    audit(req, 'email.rebuild', { details: { job: jobId } });
    reply.code(202);
    return { job: { id: jobId } };
  });

  app.post('/admin/email/usage/refresh', async (req) => {
    requireRole(req, 'super_admin');
    return { updated: await refreshUsage() };
  });

  // ----------------------------------------------------------------- public
  try {
    app.addContentTypeParser(['text/xml', 'application/xml'], { parseAs: 'string' }, (_req, body, done) => done(null, body));
  } catch {
    /* parser already registered by another module */
  }

  /** Thunderbird: http(s)://autoconfig.<domain>/mail/config-v1.1.xml?emailaddress=user@domain (nginx proxies here). */
  app.get('/public/email/autoconfig', async (req, reply) => {
    const { emailaddress } = parse(z.object({ emailaddress: zEmail }), req.query, req);
    const domain = emailaddress.split('@')[1]!;
    if (!hostedDomain(domain)) throw httpError.notFound();
    return reply.header('content-type', 'application/xml; charset=utf-8').header('cache-control', 'public, max-age=3600').send(thunderbirdXml(domain, emailaddress));
  });

  /** Outlook: POST https://autodiscover.<domain>/autodiscover/autodiscover.xml (nginx adds the x-kp-client header). */
  const autodiscover = async (req: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) => {
    const raw = typeof req.body === 'string' ? req.body : '';
    const fromBody = /<EMailAddress>\s*([^<\s]+)\s*<\/EMailAddress>/i.exec(raw)?.[1];
    const fromQuery = (req.query as Record<string, string>).emailaddress;
    const parsed = zEmail.safeParse(fromBody ?? fromQuery);
    if (!parsed.success || !hostedDomain(parsed.data.split('@')[1]!)) throw httpError.notFound();
    return reply.header('content-type', 'application/xml; charset=utf-8').send(outlookXml(parsed.data));
  };
  app.post('/public/email/autodiscover', autodiscover);
  app.get('/public/email/autodiscover', autodiscover);
}

