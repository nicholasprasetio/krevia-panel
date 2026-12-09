/** Server statistics (/proc, df, ps), process table, per-service usage and the 1-minute sampler. */
import { statfsSync } from 'node:fs';
import os from 'node:os';
import { all, get, run } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import { seededRandom } from '../../core/util.ts';
import { hash32, msg, round1, round2, sleep } from './util.ts';

const MBf = 1024 * 1024;

// ================================================================ process table
export interface ProcRow {
  pid: number;
  ppid: number;
  uid: number;
  user: string;
  stat: string;
  /** seconds since the process started */
  etimes: number;
  /** cumulative CPU seconds */
  cputimes: number;
  rss_mb: number;
  vsz_mb: number;
  threads: number;
  /** CPU % over the last interval between two snapshots (100 = one core); lifetime average on the first snapshot */
  cpu: number;
  args: string;
  name: string;
}

const PS_ARGS = ['-eo', 'pid,ppid,uid,user:32,stat,etimes,cputimes,rss,vsz,nlwp,pcpu,args', '--no-headers'];

function nameOf(args: string): string {
  if (args.startsWith('[')) return args.replace(/^\[|\].*$/g, '');
  let first = args.split(/\s+/)[0] ?? '';
  first = first.replace(/:$/, '');
  const base = first.split('/').pop() ?? first;
  if (base === 'php-fpm') return /pool /.test(args) ? 'php-fpm (pool)' : 'php-fpm';
  return base.slice(0, 40) || '?';
}

export function parsePs(stdout: string): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const m = /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s*(.*)$/.exec(t);
    if (!m) continue;
    const args = (m[12] || '').slice(0, 500);
    rows.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      uid: Number(m[3]),
      user: m[4],
      stat: m[5],
      etimes: Number(m[6]),
      cputimes: Number(m[7]),
      rss_mb: round1(Number(m[8]) / 1024),
      vsz_mb: round1(Number(m[9]) / 1024),
      threads: Number(m[10]),
      cpu: Number(m[11]),
      args,
      name: nameOf(args),
    });
  }
  return rows;
}

const simKilled = new Map<number, number>();
const SIM_RESPAWN_MS = 90_000;

interface SimDef {
  pid: number;
  ppid: number;
  uid: number;
  user: string;
  args: string;
  rate: number; // average cpu fraction of one core
  rss: number; // MB
  threads: number;
  age: number; // seconds before "now" at boot-relative start (clamped by uptime)
}

