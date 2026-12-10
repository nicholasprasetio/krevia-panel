/**
 * mailops — spam filter (Rspamd), deliverability (DKIM/SPF/DMARC), delivery tracking, mail queue and mail server settings.
 * Account routes: /api/accounts/:accountId/{spam,deliverability,track-delivery}; admin routes: /api/admin/mail/*.
 */
import { auditSystem } from '../../core/audit.ts';
import { all, get, run } from '../../core/db.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { stateSet } from './common.ts';
import { pruneDeliveries, refreshDeliveries, simulateSince, simulateTraffic, simQueueBody } from './deliveries.ts';
import { deleteKey, type DkimRow } from './dkim.ts';
import { disableDkim, dmarcConfigOf, provisionDomain, publishDmarc, publishSpf, purgeRetiredKeys, spfConfigOf } from './deliverability.ts';
import { applyPostfix } from './postfix.ts';
import { expireSimQueue } from './queue.ts';
import { rebuildAllSpam, rebuildRspamd } from './rspamd.ts';
import { registerAdminRoutes } from './routes-admin.ts';
import { registerAccountRoutes } from './routes-account.ts';
import { listMailboxes, listMailDomains } from '../email/service.ts';

const esc = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

async function safely(label: string, target: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    auditSystem(`mailops.${label}_failed`, { target, details: { error: (e as Error).message } });
  }
}

function dropDomainRows(accountId: number, domain: string) {
  run("DELETE FROM mailops_spam_settings WHERE account_id = ? AND (target = ? COLLATE NOCASE OR target LIKE ? ESCAPE '\\')", accountId, `@${domain}`, `%@${esc(domain)}`);
  run("DELETE FROM mailops_limit_overrides WHERE (scope = 'domain' AND target = ? COLLATE NOCASE) OR (scope = 'mailbox' AND target LIKE ? ESCAPE '\\')", domain, `%@${esc(domain)}`);
}

