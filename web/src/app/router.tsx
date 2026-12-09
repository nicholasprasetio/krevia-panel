import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, Outlet, type RouteObject } from 'react-router';
import AccountLayout from '@/layouts/AccountLayout';
import AdminLayout from '@/layouts/AdminLayout';
import HostingLayout, { HostingPickerLayout } from '@/layouts/HostingLayout';
import { useMe, isSuperAdmin } from '@/lib/auth';
import { findPage, PAGES, useAccount, type RegisteredPage } from '@/lib/modules';
import NotFound from '@/pages/NotFound';
import { RouteError } from './ErrorBoundary';
import { FullScreenLoader, RequireAuth, RequireStaff, RootRedirect } from './guards';
import { PageRoute } from './PageRoute';

const Login = lazy(() => import('@/pages/auth/Login'));
const ForgotPassword = lazy(() => import('@/pages/auth/ForgotPassword'));
const ResetPassword = lazy(() => import('@/pages/auth/ResetPassword'));
const Setup = lazy(() => import('@/pages/auth/Setup'));
const HostingPicker = lazy(() => import('@/pages/HostingPicker'));
const HostingHome = lazy(() => import('@/pages/HostingHome'));
const AdminWelcome = lazy(() => import('@/pages/AdminWelcome'));
const AccountOverview = lazy(() => import('@/pages/AccountOverview'));
const UiKit = lazy(() => import('@/pages/UiKit'));

function S({ children }: { children: ReactNode }) {
  return <Suspense fallback={<FullScreenLoader />}>{children}</Suspense>;
}

function HostingPage({ page }: { page: RegisteredPage }) {
  const { account } = useAccount();
  return <PageRoute page={page} account={account} />;
}

function SuperAdminOnly({ children }: { children: ReactNode }) {
  const me = useMe();
  return isSuperAdmin(me) ? <>{children}</> : <NotFound />;
}

function AccountIndex() {
  const first = PAGES.account.find((p) => p.nav !== false && !p.path.includes(':'));
  if (findPage('account', 'profile')) return <Navigate to="/account/profile" replace />;
  if (first) return <Navigate to={`/account/${first.path}`} replace />;
  return <AccountOverview />;
}

const moduleRoutes = (area: 'admin' | 'account'): RouteObject[] =>
  PAGES[area].filter((p) => p.path !== '').map((p) => ({ path: p.path, element: <PageRoute page={p} /> }));

/** /admin index: a module may claim admin path '' (the dashboard); otherwise the welcome page. */
function AdminIndex() {
  const page = findPage('admin', '');
  return page ? <PageRoute page={page} /> : <AdminWelcome />;
}

// Built on demand: the routes come from the module registry, which main.tsx loads first (loadModules()).
const buildRoutes = (): RouteObject[] => [
  {
    element: <Outlet />,
    errorElement: <RouteError />,
    children: [
      { path: '/login', element: <S><Login /></S> },
      { path: '/forgot-password', element: <S><ForgotPassword /></S> },
      { path: '/reset-password', element: <S><ResetPassword /></S> },
      { path: '/setup', element: <S><Setup /></S> },
      {
        element: <RequireAuth />,
        children: [
          { index: true, element: <RootRedirect /> },
          {
            path: 'admin',
            element: (
              <RequireStaff>
                <AdminLayout />
              </RequireStaff>
            ),
            children: [
              { index: true, element: <AdminIndex /> },
              { path: 'ui-kit', element: <SuperAdminOnly><UiKit /></SuperAdminOnly> },
              ...moduleRoutes('admin'),
              { path: '*', element: <NotFound /> },
            ],
          },
          { path: 'hosting', element: <HostingPickerLayout />, children: [{ index: true, element: <HostingPicker /> }] },
          {
            path: 'hosting/:accountId',
            element: <HostingLayout />,
            children: [
              { index: true, element: <HostingHome /> },
              ...PAGES.hosting.filter((p) => p.path !== '').map((p) => ({ path: p.path, element: <HostingPage page={p} /> })),
              { path: '*', element: <NotFound /> },
            ],
          },
          {
            path: 'account',
            element: <AccountLayout />,
            children: [
              { index: true, element: <AccountIndex /> },
              ...(findPage('account', 'profile') ? [] : [{ path: 'profile', element: <AccountOverview /> }]),
              ...moduleRoutes('account'),
              { path: '*', element: <NotFound /> },
            ],
          },
        ],
      },
      { path: '*', element: <NotFound standalone /> },
    ],
  },
];

/** Create the app router. Call it only after `await loadModules()` (see main.tsx). */
export function createAppRouter() {
  return createBrowserRouter(buildRoutes());
}
