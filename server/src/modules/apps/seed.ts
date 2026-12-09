/**
 * Demo data (sim mode only — in linux mode the rows would point at files that do not exist): realistic Indonesian
 * installations for kreviademo plus one WordPress for the second demo account. Databases are created through the
 * databases service so that delete / staging / upgrade work on the seeded rows too.
 */
import path from 'node:path';
import { get, insert } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { docrootOf } from '../../core/webserver.ts';
import { createDatabaseWithUser } from '../databases/service.ts';
import { catalogApp } from './catalog.ts';
import { skeletonFor } from './skeleton.ts';
import { initialWpSim } from './wp.ts';

interface SeedItem {
  app: string;
  version: string;
  path: string;
  title: string;
  user: string;
  email: string;
  auto: number;
  days: number;
  prefix: string;
  /** WordPress sim state tweaks (plugins with pending updates, extra plugins) */
  wp?: (st: ReturnType<typeof initialWpSim>) => void;
}

const day = 86_400_000;
const ago = (d: number) => sqlDate(new Date(Date.now() - d * day));

async function seedInstall(ctx: SeedContext, account: AccountRow, domain: DomainRow, it: SeedItem, createdBy: number | null) {
  const cat = catalogApp(it.app)!;
  const docroot = docrootOf(account, domain);
  const dir = it.path ? path.posix.join(docroot, it.path) : docroot;
  const url = `https://${domain.name}${it.path ? '/' + it.path : ''}`;
  const db = cat.db_engines.length ? await createDatabaseWithUser(account, { engine: 'mysql', nameHint: it.app === 'wordpress' || it.app === 'woocommerce' ? 'wp' : it.app.slice(0, 8) }) : null;
  const row = {
    account_id: account.id, app: it.app, version: it.version, domain_id: domain.id, domain: domain.name, path: it.path, directory: dir, title: it.title,
    admin_user: it.user, admin_email: it.email, language: 'id_ID', db_engine: db ? 'mysql' : null, db_name: db?.database ?? null, db_user: db?.username ?? null, db_prefix: db ? it.prefix : null,
    status: 'ready', auto_update: it.auto, created_by: createdBy, created_at: ago(it.days), updated_at: ago(Math.max(0, it.days - 1)),
  };
  let meta: Record<string, unknown> = { installed_version: it.version, notes: cat.notes };
  if (it.wp) {
    const st = initialWpSim(row, url);
    it.wp(st);
    meta = { ...meta, wp: st };
  }
  const id = insert('app_installs', { ...row, meta: JSON.stringify(meta) });
  const sk = skeletonFor({
    app: it.app, version: it.version, url, title: it.title, adminUser: it.user, adminEmail: it.email, language: 'id_ID',
    dbEngine: db ? 'mysql' : null, db: db ? { name: db.database, user: db.username, password: db.password, host: db.host, prefix: it.prefix } : null,
    home: account.home_dir, directory: dir, dataroot: '', phpVersion: domain.php_version || account.php_version,
  });
  for (const [rel, content] of Object.entries(sk.files)) {
    await sys.writeFile(path.posix.join(dir, rel), content, { mode: /config|\.env$/.test(rel) ? 0o640 : 0o644, owner: account.username, mkdir: true });
  }
  ctx.log(`apps: ${cat.name} ${it.version} @ ${domain.name}/${it.path} (#${id})`);
  return id;
}

const primaryDomain = (account: AccountRow) => get<DomainRow>("SELECT * FROM domains WHERE account_id = ? AND type = 'primary' ORDER BY id LIMIT 1", account.id);

export async function seedApps(ctx: SeedContext) {
  if (!sys.isSim) return;
  const wpRef = catalogApp('wordpress')!.version;
  const main = ctx.accounts[0];
  const domain = main ? primaryDomain(main) : undefined;
  if (main && domain && !get('SELECT id FROM app_installs WHERE account_id = ?', main.id)) {
    const owner = ctx.customers[0]?.id ?? null;
    const email = `andi@${domain.name}`;
    const items: SeedItem[] = [
      {
        app: 'wordpress', version: '6.8.3', path: '', title: 'Krevia Demo — Blog & Company Profile', user: 'andi', email, auto: 1, days: 41, prefix: 'wpa1b_',
        wp: (st) => {
          st.plugins.push(
            { name: 'wordpress-seo', title: 'Yoast SEO', status: 'active', version: '25.9', update: 'available', update_version: '26.1', auto_update: 'off' },
            { name: 'contact-form-7', title: 'Contact Form 7', status: 'active', version: '6.1.1', update: 'none', update_version: null, auto_update: 'on' },
            { name: 'litespeed-cache', title: 'LiteSpeed Cache', status: 'inactive', version: '7.5', update: 'available', update_version: '7.6', auto_update: 'off' },
          );
          st.db_mb = 18.6;
        },
      },
      {
        app: 'woocommerce', version: wpRef, path: 'toko', title: 'Toko Kopi Nusantara', user: 'andi', email, auto: 0, days: 17, prefix: 'wpc3d_',
        wp: (st) => {
          st.plugins.push({ name: 'woo-gutenberg-products-block', title: 'WooCommerce Blocks', status: 'active', version: '11.8.0', update: 'none', update_version: null, auto_update: 'off' });
          st.themes.push({ name: 'storefront', title: 'Storefront', status: 'inactive', version: '4.6.1', update: 'none', update_version: null, auto_update: 'off' });
          st.db_mb = 42.3;
        },
      },
      { app: 'phpbb', version: '3.3.14', path: 'forum', title: 'Forum Komunitas Krevia', user: 'admin_forum', email, auto: 0, days: 63, prefix: 'phpe4_' },
    ];
    for (const it of items) await seedInstall(ctx, main, domain, it, owner);
    // one failed attempt so the "gagal" state is visible in the UI
    insert('app_installs', {
      account_id: main.id, app: 'opencart', version: '4.1.0.3', domain_id: domain.id, domain: domain.name, path: 'shop-lama', directory: path.posix.join(docrootOf(main, domain), 'shop-lama'), title: 'Toko Uji Coba',
      admin_user: 'andi', admin_email: email, language: 'id_ID', db_engine: 'mysql', status: 'failed',
      error: JSON.stringify({ id: 'Gagal mengunduh berkas OpenCart: server tidak merespons. Silakan coba lagi.', en: 'Could not download the OpenCart files: the server did not respond. Please try again.' }),
      meta: '{}', created_by: owner, created_at: ago(9), updated_at: ago(9),
    });
  }
  // a second demo account gets a plain WordPress site
  const second = ctx.accounts[1];
  const d2 = second ? primaryDomain(second) : undefined;
  if (second && d2 && !get('SELECT id FROM app_installs WHERE account_id = ?', second.id)) {
    await seedInstall(ctx, second, d2, { app: 'wordpress', version: wpRef, path: '', title: 'Batik Sekar Jagad — Galeri Batik Tulis', user: 'pemilik', email: `pemilik@${d2.name}`, auto: 1, days: 25, prefix: 'wpk7m_' }, second.owner_id);
  }
}
