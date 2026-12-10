/** Demo data for the accounts module (sim/demo installs): more packages, tenants, notes, overrides and an activity trail. */
import { all, get, insert, update } from '../../core/db.ts';
import { listFeatures } from '../../core/features.ts';
import type { SeedContext } from '../../core/modules.ts';
import { createAccount, getAccount } from '../../core/provision.ts';
import { getSetting } from '../../core/settings.ts';
import type { ServerSettings } from '../../core/settings.ts';
import type { AccountRow, PackageRow, UserRow } from '../../core/types.ts';
import { DEMO_ACCOUNT_PASSWORD } from '../../core/demo.ts';
import { addDays, sqlDate } from '../../core/util.ts';

const daysAgo = (n: number, hour = 9) => {
  const d = addDays(new Date(), -n);
  d.setUTCHours(hour, 12, 0, 0);
  return sqlDate(d);
};

export async function seedAccounts(ctx: SeedContext) {
  const server = getSetting<ServerSettings>('server');
  const byName = (name: string, ownerId: number | null = null) =>
    get<PackageRow>('SELECT * FROM packages WHERE lower(name) = lower(?) AND owner_id IS ?', name, ownerId);
  const mkPackage = (p: Record<string, unknown>) => {
    const existing = byName(String(p.name), (p.owner_id as number | null) ?? null);
    return existing ?? get<PackageRow>('SELECT * FROM packages WHERE id = ?', insert('packages', p as any))!;
  };
  const featureKeys = new Set(listFeatures().map((f) => f.key));
  const disable = (...keys: string[]) => keys.filter((k) => featureKeys.has(k));

  // ---------------------------------------------------------------- packages
  const premium = mkPackage({
    name: 'Premium', description: 'Sweet spot untuk toko online dan agensi: 25 GB NVMe, 10 domain, backup harian.',
    disk_mb: 25600, bandwidth_mb: 256000, inodes: 600000, max_domains: 10, max_subdomains: 100, max_aliases: 20, max_email_accounts: 100,
    email_quota_mb: 3072, max_email_forwarders: 200, max_mailing_lists: 10, max_databases: 40, max_ftp_accounts: 20, max_cron_jobs: 30, max_apps: 5,
    max_backups: 10, max_emails_per_hour: 750, cpu_percent: 300, memory_mb: 3072, max_processes: 180, io_weight: 150, shell_access: 1,
    php_versions: server.php_versions.filter((v) => parseFloat(v) >= 8.2), price_monthly: 69000, price_yearly: 690000, sort_order: 25,
  });
  const trial = mkPackage({
    name: 'Trial 7 Hari', description: 'Paket percobaan gratis untuk calon pelanggan (tidak ditampilkan di halaman order).', disk_mb: 512, bandwidth_mb: 5120,
    inodes: 30000, max_domains: 0, max_subdomains: 3, max_aliases: 0, max_email_accounts: 2, email_quota_mb: 256, max_email_forwarders: 5, max_mailing_lists: 0,
    max_databases: 1, max_ftp_accounts: 1, max_cron_jobs: 1, max_apps: 0, max_backups: 1, max_emails_per_hour: 50, cpu_percent: 50, memory_mb: 512,
    max_processes: 30, is_public: 0, price_monthly: 0, price_yearly: 0, sort_order: 90,
    disabled_features: disable('terminal', 'git', 'nodejs', 'apps', 'ssh'),
  });
  const reseller = ctx.admins[0];
  const umkm = reseller
    ? mkPackage({
        name: 'Nusantara UMKM Plus', owner_id: reseller.id, description: 'Paket UMKM dengan email profesional, dijual oleh Nusantara Web Solusi.',
        disk_mb: 5120, bandwidth_mb: 51200, max_domains: 3, max_subdomains: 30, max_email_accounts: 30, max_databases: 8, max_ftp_accounts: 8,
        price_monthly: 38000, price_yearly: 380000, sort_order: 20,
      })
    : null;
  ctx.log('  ✓ accounts: packages (Premium, Trial 7 Hari, Nusantara UMKM Plus)');

  // ---------------------------------------------------------------- extra tenants
  const user = (name: string): UserRow | undefined => ctx.customers.find((c) => c.username === name);
  const tenants: { username: string; domain: string; owner?: UserRow; reseller: UserRow | null; pkg: PackageRow | null | undefined; php: string; notes: string; due: number }[] = [
    {
      username: 'kopibali', domain: 'kopibali-roastery.id', owner: user('dewi'), reseller: ctx.admins[0] ?? null, pkg: umkm, php: '8.4',
      due: 9, notes: 'Toko kopi online. Pelanggan minta pindahan dari hosting lama (sudah selesai).',
    },
    {
      username: 'klinikceria', domain: 'klinikceria.example', owner: user('toko'), reseller: null, pkg: premium, php: '8.4',
      due: 17, notes: 'Klinik gigi - email pasien wajib terenkripsi (TLS). Hubungi Ibu Ratna untuk perpanjangan.',
    },
    {
      username: 'sdharapan', domain: 'sdharapanbangsa.example', owner: user('agus'), reseller: ctx.admins[1] ?? null, pkg: byName('Starter'), php: '8.2',
      due: 24, notes: 'Website sekolah. Diskon yayasan 20%.',
    },
  ];
  for (const t of tenants) {
    if (!t.owner || !t.pkg || get('SELECT id FROM accounts WHERE username = ?', t.username)) continue;
    const { account } = await createAccount({
      username: t.username, domain: t.domain, ownerId: t.owner.id, resellerId: t.reseller?.id ?? null, packageId: t.pkg.id,
      password: DEMO_ACCOUNT_PASSWORD, skipPolicy: true, phpVersion: t.php, shellAccess: !!t.pkg.shell_access, notes: t.notes,
    });
    const disk = t.pkg.disk_mb || 20480;
    const bw = t.pkg.bandwidth_mb || 102400;
    update('accounts', account.id, {
      disk_used_mb: Math.round(disk * (0.12 + ctx.rand() * 0.6)),
      inodes_used: Math.round(3000 + ctx.rand() * 50000),
      bandwidth_used_mb: Math.round(bw * (0.04 + ctx.rand() * 0.5)),
      usage_updated_at: sqlDate(),
      next_due_date: sqlDate(addDays(new Date(), t.due)).slice(0, 10),
      billing_cycle: t.pkg.id === premium.id ? 'yearly' : 'monthly',
    });
  }
  ctx.log('  ✓ accounts: 3 extra tenants');

  // ---------------------------------------------------------------- notes, overrides, billing on the original tenants
  const find = (u: string): AccountRow | undefined => all<AccountRow>('SELECT * FROM accounts WHERE username = ?', u)[0];
  const notes: Record<string, string> = {
    kreviademo: 'Akun demo utama. Toko online Toko Andi (WooCommerce) — prioritas dukungan tinggi.',
    kreviagamma: 'Blog pribadi pelanggan Toko Andi, paket Starter.',
    kreviazeta: 'CV Zeta Makmur — bonus kuota disk +10 GB (promo akhir tahun).',
    kreviaepsilon: 'Ditangguhkan karena tagihan Oktober belum dibayar. Sudah dihubungi via WhatsApp 2x.',
  };
  for (const [u, note] of Object.entries(notes)) {
    const a = find(u);
    if (a && !a.notes) update('accounts', a.id, { notes: note });
  }
  const zeta = find('kreviazeta');
  if (zeta && zeta.overrides === '{}') update('accounts', zeta.id, { overrides: { disk_mb: 61440 } });
  const main = ctx.accounts[0] ? getAccount(ctx.accounts[0].id) : undefined;
  if (main) update('accounts', main.id, { billing_cycle: 'yearly' });

  // ---------------------------------------------------------------- activity trail for the main demo account
  if (main && !get("SELECT id FROM audit_log WHERE account_id = ? AND action = 'accounts.create'", main.id)) {
    const sa = ctx.superAdmin;
    const row = (days: number, action: string, target: string, details: Record<string, unknown>, who = sa) =>
      insert('audit_log', {
        user_id: who.id, username: who.username, account_id: main.id, action, target, details, ip: '203.0.113.5', created_at: daysAgo(days),
      });
    row(120, 'accounts.create', main.username, { domain: main.primary_domain, package: 'Starter', owner: 'demo', new_owner: true });
    row(70, 'accounts.package', main.username, { from: 'Starter', to: 'Bisnis', forced: false, php_version_changed: null, overrides_cleared: false });
    row(33, 'accounts.update', main.username, { php_version: { from: '8.2', to: '8.4' } });
    row(12, 'accounts.password', main.username, { generated: true }, ctx.customers.find((c) => c.username === 'demo') ?? sa);
    row(2, 'accounts.shell', main.username, { enabled: true });
  }
  ctx.log('  ✓ accounts: notes, overrides, activity trail');
}
