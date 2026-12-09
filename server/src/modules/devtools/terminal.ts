/**
 * devtools — web terminal (WebSocket).
 *
 * Wire protocol (JSON text frames):
 *   client -> server   { type: 'input', data: string } | { type: 'resize', cols, rows } | { type: 'ping' }
 *   server -> client   { type: 'ready', mode, scope, shell, session }
 *                      { type: 'output', data: string }
 *                      { type: 'exit', code: number, reason: string }
 *                      { type: 'error', message: string }
 *                      { type: 'pong' }
 *
 * linux: `runuser -u <user> -- script -qfc "<shell> -l" /dev/null` (a PTY through util-linux `script`).
 * sim:   a line editor over the safe emulated shell (SimShell) confined to the sandboxed home.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { FastifyRequest } from 'fastify';
import { audit, auditSystem } from '../../core/audit.ts';
import { loadAccount, requireRole, requireUser, hasPerm } from '../../core/auth.ts';
import { insert, paginate, run, update } from '../../core/db.ts';
import { accountLimits } from '../../core/features.ts';
import { httpError, likeTerm, listQuery } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { settings } from './common.ts';
import { SimShell } from './simshell.ts';

/** Minimal view of the `ws` socket (no @types/ws installed). */
export interface WebSocket {
  readyState: number;
  readonly OPEN: number;
  bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: string, cb: (...args: any[]) => void): void;
}

const MAX_FRAME = 64 * 1024;
const MAX_BUFFERED = 8 * 1024 * 1024;
const MAX_LINE = 4096;
const MAX_OUT = 256 * 1024;
const ROOT_MAX_SESSIONS = 5;

export interface TermTarget {
  scope: 'account' | 'root';
  account: AccountRow | null;
  userId: number;
  username: string;
}

interface Live {
  id: string;
  accountId: number | null;
  userId: number;
  username: string;
  scope: 'account' | 'root';
  startedAt: number;
  lastActivity: number;
  close: (reason: string) => void;
}
const live = new Map<string, Live>();

// ------------------------------------------------------------------ sim line editor
export class SimTerminal {
  private buf = '';
  private readonly history: string[] = [];
  private hIdx = -1;
  private chain: Promise<void> = Promise.resolve();
  private done = false;

  readonly shell: SimShell;
  private readonly emit: (s: string) => void;
  private readonly onExit: (code: number) => void;

  constructor(shell: SimShell, emit: (s: string) => void, onExit: (code: number) => void) {
    this.shell = shell;
    this.emit = emit;
    this.onExit = onExit;
  }

  start() {
    this.emit(`${this.shell.banner().replace(/\n/g, '\r\n')}${this.shell.prompt()}`);
  }

  /** Feed raw keystrokes; processing is serialised so pasted multi-line input runs in order. */
  feed(data: string) {
    this.chain = this.chain.then(() => this.process(data)).catch(() => {});
    return this.chain;
  }

  private async process(data: string) {
    for (let i = 0; i < data.length && !this.done; i++) {
      const c = data[i];
      if (c === '\x1b') {
        // swallow an escape sequence (CSI ... final byte); handle up/down history
        let seq = '';
        if (data[i + 1] === '[' || data[i + 1] === 'O') {
          let j = i + 2;
          while (j < data.length && /[0-9;?]/.test(data[j])) j++;
          seq = data.slice(i + 1, j + 1);
          i = j;
        }
        if (seq === '[A') this.recall(-1);
        else if (seq === '[B') this.recall(1);
        continue;
      }
      if (c === '\r' || c === '\n') {
        if (c === '\r' && data[i + 1] === '\n') i++;
        await this.submit();
      } else if (c === '\x7f' || c === '\b') {
        if (this.buf) {
          this.buf = this.buf.slice(0, -1);
          this.emit('\b \b');
        }
      } else if (c === '\x03') {
        this.buf = '';
        this.emit(`^C\r\n${this.shell.prompt()}`);
      } else if (c === '\x04') {
        if (!this.buf) {
          this.emit('logout\r\n');
          this.finish(0);
        }
      } else if (c === '\x0c') {
        this.emit(`\x1b[2J\x1b[H${this.shell.prompt()}${this.buf}`);
      } else if (c === '\x15') {
        this.emit('\b \b'.repeat(this.buf.length));
        this.buf = '';
      } else if (c >= ' ' && c !== '\x7f') {
        if (this.buf.length >= MAX_LINE) continue;
        this.buf += c;
        this.emit(c);
      }
    }
  }

