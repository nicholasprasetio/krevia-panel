/** Demo data: ~30-45 days of traffic for every demo site, resource samples, server history and disk usage. */
import os from 'node:os';
import { all, insert, run, tx } from '../../core/db.ts';
import { accountLimits } from '../../core/features.ts';
import type { SeedContext } from '../../core/modules.ts';
import { seededRandom } from '../../core/util.ts';
import { SAMPLE_STEP, insertSample, sampleAccounts, simAccountSample } from './accountres.ts';
import { sampleHost } from './host.ts';
import { ingestSite, listSites } from './ingest.ts';
import { DIURNAL, simulateTraffic } from './simlog.ts';
import { refreshAccountUsage } from './usage.ts';
import { hourKey } from './util.ts';

export async function seedMetrics(ctx: SeedContext) {
  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  let hits = 0;
  for (const account of ctx.accounts) {
    const active = account.status === 'active';
    const end = active ? now : now - 3 * 86_400_000;
    for (const site of listSites({ accountId: account.id })) {
      const days = account.username === 'kreviademo' ? 45 : 30;
      const { setSimUntil } = await import('./simlog.ts');
      setSimUntil(site.id, end - days * 86_400_000);
      await simulateTraffic(site, end, days);
      const r = await ingestSite(site);
      hits += r.hits;
    }
  }
  ctx.log(`metrics: ${hits} hit demo diproses`);

  // resource samples: 3 days, every 5 minutes
  tx(() => {
    for (const account of ctx.accounts) {
      if (account.status !== 'active') continue;
      const limits = accountLimits(account);
      const start = Math.floor((nowSec - 3 * 86400) / SAMPLE_STEP) * SAMPLE_STEP;
      for (let ts = start; ts <= nowSec; ts += SAMPLE_STEP) insertSample(account.id, ts, simAccountSample(account, limits, ts));
    }
  });

  // server samples: 24 hours, every minute
  const rnd = seededRandom(20260101);
  const totalMb = Math.round(os.totalmem() / 1048576);
  tx(() => {
    for (let ts = Math.floor((nowSec - 86400) / 60) * 60; ts < nowSec - 60; ts += 60) {
      const h = Number(hourKey(ts * 1000).slice(11, 13));
      const cpu = Math.min(95, 6 + 14 * DIURNAL[h] * (0.7 + rnd() * 0.6) + (rnd() < 0.01 ? 35 : 0));
      const used = Math.round(totalMb * (0.38 + 0.08 * DIURNAL[h] + rnd() * 0.02));
      run(
        `INSERT OR REPLACE INTO metrics_samples (ts, cpu, load1, load5, mem_used_mb, mem_total_mb, swap_used_mb, disk_used_pct, net_rx_bps, net_tx_bps, io_read_bps, io_write_bps, procs)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ts, Math.round(cpu * 10) / 10, Math.round(cpu / 25 * 100) / 100, Math.round(cpu / 28 * 100) / 100, used, totalMb, 24, 41 + Math.floor((ts - nowSec) / 86400 * -1), Math.round(14000 * DIURNAL[h] * (0.8 + rnd() * 0.4)),
        Math.round(52000 * DIURNAL[h] * (0.8 + rnd() * 0.4)), Math.round(6000 * (0.5 + rnd())), Math.round(21000 * (0.5 + rnd())), 120 + Math.round(rnd() * 12),
      );
    }
  });
  await sampleHost();

  // daily process log: a few heavy php-fpm processes over the last 12 hours
  tx(() => {
    for (const account of ctx.accounts.filter((a) => a.status === 'active')) {
      for (let back = 12; back >= 1; back--) {
        const ts = Math.floor((nowSec - back * 3600) / SAMPLE_STEP) * SAMPLE_STEP;
        const r = seededRandom(account.id * 1000 + back);
        run('INSERT INTO metrics_proc_log (ts, day, account_id, username, command, cpu, mem_mb) VALUES (?,?,?,?,?,?,?)', ts, hourKey(ts * 1000).slice(0, 10), account.id, account.username, `php-fpm: pool ${account.username}`, Math.round((2 + r() * 18) * 10) / 10, Math.round((60 + r() * 90) * 10) / 10);
        if (r() < 0.3) run('INSERT INTO metrics_proc_log (ts, day, account_id, username, command, cpu, mem_mb) VALUES (?,?,?,?,?,?,?)', ts, hourKey(ts * 1000).slice(0, 10), account.id, account.username, '/usr/bin/php /home/' + account.username + '/public_html/wp-cron.php', Math.round((20 + r() * 40) * 10) / 10, Math.round((90 + r() * 60) * 10) / 10);
      }
    }
  });
  await sampleAccounts();

  // disk / inode / bandwidth usage
  for (const account of all<any>('SELECT * FROM accounts')) await refreshAccountUsage(account, { deep: true });
  void insert;
}
