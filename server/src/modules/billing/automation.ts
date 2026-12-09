/**
 * Renewal + overdue automation (hourly timer, also POST /api/admin/billing/automation/run):
 *   1. renewal invoices N days before accounts.next_due_date (package price x billing cycle)
 *   2. payment reminders before/after the due date (each threshold is sent once)
 *   3. auto-suspend accounts whose invoice is overdue for X days (core suspendAccount, with reason)
 *   4. optional auto-terminate (off by default) after Y days, with a warning mail first
 * Every step is idempotent: running it twice in a row does nothing the second time.
 */
import type { FastifyRequest } from 'fastify';
import { auditSystem } from '../../core/audit.ts';
import { all, get, run } from '../../core/db.ts';
import { getAccount, suspendAccount, terminateAccount } from '../../core/provision.ts';
import type { AccountRow, PackageRow, UserRow } from '../../core/types.ts';
import { blockingInvoices, createInvoice, logEvent, publishInvoice } from './invoices.ts';
import { notifyCustomer, notifySeller } from './mail.ts';
import { addMonthsStr, billingSettings, CYCLES, cycleMonths, cyclePrice, diffDays, today as todayFn } from './util.ts';
import { balanceOf, type InvoiceRow } from './view.ts';

export interface AutomationReport {
  today: string;
  dry_run: boolean;
  renewals: { account_id: number; username: string; period_start: string; period_end: string; total: number; invoice_number: string | null }[];
  reminders: { invoice_id: number; number: string; kind: 'before' | 'after'; days: number }[];
  suspended: { account_id: number; username: string; invoice_number: string; days_overdue: number }[];
  terminated: { account_id: number; username: string; invoice_number: string; days_overdue: number }[];
  warnings: string[];
}

export const AUTOMATION_JOB = 'billing.automation';

let running = false;
export const automationRunning = () => running;

const WARN_MARK = 9000; // billing_reminders.threshold marker for the "account will be deleted" warning
const reasonFor = (inv: InvoiceRow) => `Tagihan ${inv.number} belum dibayar (jatuh tempo ${inv.due_date})`;