  private recall(dir: -1 | 1) {
    if (!this.history.length) return;
    const next = this.hIdx === -1 ? (dir === -1 ? this.history.length - 1 : -1) : this.hIdx + dir;
    if (next < -1 || next >= this.history.length) return;
    this.emit('\b \b'.repeat(this.buf.length));
    this.hIdx = next;
    this.buf = next === -1 ? '' : this.history[next];
    this.emit(this.buf);
  }

  private async submit() {
    const line = this.buf;
    this.buf = '';
    this.hIdx = -1;
    this.emit('\r\n');
    if (line.trim()) {
      if (this.history[this.history.length - 1] !== line) this.history.push(line);
      if (this.history.length > 200) this.history.shift();
      const res = await this.shell.run(line);
      let out = res.out;
      if (out.length > MAX_OUT) out = `${out.slice(0, MAX_OUT)}\n… (keluaran dipotong / output truncated)\n`;
      if (out) this.emit(out.replace(/\r?\n/g, '\r\n'));
      if (res.exit) return this.finish(res.code);
    }
    this.emit(this.shell.prompt());
  }

  private finish(code: number) {
    if (this.done) return;
    this.done = true;
    this.onExit(code);
  }
}

// ------------------------------------------------------------------ session bookkeeping
export function activeSessions(accountId?: number | null): Live[] {
  return [...live.values()].filter((s) => accountId === undefined || s.accountId === accountId);
}

/** Close every live terminal of an account (suspension, deletion, shell access revoked). */
export function closeAccountTerminals(accountId: number, reason: string) {
  for (const s of activeSessions(accountId)) s.close(reason);
}

export function closeAllTerminals(reason: string) {
  for (const s of [...live.values()]) s.close(reason);
}

/** Close sessions that were idle for longer than the configured limit. */
export function closeIdleTerminals() {
  const limit = settings().terminal_idle_minutes * 60_000;
  if (limit <= 0) return 0;
  let n = 0;
  for (const s of [...live.values()]) {
    if (Date.now() - s.lastActivity > limit) {
      s.close('idle');
      n++;
    }
  }
  return n;
}

/** Sessions still marked open in the DB after a crash/restart. */
export function recoverTerminalSessions() {
  run("UPDATE devtools_terminal_sessions SET ended_at = datetime('now'), end_reason = 'server_restart' WHERE ended_at IS NULL");
}

export function pruneTerminalSessions(days = 90) {
  run("DELETE FROM devtools_terminal_sessions WHERE started_at < datetime('now', ?)", `-${days} days`);
}

const REASON_TEXT: Record<string, string> = {
  client: 'Sesi ditutup.',
  exit: 'Sesi selesai.',
  idle: 'Sesi ditutup karena tidak ada aktivitas.',
  suspended: 'Akun ditangguhkan, sesi terminal ditutup.',
  deleted: 'Akun dihapus, sesi terminal ditutup.',
  shell_revoked: 'Akses shell dicabut, sesi terminal ditutup.',
  admin: 'Sesi ditutup oleh administrator.',
  server_error: 'Terjadi kesalahan pada server.',
  shutdown: 'Server dimatikan.',
  overflow: 'Keluaran terlalu besar, sesi ditutup.',
};

