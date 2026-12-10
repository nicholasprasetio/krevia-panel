/**
 * Demo data: staff, customers, packages and the six original Krevia tenants
 * (krevia-demo, krevia-beta, krevia-gamma, krevia-delta, krevia-epsilon, krevia-zeta).
 *
 *   node src/core/seed.ts            add demo data to an empty panel
 *   node src/core/seed.ts --reset    wipe the panel database + sandbox first
 *   node src/core/seed.ts --no-modules   skip module seeds
 *
 * Simulation mode only. The demo users, hosting accounts and mailboxes get the passwords published in
 * core/demo.ts, so on a real server (KP_MODE=linux) the command is always refused, with or without --reset.
 * A server gets its first super admin from deploy/install.sh (server/src/cli/create-admin.ts).
 * A database that a real server has used is refused too, whatever the mode of this process (core/server-marker.ts):
 * `KP_DATA_DIR=/var/lib/krevia npm run seed` on a server would otherwise wipe the real customers. So is a database
 * that cannot be checked (locked, corrupt): the check fails closed.
 *
 * Everything that touches the database is imported dynamically so --reset can delete the
 * database file before it is opened.
 */
import { existsSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { config } from '../config.ts';
import type { SeedContext } from './modules.ts';
import { checkServerDatabase } from './server-marker.ts';

export interface SeedOptions {
  moduleSeeds?: boolean;
  quiet?: boolean;
}

export const LINUX_SEED_REFUSAL =
  'Ditolak: data demo hanya untuk mode simulasi. Di server sungguhan (KP_MODE=linux) data demo membuat akun dengan kata sandi yang tertulis di kode.\n' +
  'Refused: demo data is for simulation mode only. On a real server (KP_MODE=linux) it would create accounts with passwords published in the code.\n' +
  'Super Admin pertama dibuat oleh deploy/install.sh (server/src/cli/create-admin.ts), lihat docs/INSTALL.md.';

export const serverDatabaseRefusal = (path: string) =>
  `Ditolak: database ${path} pernah dipakai server sungguhan (KP_MODE=linux) dan berisi data pelanggan nyata, jadi data demo dan --reset tidak dijalankan.\n` +
  `Refused: database ${path} has been used by a real server (KP_MODE=linux) and holds real customer data, so demo data and --reset were not run.\n` +
  'Jika ini memang salinan untuk pengembangan, hapus berkas itu sendiri lalu jalankan seed lagi.';

export const uncheckedDatabaseRefusal = (path: string, error: string) =>
  `Ditolak: database ${path} tidak bisa diperiksa (${error}), jadi tidak bisa dipastikan bukan database server sungguhan; data demo dan --reset tidak dijalankan.\n` +
  `Refused: database ${path} could not be checked (${error}), so it cannot be ruled out that a real server uses it; demo data and --reset were not run.\n` +
  'Jika panel sedang berhenti atau baru dinyalakan, coba lagi sebentar lagi. Jika ini salinan pengembangan yang rusak, hapus berkas itu sendiri lalu jalankan seed lagi.';

/** Why demo data must not go into this panel's database, or null when it may. Checked before --reset deletes anything. */
export function seedRefusal(): string | null {
  if (config.mode === 'linux') return LINUX_SEED_REFUSAL;
  const check = checkServerDatabase(config.dbPath);
  if (!check.server) return null;
  return check.reason === 'marker' ? serverDatabaseRefusal(config.dbPath) : uncheckedDatabaseRefusal(config.dbPath, check.error);
}

export async function seedDemo(opts: SeedOptions = {}): Promise<SeedContext> {
  // Hard stop for every caller, not only the CLI below: demo credentials must never exist on a real server.
  const refusal = seedRefusal();
  if (refusal) throw new Error(refusal);
  const log = (msg: string) => {
    if (!opts.quiet) console.log(msg);
  };
  const { applyCoreSchema } = await import('../app.ts');
  applyCoreSchema();
  const { loadModules, runModuleSeeds } = await import('./modules.ts');
  await loadModules();
  const { get, insert, scalar, update, all } = await import('./db.ts');
  const { hashPassword } = await import('./auth.ts');
  const { defaultAdminPermissions } = await import('./features.ts');
  const { createAccount, createDomain, getAccount } = await import('./provision.ts');
  const { patchSetting } = await import('./settings.ts');
  const { seededRandom, sqlDate, addDays } = await import('./util.ts');
  const { DEMO_CREDENTIALS, DEMO_CUSTOMER_PASSWORD, DEMO_ACCOUNT_PASSWORD } = await import('./demo.ts');
  type UserRow = import('./types.ts').UserRow;
  type PackageRow = import('./types.ts').PackageRow;
  type AccountRow = import('./types.ts').AccountRow;

  if (Number(scalar('SELECT COUNT(*) FROM users') ?? 0) > 0) {
    throw new Error('The panel already has users. Run with --reset to wipe it first.');
  }
  const rand = seededRandom(20260101);
  const cred = (role: string) => DEMO_CREDENTIALS.find((c) => c.role === role)!;

  patchSetting('branding', { company_name: 'PT Prasetio Kreasi Digital', panel_name: 'Krevia Panel', short_name: 'K-Panel' });
  patchSetting('server', { hostname: 'server1.krevia.id', ns1: 'ns1.krevia.id', ns2: 'ns2.krevia.id', ip_address: '203.0.113.20', admin_email: 'admin@krevia.id' });

  // ---------------------------------------------------------------- users
  const mkUser = async (u: { role: string; username: string; email: string; name: string; password: string; parent_id?: number | null; company?: string; phone?: string; limits?: object; permissions?: string[] }) => {
    const id = insert('users', {
      role: u.role,
      username: u.username,
      email: u.email,
      name: u.name,
      password_hash: await hashPassword(u.password),
      password_changed_at: sqlDate(),
      parent_id: u.parent_id ?? null,
      company: u.company ?? null,
      phone: u.phone ?? null,
      limits: u.limits ?? {},
      permissions: u.permissions ?? [],
      locale: 'id',
    });
    return get<UserRow>('SELECT * FROM users WHERE id = ?', id)!;
  };

  const superAdmin = await mkUser({ role: 'super_admin', username: cred('super_admin').username, email: 'superadmin@krevia.id', name: 'Super Admin', password: cred('super_admin').password, company: 'PT Prasetio Kreasi Digital' });
  const reseller = await mkUser({
    role: 'admin', username: cred('admin').username, email: 'budi@nusantaraweb.example', name: 'Budi Santoso', password: cred('admin').password,
    parent_id: superAdmin.id, company: 'Nusantara Web Solusi', phone: '+62 812-0000-0010',
    limits: { max_accounts: 50, disk_mb: 102400, bandwidth_mb: 1048576, overselling: false },
    permissions: [...defaultAdminPermissions(), 'accounts.impersonate', 'accounts.limits'],
  });
  const reseller2 = await mkUser({
    role: 'admin', username: 'rina', email: 'rina@kreatifhosting.example', name: 'Rina Wijaya', password: cred('admin').password,
    parent_id: superAdmin.id, company: 'Kreatif Hosting Bandung', phone: '+62 813-0000-0020',
    limits: { max_accounts: 20, disk_mb: 40960, bandwidth_mb: 409600, overselling: false },
    permissions: defaultAdminPermissions(),
  });
  const demo = await mkUser({ role: 'customer', username: cred('customer').username, email: 'andi@tokoandi.example', name: 'Andi Pratama', password: cred('customer').password, company: 'Toko Andi', phone: '+62 811-3000-4000' });
  const sari = await mkUser({ role: 'customer', username: 'sari', email: 'sari@batikjaya.example', name: 'Sari Lestari', password: DEMO_CUSTOMER_PASSWORD, parent_id: reseller.id, company: 'Batik Jaya' });
  const dewi = await mkUser({ role: 'customer', username: 'dewi', email: 'dewi@kopinusantara.example', name: 'Dewi Anggraini', password: DEMO_CUSTOMER_PASSWORD, parent_id: reseller.id, company: 'Kopi Nusantara' });
  const agus = await mkUser({ role: 'customer', username: 'agus', email: 'agus@bengkelagus.example', name: 'Agus Setiawan', password: DEMO_CUSTOMER_PASSWORD, parent_id: reseller2.id, company: 'Bengkel Agus' });
  const toko = await mkUser({ role: 'customer', username: 'toko', email: 'admin@tokozeta.example', name: 'CV Zeta Makmur', password: DEMO_CUSTOMER_PASSWORD, company: 'CV Zeta Makmur' });
  log('  ✓ users (super admin, 2 admins, 5 customers)');

  // ---------------------------------------------------------------- packages
  const mkPackage = (p: Record<string, any>) => get<PackageRow>('SELECT * FROM packages WHERE id = ?', insert('packages', p))!;
  const starter = mkPackage({
    name: 'Starter', description: 'Untuk website pribadi & UMKM yang baru mulai.', disk_mb: 2048, bandwidth_mb: 20480, inodes: 100000,
    max_domains: 1, max_subdomains: 10, max_aliases: 2, max_email_accounts: 10, email_quota_mb: 1024, max_email_forwarders: 20, max_mailing_lists: 1,
    max_databases: 3, max_ftp_accounts: 3, max_cron_jobs: 5, max_apps: 1, max_backups: 3, max_emails_per_hour: 200,
    cpu_percent: 100, memory_mb: 1024, max_processes: 60, shell_access: 0, price_monthly: 15000, price_yearly: 150000, sort_order: 1,
  });
  const bisnis = mkPackage({
    name: 'Bisnis', description: 'Toko online & company profile dengan banyak domain.', disk_mb: 10240, bandwidth_mb: 102400, inodes: 300000,
    max_domains: 5, max_subdomains: 50, max_aliases: 10, max_email_accounts: 50, email_quota_mb: 2048, max_email_forwarders: 100, max_mailing_lists: 5,
    max_databases: 20, max_ftp_accounts: 10, max_cron_jobs: 20, max_apps: 3, max_backups: 7, max_emails_per_hour: 500,
    cpu_percent: 200, memory_mb: 2048, max_processes: 120, shell_access: 1, price_monthly: 45000, price_yearly: 450000, sort_order: 2,
  });
  const pro = mkPackage({
    name: 'Pro', description: 'Performa tinggi, sumber daya hampir tanpa batas.', disk_mb: 51200, bandwidth_mb: 0, inodes: 0,
    max_domains: 0, max_subdomains: 0, max_aliases: 0, max_email_accounts: 0, email_quota_mb: 5120, max_email_forwarders: 0, max_mailing_lists: 20,
    max_databases: 0, max_ftp_accounts: 0, max_cron_jobs: 0, max_apps: 10, max_backups: 14, max_emails_per_hour: 1000,
    cpu_percent: 400, memory_mb: 4096, max_processes: 250, shell_access: 1, price_monthly: 95000, price_yearly: 950000, sort_order: 3,
  });
  const resellerBasic = mkPackage({
    name: 'Nusantara Basic', owner_id: reseller.id, description: 'Paket milik reseller Nusantara Web Solusi.', disk_mb: 3072, bandwidth_mb: 30720,
    max_domains: 2, max_subdomains: 20, max_email_accounts: 20, max_databases: 5, max_ftp_accounts: 5, price_monthly: 25000, price_yearly: 250000, sort_order: 10,
  });
  const packages = [starter, bisnis, pro, resellerBasic];
  log('  ✓ packages (Starter, Bisnis, Pro + 1 reseller package)');

  // ---------------------------------------------------------------- hosting accounts (the six original tenants)
  const tenants: { username: string; domain: string; owner: UserRow; reseller: UserRow | null; pkg: PackageRow; php?: string }[] = [
    { username: 'kreviademo', domain: 'krevia-demo.id', owner: demo, reseller: null, pkg: bisnis, php: '8.4' },
    { username: 'kreviabeta', domain: 'krevia-beta.id', owner: sari, reseller: reseller, pkg: resellerBasic, php: '8.3' },
    { username: 'kreviagamma', domain: 'krevia-gamma.id', owner: demo, reseller: null, pkg: starter, php: '8.2' },
    { username: 'kreviadelta', domain: 'krevia-delta.id', owner: dewi, reseller: reseller, pkg: starter, php: '8.4' },
    { username: 'kreviaepsilon', domain: 'krevia-epsilon.id', owner: agus, reseller: reseller2, pkg: starter, php: '8.1' },
    { username: 'kreviazeta', domain: 'krevia-zeta.id', owner: toko, reseller: null, pkg: pro, php: '8.5' },
  ];
  const accounts: AccountRow[] = [];
  for (const t of tenants) {
    const { account } = await createAccount({
      username: t.username,
      domain: t.domain,
      ownerId: t.owner.id,
      resellerId: t.reseller?.id ?? null,
      packageId: t.pkg.id,
      password: DEMO_ACCOUNT_PASSWORD, skipPolicy: true,
      phpVersion: t.php,
      shellAccess: !!t.pkg.shell_access,
    });
    const diskCap = t.pkg.disk_mb || 51200;
    const bwCap = t.pkg.bandwidth_mb || 204800;
    update('accounts', account.id, {
      disk_used_mb: Math.round(diskCap * (0.08 + rand() * 0.55)),
      inodes_used: Math.round(4000 + rand() * 60000),
      bandwidth_used_mb: Math.round(bwCap * (0.05 + rand() * 0.5)),
      usage_updated_at: sqlDate(),
      next_due_date: sqlDate(addDays(new Date(), 3 + Math.floor(rand() * 25))).slice(0, 10),
    });
    accounts.push(getAccount(account.id)!);
  }
  // one suspended account to show the state in the UI
  const epsilon = accounts.find((a) => a.username === 'kreviaepsilon')!;
  update('accounts', epsilon.id, { status: 'suspended', suspend_reason: 'Tagihan belum dibayar (demo).', suspended_at: sqlDate() });

  // extra domains for the main demo account
  const main = accounts[0];
  const primary = get<{ id: number }>('SELECT id FROM domains WHERE account_id = ? AND type = ?', main.id, 'primary')!;
  await createDomain(main, { type: 'addon', name: 'tokoandi.id', skipPolicy: true });
  await createDomain(main, { type: 'subdomain', name: 'blog.krevia-demo.id', parentId: primary.id, skipPolicy: true });
  await createDomain(main, { type: 'subdomain', name: 'shop.krevia-demo.id', parentId: primary.id, skipPolicy: true });
  log('  ✓ hosting accounts (6 tenants, 3 extra domains)');

  const fresh = all<AccountRow>('SELECT * FROM accounts ORDER BY id');
  const ctx: SeedContext = {
    superAdmin,
    admins: [reseller, reseller2],
    customers: [demo, sari, dewi, agus, toko],
    packages,
    accounts: fresh,
    rand,
    log,
  };
  if (opts.moduleSeeds !== false) await runModuleSeeds(ctx);
  return ctx;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  // Checked before --reset deletes anything: on a real server the database holds real customers.
  const refusal = seedRefusal();
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  if (args.has('--reset')) {
    for (const f of [config.dbPath, `${config.dbPath}-wal`, `${config.dbPath}-shm`]) if (existsSync(f)) rmSync(f);
    if (existsSync(config.sandboxDir)) rmSync(config.sandboxDir, { recursive: true, force: true });
    console.log('  ✓ panel database and sandbox wiped');
  }
  console.log(`Seeding Krevia Panel demo data (mode: ${config.mode})...`);
  await seedDemo({ moduleSeeds: !args.has('--no-modules') });
  const { DEMO_CREDENTIALS } = await import('./demo.ts');
  console.log('\nDemo logins:');
  for (const c of DEMO_CREDENTIALS) console.log(`  ${c.label.en.padEnd(18)} ${c.username} / ${c.password}`);
  console.log('  Other customers     sari, dewi, agus, toko / Demo#2026\n');
  const { db } = await import('./db.ts');
  db.close();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
