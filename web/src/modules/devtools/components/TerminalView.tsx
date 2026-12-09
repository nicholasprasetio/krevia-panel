/**
 * xterm.js view speaking the devtools terminal protocol (JSON frames):
 *   client -> server  {type:'input',data} {type:'resize',cols,rows} {type:'ping'}
 *   server -> client  {type:'ready'|'output'|'pong'|'error'|'exit'}
 * The shared <Terminal> component sends raw text, which this endpoint rejects, so the module has its own.
 */
import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { t } from '@/lib/i18n';

/** Localised end reasons (the server's exit `message` is Indonesian only). */
export const END_REASONS: Record<string, [string, string]> = {
  exit: ['Selesai (exit)', 'Exited'],
  client: ['Ditutup', 'Closed'],
  idle: ['Tidak aktif terlalu lama', 'Idle timeout'],
  suspended: ['Akun ditangguhkan', 'Account suspended'],
  deleted: ['Akun dihapus', 'Account deleted'],
  shell_revoked: ['Akses shell dicabut', 'Shell access revoked'],
  admin: ['Dihentikan admin', 'Ended by admin'],
  overflow: ['Keluaran terlalu besar', 'Output too large'],
  server_error: ['Kesalahan server', 'Server error'],
  shutdown: ['Server dimatikan', 'Server shutdown'],
};

export type TermStatus = 'connecting' | 'open' | 'ended';
export interface TermReady { mode?: string; scope?: string; shell?: string; session?: string; user?: string }
export interface TermExit { code?: number; reason?: string; message?: string }
export interface TerminalHandle {
  send: (data: string) => void;
  focus: () => void;
}

function wsUrl(url: string) {
  if (/^wss?:\/\//.test(url)) return url;
  return `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}${url}`;
}

export const TerminalView = forwardRef<TerminalHandle, {
  url: string;
  height?: string;
  onStatus?: (s: TermStatus) => void;
  onReady?: (r: TermReady) => void;
  onExit?: (e: TermExit) => void;
  /** Called when the socket closes before it ever opened (refused by the server: access, limit, proxy). */
  onRefused?: () => void;
}>(function TerminalView({ url, height = '480px', onStatus, onReady, onExit, onRefused }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const cb = useRef({ onStatus, onReady, onExit, onRefused });
  cb.current = { onStatus, onReady, onExit, onRefused };

  useImperativeHandle(ref, () => ({
    send: (data: string) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify({ type: 'input', data }));
    },
    focus: () => termRef.current?.focus(),
  }));

  useEffect(() => {
    if (!host.current) return;
    const css = getComputedStyle(document.documentElement);
    const term = new XTerm({
      fontFamily: css.getPropertyValue('--font-mono') || 'JetBrains Mono Variable, monospace',
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: { background: '#0b1220', foreground: '#e6ecf5', cursor: '#5b8cff', selectionBackground: 'rgba(91,140,255,0.35)' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current);
    try { fit.fit(); } catch { /* hidden */ }
    termRef.current = term;
    term.writeln(`\x1b[90m${t('Menyambungkan ke terminal…', 'Connecting to the terminal…')}\x1b[0m`);
    cb.current.onStatus?.('connecting');

    let ended = false;
    let opened = false;
    let ping: ReturnType<typeof setInterval> | undefined;
    let ws: WebSocket | null = null;
    const send = (frame: object) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
    };
    const sendResize = () => send({ type: 'resize', cols: term.cols, rows: term.rows });
    // Connect on the next tick: React StrictMode (dev) mounts effects twice, and a socket closed while still
    // connecting would open (and log) a useless server session.
    const connect = () => {
      const sock = new WebSocket(wsUrl(url));
      ws = sock;
      wsRef.current = sock;
      sock.onopen = () => {
        opened = true;
        cb.current.onStatus?.('open');
        sendResize();
        term.focus();
        ping = setInterval(() => send({ type: 'ping' }), 30_000);
      };
      sock.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        let m: any;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'output') term.write(m.data);
        else if (m.type === 'ready') cb.current.onReady?.(m);
        else if (m.type === 'error') term.writeln(`\r\n\x1b[31m${m.message ?? ''}\x1b[0m`);
        else if (m.type === 'exit') {
          ended = true;
          term.writeln(`\r\n\x1b[33m${m.message ?? t('Sesi terminal berakhir.', 'Terminal session ended.')}\x1b[0m`);
          cb.current.onExit?.(m);
        }
      };
      sock.onclose = () => {
        clearInterval(ping);
        if (!opened) {
          term.writeln(`\r\n\x1b[31m${t('Terminal tidak bisa dibuka: akses ditolak atau batas sesi sudah tercapai.', 'The terminal could not be opened: access was refused or the session limit is reached.')}\x1b[0m`);
          cb.current.onRefused?.();
        } else if (!ended) {
          term.writeln(`\r\n\x1b[31m${t('Koneksi terputus. Mulai sesi baru untuk melanjutkan.', 'Connection lost. Start a new session to continue.')}\x1b[0m`);
        }
        ended = true;
        cb.current.onStatus?.('ended');
      };
    };
    const timer = setTimeout(connect, 0);
    const data = term.onData((d) => send({ type: 'input', data: d }));
    const ro = new ResizeObserver(() => {
      try { fit.fit(); sendResize(); } catch { /* ignore */ }
    });
    ro.observe(host.current);
    return () => {
      ro.disconnect();
      data.dispose();
      clearInterval(ping);
      clearTimeout(timer);
      const sock = ws as WebSocket | null;
      if (sock) {
        sock.onclose = null;
        sock.close();
      }
      term.dispose();
      wsRef.current = null;
      termRef.current = null;
    };
  }, [url]);

  return (
    <div className="overflow-hidden rounded-lg border border-line bg-[#0b1220] p-2" style={{ height }}>
      <div ref={host} className="size-full" role="application" aria-label={t('Terminal', 'Terminal')} />
    </div>
  );
});