// ------------------------------------------------------------------ opening a session
export function openTerminal(socket: WebSocket, target: TermTarget, ip: string) {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const { account } = target;
  const isRoot = target.scope === 'root';
  const mode = sys.isLinux ? 'linux' : 'sim';
  insert('devtools_terminal_sessions', {
    id, account_id: account?.id ?? null, user_id: target.userId, username: account?.username ?? 'root', scope: target.scope, mode, ip,
  } as any);

  let bytesIn = 0;
  let bytesOut = 0;
  let closed = false;
  let child: ChildProcess | null = null;
  let sim: SimTerminal | null = null;
  const entry: Live = {
    id,
    accountId: account?.id ?? null,
    userId: target.userId,
    username: account?.username ?? 'root',
    scope: target.scope,
    startedAt: Date.now(),
    lastActivity: Date.now(),
    close: (reason) => shutdown(reason, 0),
  };

  const send = (obj: Record<string, unknown>) => {
    if (socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED) return shutdown('overflow', 1);
    socket.send(JSON.stringify(obj));
  };
  const output = (data: string) => {
    if (!data) return;
    bytesOut += Buffer.byteLength(data);
    send({ type: 'output', data });
  };

  function shutdown(reason: string, code: number) {
    if (closed) return;
    closed = true;
    live.delete(id);
    if (child && child.exitCode === null) {
      child.kill('SIGHUP');
      const k = setTimeout(() => child?.exitCode === null && child.kill('SIGKILL'), 3000);
      k.unref();
    }
    try {
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify({ type: 'exit', code, reason, message: REASON_TEXT[reason] ?? REASON_TEXT.exit }));
        socket.close(1000, reason);
      }
    } catch {
      /* socket already gone */
    }
    update('devtools_terminal_sessions', id as any, { bytes_in: bytesIn, bytes_out: bytesOut, ended_at: sqlDate(), end_reason: reason } as any);
    auditSystem('devtools.terminal.close', { accountId: account?.id ?? null, target: account?.username ?? 'root', details: { session: id, reason, user_id: target.userId, bytes_in: bytesIn, bytes_out: bytesOut } });
  }

  live.set(id, entry);
  const shellPath = '/bin/bash';
  send({ type: 'ready', mode, scope: target.scope, shell: shellPath, session: id, user: account?.username ?? 'root' });

  if (sys.isLinux) {
    const home = account ? account.home_dir : '/root';
    const env: Record<string, string> = {
      HOME: home, USER: account?.username ?? 'root', LOGNAME: account?.username ?? 'root', SHELL: shellPath,
      PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C.UTF-8', TERM: 'xterm-256color',
      COLUMNS: '120', LINES: '30',
    };
    const inner = ['script', '-qfc', `${shellPath} -l`, '/dev/null'];
    const [cmd, args] = account ? ['runuser', ['-u', account.username, '--', ...inner]] as const : [inner[0], inner.slice(1)] as const;
    try {
      child = spawn(cmd, [...args], { cwd: home, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      shutdown('server_error', 1);
      return entry;
    }
    const dec = new StringDecoder('utf8');
    child.stdout!.on('data', (d: Buffer) => output(dec.write(d)));
    child.stderr!.on('data', (d: Buffer) => output(d.toString('utf8').replace(/\r?\n/g, '\r\n')));
    child.on('error', () => shutdown('server_error', 1));
    child.on('exit', (code) => shutdown('exit', code ?? 0));
    child.stdin!.on('error', () => {});
  } else {
    const shell = new SimShell(isRoot ? { root: true } : { account });
    sim = new SimTerminal(shell, output, (code) => shutdown('exit', code));
    sim.start();
  }

  socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
    if (closed) return;
    const text = Array.isArray(raw) ? Buffer.concat(raw).toString('utf8') : Buffer.from(raw as ArrayBuffer).toString('utf8');
    if (text.length > MAX_FRAME) return send({ type: 'error', message: 'Pesan terlalu besar.' });
    entry.lastActivity = Date.now();
    let msg: any;
    if (isBinary) msg = { type: 'input', data: text };
    else {
      try {
        msg = JSON.parse(text);
      } catch {
        return send({ type: 'error', message: 'Format pesan tidak valid. Gunakan JSON.' });
      }
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ping') return send({ type: 'pong' });
    if (msg.type === 'resize') {
      // PTY resize is not exposed by util-linux `script`; COLUMNS/LINES were set at spawn. Remember for sim clear/help only.
      return;
    }
    if (msg.type === 'input' && typeof msg.data === 'string') {
      bytesIn += Buffer.byteLength(msg.data);
      if (child) child.stdin!.write(msg.data);
      else void sim?.feed(msg.data);
    }
  });
  socket.on('close', () => shutdown('client', 0));
  socket.on('error', () => shutdown('client', 0));
  return entry;
}

