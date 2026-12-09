/**
 * Event glue: core events -> operation hooks + notification rules; timers for failed jobs / failed email;
 * retention housekeeping.
 */
import { all, get, run, scalar } from '../../core/db.ts';
import type { ModuleDef } from '../../core/modules.ts';
import { auditSystem } from '../../core/audit.ts';
import { getSetting, setSetting } from '../../core/settings.ts';
import type { AccountRow, DomainRow, UserRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { m, truncate } from './common.ts';
import { runHooks, type HookContext } from './hooks.ts';
import { panelSettings } from './policy.ts';
import { dispatchNotice } from './rules.ts';

const accountCtx = (a: AccountRow): HookContext => ({
  account_id: a.id,
  account_username: a.username,
  account_domain: a.primary_domain,
  account_owner_id: a.owner_id,
  account_package_id: a.package_id,
  account_status: a.status,
});
const domainCtx = (d: DomainRow, a: AccountRow): HookContext => ({ domain_id: d.id, domain_name: d.name, domain_type: d.type, ...accountCtx(a) });
const userCtx = (u: UserRow): HookContext => ({ user_id: u.id, user_username: u.username, user_role: u.role });

const safe = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    console.error('[settings] event handler failed', err);
  }
};

const acctLink = (a: AccountRow) => `/admin/accounts/${a.id}`;

export const eventHooks: NonNullable<ModuleDef['hooks']> = {
  'account.created': ({ account }) =>
    safe(async () => {
      await runHooks('account.created', accountCtx(account));
      await dispatchNotice('account.created', {
        level: 'success',
        title: m(`Akun hosting baru: ${account.username}`, `New hosting account: ${account.username}`),
        body: m(`Akun ${account.username} (${account.primary_domain}) berhasil dibuat.`, `Account ${account.username} (${account.primary_domain}) was created.`),
        link: acctLink(account),
        resellerId: account.reseller_id,
        ownerId: account.owner_id,
      });
    }),
  'account.suspended': ({ account, reason }) =>
    safe(async () => {
      await runHooks('account.suspended', { ...accountCtx(account), reason });
      await dispatchNotice('account.suspended', {
        level: 'warning',
        title: m(`Akun ditangguhkan: ${account.username}`, `Account suspended: ${account.username}`),
        body: m(`${account.primary_domain} ditangguhkan. Alasan: ${truncate(reason, 160) || '-'}`, `${account.primary_domain} was suspended. Reason: ${truncate(reason, 160) || '-'}`),
        link: acctLink(account),
        resellerId: account.reseller_id,
        ownerId: account.owner_id,
      });
    }),
  'account.unsuspended': ({ account }) =>
    safe(async () => {
      await runHooks('account.unsuspended', accountCtx(account));
      await dispatchNotice('account.unsuspended', {
        level: 'success',
        title: m(`Penangguhan dicabut: ${account.username}`, `Account unsuspended: ${account.username}`),
        body: m(`${account.primary_domain} aktif kembali.`, `${account.primary_domain} is active again.`),
        link: acctLink(account),
        resellerId: account.reseller_id,
        ownerId: account.owner_id,
      });
    }),
  'account.package_changed': ({ account, oldPackageId, newPackageId }) =>
    safe(async () => {
      await runHooks('account.package_changed', { ...accountCtx(account), old_package_id: oldPackageId, new_package_id: newPackageId });
      const name = (id: number | null) => (id ? get<{ name: string }>('SELECT name FROM packages WHERE id = ?', id)?.name ?? `#${id}` : '-');
      await dispatchNotice('account.package_changed', {
        level: 'info',
        title: m(`Paket diubah: ${account.username}`, `Package changed: ${account.username}`),
        body: m(`Paket ${account.primary_domain} berubah dari ${name(oldPackageId)} menjadi ${name(newPackageId)}.`, `The package of ${account.primary_domain} changed from ${name(oldPackageId)} to ${name(newPackageId)}.`),
        link: acctLink(account),
        resellerId: account.reseller_id,
        ownerId: account.owner_id,
      });
    }),
  'account.deleting': ({ account }) => safe(() => runHooks('account.deleting', accountCtx(account))),
  'account.deleted': ({ account }) =>
    safe(async () => {
      await runHooks('account.deleted', accountCtx(account));
      await dispatchNotice('account.deleted', {
        level: 'warning',
        title: m(`Akun dihapus: ${account.username}`, `Account deleted: ${account.username}`),
        body: m(`Akun ${account.username} (${account.primary_domain}) dan seluruh datanya telah dihapus.`, `Account ${account.username} (${account.primary_domain}) and all of its data were deleted.`),
        resellerId: account.reseller_id,
      });
    }),
  'domain.created': ({ domain, account }) =>
    safe(async () => {
      await runHooks('domain.created', domainCtx(domain, account));
      await dispatchNotice('domain.created', {
        level: 'info',
        title: m(`Domain baru: ${domain.name}`, `New domain: ${domain.name}`),
        body: m(`${domain.name} (${domain.type}) ditambahkan ke akun ${account.username}.`, `${domain.name} (${domain.type}) was added to account ${account.username}.`),
        link: acctLink(account),
        resellerId: account.reseller_id,
      });
    }),
  'domain.deleting': ({ domain, account }) => safe(() => runHooks('domain.deleting', domainCtx(domain, account))),
  'domain.deleted': ({ domain, account }) =>
    safe(async () => {
      await runHooks('domain.deleted', domainCtx(domain, account));
      await dispatchNotice('domain.deleted', {
        level: 'info',
        title: m(`Domain dihapus: ${domain.name}`, `Domain deleted: ${domain.name}`),
        body: m(`${domain.name} dilepas dari akun ${account.username}.`, `${domain.name} was removed from account ${account.username}.`),
        link: acctLink(account),
        resellerId: account.reseller_id,
      });
    }),
  'user.created': ({ user }) =>
    safe(async () => {
      await runHooks('user.created', userCtx(user));
      await dispatchNotice('user.created', {
        level: 'info',
        title: m(`Pengguna baru: ${user.username}`, `New user: ${user.username}`),
        body: m(`${user.name || user.username} (${user.role}) ditambahkan ke panel.`, `${user.name || user.username} (${user.role}) was added to the panel.`),
        link: '/admin/users',
        resellerId: user.parent_id,
      });
    }),
  'user.deleting': ({ user }) => safe(() => runHooks('user.deleting', userCtx(user))),
};

