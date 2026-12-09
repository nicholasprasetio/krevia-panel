/** Log viewer (allowlist only) and log rotation settings. */
import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { badRequest, conflict, notFound } from '../../core/http.ts';
import { getSetting, registerSettingDefaults, setSetting } from '../../core/settings.ts';
import { allowCommands, sys } from '../../core/system.ts';
import { sqlDate } from '../../core/util.ts';
import { logCatalog, findLog, type LogDef } from './catalog.ts';
import { applyFiles, m, serial, tail } from './common.ts';
import { ensureAllSimLogs, ensureSimLog } from './sim.ts';

allowCommands(['logrotate', 'journalctl']);

/** Never read more than this from the end of a file for tail/search (keeps memory flat for multi-GB logs). */
export const SCAN_BYTES = 8 * 1024 * 1024;
export const MAX_LINES = 2000;

export interface LogEntry {
  key: string;
  path: string;
  label: LogDef['label'];
  group: LogDef['group'];
  exists: boolean;
  size: number;
  modified_at: string | null;
}

export async function listLogs(): Promise<LogEntry[]> {
  if (sys.isSim) await ensureAllSimLogs();
  const out: LogEntry[] = [];
  for (const l of logCatalog()) {
    const st = await sys.stat(l.path).catch(() => null);
    out.push({ key: l.key, path: l.path, label: l.label, group: l.group, exists: !!st && st.isFile(), size: st?.isFile() ? st.size : 0, modified_at: st?.isFile() ? sqlDate(st.mtime) : null });
  }
  return out;
}

export function logOrThrow(key: string): LogDef {
  const def = findLog(key);
  if (!def) throw notFound(m('Berkas log ini tidak ada dalam daftar yang boleh dibuka.', 'This log file is not in the list of viewable logs.'));
  return def;
}

async function readTailBytes(machinePath: string, maxBytes: number): Promise<{ text: string; size: number; partial: boolean }> {
  const fh = await open(machinePath, 'r');
  try {
    const st = await fh.stat();
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const buf = Buffer.alloc(len);
    if (len > 0) await fh.read(buf, 0, len, start);
    let text = buf.toString('utf8');
    // drop the first (probably cut) line when we did not start at byte 0
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    return { text, size: st.size, partial: start > 0 };
  } finally {
    await fh.close();
  }
}

export interface LogQuery {
  lines: number;
  search?: string;
  case_sensitive?: boolean;
  invert?: boolean;
}

export async function readLog(def: LogDef, q: LogQuery) {
  if (sys.isSim) await ensureSimLog(def.key, def.path);
  const machine = sys.path(def.path);
  const st = await stat(machine).catch(() => null);
  if (!st || !st.isFile()) {
    return { key: def.key, path: def.path, exists: false, size: 0, modified_at: null, lines: [] as string[], matched: 0, scanned_bytes: 0, truncated: false, search: q.search ?? null };
  }
  const lines = Math.min(MAX_LINES, Math.max(1, q.lines));
  const { text, partial } = await readTailBytes(machine, SCAN_BYTES);
  let all = text.split('\n');
  if (all.length && all[all.length - 1] === '') all.pop();
  let matched = all.length;
  if (q.search) {
    const needle = q.case_sensitive ? q.search : q.search.toLowerCase();
    all = all.filter((l) => (q.case_sensitive ? l : l.toLowerCase()).includes(needle) !== !!q.invert);
    matched = all.length;
  }
  const out = all.slice(-lines).map((l) => (l.length > 4000 ? l.slice(0, 4000) + ' ...' : l));
  return {
    key: def.key,
    path: def.path,
    exists: true,
    size: st.size,
    modified_at: sqlDate(st.mtime),
    lines: out,
    matched,
    scanned_bytes: Math.min(st.size, SCAN_BYTES),
    truncated: partial,
    search: q.search ?? null,
  };
}

export async function openLogDownload(def: LogDef) {
  if (sys.isSim) await ensureSimLog(def.key, def.path);
  const machine = sys.path(def.path);
  const st = await stat(machine).catch(() => null);
  if (!st || !st.isFile()) throw notFound(m('Berkas log belum ada di server ini.', 'This log file does not exist on this server yet.'));
  // read exactly the bytes announced in Content-Length: a busy log keeps growing while it is being sent
  const stream = st.size > 0 ? createReadStream(machine, { start: 0, end: st.size - 1 }) : Readable.from([]);
  return { stream, size: st.size, filename: `${def.key}-${sqlDate().slice(0, 10)}.log` };
}

