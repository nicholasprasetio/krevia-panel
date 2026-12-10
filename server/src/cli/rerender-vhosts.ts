/**
 * Re-render every hosted site's nginx vhost and PHP-FPM pool from the database with the current code (called by deploy/update.sh).
 *
 *   cd /opt/krevia-panel && KP_ENV_FILE=/etc/krevia/krevia.env node server/src/cli/rerender-vhosts.ts [--account <username>] [--dry-run]
 *
 * Why: vhosts are written when a site changes, so after an update they keep the old rendering (for example the ACME webroot
 * location, the PHP socket or a new security header) until somebody edits the site. This runs the same code path as the
 * panel (core/webserver.ts rebuildAccount + every module's vhost contributor), validates with `nginx -t` and rolls back an
 * account's change when nginx rejects it. Prints one line per account and a summary; exit code 1 when any account failed.
 * KP_ENV_FILE gives it the panel's configuration (update.sh passes it); on a server a run without it is refused
 * (require-server-env.ts), because it would render nothing and still report success.
 */
import './require-server-env.ts';
import { buildApp } from '../app.ts';
import { all } from '../core/db.ts';
import { healPhpOrphans } from '../modules/php/heal.ts';
import { rebuildAccount } from '../core/webserver.ts';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const only = arg('account');
  const dry = process.argv.includes('--dry-run');
  await buildApp({ logger: false });
  const accounts = all<{ id: number; username: string }>(
    `SELECT id, username FROM accounts WHERE status IN ('active', 'suspended') ${only ? 'AND username = ?' : ''} ORDER BY id`,
    ...(only ? [only] : []),
  );
  let failed = 0;
  if (!dry) {
    // accounts on a PHP version that is not installed move to the default one first; the loop below renders them
    try {
      for (const r of await healPhpOrphans({ render: false, username: only ?? undefined })) console.log(`php: ${r.username} ${r.scope} ${r.from} -> ${r.to} (not installed / tidak terpasang)`);
    } catch (err) {
      console.error(`php orphan heal failed: ${String((err as Error)?.message ?? err).slice(0, 200)}`);
    }
  }
  for (const a of accounts) {
    if (dry) {
      console.log(`would re-render ${a.username}`);
      continue;
    }
    try {
      await rebuildAccount(a.id);
      console.log(`rendered ${a.username}`);
    } catch (err) {
      failed++;
      console.error(`FAILED ${a.username}: ${String((err as Error)?.message ?? err).replace(/\s+/g, ' ').slice(0, 300)}`);
    }
  }
  console.log(`done: ${accounts.length - failed} ok, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(`rerender-vhosts: ${String((err as Error)?.stack ?? err)}`);
  process.exit(2);
});