function simDefs(): SimDef[] {
  const cores = Math.max(1, os.cpus().length);
  const d: SimDef[] = [];
  const sys_ = (pid: number, user: string, uid: number, args: string, rate: number, rss: number, threads = 1, ppid = 1) =>
    d.push({ pid, ppid, uid, user, args, rate, rss, threads, age: 1e9 });
  sys_(1, 'root', 0, '/sbin/init splash', 0.0005, 14, 1, 0);
  sys_(2, 'root', 0, '[kthreadd]', 0, 0, 1, 0);
  sys_(412, 'root', 0, '/usr/lib/systemd/systemd-journald', 0.002, 38);
  sys_(655, 'root', 0, '/usr/sbin/cron -f -P', 0.0004, 3);
  sys_(702, 'root', 0, '/usr/sbin/sshd -D', 0.0003, 6);
  sys_(1103, 'root', 0, '/usr/sbin/nginx -g daemon on; master_process on;', 0.001, 11, 1);
  for (let i = 0; i < Math.min(cores, 8); i++) sys_(1104 + i, 'www-data', 33, 'nginx: worker process', 0.012 + i * 0.001, 24, 1, 1103);
  sys_(1210, 'mysql', 106, '/usr/sbin/mariadbd', 0.021, 410, 28);
  sys_(1230, 'postgres', 107, '/usr/lib/postgresql/18/bin/postgres -D /var/lib/postgresql/18/main', 0.002, 52, 1);
  sys_(1231, 'postgres', 107, 'postgres: 18/main: checkpointer', 0.0008, 18, 1, 1230);
  sys_(1250, 'bind', 108, '/usr/sbin/named -f -u bind', 0.003, 74, 6);
  sys_(1270, 'root', 0, '/usr/lib/postfix/sbin/master -w', 0.0004, 6);
  sys_(1271, 'postfix', 109, 'qmgr -l -t unix -u', 0.0005, 8, 1, 1270);
  sys_(1272, 'postfix', 109, 'pickup -l -t unix -u -c', 0.0004, 7, 1, 1270);
  sys_(1290, 'root', 0, '/usr/sbin/dovecot -F', 0.0006, 8);
  sys_(1291, 'dovecot', 110, 'dovecot/anvil', 0.0003, 5, 1, 1290);
  sys_(1310, 'root', 0, 'pure-ftpd (SERVER)', 0.0002, 4);
  sys_(1330, '_rspamd', 111, '/usr/bin/rspamd -f -u _rspamd -g _rspamd', 0.006, 96, 3);
  sys_(1350, 'redis', 112, '/usr/bin/redis-server 127.0.0.1:6379', 0.004, 18, 4);
  sys_(1370, 'root', 0, '/usr/bin/python3 /usr/bin/fail2ban-server -xf start', 0.003, 38, 5);
  sys_(1390, 'clamav', 113, '/usr/sbin/clamd --foreground=true', 0.002, 1180, 4);
  sys_(1410, 'root', 0, '/usr/local/bin/node /opt/krevia-panel/server/src/main.ts', 0.012, 130, 11);
  const accounts = all<{ id: number; username: string; uid: number | null; php_version: string; status: string }>(
    "SELECT id, username, uid, php_version, status FROM accounts WHERE status = 'active' ORDER BY id LIMIT 200",
  );
  const versions = new Set<string>();
  for (const a of accounts) versions.add(a.php_version || '8.5');
  [...versions].forEach((v, i) => sys_(1500 + i, 'root', 0, `php-fpm: master process (/etc/php/${v}/fpm/php-fpm.conf)`, 0.0008, 22));
  for (const a of accounts) {
    const rnd = seededRandom(hash32(a.username));
    const workers = 2 + Math.floor(rnd() * 4);
    const heavy = 0.004 + rnd() * rnd() * 0.12;
    const uid = a.uid ?? 1000 + a.id;
    const master = 1500 + [...versions].indexOf(a.php_version || '8.5');
    for (let i = 0; i < workers; i++) sys_(20000 + a.id * 10 + i, a.username, uid, `php-fpm: pool ${a.username}`, heavy * (0.6 + rnd() * 0.8), 46 + rnd() * 90, 1, master);
  }
  return d;
}

function simPsOutput(nowMs = Date.now()): string {
  const t = nowMs / 1000;
  const upt = os.uptime();
  const live = [...simKilled].filter(([, at]) => nowMs - at < SIM_RESPAWN_MS).map(([pid]) => pid);
  for (const [pid, at] of simKilled) if (nowMs - at >= SIM_RESPAWN_MS) simKilled.delete(pid);
  const lines: string[] = [];
  for (const p of simDefs()) {
    if (live.includes(p.pid)) continue;
    const phase = (p.pid % 97) / 15;
    const et = Math.max(5, Math.floor(Math.min(upt, 3600 * 24 * 14) - (p.pid % 300)));
    const cum = p.rate * et + p.rate * 150 * (1 - Math.cos(t / 300 + phase));
    const wob = 1 + 0.05 * Math.sin(t / 900 + phase);
    const isPanel = p.pid === 1410;
    const rss = isPanel ? process.memoryUsage().rss / 1024 : p.rss * 1024 * wob;
    const pcpu = et > 0 ? (cum / et) * 100 : 0;
    lines.push(
      `${p.pid} ${p.ppid} ${p.uid} ${p.user} ${p.args.startsWith('[') ? 'S' : 'Ss'} ${et} ${Math.floor(cum)} ${Math.round(rss)} ${Math.round(rss * 3.2)} ${p.threads} ${pcpu.toFixed(1)} ${p.args}`,
    );
  }
  return lines.join('\n') + '\n';
}

let prevSnap: { at: number; cpu: Map<number, number> } | null = null;

/** Current process table (ps). CPU % is the delta since the previous snapshot taken >= 10 s ago. */
export async function listProcesses(): Promise<ProcRow[]> {
  const res = await sys.exec('ps', PS_ARGS, { simulate: () => ({ stdout: simPsOutput() }) });
  const rows = parsePs(res.stdout);
  const now = Date.now();
  if (prevSnap && now - prevSnap.at >= 1000) {
    const dt = (now - prevSnap.at) / 1000;
    for (const r of rows) {
      const before = prevSnap.cpu.get(r.pid);
      if (before !== undefined && r.cputimes >= before) r.cpu = round1(((r.cputimes - before) / dt) * 100);
    }
  }
  if (!prevSnap || now - prevSnap.at >= 10_000) prevSnap = { at: now, cpu: new Map(rows.map((r) => [r.pid, r.cputimes])) };
  return rows;
}

