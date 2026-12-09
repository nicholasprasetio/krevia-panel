import { RefreshCw, TriangleAlert } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { isRouteErrorResponse, useRouteError } from 'react-router';
import { Button } from '@/components/ui';
import { t } from '@/lib/i18n';
import NotFound from '@/pages/NotFound';

function isChunkError(e: unknown) {
  const m = e instanceof Error ? e.message : String(e ?? '');
  return /dynamically imported module|Importing a module script failed|Failed to fetch dynamically|error loading dynamically/i.test(m);
}

export function ErrorPanel({ error, onReset, fullScreen }: { error: unknown; onReset?: () => void; fullScreen?: boolean }) {
  const chunk = isChunkError(error);
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    <div className={fullScreen ? 'grid min-h-dvh place-items-center bg-canvas p-6' : 'grid place-items-center py-16'}>
      <div className="max-w-md text-center">
        <span className="mx-auto mb-4 grid size-12 place-items-center rounded-full bg-danger-soft text-danger">
          <TriangleAlert className="size-6" aria-hidden />
        </span>
        <h1 className="text-lg font-bold text-fg">
          {chunk ? t('Versi panel baru tersedia', 'A new panel version is available') : t('Halaman ini mengalami masalah', 'This page ran into a problem')}
        </h1>
        <p className="mt-1.5 text-sm text-fg-muted">
          {chunk
            ? t('Muat ulang halaman untuk memakai versi terbaru.', 'Reload the page to use the latest version.')
            : t('Coba muat ulang. Jika masalah berlanjut, hubungi tim dukungan dan sertakan pesan di bawah.', 'Try reloading. If it keeps happening, contact support and include the message below.')}
        </p>
        {!chunk && message && <pre className="mt-4 max-h-32 overflow-auto rounded-lg bg-surface-3 px-3 py-2 text-left font-mono text-xs whitespace-pre-wrap text-fg-muted">{message}</pre>}
        <div className="mt-5 flex justify-center gap-2">
          {onReset && !chunk && (
            <Button variant="outline" onClick={onReset}>
              {t('Coba lagi', 'Try again')}
            </Button>
          )}
          <Button icon={RefreshCw} onClick={() => window.location.reload()}>
            {t('Muat ulang', 'Reload')}
          </Button>
        </div>
      </div>
    </div>
  );
}

interface State {
  error: unknown;
}

/** Catches render errors inside the content area; resets when `resetKey` (the path) changes. */
export class RouteErrorBoundary extends Component<{ resetKey?: string; children: ReactNode }, State> {
  state: State = { error: null };
  static getDerivedStateFromError(error: unknown): State {
    return { error };
  }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('[krevia] render error', error, info.componentStack);
  }
  componentDidUpdate(prev: { resetKey?: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }
  render() {
    if (this.state.error) return <ErrorPanel error={this.state.error} onReset={() => this.setState({ error: null })} />;
    return this.props.children;
  }
}

/** Router-level errorElement. */
export function RouteError() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFound standalone />;
  return <ErrorPanel error={error} fullScreen />;
}
