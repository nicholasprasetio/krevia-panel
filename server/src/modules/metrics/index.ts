/**
 * metrics — Visitors, bandwidth, raw logs, resource usage, server monitoring and the process manager.
 *
 * Hosting area: /api/accounts/:accountId/metrics/*   Admin area: /api/admin/metrics/*
 * Data comes from nginx access logs (read incrementally), /proc + ps + df + cgroups (linux) or deterministic
 * simulators (sim mode). See docs/api/metrics.md.
 */
import { all, run } from '../../core/db.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSettingDefaults } from '../../core/settings.ts';
import { auditSystem } from '../../core/audit.ts';
import { allowCommands } from '../../core/system.ts';
import { sampleAccounts } from './accountres.ts';
import { pruneSamples, sampleHost } from './host.ts';
import { METRICS_DEFAULTS, ingestAll, ingestJob, metricsSettings } from './ingest.ts';
import { purgeDomain } from './logparse.ts';
import { registerAdminRoutes } from './routes-admin.ts';
import { registerHostingRoutes } from './routes-hosting.ts';
import { seedMetrics } from './seed.ts';
import { diskScanJob, refreshAllUsage, usageRefreshJob } from './usage.ts';
import { addDays, today } from './util.ts';

registerSettingDefaults('metrics', METRICS_DEFAULTS);
allowCommands(['ps', 'df', 'du', 'repquota', 'kill', 'pkill']);

/** Never let a failing timer take the panel down. */
const safe = (name: string, fn: () => Promise<unknown>) => async () => {
  try {
    await fn();
  } catch (e: any) {
    auditSystem('metrics.timer_failed', { details: { timer: name, message: String(e?.message ?? e).slice(0, 200) } });
  }
};

function pruneAggregates() {
  const t = today();
  run('DELETE FROM metrics_hourly WHERE hour < ?', `${addDays(t, -35)} 00`);
  run('DELETE FROM metrics_ips WHERE day < ?', addDays(t, -35));
  run('DELETE FROM metrics_dims WHERE day < ?', addDays(t, -95));
  run('DELETE FROM metrics_daily WHERE day < ?', addDays(t, -400));
  pruneSamples(metricsSettings().sample_days);
}

export default defineModule({
  name: 'metrics',
  order: 750,
  schema: readSchema(import.meta.url),
  features: [
    { key: 'visitors', group: 'metrics', label: { id: 'Statistik pengunjung', en: 'Visitor statistics' }, description: { id: 'Pengunjung, halaman populer, perujuk, browser, kode status, dan URL 404.', en: 'Visitors, top pages, referrers, browsers, status codes and 404 URLs.' } },
    { key: 'bandwidth', group: 'metrics', label: { id: 'Statistik bandwidth', en: 'Bandwidth statistics' } },
    { key: 'logs', group: 'metrics', label: { id: 'Log akses & error', en: 'Access & error logs' }, description: { id: 'Melihat dan mengunduh log mentah situs.', en: 'View and download the raw site logs.' } },
    { key: 'resource_usage', group: 'metrics', label: { id: 'Penggunaan sumber daya', en: 'Resource usage' }, description: { id: 'Grafik CPU, memori, proses, dan I/O akun.', en: 'Account CPU, memory, process and I/O charts.' } },
  ],
  permissions: [
    { key: 'metrics.view', group: 'metrics', label: { id: 'Lihat statistik server & akun pelanggan', en: 'View server and customer statistics' }, default: true },
    { key: 'metrics.processes', group: 'metrics', label: { id: 'Hentikan proses akun pelanggan', en: 'Stop customer account processes' } },
  ],
  async routes(app) {
    registerHostingRoutes(app);
    registerAdminRoutes(app);
  },
  hooks: {
    'domain.deleting': ({ domain }) => {
      purgeDomain(domain.id);
    },
    'account.deleting': ({ account }) => {
      for (const d of all<{ id: number }>('SELECT id FROM domains WHERE account_id = ?', account.id)) purgeDomain(d.id);
      for (const t of ['metrics_hourly', 'metrics_daily', 'metrics_dims', 'metrics_account_samples', 'metrics_proc_log', 'metrics_disk', 'metrics_alerts']) {
        run(`DELETE FROM ${t} WHERE account_id = ?`, account.id);
      }
    },
  },
  jobs: {
    'metrics.ingest': ingestJob,
    'metrics.disk_scan': diskScanJob,
    'metrics.usage_refresh': usageRefreshJob,
  },
  timers: [
    { name: 'host-sample', everyMs: 60_000, runOnStart: true, run: safe('host-sample', sampleHost) },
    { name: 'account-sample', everyMs: 5 * 60_000, runOnStart: true, run: safe('account-sample', sampleAccounts) },
    { name: 'log-ingest', everyMs: 2 * 60_000, runOnStart: true, run: safe('log-ingest', () => ingestAll()) },
    { name: 'usage-update', everyMs: 30 * 60_000, runOnStart: true, run: safe('usage-update', refreshAllUsage) },
    { name: 'prune', everyMs: 6 * 3_600_000, run: safe('prune', async () => pruneAggregates()) },
  ],
  seed: seedMetrics,
});