export async function runAutomation(opts: { today?: string; dryRun?: boolean; req?: FastifyRequest | null } = {}): Promise<AutomationReport> {
  if (running) throw new Error('billing automation is already running');
  running = true;
  const todayStr = opts.today ?? todayFn();
  const dry = !!opts.dryRun;
  const s = billingSettings();
  const report: AutomationReport = { today: todayStr, dry_run: dry, renewals: [], reminders: [], suspended: [], terminated: [], warnings: [] };
  try {
    // 1. renewal invoices
    if (s.auto_renewal_invoices) {
      const accounts = all<AccountRow>("SELECT * FROM accounts WHERE status = 'active' AND next_due_date IS NOT NULL AND package_id IS NOT NULL ORDER BY next_due_date, id");
      for (const a of accounts) {
        try {
          const due = a.next_due_date!;
          if (diffDays(due, todayStr) > s.renewal_days_before) continue;
          if (get('SELECT 1 FROM billing_invoices WHERE account_id = ? AND kind = ? AND period_start = ?', a.id, 'renewal', due)) continue;
          const pkg = get<PackageRow>('SELECT * FROM packages WHERE id = ?', a.package_id);
          const months = cycleMonths(a.billing_cycle);
          if (!pkg || !months) {
            report.warnings.push(`${a.username}: siklus tagihan "${a.billing_cycle}" tidak dikenal / unknown billing cycle`);
            continue;
          }
          const price = cyclePrice(pkg, a.billing_cycle) ?? 0;
          if (price <= 0) continue;
          const customer = get<UserRow>('SELECT * FROM users WHERE id = ?', a.owner_id);
          if (!customer) continue;
          const end = addMonthsStr(due, months);
          const entry = { account_id: a.id, username: a.username, period_start: due, period_end: end, total: 0, invoice_number: null as string | null };
          if (!dry) {
            const dueDate = diffDays(due, todayStr) >= 0 ? due : new Date(Date.parse(`${todayStr}T00:00:00Z`) + s.due_days * 86_400_000).toISOString().slice(0, 10);
            const id = createInvoice({
              customer,
              account: a,
              kind: 'renewal',
              items: [{ description: `Hosting ${pkg.name} — ${a.primary_domain} (${CYCLES[a.billing_cycle.toLowerCase()]?.label.id ?? a.billing_cycle}) ${due} s/d ${end}`, quantity: 1, unit_price: price }],
              issue_date: todayStr,
              due_date: dueDate,
              period: { start: due, end },
              cycle: a.billing_cycle,
              createdBy: null,
            });
            const inv = get<InvoiceRow>('SELECT * FROM billing_invoices WHERE id = ?', id)!;
            entry.total = inv.total;
            entry.invoice_number = inv.number;
            auditSystem('billing.invoice.renewal', { accountId: a.id, target: inv.number, details: { period: `${due}..${end}`, total: inv.total } });
            await logEvent('invoice.renewal', { invoice_id: id, account_id: a.id, message: `${inv.number} ${a.username} ${due}..${end}` });
            await publishInvoice(id, { notify: true });
          } else {
            const t = cyclePrice(pkg, a.billing_cycle) ?? 0;
            entry.total = s.tax_enabled && !s.tax_inclusive ? t + Math.round((t * Math.round(s.tax_rate * 100)) / 10000) : t;
          }
          report.renewals.push(entry);
        } catch (e) {
          report.warnings.push(`${a.username}: ${(e as Error).message}`);
        }
      }
    }

    // 2. reminders
    const unpaid = all<InvoiceRow>("SELECT * FROM billing_invoices WHERE status = 'unpaid' ORDER BY due_date, id");
    for (const inv of unpaid) {
      try {
        if (balanceOf(inv) <= 0) continue;
        const d = diffDays(inv.due_date, todayStr);
        const kind: 'before' | 'after' = d >= 0 ? 'before' : 'after';
        const days = Math.abs(d);
        const list = kind === 'before' ? s.reminders_before.filter((t) => d <= t) : s.reminders_after.filter((t) => t <= days);
        if (!list.length) continue;
        const sent = new Set(all<{ threshold: number }>('SELECT threshold FROM billing_reminders WHERE invoice_id = ? AND kind = ?', inv.id, kind).map((r) => r.threshold));
        const pending = list.filter((t) => !sent.has(t));
        if (!pending.length) continue;
        if (!dry) for (const t of pending) run('INSERT OR IGNORE INTO billing_reminders (invoice_id, kind, threshold) VALUES (?, ?, ?)', inv.id, kind, t);
        if (inv.issue_date === todayStr) continue; // the "new invoice" mail already covers it
        report.reminders.push({ invoice_id: inv.id, number: inv.number, kind, days });
        if (!dry) {
          await notifyCustomer(inv, kind === 'before' ? 'reminder_before' : 'reminder_after', { days });
          await logEvent('reminder', { invoice_id: inv.id, account_id: inv.account_id, message: `${kind} ${days}` });
        }
      } catch (e) {
        report.warnings.push(`${inv.number}: ${(e as Error).message}`);
      }
    }

    // 3. auto-suspend
    const handled = new Set<number>();
    if (s.auto_suspend) {
      const threshold = Math.max(1, s.suspend_after_days);
      for (const inv of unpaid) {
        if (!inv.account_id || inv.suspend_exempt || handled.has(inv.account_id)) continue;
        const over = diffDays(todayStr, inv.due_date);
        if (over < threshold) continue;
        const account = getAccount(inv.account_id);
        if (!account || account.status !== 'active') continue;
        handled.add(account.id);
        report.suspended.push({ account_id: account.id, username: account.username, invoice_number: inv.number, days_overdue: over });
        if (dry) continue;
        // record first, so a payment can always lift it even if a suspend hook fails half-way
        const suspensionId = Number(run('INSERT INTO billing_suspensions (account_id, invoice_id) VALUES (?, ?)', account.id, inv.id).lastInsertRowid);
        try {
          await suspendAccount(account, reasonFor(inv));
          auditSystem('billing.account.suspend', { accountId: account.id, target: account.username, details: { invoice: inv.number, days_overdue: over } });
          await logEvent('account.suspended', { invoice_id: inv.id, account_id: account.id, message: `${account.username} ditangguhkan: ${inv.number} terlambat ${over} hari` });
          await notifyCustomer(inv, 'suspended');
          notifySeller(inv, `Akun ${account.username} ditangguhkan`, `Tagihan ${inv.number} terlambat ${over} hari, akun ${account.username} ditangguhkan otomatis.`, 'warning');
        } catch (e) {
          if (getAccount(account.id)?.status !== 'suspended') {
            run("UPDATE billing_suspensions SET resolved_at = datetime('now'), resolution = 'failed' WHERE id = ?", suspensionId);
          }
          report.warnings.push(`suspend ${account.username}: ${(e as Error).message}`);
        }
      }
    }

    // 4. optional auto-terminate
    if (s.terminate_enabled && s.terminate_after_days > Math.max(1, s.suspend_after_days)) {
      for (const inv of unpaid) {
        if (!inv.account_id || inv.suspend_exempt) continue;
        const over = diffDays(todayStr, inv.due_date);
        const left = s.terminate_after_days - over;
        if (left > 7) continue;
        const account = getAccount(inv.account_id);
        if (!account || account.status !== 'suspended') continue;
        if (!get('SELECT 1 FROM billing_suspensions WHERE account_id = ? AND resolved_at IS NULL', account.id)) continue; // never touch manual suspensions
        if (left > 0) {
          if (!get('SELECT 1 FROM billing_reminders WHERE invoice_id = ? AND kind = ? AND threshold = ?', inv.id, 'after', WARN_MARK + 7)) {
            if (!dry) {
              run('INSERT OR IGNORE INTO billing_reminders (invoice_id, kind, threshold) VALUES (?, ?, ?)', inv.id, 'after', WARN_MARK + 7);
              await notifyCustomer(inv, 'terminate_warning', { days: left });
              notifySeller(inv, `Akun ${account.username} akan dihapus`, `Akun ${account.username} dihapus otomatis dalam ${left} hari jika tagihan ${inv.number} tidak dibayar.`, 'danger');
              await logEvent('terminate.warning', { invoice_id: inv.id, account_id: account.id, message: `${left} hari lagi` });
            }
            report.warnings.push(`${account.username}: peringatan penghapusan terkirim (${left} hari lagi) / termination warning (${left} days left)`);
          }
          continue;
        }
        if (blockingInvoices(account.id, null, todayStr) === 0) continue;
        report.terminated.push({ account_id: account.id, username: account.username, invoice_number: inv.number, days_overdue: over });
        if (dry) continue;
        try {
          await logEvent('account.terminated', { invoice_id: inv.id, account_id: account.id, message: `${account.username} dihapus: ${inv.number} terlambat ${over} hari` });
          auditSystem('billing.account.terminate', { accountId: account.id, target: account.username, details: { invoice: inv.number, days_overdue: over } });
          notifySeller(inv, `Akun ${account.username} dihapus`, `Akun ${account.username} dihapus otomatis karena tagihan ${inv.number} terlambat ${over} hari.`, 'danger');
          await terminateAccount(account);
        } catch (e) {
          report.warnings.push(`terminate ${account.username}: ${(e as Error).message}`);
        }
      }
    }
    if (!dry && (report.renewals.length || report.reminders.length || report.suspended.length || report.terminated.length)) await logEvent('automation.run', { message: `renewals=${report.renewals.length} reminders=${report.reminders.length} suspended=${report.suspended.length} terminated=${report.terminated.length}` });
    return report;
  } finally {
    running = false;
  }
}

