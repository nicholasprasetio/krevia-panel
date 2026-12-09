/** Demo data: realistic Indonesian hosting PHP configuration. */
import { get } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import { getAccount, updateDomain } from '../../core/provision.ts';
import type { DomainRow } from '../../core/types.ts';
import { applyGlobalIni, applyPools } from './host.ts';
import type { IniMap, PoolPartial } from './ini.ts';
import { allowedVersions, ensureRowsFromSettings, getVersion, saveAccountPhp, upsertVersion } from './state.ts';

const GLOBAL_INI: Record<string, IniMap> = {
  '8.4': { memory_limit: '256M', upload_max_filesize: '64M', post_max_size: '64M', max_execution_time: '60', 'date.timezone': 'Asia/Jakarta', expose_php: 'off', 'opcache.memory_consumption': '192' },
  '8.3': { memory_limit: '256M', upload_max_filesize: '64M', post_max_size: '64M', max_execution_time: '60', 'date.timezone': 'Asia/Jakarta', expose_php: 'off' },
  '8.5': { memory_limit: '256M', upload_max_filesize: '32M', post_max_size: '32M', 'date.timezone': 'Asia/Jakarta', expose_php: 'off' },
};

const ACCOUNT_INI: IniMap[] = [
  // kreviademo — toko online / WordPress dengan unggahan gambar produk
  { memory_limit: '512M', upload_max_filesize: '128M', post_max_size: '128M', max_execution_time: '180', max_input_vars: '5000', 'date.timezone': 'Asia/Jakarta', display_errors: 'off' },
  { memory_limit: '256M', upload_max_filesize: '32M', post_max_size: '32M', 'date.timezone': 'Asia/Makassar' },
  { memory_limit: '192M', max_execution_time: '90', 'date.timezone': 'Asia/Jakarta', display_errors: 'on' },
];

const ACCOUNT_FPM: PoolPartial[] = [
  { pm: 'dynamic', max_children: 20, start_servers: 4, min_spare_servers: 2, max_spare_servers: 8, max_requests: 1000 },
  {},
  {},
];

export async function seedPhp(ctx: SeedContext) {
  ensureRowsFromSettings(true);
  for (const [version, ini] of Object.entries(GLOBAL_INI)) {
    if (!getVersion(version) || getVersion(version)!.row.status !== 'installed') continue;
    upsertVersion(version, { ini });
    try {
      await applyGlobalIni(version, ini);
    } catch (err) {
      ctx.log(`php: global ini ${version} skipped (${(err as Error).message})`);
    }
  }
  upsertVersion('8.4', { fpm: { max_children: 12, max_requests: 800 } });

  for (const [i, account] of ctx.accounts.slice(0, ACCOUNT_INI.length).entries()) {
    saveAccountPhp(account.id, { ini: ACCOUNT_INI[i], fpm: ACCOUNT_FPM[i] }, ctx.superAdmin.id);
    if (i === 0) {
      // the demo account runs a second site on an older PHP version, like a real WordPress + legacy app setup
      const allowed = allowedVersions(account);
      const target = ['8.3', '8.2'].find((v) => allowed.includes(v));
      const site = get<DomainRow>(`SELECT * FROM domains WHERE account_id = ? AND type IN ('addon','subdomain') ORDER BY id LIMIT 1`, account.id);
      if (site && target) {
        try {
          await updateDomain(account, site, { php_version: target });
        } catch (err) {
          ctx.log(`php: domain ${site.name} skipped (${(err as Error).message})`);
        }
      }
    }
    try {
      const fresh = getAccount(account.id)!;
      await applyPools(fresh);
    } catch (err) {
      ctx.log(`php: pool ${account.username} skipped (${(err as Error).message})`);
    }
  }
  ctx.log('php: versi, pengaturan INI dan pool PHP-FPM demo dibuat');
}
