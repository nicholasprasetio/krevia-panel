import { lazy, Suspense } from 'react';
import { cn } from '@/lib/utils';
import { Spinner } from './display';

export type TerminalStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface TerminalProps {
  /** WebSocket URL; relative paths like '/api/accounts/1/terminal/ws' are turned into ws(s)://<host>/…. */
  url: string;
  /** Reconnect with backoff when the socket drops (default true). */
  reconnect?: boolean;
  onStatus?: (status: TerminalStatus) => void;
  /**
   * Message sent when the terminal is resized. Default: JSON `{"type":"resize","cols":80,"rows":24}`.
   * Pass null to never send resize messages.
   */
  resizeMessage?: ((cols: number, rows: number) => string | null) | null;
  fontSize?: number;
  /** Line printed before connecting. */
  welcome?: string;
  /** CSS height of the terminal (default 480px). */
  height?: string;
  className?: string;
}

const Impl = lazy(() => import('./lazy/terminal-impl'));

/**
 * Interactive terminal (xterm.js, loaded on demand). Keystrokes are sent as text frames;
 * everything the server sends is written to the screen.
 *   <Terminal url={`/api/accounts/${id}/terminal/ws`} onStatus={setStatus} />
 */
export function Terminal({ height = '480px', className, ...props }: TerminalProps) {
  return (
    <div className={cn('overflow-hidden rounded-lg border border-line bg-[#0b1220] p-2', className)} style={{ height }}>
      <Suspense
        fallback={
          <div className="grid size-full place-items-center">
            <Spinner />
          </div>
        }
      >
        <Impl {...props} />
      </Suspense>
    </div>
  );
}