/** `journalctl` tail of one unit (service troubleshooting). */
export async function unitJournal(unit: string, lines: number): Promise<string[]> {
  const r = await sys.exec('journalctl', ['-u', `${unit}.service`, '-n', String(Math.min(MAX_LINES, Math.max(1, lines))), '--no-pager', '-o', 'short-iso'], {
    allowFail: true,
    timeoutMs: 15_000,
    simulate: () => {
      const now = sqlDate().replace(' ', 'T');
      return { stdout: [`${now}+0000 server1 systemd[1]: Started ${unit}.service.`, `${now}+0000 server1 ${unit}[812]: ready to accept connections (simulasi / simulated)`].join('\n') };
    },
  });
  return r.stdout.split('\n').filter(Boolean);
}

// ------------------------------------------------------------------------------------------------
// Log rotation
// ------------------------------------------------------------------------------------------------

export interface LogrotateSettings {
  frequency: 'daily' | 'weekly' | 'monthly';
  rotate: number;
  compress: boolean;
  maxsize_mb: number;
}
export const LOGROTATE_DEFAULTS: LogrotateSettings = { frequency: 'daily', rotate: 14, compress: true, maxsize_mb: 0 };
registerSettingDefaults<LogrotateSettings>('server_logrotate', LOGROTATE_DEFAULTS);
export const LOGROTATE_FILE = '/etc/logrotate.d/krevia';

export const logrotateSettings = () => ({ ...LOGROTATE_DEFAULTS, ...getSetting<Partial<LogrotateSettings>>('server_logrotate') });

export function renderLogrotate(s: LogrotateSettings): string {
  const common = [
    `    ${s.frequency}`,
    `    rotate ${s.rotate}`,
    '    missingok',
    '    notifempty',
    ...(s.compress ? ['    compress', '    delaycompress'] : []),
    ...(s.maxsize_mb > 0 ? [`    maxsize ${s.maxsize_mb}M`] : []),
  ];
  return [
    '# Managed by Krevia Panel - ubah lewat menu Server > Rotasi log',
    '/var/log/krevia/domains/*.log {',
    ...common,
    '    sharedscripts',
    '    create 0640 www-data adm',
    '    postrotate',
    '        [ ! -s /run/nginx.pid ] || kill -USR1 "$(cat /run/nginx.pid)"',
    '    endscript',
    '}',
    '',
    '/var/log/krevia/panel.log {',
    ...common,
    '    copytruncate',
    '}',
    '',
  ].join('\n');
}

export async function logrotateState() {
  const file = await sys.readFile(LOGROTATE_FILE);
  return { settings: logrotateSettings(), defaults: LOGROTATE_DEFAULTS, file: LOGROTATE_FILE, applied: !!file };
}

export function applyLogrotate(next: LogrotateSettings): Promise<LogrotateSettings> {
  return serial('logrotate', () => applyLogrotateNow(next));
}

async function applyLogrotateNow(next: LogrotateSettings): Promise<LogrotateSettings> {
  const res = await applyFiles([{ path: LOGROTATE_FILE, content: renderLogrotate(next) }], async () => {
    const r = await sys.exec('logrotate', ['-d', LOGROTATE_FILE], {
      allowFail: true,
      timeoutMs: 30_000,
      simulate: () => ({ stdout: 'reading config file /etc/logrotate.d/krevia' }),
    });
    return { ok: r.code === 0, output: tail(r.stderr || r.stdout, 8) };
  });
  if (!res.ok) {
    throw conflict(
      m(`Logrotate menolak pengaturan ini, jadi perubahan dibatalkan: ${res.output}`, `Logrotate rejected these settings, so the change was rolled back: ${res.output}`),
      { output: res.output },
    );
  }
  setSetting('server_logrotate', next);
  return next;
}

export function assertLines(n: unknown): number {
  const v = Number(n ?? 200);
  if (!Number.isFinite(v) || v < 1) throw badRequest(m('Jumlah baris tidak valid.', 'Invalid number of lines.'));
  return Math.min(MAX_LINES, Math.floor(v));
}