export const SERVICES: { key: string; label: string; match: RegExp }[] = [
  { key: 'nginx', label: 'Nginx (web server)', match: /\bnginx\b/ },
  { key: 'php-fpm', label: 'PHP-FPM', match: /php-fpm/ },
  { key: 'mariadb', label: 'MariaDB', match: /mariadbd|mysqld/ },
  { key: 'postgresql', label: 'PostgreSQL', match: /\bpostgres\b|postgres:/ },
  { key: 'named', label: 'BIND (DNS)', match: /\bnamed\b/ },
  { key: 'postfix', label: 'Postfix (SMTP)', match: /postfix|\bqmgr\b|\bpickup -l\b/ },
  { key: 'dovecot', label: 'Dovecot (IMAP/POP3)', match: /dovecot/ },
  { key: 'pure-ftpd', label: 'Pure-FTPd', match: /pure-ftpd/ },
  { key: 'rspamd', label: 'Rspamd', match: /rspamd/ },
  { key: 'redis', label: 'Redis', match: /redis-server/ },
  { key: 'fail2ban', label: 'Fail2ban', match: /fail2ban/ },
  { key: 'clamav', label: 'ClamAV', match: /clamd|freshclam/ },
  { key: 'sshd', label: 'OpenSSH', match: /sshd/ },
  { key: 'krevia-panel', label: 'Krevia Panel', match: /krevia-panel|kpanel/ },
];

export function serviceUsage(procs: ProcRow[], totalMemMb: number) {
  return SERVICES.map((s) => {
    const mine = procs.filter((p) => !p.args.startsWith('[') && s.match.test(p.args));
    const mem = mine.reduce((a, p) => a + p.rss_mb, 0);
    return {
      key: s.key,
      label: s.label,
      running: mine.length > 0,
      processes: mine.length,
      threads: mine.reduce((a, p) => a + p.threads, 0),
      cpu_percent: round1(mine.reduce((a, p) => a + p.cpu, 0)),
      mem_mb: round1(mem),
      mem_percent: totalMemMb > 0 ? round1((mem / totalMemMb) * 100) : 0,
    };
  });
}

export const SIGNALS = ['TERM', 'KILL', 'HUP', 'INT', 'USR1', 'USR2', 'STOP', 'CONT'] as const;
export type Signal = (typeof SIGNALS)[number];

/** Refuses pid 1, kernel threads, the panel itself and its parent. */
export function assertKillable(p: ProcRow) {
  if (p.pid <= 1 || p.args.startsWith('[')) throw httpError.forbidden(msg('Proses sistem inti tidak boleh dihentikan.', 'Core system processes cannot be stopped.'));
  if (p.pid === process.pid || p.pid === process.ppid) {
    throw httpError.forbidden(msg('Proses panel ini sendiri tidak boleh dihentikan dari panel.', 'The panel cannot stop its own process.'));
  }
}

export async function killProcess(pid: number, signal: Signal, expectArgs?: string): Promise<ProcRow> {
  const procs = await listProcesses();
  const p = procs.find((x) => x.pid === pid);
  if (!p) throw httpError.notFound(msg('Proses tidak ditemukan. Mungkin sudah berhenti.', 'Process not found. It may have already exited.'));
  assertKillable(p);
  if (expectArgs && !p.args.startsWith(expectArgs.slice(0, 60))) {
    throw httpError.conflict(msg('Proses ini sudah berubah (PID dipakai ulang). Muat ulang daftar proses.', 'This process changed (PID reused). Reload the process list.'));
  }
  await sys.exec('kill', ['-s', signal, '--', String(pid)], { allowFail: false });
  if (sys.isSim && (signal === 'TERM' || signal === 'KILL' || signal === 'INT')) simKilled.set(pid, Date.now());
  return p;
}

/** Kill every process of a hosting user (by numeric uid, never below 1000). */
export async function killUserProcesses(uid: number, accountId: number): Promise<number> {
  if (!Number.isInteger(uid) || uid < 1000) throw httpError.forbidden(msg('UID akun tidak valid, proses tidak dihentikan.', 'Invalid account UID, nothing was stopped.'));
  const before = (await listProcesses()).filter((p) => p.uid === uid);
  await sys.exec('pkill', ['-KILL', '-u', String(uid)], { allowFail: true, accountId });
  if (sys.isSim) for (const p of before) simKilled.set(p.pid, Date.now());
  return before.length;
}

