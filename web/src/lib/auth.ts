/**
 * Current user & panel metadata.
 *   const me = useMe();            // inside the app shell (guaranteed loaded)
 *   if (can('accounts.create')) …  // super admin: always true
 *   const meta = useMeta().data;   // public panel metadata (branding, mode, demo)
 */
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { Msg } from './i18n';
import { queryClient } from './query';

export type Role = 'super_admin' | 'admin' | 'customer';

export interface User {
  id: number;
  role: Role;
  username: string;
  email: string;
  name: string | null;
  parent_id: number | null;
  status: string;
  locale: string | null;
  theme: string | null;
  phone: string | null;
  company: string | null;
  address: string | null;
  totp_enabled: boolean;
  limits: Record<string, number>;
  permissions: string[];
  last_login_at: string | null;
  last_login_ip: string | null;
  created_at: string;
  updated_at: string;
}

export interface AccountSummary {
  id: number;
  username: string;
  primary_domain: string;
  status: string;
}

export interface Me {
  user: User;
  impersonator: { id: number; username: string; name: string | null; role: Role } | null;
  accounts: AccountSummary[];
  unreadNotifications: number;
  mode: 'sim' | 'linux';
  demo: boolean;
  apiToken: boolean;
}

export interface Branding {
  company_name: string;
  panel_name: string;
  short_name: string;
  tagline: string;
  logo_url: string | null;
  favicon_url: string | null;
  primary_color: string;
  support_email: string;
  support_url: string;
  footer_text: string;
  default_locale: 'id' | 'en';
}

export interface PanelMeta {
  branding: Branding;
  mode: 'sim' | 'linux';
  demo: boolean;
  version: string;
  setupRequired: boolean;
  demoCredentials: { role: Role; username: string; password: string; label: Msg }[];
  allowPasswordReset: boolean;
  /** Server modules loaded by this panel. */
  modules?: string[];
}

export const ME_KEY = ['/api/auth/me'];
export const META_KEY = ['/api/auth/meta'];

/** The /api/auth/me query (used by the auth guard). */
export function useMeQuery() {
  return useQuery<Me, Error>({
    queryKey: ME_KEY,
    queryFn: () => api<Me>('/api/auth/me', { noRedirect: true }),
    staleTime: 60_000,
    retry: false,
  });
}

/** The logged-in user. Only use inside the authenticated app (the guard has loaded it). */
export function useMe(): Me {
  const { data } = useMeQuery();
  if (!data) throw new Error('useMe() used outside the authenticated app shell');
  return data;
}

/** Read the cached user without subscribing (for event handlers / helpers). */
export function getMe(): Me | undefined {
  return queryClient.getQueryData<Me>(ME_KEY);
}

export function refreshMe() {
  return queryClient.invalidateQueries({ queryKey: ME_KEY });
}

/** Public panel metadata (branding, mode, demo, setupRequired). */
export function useMeta() {
  return useQuery<PanelMeta, Error>({
    queryKey: META_KEY,
    queryFn: () => api<PanelMeta>('/api/auth/meta', { noRedirect: true }),
    staleTime: 5 * 60_000,
  });
}

/** True once /api/auth/meta has loaded and the server runs the given module (use it before calling an optional module API). */
export function useServerModule(name: string): boolean {
  const { data } = useMeta();
  return !!data && (!data.modules || data.modules.includes(name));
}

export function getBranding(): Branding | undefined {
  return queryClient.getQueryData<PanelMeta>(META_KEY)?.branding;
}

export function isSuperAdmin(me: Me | undefined = getMe()): boolean {
  return me?.user.role === 'super_admin';
}

export function isStaff(me: Me | undefined = getMe()): boolean {
  return me?.user.role === 'super_admin' || me?.user.role === 'admin';
}

export function isCustomer(me: Me | undefined = getMe()): boolean {
  return me?.user.role === 'customer';
}

/** Admin permission check. Super admin always true; admins need the permission; customers never. */
export function can(permission: string, me: Me | undefined = getMe()): boolean {
  if (!me) return false;
  if (me.user.role === 'super_admin') return true;
  if (me.user.role !== 'admin') return false;
  return me.user.permissions.includes(permission) || me.user.permissions.includes('*');
}

/** Hook version of can() that re-renders when the user changes. */
export function useCan(permission: string): boolean {
  const { data } = useMeQuery();
  return can(permission, data);
}

export function roleLabel(role: Role): Msg {
  return role === 'super_admin'
    ? { id: 'Super Admin', en: 'Super Admin' }
    : role === 'admin'
      ? { id: 'Admin / Reseller', en: 'Admin / Reseller' }
      : { id: 'Pelanggan', en: 'Customer' };
}

/** Where a user lands after login / on "/". */
export function landingPath(me: Me): string {
  if (me.user.role !== 'customer') return '/admin';
  if (me.accounts.length === 1) return `/hosting/${me.accounts[0]!.id}`;
  return '/hosting';
}

export async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST', body: {}, noRedirect: true });
  } catch {
    /* ignore */
  }
  queryClient.clear();
  window.location.assign('/login');
}

/** End a "log in as" session and return to the staff account. */
export async function stopImpersonation() {
  const res = await api<{ ok: boolean; redirect: string }>('/api/auth/impersonate/stop', { method: 'POST', body: {}, noRedirect: true });
  queryClient.clear();
  window.location.assign(res.redirect || '/admin');
}

/** Start a "log in as" session (staff only). */
export async function impersonate(userId: number) {
  const res = await api<{ ok: boolean; redirect: string }>(`/api/auth/impersonate/${userId}`, { method: 'POST', body: {} });
  queryClient.clear();
  window.location.assign(res.redirect || '/');
}
