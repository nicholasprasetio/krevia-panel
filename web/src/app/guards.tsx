import { useEffect } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { PageLoader } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { isStaff, landingPath, useMe, useMeQuery, useMeta } from '@/lib/auth';
import { hasStoredLocale, setLocale } from '@/lib/i18n';
import { adoptProfileTheme } from '@/lib/theme';
import { ErrorPanel } from './ErrorBoundary';

export function FullScreenLoader() {
  return (
    <div className="grid min-h-dvh place-items-center bg-canvas">
      <PageLoader />
    </div>
  );
}

/** Loads /api/auth/me; sends guests to /login and fresh installs to /setup. */
export function RequireAuth() {
  const meta = useMeta();
  const me = useMeQuery();
  const location = useLocation();

  useEffect(() => {
    if (!me.data) return;
    const loc = me.data.user.locale;
    if (!hasStoredLocale() && (loc === 'id' || loc === 'en')) setLocale(loc, { persist: false });
    adoptProfileTheme(me.data.user.theme);
  }, [me.data]);

  if (meta.data?.setupRequired) return <Navigate to="/setup" replace />;
  if (me.isLoading) return <FullScreenLoader />;
  if (me.error) {
    if (me.error instanceof ApiError && me.error.status === 401) {
      const next = location.pathname + location.search;
      return <Navigate to={`/login${next && next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`} replace />;
    }
    return <ErrorPanel error={me.error} fullScreen onReset={() => me.refetch()} />;
  }
  if (!me.data) return <FullScreenLoader />;
  return <Outlet />;
}

/** Admin area: staff only. */
export function RequireStaff({ children }: { children: React.ReactNode }) {
  const me = useMe();
  if (!isStaff(me)) return <Navigate to={landingPath(me)} replace />;
  return <>{children}</>;
}

/** "/" → the right home for the role. */
export function RootRedirect() {
  const me = useMe();
  return <Navigate to={landingPath(me)} replace />;
}