// ================================================================ host snapshot
export interface DiskInfo {
  device: string;
  mount: string;
  total_mb: number;
  used_mb: number;
  free_mb: number;
  percent: number;
}

export interface HostSnapshot {
  ts: number;
  hostname: string;
  platform: string;
  cpu: { cores: number; model: string; percent: number; user: number; system: number; iowait: number; steal: number };
  load: [number, number, number];
  mem: { total_mb: number; used_mb: number; available_mb: number; cached_mb: number; buffers_mb: number; percent: number };
  swap: { total_mb: number; used_mb: number; percent: number };
  uptime_s: number;
  disks: DiskInfo[];
  net: { rx_bytes: number; tx_bytes: number; rx_bps: number; tx_bps: number };
  io: { read_bytes: number; write_bytes: number; read_bps: number; write_bps: number };
  processes: { total: number; running: number };
}

interface CpuCounters {
  user: number;
  system: number;
  idle: number;
  iowait: number;
  steal: number;
  total: number;
}
let prevCpu: { at: number; c: CpuCounters } | null = null;
let prevRates: { at: number; rx: number; tx: number; rd: number; wr: number } | null = null;
let loadEma = 0;

async function readCpuCounters(): Promise<CpuCounters> {
  if (sys.isLinux) {
    const text = (await sys.readFile('/proc/stat')) ?? '';
    const f = (text.split('\n')[0] ?? '').trim().split(/\s+/).slice(1).map(Number);
    const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = f;
    return { user: user + nice, system: system + irq + softirq, idle, iowait, steal, total: user + nice + system + idle + iowait + irq + softirq + steal };
  }
  let user = 0, system = 0, idle = 0;
  for (const c of os.cpus()) {
    user += c.times.user + c.times.nice;
    system += c.times.sys + c.times.irq;
    idle += c.times.idle;
  }
  return { user, system, idle, iowait: 0, steal: 0, total: user + system + idle };
}

async function cpuUsage(): Promise<{ percent: number; user: number; system: number; iowait: number; steal: number }> {
  const now = Date.now();
  let base = prevCpu;
  let cur = await readCpuCounters();
  if (!base || now - base.at > 130_000) {
    base = { at: now, c: cur };
    await sleep(350);
    cur = await readCpuCounters();
    prevCpu = { at: Date.now(), c: cur };
  } else if (now - base.at >= 10_000) prevCpu = { at: now, c: cur };
  const b = base.c;
  const dt = cur.total - b.total;
  if (dt <= 0) return { percent: 0, user: 0, system: 0, iowait: 0, steal: 0 };
  const pct = (a: number, z: number) => round1(Math.max(0, Math.min(100, ((a - z) / dt) * 100)));
  const idle = cur.idle + cur.iowait - (b.idle + b.iowait);
  return { percent: round1(Math.max(0, Math.min(100, ((dt - idle) / dt) * 100))), user: pct(cur.user, b.user), system: pct(cur.system, b.system), iowait: pct(cur.iowait, b.iowait), steal: pct(cur.steal, b.steal) };
}

function simDf(): string {
  let total = 256 * 1024 * 1024, free = 120 * 1024 * 1024; // KiB
  try {
    const s = statfsSync(process.cwd());
    total = Math.floor((s.blocks * s.bsize) / 1024);
    free = Math.floor((s.bavail * s.bsize) / 1024);
  } catch {
    /* keep defaults */
  }
  const line = (dev: string, t: number, f: number, mount: string) => {
    const used = Math.max(0, t - f);
    return `${dev} ${t} ${used} ${f} ${Math.round((used / Math.max(1, t)) * 100)}% ${mount}`;
  };
  return [
    'Filesystem 1024-blocks Used Available Capacity Mounted on',
    line('/dev/sda2', total, free, '/'),
    line('/dev/sda1', 1_048_576, 900_000, '/boot'),
    line('/dev/sdb1', Math.floor(total * 0.8), Math.floor(free * 0.85), '/home'),
  ].join('\n') + '\n';
}

export function parseDf(stdout: string): DiskInfo[] {
  const out: DiskInfo[] = [];
  for (const line of stdout.split('\n').slice(1)) {
    const m = /^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(\/\S*)$/.exec(line.trim());
    if (!m) continue;
    if (/^\/(proc|sys|dev|run|snap)(\/|$)/.test(m[6])) continue;
    out.push({ device: m[1], mount: m[6], total_mb: Math.round(Number(m[2]) / 1024), used_mb: Math.round(Number(m[3]) / 1024), free_mb: Math.round(Number(m[4]) / 1024), percent: Number(m[5]) });
  }
  return out;
}

