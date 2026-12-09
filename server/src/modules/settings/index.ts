/**
 * settings — panel configuration, audit & dashboard (admin area):
 *   dashboard, branding (white-label), general, security policy, mail transport + outbox, notification rules,
 *   operation hooks, audit log, command log, background jobs, health check, configuration export/import.
 * API reference + Linux requirements: docs/api/settings.md
 */
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerBranding } from './branding.ts';
import { registerConfig } from './config.ts';
import { registerDashboard } from './dashboard.ts';
import { eventHooks, pruneTick, watchTick } from './events.ts';
import { registerHealth } from './health.ts';
import { registerHooks } from './hooks.ts';
import { registerJobs } from './jobs.ts';
import { registerLogs } from './logs.ts';
import { registerPolicy } from './policy.ts';
import { seedSettings } from './seed.ts';
import { m } from './common.ts';

export default defineModule({
  name: 'settings',
  order: 900,
  schema: readSchema(import.meta.url),
  permissions: [
    {
      key: 'settings.logs',
      group: 'settings',
      label: m('Lihat log aktivitas & tugas milik pelanggan', 'View activity log & jobs of own customers'),
      description: m('Reseller dapat melihat log aktivitas dan tugas latar belakang yang berkaitan dengan akun pelanggannya.', 'Resellers can see the activity log and background jobs related to their customers\' accounts.'),
      default: true,
    },
  ],
  async routes(app) {
    registerBranding(app);
    registerPolicy(app);
    registerHooks(app);
    registerLogs(app);
    registerJobs(app);
    registerDashboard(app);
    registerHealth(app);
    registerConfig(app);
  },
  hooks: eventHooks,
  timers: [
    { name: 'watch-failures', everyMs: 60_000, runOnStart: true, run: watchTick },
    { name: 'retention', everyMs: 6 * 3600_000, runOnStart: true, run: () => void pruneTick() },
  ],
  seed: (ctx) => seedSettings(ctx),
});
