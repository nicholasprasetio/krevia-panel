/** Background jobs of the PHP module (apt installs/removals, pool rebuilds). */
import { auditSystem } from '../../core/audit.ts';
import { all, run, tx } from '../../core/db.ts';
import { HttpError, pickMsg } from '../../core/http.ts';
import type { JobContext, JobHandler } from '../../core/jobs.ts';
import { notify } from '../../core/notify.ts';
import type { AccountRow } from '../../core/types.ts';
import { rebuildAccount } from '../../core/webserver.ts';
import { defaultExtensionKeys } from './catalog.ts';
import { applyPools, changeExtensions, exclusive, installVersion, removeVersion } from './host.ts';
import { getVersion, labelOf, syncServerSettings, upsertVersion, versionUsage } from './state.ts';

function now() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function errText(err: unknown): string {
  if (err instanceof HttpError) return pickMsg(err.msg, 'id');
  const e = err as { message?: string; stderr?: string };
  return String(e.stderr || e.message || err).slice(0, 1500);
}

function done(ctx: JobContext, level: 'success' | 'danger', title: string, body?: string) {
  if (ctx.userId) notify(ctx.userId, { level, title, body, link: '/admin/php' });
}

export interface InstallPayload {
  version: string;
  extensions?: string[];
}
export interface RemovePayload {
  version: string;
  migrateTo?: string | null;
}
export interface ExtensionsPayload {
  version: string;
  install?: string[];
  remove?: string[];
}

export const phpJobs: Record<string, JobHandler> = {
  'php.install': async (ctx: JobContext<InstallPayload>) => {
    const { version } = ctx.payload;
    const keys = [...new Set([...defaultExtensionKeys(version), ...(ctx.payload.extensions ?? [])])];
    upsertVersion(version, { status: 'installing', job_id: ctx.id, last_error: null });
    try {
      const detected = await exclusive(() => installVersion(version, keys, ctx.log, ctx.progress));
      upsertVersion(version, { status: 'installed', last_error: null, installed_at: now(), full_version: detected.full_version });
      syncServerSettings();
      auditSystem('php.version_installed', { target: version, details: { full_version: detected.full_version, packages: detected.packages } });
      ctx.progress(100, `${labelOf(version)} siap digunakan.`);
      done(ctx, 'success', `${labelOf(version)} berhasil dipasang`, `Versi ${detected.full_version ?? version} sekarang tersedia untuk akun hosting.`);
      return { version, full_version: detected.full_version, packages: detected.packages, modules: detected.modules.length };
    } catch (err) {
      const message = errText(err);
      upsertVersion(version, { status: 'failed', last_error: message });
      auditSystem('php.version_install_failed', { target: version, details: { error: message } });
      done(ctx, 'danger', `Gagal memasang ${labelOf(version)}`, message);
      throw err;
    }
  },

  'php.extensions': async (ctx: JobContext<ExtensionsPayload>) => {
    const { version } = ctx.payload;
    const install = ctx.payload.install ?? [];
    const remove = ctx.payload.remove ?? [];
    try {
      const detected = await exclusive(() => changeExtensions(version, install, remove, ctx.log, ctx.progress));
      upsertVersion(version, { last_error: null });
      auditSystem('php.extensions_changed', { target: version, details: { install, remove } });
      ctx.progress(100, 'Ekstensi diperbarui.');
      done(ctx, 'success', `Ekstensi ${labelOf(version)} diperbarui`, `${install.length} dipasang, ${remove.length} dihapus.`);
      return { version, packages: detected.packages, modules: detected.modules.length };
    } catch (err) {
      const message = errText(err);
      upsertVersion(version, { last_error: message });
      done(ctx, 'danger', `Gagal mengubah ekstensi ${labelOf(version)}`, message);
      throw err;
    }
  },

  'php.remove': async (ctx: JobContext<RemovePayload>) => {
    const { version } = ctx.payload;
    const migrateTo = ctx.payload.migrateTo ?? null;
    try {
      const usage = versionUsage(version);
      if ((usage.accounts || usage.domains) && !migrateTo) {
        throw new Error(`Versi ${version} masih dipakai ${usage.accounts} akun dan ${usage.domains} domain.`);
      }
      if (migrateTo) {
        ctx.progress(5, `Memindahkan akun ke PHP ${migrateTo}…`);
        const affected = all<AccountRow>(
          `SELECT * FROM accounts WHERE php_version = ? OR id IN (SELECT account_id FROM domains WHERE php_version = ?)`,
          version, version,
        );
        tx(() => {
          run('UPDATE accounts SET php_version = ? WHERE php_version = ?', migrateTo, version);
          run('UPDATE domains SET php_version = ? WHERE php_version = ?', migrateTo, version);
        });
        for (const a of affected) {
          try {
            await rebuildAccount(a.id);
          } catch (err) {
            ctx.log(`Akun ${a.username}: ${errText(err)}`);
          }
        }
        ctx.log(`${affected.length} akun dipindahkan ke PHP ${migrateTo}.`);
      }
      await exclusive(() => removeVersion(version, ctx.log, ctx.progress));
      upsertVersion(version, { status: 'available', full_version: null, packages: [], modules: [], installed_at: null, last_error: null, job_id: ctx.id });
      syncServerSettings();
      auditSystem('php.version_removed', { target: version, details: { migrated_to: migrateTo } });
      ctx.progress(100, `${labelOf(version)} dihapus.`);
      done(ctx, 'success', `${labelOf(version)} berhasil dihapus`);
      return { version, migrated_to: migrateTo };
    } catch (err) {
      const message = errText(err);
      // the version is still installed when anything failed before the purge finished
      const st = getVersion(version);
      if (st && st.row.status === 'removing') upsertVersion(version, { status: 'installed', last_error: message });
      done(ctx, 'danger', `Gagal menghapus ${labelOf(version)}`, message);
      throw err;
    }
  },

  /** Re-render the pools of every account using a version (after changing the version's FPM defaults). */
  'php.rebuild-pools': async (ctx: JobContext<{ version?: string | null }>) => {
    const v = ctx.payload.version ?? null;
    const accounts = v
      ? all<AccountRow>(`SELECT * FROM accounts WHERE php_version = ? OR id IN (SELECT account_id FROM domains WHERE php_version = ?) ORDER BY id`, v, v)
      : all<AccountRow>('SELECT * FROM accounts ORDER BY id');
    let ok = 0;
    const failed: string[] = [];
    let i = 0;
    for (const a of accounts) {
      i++;
      ctx.progress(Math.round((i / Math.max(1, accounts.length)) * 100), `${a.username} (${i}/${accounts.length})`);
      try {
        await applyPools(a);
        ok++;
      } catch (err) {
        failed.push(a.username);
        ctx.log(`${a.username}: ${errText(err)}`);
      }
    }
    ctx.progress(100, failed.length ? `${ok} pool dibangun ulang, ${failed.length} gagal: ${failed.join(', ')}.` : `${ok} pool dibangun ulang.`);
    return { rebuilt: ok, failed };
  },
};
