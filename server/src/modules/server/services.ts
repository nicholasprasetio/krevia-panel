/** Service status and control (systemd in linux mode, DB-backed state in sim mode). */
import { get, run } from '../../core/db.ts';
import { conflict, badRequest } from '../../core/http.ts';
import { notifyStaff } from '../../core/notify.ts';
import { allowCommands, sys } from '../../core/system.ts';
import { sqlDate } from '../../core/util.ts';
import { findService, phpVersions, serviceCatalog, type ServiceDef } from './catalog.ts';
import { hash, m, tail } from './common.ts';
import { simState } from './sim.ts';

allowCommands(['systemctl', 'journalctl', 'nginx', 'postfix', 'doveconf', 'named-checkconf', ...['8.1', '8.2', '8.3', '8.4', '8.5', '8.6', '8.7', '9.0'].map((v) => `php-fpm${v}`)]);

export type ServiceAction = 'start' | 'stop' | 'restart' | 'reload' | 'enable' | 'disable';
export const SERVICE_ACTIONS: ServiceAction[] = ['start', 'stop', 'restart', 'reload', 'enable', 'disable'];

export interface ServiceStatus {
  key: string;
  unit: string;
  label: { id: string; en: string };
  description: { id: string; en: string };
  group: ServiceDef['group'];
  critical: boolean;
  can_reload: boolean;
  installed: boolean;
  state: 'active' | 'inactive' | 'failed' | 'activating' | 'not-installed';
  sub_state: string;
  active: boolean;
  enabled: boolean;
  pid: number | null;
  memory_mb: number | null;
  since: string | null;
}

interface SimRow {
  name: string;
  active: number;
  failed: number;
  enabled: number;
  since: string | null;
}

function simRow(name: string): SimRow {
  const row = get<SimRow>('SELECT * FROM server_services WHERE name = ?', name);
  return row ?? { name, active: 1, failed: 0, enabled: 1, since: null };
}

function simShow(def: ServiceDef): string {
  const row = simRow(def.key);
  const since = row.since ?? simState().boot_at!;
  const active = !!row.active && !row.failed;
  const h = hash(def.key);
  return [
    `Id=${def.unit}.service`,
    'LoadState=loaded',
    `ActiveState=${row.failed ? 'failed' : active ? 'active' : 'inactive'}`,
    `SubState=${row.failed ? 'failed' : active ? 'running' : 'dead'}`,
    `UnitFileState=${row.enabled ? 'enabled' : 'disabled'}`,
    `MainPID=${active ? 400 + (h % 9000) : 0}`,
    `MemoryCurrent=${active ? (20 + (h % 380)) * 1024 * 1024 : '[not set]'}`,
    // `since` is either an ISO string (sim boot_at) or a UTC `YYYY-MM-DD HH:MM:SS` (sqlDate); parse both as UTC.
    `ActiveEnterTimestamp=${active ? new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(since) ? `${since.replace(' ', 'T')}Z` : since).toUTCString() : ''}`,
  ].join('\n');
}

function parseTs(v: string | undefined): string | null {
  if (!v) return null;
  const mm = /^\w{3} (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/.exec(v);
  const d = new Date(mm ? `${mm[1]}T${mm[2]}Z` : v);
  return Number.isNaN(d.getTime()) ? null : sqlDate(d);
}

/** One `systemctl show` call for many services (keeps system_commands small). */
async function showAll(defs: ServiceDef[]): Promise<Map<string, Record<string, string>>> {
  const out = new Map<string, Record<string, string>>();
  if (!defs.length) return out;
  const props = ['Id', 'LoadState', 'ActiveState', 'SubState', 'UnitFileState', 'MainPID', 'MemoryCurrent', 'ActiveEnterTimestamp'];
  const r = await sys.exec('systemctl', ['show', '--no-pager', '--timestamp=utc', ...props.flatMap((p) => ['-p', p]), '--', ...defs.map((d) => `${d.unit}.service`)], {
    allowFail: true,
    timeoutMs: 20_000,
    simulate: () => ({ stdout: defs.map(simShow).join('\n\n') + '\n' }),
  });
  for (const block of r.stdout.split(/\n\s*\n/)) {
    const kv: Record<string, string> = {};
    for (const line of block.split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1).trim();
    }
    if (kv.Id) out.set(kv.Id.replace(/\.service$/, ''), kv);
  }
  return out;
}

function toStatus(def: ServiceDef, kv: Record<string, string> | undefined): ServiceStatus {
  const installed = !!kv && kv.LoadState !== 'not-found';
  const st = installed ? kv!.ActiveState : 'not-installed';
  const state = (['active', 'inactive', 'failed', 'activating'].includes(st) ? st : installed ? 'inactive' : 'not-installed') as ServiceStatus['state'];
  const mem = kv?.MemoryCurrent ? Number(kv.MemoryCurrent) : NaN;
  const pid = kv?.MainPID ? Number(kv.MainPID) : 0;
  return {
    key: def.key,
    unit: def.unit,
    label: def.label,
    description: def.description,
    group: def.group,
    critical: def.critical,
    can_reload: def.reloadable,
    installed,
    state,
    sub_state: kv?.SubState ?? '',
    active: state === 'active',
    enabled: kv?.UnitFileState === 'enabled' || kv?.UnitFileState === 'static' || kv?.UnitFileState === 'alias',
    pid: pid > 0 ? pid : null,
    memory_mb: Number.isFinite(mem) && mem > 0 ? Math.round(mem / 1048576) : null,
    since: state === 'active' ? parseTs(kv?.ActiveEnterTimestamp) : null,
  };
}

