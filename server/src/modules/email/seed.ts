/** Demo data for the email module (Indonesian small-business scenario) — used by `npm run seed` and demo mode. */
import { all, insert, run, scalar } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import type { AccountRow } from '../../core/types.ts';
import { accountMailDomains, type MailboxRow } from './common.ts';
import { hashMailPassword } from './hash.ts';
import { rebuildEverything, ensureMaildir } from './provision.ts';
import { ensureEmailDomain } from './service.ts';

const DEMO_MAIL_PASSWORD = 'DemoEmail#2026';

interface MailboxSeed { local: string; quota: number; usageMb: number; messages: number }

export async function seedEmail(ctx: SeedContext): Promise<void> {
  let changed = await seedMainAccount(ctx);
  // Smaller mail setups for two other customers so admin lists and reseller views are not empty.
  const byName = (u: string) => ctx.accounts.find((a) => a.username === u);
  changed = (await seedSmallAccount(ctx, byName('kreviabeta'), [
    { local: 'info', quota: 1024, usageMb: 188, messages: 402 },
    { local: 'pesanan', quota: 1024, usageMb: 342, messages: 977 },
    { local: 'sari', quota: 512, usageMb: 41, messages: 120 },
  ], [['grosir', ['pesanan']], ['owner', ['sari.lestari@example.com']]])) || changed;
  changed = (await seedSmallAccount(ctx, byName('kreviazeta'), [
    { local: 'admin', quota: 2048, usageMb: 905, messages: 3311 },
    { local: 'finance', quota: 1024, usageMb: 266, messages: 689 },
    { local: 'hrd', quota: 1024, usageMb: 73, messages: 154 },
  ], [['karir', ['hrd']], ['tagihan', ['finance', 'admin']]])) || changed;
  if (!changed) return;
  try {
    await rebuildEverything();
  } catch (e) {
    ctx.log(`email: rebuild skipped (${(e as Error).message})`);
  }
}

async function seedSmallAccount(ctx: SeedContext, account: AccountRow | undefined, boxes: MailboxSeed[], forwarders: [string, string[]][]): Promise<boolean> {
  if (!account || Number(scalar('SELECT COUNT(*) FROM email_mailboxes WHERE account_id = ?', account.id)) > 0) return false;
  const primary = accountMailDomains(account)[0];
  if (!primary) return false;
  const hash = hashMailPassword(DEMO_MAIL_PASSWORD, 5000);
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  ensureEmailDomain(primary);
  for (const b of boxes) {
    insert('email_mailboxes', {
      account_id: account.id, domain_id: primary.id, domain: primary.name, local: b.local, address: `${b.local}@${primary.name}`,
      password_hash: hash, quota_mb: b.quota, usage_bytes: b.usageMb * 1048576, message_count: b.messages, usage_updated_at: now,
    });
    await ensureMaildir(account, primary.name, b.local);
  }
  for (const [local, dests] of forwarders) {
    insert('email_forwarders', {
      account_id: account.id, domain_id: primary.id, domain: primary.name, local, address: `${local}@${primary.name}`,
      destinations: dests.map((d) => (d.includes('@') ? d : `${d}@${primary.name}`)),
    });
  }
  ctx.log(`email: ${boxes.length} kotak surat, ${forwarders.length} forwarder untuk ${account.username}`);
  return true;
}

