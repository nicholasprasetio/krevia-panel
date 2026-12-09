/**
 * email module — mailboxes, forwarders, default address, routing, autoresponders, filters, mailing lists.
 * Owns the Postfix virtual maps (/etc/postfix/krevia), the Dovecot passwd-file and per-mailbox Sieve scripts.
 * Docs: docs/api/email.md
 */
import { accountScope } from '../../core/auth.ts';
import { all, get, run, scalar } from '../../core/db.ts';
import { registerUsageProvider } from '../../core/features.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSearchProvider } from '../../core/search.ts';
import { auditSystem } from '../../core/audit.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import type { EmailDomainRow } from './common.ts';
import { rebuildEverything, rebuildMaps } from './provision.ts';
import { registerAdminRoutes } from './routes-admin.ts';
import { registerListRoutes } from './routes-lists.ts';
import { registerMailRoutes } from './routes-mail.ts';
import { registerRuleRoutes } from './routes-rules.ts';
import { detectRouting } from './routing.ts';
import { ensureEmailDomain, purgeDomainMail, refreshUsage } from './service.ts';
import { seedEmail } from './seed.ts';

const count = (table: string) => (a: AccountRow) => Number(scalar(`SELECT COUNT(*) FROM ${table} WHERE account_id = ?`, a.id));
registerUsageProvider('email_accounts', count('email_mailboxes'));
registerUsageProvider('email_forwarders', count('email_forwarders'));
registerUsageProvider('mailing_lists', count('email_lists'));
registerUsageProvider('email_autoresponders', count('email_autoresponders'));

registerSearchProvider('email', (user, q) => {
  const term = q.trim();
  if (term.length < 2) return [];
  const scope = accountScope(user, 'a');
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return all<{ address: string; account_id: number; username: string }>(
    `SELECT m.address, m.account_id, a.username FROM email_mailboxes m JOIN accounts a ON a.id = m.account_id WHERE ${scope.where} AND m.address LIKE ? ESCAPE '\\' ORDER BY m.address LIMIT 8`,
    ...scope.params, like,
  ).map((r) => ({ type: 'email', title: r.address, subtitle: `Email · ${r.username}`, url: `/hosting/${r.account_id}/email` }));
});

/** Re-detect routing of every domain in "auto" mode; rebuild when the effective routing changed. */
async function detectAll(): Promise<number> {
  let changed = 0;
  const rows = all<EmailDomainRow & { name: string }>("SELECT ed.*, d.name FROM email_domains ed JOIN domains d ON d.id = ed.domain_id WHERE ed.routing = 'auto'");
  for (const r of rows) {
    const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', r.account_id);
    if (!account) continue;
    const det = await detectRouting({ name: r.name }, account);
    if (det.routing !== r.detected_routing) changed++;
    run('UPDATE email_domains SET detected_routing = ?, detected_at = ? WHERE id = ?', det.routing, sqlDate(), r.id);
  }
  if (changed) await rebuildMaps();
  return changed;
}

export default defineModule({
  name: 'email',
  order: 220,
  schema: readSchema(import.meta.url),
  features: [
    { key: 'email', group: 'email', label: { id: 'Akun email', en: 'Email accounts' }, description: { id: 'Kotak surat, webmail dan pengaturan perangkat.', en: 'Mailboxes, webmail and device setup.' } },
    { key: 'email_forwarders', group: 'email', label: { id: 'Forwarder & alamat bawaan', en: 'Forwarders & default address' } },
    { key: 'autoresponders', group: 'email', label: { id: 'Autoresponder', en: 'Autoresponders' } },
    { key: 'email_filters', group: 'email', label: { id: 'Filter email', en: 'Email filters' } },
    { key: 'mailing_lists', group: 'email', label: { id: 'Milis (mailing list)', en: 'Mailing lists' } },
    { key: 'email_routing', group: 'email', label: { id: 'Routing email', en: 'Email routing' } },
  ],
  permissions: [{ key: 'email.manage', group: 'email', label: { id: 'Kelola email pelanggan', en: 'Manage customer email' }, default: true }],

  async routes(app) {
    registerMailRoutes(app);
    registerRuleRoutes(app);
    registerListRoutes(app);
    registerAdminRoutes(app);
  },

  hooks: {
    'account.deleting': async ({ account }) => {
      for (const d of all<DomainRow>('SELECT * FROM domains WHERE account_id = ?', account.id)) await purgeDomainMail(account, d);
      run('DELETE FROM email_mailboxes WHERE account_id = ?', account.id);
      run('DELETE FROM email_forwarders WHERE account_id = ?', account.id);
      run('DELETE FROM email_lists WHERE account_id = ?', account.id);
      run('DELETE FROM email_domains WHERE account_id = ?', account.id);
      await rebuildMaps();
    },
    // the domains rows are still present while 'account.deleting' runs: re-render once more after the account is gone
    'account.deleted': async () => { await rebuildMaps(); },
    'account.suspended': async () => { await rebuildMaps(); },
    'account.unsuspended': async () => { await rebuildMaps(); },
    'domain.created': async ({ domain }) => {
      if (domain.type === 'primary' || domain.type === 'addon') ensureEmailDomain(domain);
      await rebuildMaps();
    },
    'domain.deleting': async ({ domain, account }) => {
      await purgeDomainMail(account, domain);
    },
    'domain.deleted': async () => { await rebuildMaps(); },
  },

  jobs: {
    'email.rebuild': async (ctx) => {
      ctx.progress(10, 'Menulis ulang peta Postfix dan pengguna Dovecot…');
      const res = await rebuildEverything();
      ctx.log(`${res.files.length} berkas diperbarui, ${res.sieve} skrip Sieve diperbarui.`);
      for (const f of res.failed) ctx.log(`Gagal: ${f}`);
      return res;
    },
  },

  timers: [
    {
      name: 'usage-scan',
      everyMs: 30 * 60_000,
      run: async () => {
        try {
          await refreshUsage();
        } catch (e) {
          auditSystem('email.usage_scan_failed', { details: { error: (e as Error).message } });
        }
      },
    },
    {
      name: 'routing-detect',
      everyMs: 15 * 60_000,
      run: async () => {
        try {
          await detectAll();
        } catch (e) {
          auditSystem('email.routing_detect_failed', { details: { error: (e as Error).message } });
        }
      },
    },
  ],

  async seed(ctx) {
    await seedEmail(ctx);
  },
});
