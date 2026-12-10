/** Demo data (Indonesian small businesses) so the domain pages look alive in demo mode. */
import { get, insert, json, run, update } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import { createDomain, getDomain, updateDomain } from '../../core/provision.ts';
import { rebuildSite } from '../../core/webserver.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { DEFAULT_MAINTENANCE } from './maintenance.ts';

type Kind = 'addon' | 'subdomain' | 'alias';

async function ensure(account: AccountRow, type: Kind, name: string, parentName?: string, prefs?: Parameters<typeof updateDomain>[2]): Promise<DomainRow> {
  const existing = get<DomainRow>('SELECT * FROM domains WHERE name = ?', name);
  if (existing) return existing;
  const parent = parentName ? get<DomainRow>('SELECT * FROM domains WHERE name = ? AND account_id = ?', parentName, account.id) : undefined;
  const { domain } = await createDomain(account, { type, name, parentId: parent?.id ?? null, skipPolicy: true });
  if (prefs && Object.keys(prefs).length) return (await updateDomain(account, domain, prefs)).domain;
  return domain;
}

function redirect(account: AccountRow, domain: DomainRow, r: { path?: string; to: string; code?: number; wildcard?: boolean; www?: string; enabled?: boolean; note?: string }) {
  const source = r.path ?? '/';
  if (get('SELECT id FROM domain_redirects WHERE domain_id = ? AND source_path = ? AND www_handling = ? AND wildcard = ?', domain.id, source, r.www ?? 'both', r.wildcard ? 1 : 0)) return;
  insert('domain_redirects', {
    account_id: account.id,
    domain_id: domain.id,
    source_path: source,
    destination: r.to,
    status_code: r.code ?? 301,
    wildcard: r.wildcard ? 1 : 0,
    www_handling: r.www ?? 'both',
    enabled: r.enabled === false ? 0 : 1,
    note: r.note ?? null,
  });
}

async function maintenance(domain: DomainRow, m: Partial<typeof DEFAULT_MAINTENANCE>) {
  const current = getDomain(domain.id)!;
  const settings = json<Record<string, unknown>>(current.settings, {});
  update('domains', domain.id, { settings: { ...settings, maintenance: { ...DEFAULT_MAINTENANCE, ...m } } });
  await rebuildSite(domain.id);
}

export async function seedDomains(ctx: SeedContext) {
  const by = (u: string) => ctx.accounts.find((a) => a.username === u);
  const demo = ctx.accounts[0];
  const gamma = by('kreviagamma');
  const beta = by('kreviabeta');
  const delta = by('kreviadelta');
  const zeta = by('kreviazeta');

  // kreviademo — "Toko Andi": addon + subdomains + alias + redirects + one site under maintenance
  const tokoandi = await ensure(demo, 'addon', 'tokoandi.id', undefined, { www_mode: 'non-www' });
  await ensure(demo, 'alias', 'tokoandi.example', 'tokoandi.id');
  await ensure(demo, 'subdomain', 'katalog.krevia-demo.id', 'krevia-demo.id', { php_version: '8.3' });
  const shop = await ensure(demo, 'subdomain', 'shop.krevia-demo.id', 'krevia-demo.id');
  const blog = await ensure(demo, 'subdomain', 'blog.krevia-demo.id', 'krevia-demo.id');
  const alias = get<DomainRow>('SELECT * FROM domains WHERE name = ?', 'tokoandi.example')!;
  redirect(demo, alias, { to: 'https://tokoandi.id', wildcard: true, note: 'Domain alias diarahkan ke domain utama toko' });
  redirect(demo, tokoandi, { path: '/promo-lebaran', to: 'https://tokoandi.id/promo/ramadan-sale', code: 302, note: 'Kampanye musiman' });
  redirect(demo, tokoandi, { path: '/kontak-kami', to: '/hubungi-kami', note: 'Halaman kontak lama' });
  redirect(demo, blog, { path: '/artikel', to: 'https://blog.krevia-demo.id/', wildcard: true, note: 'Struktur URL blog lama', code: 301 });
  redirect(demo, shop, { to: 'https://tokoandi.id/katalog', code: 302, enabled: false, note: 'Aktifkan saat toko ditutup sementara' });
  await maintenance(shop, {
    enabled: true,
    title: 'Toko sedang update katalog',
    message: 'Kami sedang memperbarui harga dan stok produk. Toko dibuka kembali sekitar pukul 14.00 WIB. Terima kasih sudah menunggu!',
    allow_ips: ['198.51.100.18'], // the customer's own address (me seed): they see the shop, visitors see the notice
    retry_after_minutes: 120,
    started_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
    started_by: 'demo',
  });
  await rebuildSite(tokoandi.id);

  // kreviagamma — small business with an alias
  if (gamma) await ensure(gamma, 'alias', 'krevia-gamma.example', 'krevia-gamma.id');
  // kreviabeta — reseller customer
  if (beta) {
    await ensure(beta, 'addon', 'kopikita.example');
    await ensure(beta, 'subdomain', 'app.krevia-beta.id', 'krevia-beta.id');
  }
  if (delta) await ensure(delta, 'subdomain', 'staging.krevia-delta.id', 'krevia-delta.id');
  // kreviazeta — Pro package
  if (zeta) {
    const batik = await ensure(zeta, 'addon', 'batikpesona.example', undefined, { www_mode: 'www' });
    await ensure(zeta, 'addon', 'warungsatepak-har.id');
    await ensure(zeta, 'subdomain', 'api.krevia-zeta.id', 'krevia-zeta.id');
    await ensure(zeta, 'alias', 'batik-pesona.example', 'batikpesona.example');
    redirect(zeta, batik, { path: '/koleksi-lama', to: 'https://batikpesona.example/koleksi', wildcard: true });
  }

  run("INSERT OR IGNORE INTO domain_blocklist (pattern, kind, reason, created_by) VALUES ('krevia-bayar', 'keyword', 'Cegah phishing atas nama Krevia / Prevent Krevia phishing', ?)", ctx.superAdmin.id);
  ctx.log('  ✓ domains (addon, subdomain, alias, redirects, maintenance, blocklist)');
}
