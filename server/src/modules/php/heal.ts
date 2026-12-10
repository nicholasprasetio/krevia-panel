/**
 * Self-healing for PHP orphans: accounts (or single domains) whose php_version names a version that is not installed.
 * That happens on servers created before the default-PHP fix (8.4 recorded, only 8.5 on the box): the vhost points at a
 * socket without an FPM pool and the site answers 502. Such an account/domain moves to the version a new account gets
 * and its pools and vhosts are re-rendered. Installed versions are never touched; running it twice changes nothing.
 */
import { all, get, update } from '../../core/db.ts';
import { auditSystem } from '../../core/audit.ts';
import { accountLimits } from '../../core/features.ts';
import { notifyStaff } from '../../core/notify.ts';
import { getSetting, usablePhpDefault, type ServerSettings } from '../../core/settings.ts';
import type { AccountRow } from '../../core/types.ts';
import { rebuildAccount } from '../../core/webserver.ts';

export interface PhpHealResult {
  account_id: number;
  username: string;
  /** "account" or the domain name */
  scope: string;
  from: string;
  to: string;
}

/**
 * Move orphaned accounts/domains to an installed version. `server.php_versions` is the installed list (the php module keeps
 * it in step with dpkg on Linux); an empty list means "unknown" and heals nothing. With render=false the caller re-renders.
 */
export async function healPhpOrphans(opts: { render?: boolean; username?: string } = {}): Promise<PhpHealResult[]> {
  const s = getSetting<ServerSettings>('server');
  const installed = new Set(s.php_versions ?? []);
  if (!installed.size) return [];
  // while apt or a PHP job runs, a version can be half installed or removed for a moment: never heal from that snapshot
  if (get(`SELECT id FROM jobs WHERE status IN ('queued', 'running') AND (type LIKE 'php.%' OR type LIKE 'server.apt%') LIMIT 1`)) return [];
  const results: PhpHealResult[] = [];
  const pick = (account: AccountRow) => {
    const preferred = usablePhpDefault(s, accountLimits(account).php_versions);
    return installed.has(preferred) ? preferred : usablePhpDefault(s);
  };

  const accounts = all<AccountRow>(
    `SELECT * FROM accounts WHERE status IN ('active', 'suspended') ${opts.username ? 'AND username = ?' : ''} ORDER BY id`,
    ...(opts.username ? [opts.username] : []),
  );
  for (const account of accounts) {
    const target = pick(account);
    if (!installed.has(target)) continue;
    let accountVersion = account.php_version;
    if (!installed.has(account.php_version)) {
      update('accounts', account.id, { php_version: target });
      results.push({ account_id: account.id, username: account.username, scope: 'account', from: account.php_version, to: target });
      accountVersion = target;
    }
    const domains = all<{ id: number; name: string; php_version: string | null }>(
      `SELECT id, name, php_version FROM domains WHERE account_id = ? AND php_version IS NOT NULL AND php_version != ''`,
      account.id,
    );
    for (const d of domains) {
      if (installed.has(d.php_version!)) continue;
      // the override is dropped: the domain follows its account's (installed) version again
      update('domains', d.id, { php_version: null });
      results.push({ account_id: account.id, username: account.username, scope: d.name, from: d.php_version!, to: accountVersion });
    }
  }

  for (const r of results) {
    auditSystem('php.orphan_healed', { accountId: r.account_id, target: r.scope === 'account' ? r.username : r.scope, details: { from: r.from, to: r.to } });
  }
  if (results.length) {
    const lines = results.map((r) => `${r.username}${r.scope === 'account' ? '' : ' / ' + r.scope}: PHP ${r.from} -> ${r.to}`);
    try {
      notifyStaff(
        {
          level: 'warning',
          title: `PHP tidak terpasang diganti / Missing PHP version replaced (${results.length})`,
          body: `Versi PHP berikut tidak terpasang di server dan sudah dipindah. / These PHP versions are not installed and were moved.\n${lines.join('\n')}`,
        },
        ['super_admin', 'admin'],
      );
    } catch (err) {
      console.error('[php] orphan notification failed', err);
    }
  }
  if (opts.render !== false) {
    for (const id of new Set(results.map((r) => r.account_id))) {
      try {
        await rebuildAccount(id);
      } catch (err) {
        console.error(`[php] re-render after orphan heal failed for account ${id}`, err);
      }
    }
  }
  return results;
}