// ------------------------------------------------------------------ route authorisation (runs before the upgrade)
const targets = new WeakMap<FastifyRequest, TermTarget>();

function checkOrigin(req: FastifyRequest) {
  const origin = req.headers.origin;
  if (!origin) return; // non-browser client (CLI) — cookie/token auth still required
  let host = '';
  try {
    host = new URL(origin).host;
  } catch {
    throw httpError.forbidden();
  }
  const own = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
  if (!host || host !== own) {
    throw httpError.forbidden({ id: 'Asal koneksi terminal tidak diizinkan.', en: 'The terminal connection origin is not allowed.' });
  }
}

export function authorizeAccountTerminal(req: FastifyRequest): TermTarget {
  const user = requireUser(req);
  if (req.apiToken?.read_only) throw httpError.forbidden({ id: 'Token baca-saja tidak boleh membuka terminal.', en: 'A read-only token may not open a terminal.' });
  const account = loadAccount(req, (req.params as any).accountId, { feature: 'terminal', write: true });
  if (user.role !== 'customer' && !hasPerm(user, 'devtools.terminal')) throw httpError.forbidden();
  if (account.status === 'suspended') throw httpError.suspended();
  if (!accountLimits(account).shell_access) {
    throw httpError.forbidden({
      id: 'Paket hosting Anda belum menyertakan akses shell. Hubungi penyedia hosting untuk mengaktifkannya.',
      en: 'Your hosting package does not include shell access. Contact your hosting provider to enable it.',
    });
  }
  if (activeSessions(account.id).length >= settings().terminal_max_per_account) {
    throw httpError.tooMany({ id: 'Terlalu banyak sesi terminal yang terbuka. Tutup salah satu terlebih dahulu.', en: 'Too many terminal sessions are open. Close one first.' });
  }
  const t: TermTarget = { scope: 'account', account, userId: user.id, username: user.username };
  targets.set(req, t);
  return t;
}

export function authorizeRootTerminal(req: FastifyRequest): TermTarget {
  const user = requireRole(req, 'super_admin');
  if (req.apiToken?.read_only) throw httpError.forbidden();
  if (activeSessions(null).length >= ROOT_MAX_SESSIONS) {
    throw httpError.tooMany({ id: 'Terlalu banyak sesi terminal root yang terbuka.', en: 'Too many root terminal sessions are open.' });
  }
  const t: TermTarget = { scope: 'root', account: null, userId: user.id, username: user.username };
  targets.set(req, t);
  return t;
}

export function terminalWsHandler(socket: WebSocket, req: FastifyRequest) {
  const target = targets.get(req);
  if (!target) {
    socket.close(1008, 'unauthorized');
    return;
  }
  const entry = openTerminal(socket, target, String(req.ip ?? ''));
  audit(req, target.scope === 'root' ? 'devtools.terminal.root_open' : 'devtools.terminal.open', {
    accountId: target.account?.id ?? null,
    target: target.account?.username ?? 'root',
    details: { session: entry.id },
  });
}

export { checkOrigin };

// ------------------------------------------------------------------ history
export function sessionHistory(req: FastifyRequest, scope: { accountId?: number }) {
  const q = listQuery(req);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (scope.accountId !== undefined) {
    where.push('account_id = ?');
    params.push(scope.accountId);
  } else {
    where.push("scope = 'root'");
  }
  if (q.search) {
    where.push("(username LIKE ? ESCAPE '\\' OR ip LIKE ? ESCAPE '\\')");
    params.push(likeTerm(q.search), likeTerm(q.search));
  }
  const page = paginate<any>(`SELECT * FROM devtools_terminal_sessions WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: 'started_at DESC, id DESC' });
  return {
    ...page,
    items: page.items.map((s) => ({
      id: s.id,
      account_id: s.account_id,
      user_id: s.user_id,
      username: s.username,
      scope: s.scope,
      mode: s.mode,
      ip: s.ip,
      bytes_in: s.bytes_in,
      bytes_out: s.bytes_out,
      started_at: s.started_at,
      ended_at: s.ended_at,
      end_reason: s.end_reason,
      active: live.has(s.id),
    })),
  };
}

export const liveCount = () => live.size;
