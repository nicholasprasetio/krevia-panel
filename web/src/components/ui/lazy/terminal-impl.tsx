import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef } from 'react';
import { t } from '@/lib/i18n';
import type { TerminalProps, TerminalStatus } from '../terminal';

function toWsUrl(url: string) {
  if (/^wss?:\/\//.test(url)) return url;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${url.startsWith('/') ? '' : '/'}${url}`;
}

export default function TerminalImpl({ url, reconnect = true, onStatus, resizeMessage, fontSize = 13, welcome }: TerminalProps) {
  const host = useRef<HTMLDivElement>(null);
  const statusRef = useRef(onStatus);
  statusRef.current = onStatus;

  useEffect(() => {
    if (!host.current) return;
    const css = getComputedStyle(document.documentElement);
    const term = new XTerm({
      fontFamily: css.getPropertyValue('--font-mono') || 'JetBrains Mono Variable, monospace',
      fontSize,
      cursorBlink: true,
      scrollback: 5000,
      allowProposedApi: false,
      theme: { background: '#0b1220', foreground: '#e6ecf5', cursor: '#5b8cff', selectionBackground: 'rgba(91,140,255,0.35)' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current);
    try {
      fit.fit();
    } catch {
      /* hidden */
    }
    if (welcome) term.writeln(welcome);

    let ws: WebSocket | null = null;
    let closed = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const setStatus = (s: TerminalStatus) => statusRef.current?.(s);
    const sendResize = () => {
      if (ws?.readyState !== WebSocket.OPEN) return;
      const msg = resizeMessage === null ? null : (resizeMessage ?? ((c: number, r: number) => JSON.stringify({ type: 'resize', cols: c, rows: r })))(term.cols, term.rows);
      if (msg) ws.send(msg);
    };
    const connect = () => {
      setStatus(attempts ? 'reconnecting' : 'connecting');
      ws = new WebSocket(toWsUrl(url));
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        attempts = 0;
        setStatus('open');
        sendResize();
        term.focus();
      };
      ws.onmessage = (e) => term.write(typeof e.data === 'string' ? e.data : new Uint8Array(e.data as ArrayBuffer));
      ws.onclose = () => {
        if (closed) return;
        setStatus('closed');
        if (reconnect && attempts < 8) {
          attempts++;
          const delay = Math.min(10_000, 500 * 2 ** attempts);
          term.writeln(`\r\n\x1b[33m${t('Koneksi terputus. Menyambung ulang…', 'Connection lost. Reconnecting…')}\x1b[0m`);
          timer = setTimeout(connect, delay);
        } else {
          term.writeln(`\r\n\x1b[31m${t('Sesi terminal berakhir.', 'Terminal session ended.')}\x1b[0m`);
        }
      };
    };
    connect();
    const data = term.onData((d) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(d);
    });
    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        sendResize();
      } catch {
        /* ignore */
      }
    });
    ro.observe(host.current);
    return () => {
      closed = true;
      clearTimeout(timer);
      ro.disconnect();
      data.dispose();
      ws?.close();
      term.dispose();
    };
  }, [url, reconnect, fontSize, welcome, resizeMessage]);

  return <div ref={host} className="size-full" />;
}