export default defineModule({
  name: 'mailops',
  order: 230,
  schema: readSchema(import.meta.url),
  features: [
    { key: 'spam_filter', group: 'email', label: { id: 'Filter spam', en: 'Spam filters' }, description: { id: 'Ambang spam, daftar izin/blokir dan pemindahan ke Junk.', en: 'Spam threshold, allow/block lists and moving mail to Junk.' } },
    { key: 'email_deliverability', group: 'email', label: { id: 'Deliverabilitas email (DKIM/SPF/DMARC)', en: 'Email deliverability (DKIM/SPF/DMARC)' } },
    { key: 'track_delivery', group: 'email', label: { id: 'Lacak pengiriman email', en: 'Track email delivery' } },
  ],
  permissions: [
    { key: 'mailops.manage', group: 'email', label: { id: 'Kelola deliverabilitas & pelacakan email pelanggan', en: 'Manage customer email deliverability & tracking' }, default: true },
  ],

  async routes(app) {
    registerAccountRoutes(app);
    registerAdminRoutes(app);
  },

  hooks: {
    'domain.created': async ({ domain, account }) => {
      if (domain.type !== 'primary' && domain.type !== 'addon') return;
      await safely('provision', domain.name, async () => {
        await provisionDomain(account, domain);
        await rebuildRspamd();
      });
    },
    'domain.deleting': async ({ domain, account }) => {
      if (domain.type !== 'primary' && domain.type !== 'addon') return;
      await safely('domain_cleanup', domain.name, async () => {
        await disableDkim(domain.name, { dns: false });
        dropDomainRows(account.id, domain.name.toLowerCase());
      });
    },
    'domain.deleted': async ({ domain }) => {
      if (domain.type !== 'primary' && domain.type !== 'addon') return;
      await safely('rebuild', domain.name, rebuildAllSpam);
    },
    'account.deleting': async ({ account }) => {
      await safely('account_cleanup', account.username, async () => {
        for (const k of all<DkimRow>('SELECT * FROM mailops_dkim_keys WHERE account_id = ?', account.id)) await deleteKey(k);
        for (const d of all<{ name: string }>('SELECT name FROM domains WHERE account_id = ?', account.id)) dropDomainRows(account.id, d.name.toLowerCase());
        run('DELETE FROM mailops_spam_lists WHERE account_id = ?', account.id);
        // Account ids can be reused by SQLite: never let a future account inherit this account's mail history.
        run('UPDATE mailops_deliveries SET sender_account_id = NULL WHERE sender_account_id = ?', account.id);
        run('UPDATE mailops_deliveries SET recipient_account_id = NULL WHERE recipient_account_id = ?', account.id);
      });
    },
    'account.deleted': async ({ account }) => {
      await safely('rebuild', account.username, rebuildAllSpam);
    },
    'account.package_changed': async ({ account }) => {
      await safely('ratelimit', account.username, () => rebuildRspamd());
    },
    'account.updated': async ({ account, changes }) => {
      if (!('package_id' in changes) && !('limits' in changes) && !('limit_overrides' in changes)) return;
      await safely('ratelimit', account.username, () => rebuildRspamd());
    },
  },

  jobs: {},

  timers: [
    {
      name: 'delivery-log',
      everyMs: 60_000,
      runOnStart: true,
      run: async () => {
        await simulateSince().catch(() => 0);
        await refreshDeliveries();
      },
    },
    {
      name: 'apply-config',
      everyMs: 6 * 3600_000,
      runOnStart: true,
      run: async () => {
        await safely('apply', 'config', async () => {
          await rebuildAllSpam();
          await applyPostfix();
        });
      },
    },
    {
      name: 'maintenance',
      everyMs: 6 * 3600_000,
      run: async () => {
        await purgeRetiredKeys().catch(() => 0);
        pruneDeliveries();
        await expireSimQueue().catch(() => 0);
      },
    },
  ],

  async seed(ctx) {
    const account = ctx.accounts[0];
    if (!account) return;
    const demo: AccountRow[] = ctx.accounts.slice(0, 3);
    const domainsOf = (a: AccountRow) => listMailDomains(a).map((n) => get<DomainRow>('SELECT * FROM domains WHERE account_id = ? AND name = ?', a.id, n)).filter((d): d is DomainRow => !!d);

    // Spam filter: whole account a bit stricter, one mailbox much stricter, plus allow / block lists.
    run(`INSERT OR IGNORE INTO mailops_spam_settings (account_id, target, enabled, threshold, move_to_junk, auto_delete, auto_delete_score) VALUES (?, '', 1, 5, 1, 0, 15)`, account.id);
    const box = listMailboxes(account)[0];
    if (box) run(`INSERT OR IGNORE INTO mailops_spam_settings (account_id, target, enabled, threshold, move_to_junk, auto_delete, auto_delete_score) VALUES (?, ?, 1, 4, 1, 1, 12)`, account.id, box.address.toLowerCase());
    const lists: [string, string, string][] = [
      ['allow', '@pasar-daring.example', 'Notifikasi pesanan marketplace'],
      ['allow', '@bank-contoh.example', 'Mutasi & notifikasi bank'],
      ['allow', 'siti.rahayu@example.com', 'Klien tetap'],
      ['deny', '@murah-banget-shop.example', 'Spam promosi berulang'],
      ['deny', '@cepat-kaya.example', 'Spam promosi berulang'],
      ['deny', 'promo@big-sale-mail.example', null as unknown as string],
    ];
    for (const [kind, pattern, note] of lists) run('INSERT OR IGNORE INTO mailops_spam_lists (account_id, kind, pattern, note) VALUES (?, ?, ?, ?)', account.id, kind, pattern, note);

    // DKIM / SPF / DMARC for the demo domains.
    for (const a of demo) {
      for (const d of domainsOf(a)) {
        await provisionDomain(a, d).catch((e) => ctx.log(`mailops: DKIM ${d.name} dilewati: ${(e as Error).message}`));
      }
    }
    const main = domainsOf(account)[0];
    if (main) {
      await publishSpf(main, spfConfigOf(main.id)).catch(() => undefined);
      await publishDmarc(main, { ...dmarcConfigOf(main), policy: 'quarantine', pct: 100 }).catch(() => undefined);
      run("INSERT OR IGNORE INTO mailops_limit_overrides (scope, target, per_hour, note) VALUES ('domain', ?, 2000, 'Toko online - kampanye promosi')", main.name.toLowerCase());
    }

    // Delivery history + queue (sim only; a real server fills these from its own logs).
    if (sys.isSim) {
      const now = new Date();
      await simulateTraffic({ from: new Date(now.getTime() - 7 * 86_400_000), to: now, count: 420, seed: 7 });
      stateSet('sim_clock', String(now.getTime()));
      const sender = box?.address ?? `info@${main?.name ?? account.primary_domain}`;
      const host = 'server1.krevia.id';
      const queue = [
        { id: '4F7A2C91B0', q: 'deferred', rcpt: 'redaksi@media-berita.example', subject: 'Siaran pers peluncuran produk', hrs: 3, reason: 'host mx.media-berita.example[198.51.100.25] said: 451 4.7.1 Greylisted, please try again in 300 seconds (in reply to RCPT TO command)' },
        { id: '8B31D6E4A2', q: 'deferred', rcpt: 'purchasing@pt-maju-jaya.example', subject: 'Penawaran harga Q4', hrs: 19, reason: 'connect to mail.pt-maju-jaya.example[198.51.100.40]:25: Connection timed out' },
        { id: 'C20E55F7D9', q: 'deferred', rcpt: 'hrd@operator-seluler.example', subject: 'Lamaran pekerjaan - Desain Grafis', hrs: 30, reason: 'host mx.operator-seluler.example[198.51.100.53] said: 452 4.2.2 Mailbox full (in reply to RCPT TO command)' },
        { id: 'D91A0B7E33', q: 'hold', rcpt: 'info@contoh-klien.example', subject: 'Draf kontrak kerja sama', hrs: 6, reason: '' },
      ];
      for (const m of queue) {
        const t = new Date(now.getTime() - m.hrs * 3600_000);
        run(
          'INSERT OR IGNORE INTO mailops_sim_queue (queue_id, queue_name, arrival_time, size, sender, recipients, body) VALUES (?, ?, ?, ?, ?, ?, ?)',
          m.id, m.q, Math.floor(t.getTime() / 1000), 18_000 + m.hrs * 811, sender,
          JSON.stringify([{ address: m.rcpt, delay_reason: m.reason || undefined }]),
          simQueueBody(sender, m.rcpt, m.subject, t, host),
        );
      }
      await refreshDeliveries();
    }
    await safely('seed_apply', 'config', async () => {
      await rebuildAllSpam();
      await applyPostfix();
    });
  },
});