function simCounter(t: number, rate: number, amp: number, seed: number): number {
  // monotonic, deterministic "bytes since boot" with daily-looking wobble
  return Math.floor(rate * t + amp * (1 - Math.cos(t / 5400 + seed)));
}

async function netIo(): Promise<{ rx: number; tx: number; rd: number; wr: number }> {
  if (sys.isLinux) {
    let rx = 0, tx = 0, rd = 0, wr = 0;
    for (const line of ((await sys.readFile('/proc/net/dev')) ?? '').split('\n').slice(2)) {
      const [name, rest] = line.split(':');
      if (!rest) continue;
      const n = name.trim();
      if (n === 'lo' || /^(veth|docker|br-|virbr)/.test(n)) continue;
      const f = rest.trim().split(/\s+/).map(Number);
      rx += f[0] || 0;
      tx += f[8] || 0;
    }
    for (const line of ((await sys.readFile('/proc/diskstats')) ?? '').split('\n')) {
      const f = line.trim().split(/\s+/);
      if (/^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/.test(f[2] ?? '')) {
        rd += (Number(f[5]) || 0) * 512;
        wr += (Number(f[9]) || 0) * 512;
      }
    }
    return { rx, tx, rd, wr };
  }
  const t = os.uptime();
  return { rx: simCounter(t, 14_000, 3_500_000, 0.3), tx: simCounter(t, 52_000, 9_000_000, 1.1), rd: simCounter(t, 6_000, 1_500_000, 2.0), wr: simCounter(t, 21_000, 4_000_000, 0.7) };
}

export async function collectHost(): Promise<HostSnapshot> {
  const cpu = await cpuUsage();
  const cores = Math.max(1, os.cpus().length);
  let load: [number, number, number] = [0, 0, 0];
  let mem = { total: os.totalmem() / MBf, avail: os.freemem() / MBf, cached: 0, buffers: 0 };
  let swap = { total: 0, used: 0 };
  let uptime = os.uptime();
  let running = 1;
  if (sys.isLinux) {
    const la = ((await sys.readFile('/proc/loadavg')) ?? '').trim().split(/\s+/);
    load = [Number(la[0]) || 0, Number(la[1]) || 0, Number(la[2]) || 0];
    running = Number((la[3] ?? '1/0').split('/')[0]) || 1;
    const kv: Record<string, number> = {};
    for (const line of ((await sys.readFile('/proc/meminfo')) ?? '').split('\n')) {
      const m = /^(\w+):\s+(\d+)/.exec(line);
      if (m) kv[m[1]] = Number(m[2]) / 1024;
    }
    mem = { total: kv.MemTotal ?? mem.total, avail: kv.MemAvailable ?? kv.MemFree ?? mem.avail, cached: kv.Cached ?? 0, buffers: kv.Buffers ?? 0 };
    swap = { total: kv.SwapTotal ?? 0, used: (kv.SwapTotal ?? 0) - (kv.SwapFree ?? 0) };
    uptime = Number(((await sys.readFile('/proc/uptime')) ?? '').split(/\s+/)[0]) || uptime;
  } else {
    const la = os.loadavg();
    if (la[0] > 0) load = [la[0], la[1], la[2]];
    else {
      loadEma = loadEma === 0 ? (cpu.percent / 100) * cores : loadEma * 0.8 + (cpu.percent / 100) * cores * 0.2;
      load = [round2(loadEma), round2(loadEma * 0.9), round2(loadEma * 0.8)];
    }
    mem.cached = mem.total * 0.12;
    mem.buffers = mem.total * 0.02;
    swap = { total: 2048, used: Math.round(20 + 15 * Math.sin(Date.now() / 600_000)) };
  }
  const df = await sys.exec('df', ['-P', '-k', '-x', 'tmpfs', '-x', 'devtmpfs', '-x', 'squashfs', '-x', 'overlay', '-x', 'efivarfs'], { simulate: () => ({ stdout: simDf() }) });
  const nio = await netIo();
  const now = Date.now();
  let rates = { rx: 0, tx: 0, rd: 0, wr: 0 };
  if (prevRates && now - prevRates.at >= 1000) {
    const dt = (now - prevRates.at) / 1000;
    const d = (a: number, b: number) => Math.max(0, a - b) / dt;
    rates = { rx: d(nio.rx, prevRates.rx), tx: d(nio.tx, prevRates.tx), rd: d(nio.rd, prevRates.rd), wr: d(nio.wr, prevRates.wr) };
  } else if (!prevRates) {
    const t = os.uptime();
    rates = sys.isLinux ? rates : { rx: 14_000 + 700 * Math.sin(t / 5400), tx: 52_000 + 1500 * Math.sin(t / 5400), rd: 6_000, wr: 21_000 };
  }
  if (!prevRates || now - prevRates.at >= 10_000) prevRates = { at: now, rx: nio.rx, tx: nio.tx, rd: nio.rd, wr: nio.wr };
  const total = Math.round(mem.total);
  const used = Math.max(0, Math.round(mem.total - mem.avail));
  return {
    ts: Math.floor(now / 1000),
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    cpu: { cores, model: os.cpus()[0]?.model?.trim() || 'CPU', ...cpu },
    load: [round2(load[0]), round2(load[1]), round2(load[2])],
    mem: { total_mb: total, used_mb: used, available_mb: Math.round(mem.avail), cached_mb: Math.round(mem.cached), buffers_mb: Math.round(mem.buffers), percent: total ? round1((used / total) * 100) : 0 },
    swap: { total_mb: Math.round(swap.total), used_mb: Math.max(0, Math.round(swap.used)), percent: swap.total ? round1((swap.used / swap.total) * 100) : 0 },
    uptime_s: Math.floor(uptime),
    disks: parseDf(df.stdout),
    net: { rx_bytes: nio.rx, tx_bytes: nio.tx, rx_bps: Math.round(rates.rx), tx_bps: Math.round(rates.tx) },
    io: { read_bytes: nio.rd, write_bytes: nio.wr, read_bps: Math.round(rates.rd), write_bps: Math.round(rates.wr) },
    processes: { total: 0, running },
  };
}