async function seedMainAccount(ctx: SeedContext): Promise<boolean> {
  const account = ctx.accounts[0] as AccountRow | undefined;
  if (!account) return false;
  if (Number(scalar('SELECT COUNT(*) FROM email_mailboxes WHERE account_id = ?', account.id)) > 0) return false;
  const domains = accountMailDomains(account);
  const primary = domains[0];
  if (!primary) return false;
  const addon = domains[1];

  const hash = hashMailPassword(DEMO_MAIL_PASSWORD, 5000);
  const boxes: MailboxSeed[] = [
    { local: 'info', quota: 2048, usageMb: 612, messages: 1840 },
    { local: 'admin', quota: 1024, usageMb: 143, messages: 311 },
    { local: 'penjualan', quota: 2048, usageMb: 1325, messages: 4290 },
    { local: 'cs', quota: 1024, usageMb: 877, messages: 2105 },
    { local: 'keuangan', quota: 512, usageMb: 96, messages: 220 },
    { local: 'budi', quota: 1024, usageMb: 54, messages: 142 },
  ];
  const ids = new Map<string, number>();
  const mk = (domain: { id: number; name: string }, b: MailboxSeed) => {
    const id = insert('email_mailboxes', {
      account_id: account.id, domain_id: domain.id, domain: domain.name, local: b.local, address: `${b.local}@${domain.name}`,
      password_hash: hash, quota_mb: b.quota, usage_bytes: b.usageMb * 1048576, message_count: b.messages, usage_updated_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
    });
    ids.set(`${b.local}@${domain.name}`, id);
    return id;
  };
  for (const b of boxes) mk(primary, b);
  if (addon) mk(addon, { local: 'halo', quota: 1024, usageMb: 31, messages: 68 });
  ensureEmailDomain(primary);
  if (addon) ensureEmailDomain(addon);
  const pd = primary.name;

  run("UPDATE email_domains SET default_action = 'reject', default_message = ? WHERE domain_id = ?", 'Alamat email tujuan tidak ditemukan.', primary.id);
  const fwd = (local: string, dests: string[]) =>
    insert('email_forwarders', { account_id: account.id, domain_id: primary.id, domain: pd, local, address: `${local}@${pd}`, destinations: dests });
  fwd('support', [`cs@${pd}`, `admin@${pd}`]);
  fwd('order', [`penjualan@${pd}`]);
  fwd('pemilik', ['budi.santoso@example.net']);

  insert('email_autoresponders', {
    account_id: account.id, mailbox_id: ids.get(`cs@${pd}`)!, enabled: 1, subject: 'Terima kasih telah menghubungi kami',
    body: 'Halo,\n\nPesan Anda sudah kami terima. Tim kami akan membalas dalam 1x24 jam kerja (Senin-Jumat, 08.00-17.00 WIB).\n\nSalam,\nTim Layanan Pelanggan',
    interval_days: 1,
  });

  const addFilter = (mailbox: string, position: number, name: string, conditions: object[], actions: object[], mode: 'all' | 'any' = 'all') =>
    insert('email_filters', { account_id: account.id, mailbox_id: ids.get(`${mailbox}@${pd}`)!, name, position, enabled: 1, match_mode: mode, conditions: conditions as never, actions: actions as never });
  addFilter('penjualan', 0, 'Pesanan masuk ke folder Pesanan', [{ field: 'subject', op: 'contains', value: 'pesanan' }, { field: 'subject', op: 'contains', value: 'order' }], [{ type: 'fileinto', value: 'Pesanan' }], 'any');
  addFilter('penjualan', 1, 'Newsletter ke folder Promosi', [{ field: 'header', header: 'List-Unsubscribe', op: 'matches', value: '*' }], [{ type: 'fileinto', value: 'Promosi' }, { type: 'markread' }]);
  addFilter('keuangan', 0, 'Faktur dari pemasok', [{ field: 'from', op: 'ends', value: '@supplier.example' }, { field: 'subject', op: 'contains', value: 'faktur' }], [{ type: 'fileinto', value: 'Faktur' }]);

  const list = insert('email_lists', {
    account_id: account.id, domain_id: primary.id, domain: pd, local: 'pelanggan', address: `pelanggan@${pd}`, title: 'Info Pelanggan',
    description: 'Kabar produk dan promo bulanan untuk pelanggan setia.', owner_email: `admin@${pd}`, post_policy: 'owner', reply_to: 'list', subject_prefix: 'Pelanggan',
  });
  const members: [string, string][] = [
    ['siti.rahma@example.com', 'Siti Rahma'], ['agus.wijaya@example.net', 'Agus Wijaya'], ['dewi.puspitasari@example.org', 'Dewi Puspitasari'],
    ['rudi.hermawan@example.com', 'Rudi Hermawan'], ['ani.kusuma@example.net', 'Ani Kusuma'], ['tokoberkah@example.org', 'Toko Berkah'],
  ];
  for (const [email, name] of members) insert('email_list_members', { list_id: list, email, name });

  // Materialise: Maildirs, Sieve scripts, Postfix maps and the Dovecot user file.
  for (const m of all<MailboxRow>('SELECT * FROM email_mailboxes WHERE account_id = ?', account.id)) await ensureMaildir(account, m.domain, m.local);
  ctx.log(`email: ${boxes.length + (addon ? 1 : 0)} kotak surat, 3 forwarder, 1 autoresponder, 3 filter, 1 milis untuk ${account.username} (kata sandi demo: ${DEMO_MAIL_PASSWORD})`);
  return true;
}