// ---------------------------------------------------------------- watchers (timer)
interface WatchState {
  baselined?: boolean;
  jobs?: number[];
  mail?: number[];
}
const STATE_KEY = 'settings_state';
const cap = (ids: number[]) => ids.slice(-500);

/** Notify about job / email failures that happened since the last tick (first tick only records a baseline). */
export async function watchTick() {
  const state = getSetting<WatchState>(STATE_KEY, {});
  const since = sqlDate(new Date(Date.now() - 3 * 86400_000));
  const jobs = all<{ id: number; type: string; title: string | null; error: string | null; user_id: number | null; account_id: number | null }>(
    "SELECT id, type, title, error, user_id, account_id FROM jobs WHERE status = 'failed' AND COALESCE(finished_at, created_at) >= ? ORDER BY id LIMIT 200",
    since,
  );
  const mails = all<{ id: number; to_address: string; subject: string; error: string | null }>("SELECT id, to_address, subject, error FROM mail_outbox WHERE status = 'failed' AND created_at >= ? ORDER BY id LIMIT 200", since);
  const seenJobs = new Set(state.jobs ?? []);
  const seenMail = new Set(state.mail ?? []);
  if (state.baselined) {
    for (const j of jobs.filter((x) => !seenJobs.has(x.id)).slice(0, 20)) {
      const acc = j.account_id ? get<{ reseller_id: number | null; owner_id: number }>('SELECT reseller_id, owner_id FROM accounts WHERE id = ?', j.account_id) : undefined;
      const label = j.title ?? j.type;
      await dispatchNotice('job.failed', {
        level: 'danger',
        title: m(`Tugas gagal: ${truncate(label, 80)}`, `Job failed: ${truncate(label, 80)}`),
        body: m(truncate(j.error, 240) || 'Tidak ada pesan error.', truncate(j.error, 240) || 'No error message.'),
        link: `/admin/jobs?id=${j.id}`,
        resellerId: acc?.reseller_id ?? null,
        ownerId: j.user_id ?? acc?.owner_id ?? null,
      });
    }
    for (const x of mails.filter((r) => !seenMail.has(r.id)).slice(0, 5)) {
      await dispatchNotice('mail.failed', {
        level: 'warning',
        title: m('Email panel gagal terkirim', 'Panel email failed to send'),
        body: m(`Ke ${x.to_address}: ${truncate(x.error, 200) || x.subject}`, `To ${x.to_address}: ${truncate(x.error, 200) || x.subject}`),
        link: '/admin/settings/mail',
      });
    }
  }
  setSetting(STATE_KEY, { baselined: true, jobs: cap([...new Set([...(state.jobs ?? []), ...jobs.map((j) => j.id)])]), mail: cap([...new Set([...(state.mail ?? []), ...mails.map((r) => r.id)])]) } satisfies WatchState);
}

/** Retention housekeeping (panel setting `retention_*`; audit 0 = keep forever). */
export function pruneTick() {
  const p = panelSettings();
  const cutoff = (days: number) => sqlDate(new Date(Date.now() - days * 86400_000));
  const deleted: Record<string, number> = {};
  if (p.retention_audit_days > 0) deleted.audit_log = run('DELETE FROM audit_log WHERE created_at < ?', cutoff(p.retention_audit_days)).changes;
  deleted.system_commands = run('DELETE FROM system_commands WHERE created_at < ?', cutoff(p.retention_command_days)).changes;
  deleted.jobs = run("DELETE FROM jobs WHERE status IN ('done','failed','cancelled') AND COALESCE(finished_at, created_at) < ?", cutoff(p.retention_jobs_days)).changes;
  deleted.mail_outbox = run("DELETE FROM mail_outbox WHERE status != 'queued' AND created_at < ?", cutoff(p.retention_outbox_days)).changes;
  deleted.hook_runs = run('DELETE FROM settings_hook_runs WHERE created_at < ?', cutoff(90)).changes;
  const total = Object.values(deleted).reduce((a, b) => a + b, 0);
  if (total > 0) auditSystem('settings.retention.prune', { target: 'housekeeping', details: deleted });
  void scalar;
  return deleted;
}
