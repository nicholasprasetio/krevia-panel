/**
 * billing — invoices, payments (bank transfer / QRIS proofs), renewal automation and overdue suspension.
 * Customer routes: /api/me/billing/*, /api/accounts/:id/billing*, /api/billing/*   Staff routes: /api/admin/billing/*
 */
import { config } from '../../config.ts';
import { auditSystem } from '../../core/audit.ts';
import { hasPerm } from '../../core/auth.ts';
import { all, run } from '../../core/db.ts';
import { likeTerm } from '../../core/http.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSearchProvider } from '../../core/search.ts';
import { allowCommands, sys } from '../../core/system.ts';
import { registerAdminRoutes } from './admin.ts';
import { AUTOMATION_JOB, automationRunning, runAutomation } from './automation.ts';
import { registerCustomerRoutes } from './customer.ts';
import { lifting, logEvent } from './invoices.ts';
import { seedBilling } from './seed.ts';
import { invoiceScope, PERM_MANAGE, rp } from './util.ts';
import type { InvoiceRow } from './view.ts';

allowCommands(['logrotate', 'clamdscan']);

const LOG_DIR = '/var/log/krevia';
const LOGROTATE_FILE = '/etc/logrotate.d/krevia-billing';
const LOGROTATE_CONF = `/var/log/krevia/billing.log {
    weekly
    rotate 12
    missingok
    notifempty
    compress
    delaycompress
    create 0640 root adm
}
`;

/**
 * /var/log/krevia belongs to the installer (deploy/lib harden_file_modes: root:adm 0751). sys.mkdir would chmod an existing
 * directory, so an existing one is left alone; only a missing one is created, with the same hardened owner and mode.
 */
export async function ensureLogDir() {
  if (await sys.exists(LOG_DIR)) return;
  const group = ((await sys.readFile('/etc/group')) ?? '').split(/\r?\n/).map((l) => l.split(':')).find((f) => f[0] === 'adm');
  const gid = group && /^\d+$/.test(group[2] ?? '') ? Number(group[2]) : 0;
  await sys.mkdir(LOG_DIR, { mode: 0o751, owner: { uid: 0, gid } });
}

/** Directories + logrotate drop-in. Writes the file only when it changed, validates it, restores the old one on failure. */
async function ensureFiles() {
  await sys.mkdir('/var/lib/krevia/billing/invoices', { mode: 0o750 });
  await ensureLogDir();
  const current = await sys.readFile(LOGROTATE_FILE);
  if (current === LOGROTATE_CONF) return;
  await sys.writeFile(LOGROTATE_FILE, LOGROTATE_CONF, { mode: 0o644 });
  const check = await sys.exec('logrotate', ['--debug', LOGROTATE_FILE], { allowFail: true });
  if (check.code !== 0) {
    if (current === null) await sys.remove(LOGROTATE_FILE);
    else await sys.writeFile(LOGROTATE_FILE, current, { mode: 0o644 });
    auditSystem('billing.logrotate.failed', { details: { stderr: check.stderr.slice(0, 300) } });
  }
}

registerSearchProvider('billing', (user, q) => {
  if (user.role === 'admin' && !hasPerm(user, PERM_MANAGE)) return [];
  const scope = invoiceScope(user, 'i');
  const term = `%${likeTerm(q)}%`;
  const rows = all<InvoiceRow>(
    `SELECT i.* FROM billing_invoices i WHERE ${scope.where} AND (i.number LIKE ? ESCAPE '\\' OR i.bill_to LIKE ? ESCAPE '\\' OR i.account_domain LIKE ? ESCAPE '\\') ORDER BY i.id DESC LIMIT 8`,
    ...scope.params, term, term, term,
  );
  return rows.map((i) => ({
    type: 'invoice',
    title: i.number,
    subtitle: `${rp(i.total)} · ${i.status}${i.account_domain ? ` · ${i.account_domain}` : ''}`,
    url: user.role === 'customer' ? `/account/billing/${i.id}` : `/admin/billing/invoices/${i.id}`,
  }));
});

export default defineModule({
  name: 'billing',
  order: 800,
  schema: readSchema(import.meta.url),
  permissions: [
    {
      key: PERM_MANAGE,
      group: 'billing',
      label: { id: 'Kelola tagihan pelanggan', en: 'Manage customer billing' },
      description: { id: 'Membuat tagihan, memverifikasi pembayaran, dan melihat laporan pendapatan untuk pelanggan sendiri.', en: 'Create invoices, verify payments and see revenue reports for own customers.' },
      default: true,
    },
  ],
  async init() {
    try {
      await ensureFiles();
    } catch (e) {
      if (config.mode === 'linux') console.error('[billing] could not prepare directories:', (e as Error).message);
    }
  },
  async routes(app) {
    registerCustomerRoutes(app);
    registerAdminRoutes(app);
  },
  hooks: {
    'account.deleting': async ({ account }) => {
      // keep the financial history, but nothing can stay payable for an account that no longer exists
      run("UPDATE billing_payments SET status = 'rejected', reject_reason = 'Akun dihapus / Account deleted', reviewed_at = datetime('now') WHERE status = 'pending' AND invoice_id IN (SELECT id FROM billing_invoices WHERE account_id = ?)", account.id);
      run(
        "UPDATE billing_invoices SET status = 'cancelled', cancelled_at = datetime('now'), cancel_reason = 'Akun hosting dihapus', updated_at = datetime('now') WHERE account_id = ? AND status IN ('draft', 'unpaid') AND amount_paid = 0",
        account.id,
      );
      run("UPDATE billing_suspensions SET resolved_at = datetime('now'), resolution = 'account-deleted' WHERE account_id = ? AND resolved_at IS NULL", account.id);
    },
    'account.unsuspended': async ({ account }) => {
      if (lifting.has(account.id)) return;
      run("UPDATE billing_suspensions SET resolved_at = datetime('now'), resolution = 'manual' WHERE account_id = ? AND resolved_at IS NULL", account.id);
    },
  },
  jobs: {
    [AUTOMATION_JOB]: async (ctx) => {
      if (automationRunning()) throw new Error('Otomatisasi tagihan sedang berjalan / billing automation is already running');
      ctx.progress(5, 'Menjalankan otomatisasi tagihan…');
      const report = await runAutomation();
      ctx.log(`renewals=${report.renewals.length} reminders=${report.reminders.length} suspended=${report.suspended.length} terminated=${report.terminated.length}`);
      for (const w of report.warnings) ctx.log(`warning: ${w}`);
      ctx.progress(100, 'Selesai');
      return report;
    },
  },
  timers: [
    {
      name: 'billing-automation',
      everyMs: 60 * 60_000,
      runOnStart: true,
      async run() {
        if (automationRunning()) return;
        try {
          await runAutomation();
        } catch (e) {
          await logEvent('automation.error', { message: (e as Error).message });
        }
      },
    },
  ],
  async seed(ctx) {
    seedBilling(ctx);
  },
});