// ================================================================ sampler
export async function sampleHost(): Promise<HostSnapshot> {
  const snap = await collectHost();
  const procs = await listProcesses();
  snap.processes.total = procs.length;
  const root = snap.disks.find((d) => d.mount === '/') ?? snap.disks[0];
  const ts = Math.floor(snap.ts / 60) * 60;
  run(
    `INSERT OR REPLACE INTO metrics_samples (ts, cpu, load1, load5, mem_used_mb, mem_total_mb, swap_used_mb, disk_used_pct, net_rx_bps, net_tx_bps, io_read_bps, io_write_bps, procs)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ts, snap.cpu.percent, snap.load[0], snap.load[1], snap.mem.used_mb, snap.mem.total_mb, snap.swap.used_mb, root?.percent ?? 0,
    snap.net.rx_bps, snap.net.tx_bps, snap.io.read_bps, snap.io.write_bps, snap.processes.total,
  );
  return snap;
}

export function pruneSamples(days: number) {
  const cutoff = Math.floor(Date.now() / 1000) - days * 86400;
  run('DELETE FROM metrics_samples WHERE ts < ?', cutoff);
}

export const RANGE_SECONDS: Record<string, number> = { '1h': 3600, '6h': 6 * 3600, '24h': 86400, '7d': 7 * 86400, '30d': 30 * 86400 };

/** History downsampled to <= 240 points (average per bucket). */
export function hostHistory(range: string) {
  const span = RANGE_SECONDS[range];
  const end = Math.floor(Date.now() / 1000);
  const start = end - span;
  const bucket = Math.max(60, Math.ceil(span / 240 / 60) * 60);
  const rows = all(
    `SELECT (ts / ?) * ? AS ts, ROUND(AVG(cpu), 1) cpu, ROUND(AVG(load1), 2) load1, ROUND(AVG(load5), 2) load5, ROUND(AVG(mem_used_mb)) mem_used_mb,
            MAX(mem_total_mb) mem_total_mb, ROUND(AVG(swap_used_mb)) swap_used_mb, ROUND(AVG(disk_used_pct), 1) disk_used_pct,
            ROUND(AVG(net_rx_bps)) net_rx_bps, ROUND(AVG(net_tx_bps)) net_tx_bps, ROUND(AVG(io_read_bps)) io_read_bps, ROUND(AVG(io_write_bps)) io_write_bps,
            ROUND(AVG(procs)) procs
     FROM metrics_samples WHERE ts >= ? GROUP BY ts / ? ORDER BY ts`,
    bucket, bucket, start, bucket,
  );
  return { range, bucket_seconds: bucket, from: start, to: end, points: rows };
}

export function lastSample() {
  return get('SELECT * FROM metrics_samples ORDER BY ts DESC LIMIT 1');
}