export async function listServices(): Promise<ServiceStatus[]> {
  const defs = serviceCatalog();
  const kv = await showAll(defs);
  return defs.map((d) => toStatus(d, kv.get(d.unit)));
}

export async function serviceStatus(def: ServiceDef): Promise<ServiceStatus> {
  const kv = await showAll([def]);
  return toStatus(def, kv.get(def.unit));
}

async function journalTail(unit: string): Promise<string> {
  const r = await sys.exec('journalctl', ['-u', `${unit}.service`, '-n', '15', '--no-pager', '-o', 'cat'], {
    allowFail: true,
    timeoutMs: 10_000,
    simulate: () => ({ stdout: '' }),
  });
  return tail(r.stdout || r.stderr, 10);
}

/** Run the service's own config check; throws when it fails so a broken config never gets reloaded. */
export async function checkServiceConfig(def: ServiceDef): Promise<void> {
  if (!def.check) return;
  const r = await sys.exec(def.check[0], def.check[1], {
    allowFail: true,
    timeoutMs: 30_000,
    simulate: () => ({ stdout: 'ok', stderr: def.key === 'nginx' ? 'nginx: configuration file /etc/nginx/nginx.conf test is successful' : '' }),
  });
  if (r.code !== 0) {
    const detail = tail(r.stderr || r.stdout, 8);
    throw conflict(
      m(`Konfigurasi ${def.label.id} tidak valid sehingga layanan tidak diubah: ${detail}`, `The ${def.label.en} configuration is invalid, so the service was left untouched: ${detail}`),
      { output: detail },
    );
  }
}

export async function runServiceAction(def: ServiceDef, action: ServiceAction, opts: { confirm?: boolean } = {}): Promise<ServiceStatus> {
  const before = await serviceStatus(def);
  if (!before.installed) {
    throw conflict(m(`${def.label.id} belum terpasang di server ini.`, `${def.label.en} is not installed on this server.`));
  }
  if ((action === 'stop' || action === 'disable') && def.critical && !opts.confirm) {
    throw badRequest(
      m(
        `${def.label.id} adalah layanan penting. Menghentikannya dapat membuat situs, email, atau panel tidak bisa diakses. Kirim konfirmasi untuk melanjutkan.`,
        `${def.label.en} is a critical service. Stopping it can take sites, mail or the panel offline. Send a confirmation to continue.`,
      ),
      { confirm_required: true },
    );
  }
  if (action === 'reload' && !def.reloadable) {
    throw badRequest(m(`${def.label.id} tidak mendukung muat ulang. Gunakan restart.`, `${def.label.en} does not support reload. Use restart.`));
  }
  if (action === 'start' || action === 'restart' || action === 'reload') await checkServiceConfig(def);

  if (action === 'reload') await sys.service(def.unit, 'reload');
  else await sys.exec('systemctl', [action, def.unit], { timeoutMs: 120_000 });

  if (sys.isSim) {
    const row = simRow(def.key);
    const next = { ...row };
    const now = sqlDate();
    if (action === 'start' || action === 'restart') Object.assign(next, { active: 1, failed: 0, since: now });
    if (action === 'stop') Object.assign(next, { active: 0, failed: 0 });
    if (action === 'enable') next.enabled = 1;
    if (action === 'disable') next.enabled = 0;
    run(
      `INSERT INTO server_services (name, active, failed, enabled, since, restarts, updated_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(name) DO UPDATE SET active = excluded.active, failed = excluded.failed, enabled = excluded.enabled, since = excluded.since, restarts = restarts + ?, updated_at = datetime('now')`,
      def.key, next.active, next.failed, next.enabled, next.since ?? row.since ?? simState().boot_at, action === 'restart' ? 1 : 0, action === 'restart' ? 1 : 0,
    );
  }

  const after = await serviceStatus(def);
  if ((action === 'start' || action === 'restart') && !after.active) {
    const journal = await journalTail(def.unit);
    throw conflict(
      m(`${def.label.id} gagal berjalan setelah ${action}. ${journal}`.trim(), `${def.label.en} did not come up after ${action}. ${journal}`.trim()),
      { output: journal },
    );
  }
  return after;
}

// ------------------------------------------------------------------------------------------------
// Watchdog
// ------------------------------------------------------------------------------------------------

const down = new Set<string>();

/** Notify staff when an enabled service goes down (linux only; one message per outage). */
export async function watchServices(): Promise<string[]> {
  if (sys.isSim) return [];
  const list = await listServices();
  const newlyDown: string[] = [];
  for (const s of list) {
    const bad = s.installed && s.enabled && !s.active && s.state !== 'activating';
    if (bad && !down.has(s.key)) {
      down.add(s.key);
      newlyDown.push(s.key);
      notifyStaff({
        title: `Layanan ${s.label.id} berhenti`,
        body: `${s.label.id} (${s.unit}) tidak berjalan. Buka menu Layanan untuk menjalankannya kembali.`,
        level: 'danger',
        link: '/admin/server/services',
      });
    } else if (!bad && down.has(s.key)) down.delete(s.key);
  }
  return newlyDown;
}

export { findService, phpVersions };
