/**
 * Policies: resolving accounts, running a policy (job), retention, scheduler tick and housekeeping.
 */
import fsp from 'node:fs/promises';
import { auditSystem } from '../../core/audit.ts';
import { all, get, insert, json, run, update } from '../../core/db.ts';
import { enqueue } from '../../core/jobs.ts';
import { notify, sendMail } from '../../core/notify.ts';
import type { AccountRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { applyRetention, deleteBackup, executeBackup, reserveBackup, uploadBackup, type JobCtx } from './engine.ts';
import { appendLog, cacheDir, getDestination, getPolicy, nextRunAt, settings, type BackupRow, type PolicyRow, type RunRow, errMsg } from './lib.ts';
import { getAccount } from '../../core/provision.ts';

/** Accounts a policy applies to (owner scope + selection - exclusions). */
export function policyAccounts(p: PolicyRow): AccountRow[] {
  const owner = p.owner_id ? get<{ role: string; id: number }>('SELECT id, role FROM users WHERE id = ?', p.owner_id) : undefined;
  let rows: AccountRow[];
  if (!owner || owner.role === 'super_admin') rows = all<AccountRow>('SELECT * FROM accounts ORDER BY id');
  else rows = all<AccountRow>('SELECT * FROM accounts WHERE reseller_id = ? ORDER BY id', owner.id);
  rows = rows.filter((a) => a.status !== 'provisioning' && a.status !== 'error');
  if (p.scope === 'accounts') {
    const ids = new Set(json<number[]>(p.account_ids, []));
    rows = rows.filter((a) => ids.has(a.id));
  }
  const ex = new Set(json<number[]>(p.exclude_account_ids, []));
  return rows.filter((a) => !ex.has(a.id));
}

/** Does a policy cover this one account? (cheap check, no full account scan) */
export function policyCovers(p: PolicyRow, account: Pick<AccountRow, 'id' | 'status' | 'reseller_id'>): boolean {
  if (account.status === 'provisioning' || account.status === 'error') return false;
  const owner = p.owner_id ? get<{ role: string; id: number }>('SELECT id, role FROM users WHERE id = ?', p.owner_id) : undefined;
  if (owner && owner.role !== 'super_admin' && account.reseller_id !== owner.id) return false;
  if (p.scope === 'accounts' && !json<number[]>(p.account_ids, []).includes(account.id)) return false;
  return !json<number[]>(p.exclude_account_ids, []).includes(account.id);
}

export function scheduleNext(p: PolicyRow) {
  const next = p.enabled ? sqlDate(nextRunAt(p, new Date())) : null;
  update('backup_policies', p.id, { next_run_at: next });
  return next;
}

/** Create a run row + queue its job. */
export function startRun(p: PolicyRow, trigger: 'scheduled' | 'manual', createdBy: number | null): RunRow {
  const runId = insert('backup_runs', { policy_id: p.id, policy_name: p.name, owner_id: p.owner_id, trigger, status: 'queued', created_by: createdBy });
  const jobId = enqueue('backups.run', { runId }, { title: `Backup terjadwal: ${p.name}`, userId: createdBy });
  update('backup_runs', runId, { job_id: jobId });
  return get<RunRow>('SELECT * FROM backup_runs WHERE id = ?', runId)!;
}

export async function runPolicyJob(runId: number, ctx: JobCtx): Promise<{ ok: number; failed: number }> {
  const runRow = get<RunRow>('SELECT * FROM backup_runs WHERE id = ?', runId);
  const policy = runRow?.policy_id ? getPolicy(runRow.policy_id) : undefined;
  if (!runRow || !policy) throw new Error('Kebijakan backup tidak ditemukan. / Backup policy not found.');
  const log = (s: string) => {
    appendLog('backup_runs', runId, s);
    ctx.log(s);
  };
  const accounts = policyAccounts(policy);
  const dest = policy.destination_id ? getDestination(policy.destination_id) : undefined;
  update('backup_runs', runId, { status: 'running', started_at: sqlDate(), total: accounts.length });
  log(`Memulai kebijakan "${policy.name}" untuk ${accounts.length} akun`);
  let ok = 0;
  let failed = 0;
  let bytes = 0;
  let i = 0;
  for (const listed of accounts) {
    i++;
    ctx.progress(Math.round((i / Math.max(1, accounts.length)) * 100), `Akun ${listed.username} (${i}/${accounts.length})`);
    const account = getAccount(listed.id);
    if (!account) continue;
    let b: BackupRow | undefined;
    try {
      b = reserveBackup(account, { type: policy.type, kind: 'scheduled', policyId: policy.id, runId, customerVisible: !!policy.allow_customer_restore, createdBy: runRow.created_by });
      b = await executeBackup(b.id, {}, { progress() {}, log });
      if (policy.destination_id) {
        if (!dest || !dest.enabled) throw new Error('Tujuan backup dinonaktifkan atau dihapus. / The backup destination is disabled or removed.');
        await uploadBackup(b, dest, { keepLocal: !!policy.keep_local });
      }
      const removed = await applyRetention(policy.id, account.id, policy.retention);
      bytes += b.size_bytes;
      ok++;
      log(`${account.username}: OK (${Math.round(b.size_bytes / 1024)} KB${removed ? `, ${removed} backup lama dihapus` : ''})`);
    } catch (e: any) {
      failed++;
      log(`${account.username}: GAGAL - ${errMsg(e)}`);
      if (b && b.status === 'ready' && policy.destination_id) {
        // archive exists locally but the upload failed: keep it, flagged by remote_state
      }
    }
    update('backup_runs', runId, { ok_count: ok, failed_count: failed, bytes });
  }
  const status = failed === 0 ? 'done' : ok === 0 && accounts.length ? 'failed' : 'partial';
  update('backup_runs', runId, { status, finished_at: sqlDate(), ok_count: ok, failed_count: failed, bytes });
  update('backup_policies', policy.id, { last_run_at: sqlDate(), last_status: status });
  auditSystem('backups.run', { target: policy.name, details: { runId, ok, failed, bytes } });
  if (failed > 0 && policy.notify_on_failure && settings().notify_on_failure) await notifyFailure(policy, runId, ok, failed);
  return { ok, failed };
}

async function notifyFailure(policy: PolicyRow, runId: number, ok: number, failed: number) {
  const title = `Backup "${policy.name}" gagal untuk ${failed} akun`;
  const body = `${ok} akun berhasil, ${failed} gagal. Lihat log run #${runId}. / ${ok} succeeded, ${failed} failed. See the log of run #${runId}.`;
  const targets = new Set<number>();
  if (policy.owner_id) targets.add(policy.owner_id);
  for (const u of all<{ id: number }>("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'")) targets.add(u.id);
  for (const id of targets) notify(id, { level: 'danger', title, body, link: '/admin/backups/runs' });
  const to = settings().notify_email;
  if (to) await sendMail({ to, subject: title, text: body }).catch(() => {});
}

/** Called every minute: queue due policies. */
export function schedulerTick(now = new Date()): number {
  const due = all<PolicyRow>("SELECT * FROM backup_policies WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?", sqlDate(now));
  let n = 0;
  for (const p of due) {
    const active = get("SELECT id FROM backup_runs WHERE policy_id = ? AND status IN ('queued','running')", p.id);
    scheduleNext(p);
    if (active || !settings().enabled) continue;
    startRun(p, 'scheduled', null);
    n++;
  }
  return n;
}

/** Hourly housekeeping: orphan backups past retention, stale cache files. */
export async function housekeeping(): Promise<{ orphans: number; cache: number }> {
  let orphans = 0;
  const days = settings().orphan_retention_days;
  if (days > 0) {
    for (const b of all<BackupRow>("SELECT * FROM backups WHERE account_id IS NULL AND COALESCE(orphaned_at, created_at) < datetime('now', ?)", `-${days} days`)) {
      await deleteBackup(b).catch(() => {});
      orphans++;
    }
  }
  let cache = 0;
  for (const f of await fsp.readdir(cacheDir()).catch(() => [] as string[])) {
    const full = `${cacheDir()}/${f}`;
    const st = await fsp.stat(full).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 6 * 3600_000) {
      await fsp.rm(full, { force: true });
      cache++;
    }
  }
  run("DELETE FROM backup_restores WHERE created_at < datetime('now', '-365 days')");
  return { orphans, cache };
}
