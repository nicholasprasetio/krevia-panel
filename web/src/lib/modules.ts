/**
 * THE MODULE REGISTRY.
 *
 * Every feature module ships a manifest at `web/src/modules/<key>/index.tsx`:
 *
 *   import { lazy } from 'react';
 *   import { Mail } from 'lucide-react';
 *   import { defineModule } from '@/lib/modules';
 *   export default defineModule({
 *     key: 'email',
 *     hosting: [{ path: 'email', title: { id: 'Akun Email', en: 'Email Accounts' }, icon: Mail, group: 'email',
 *                 order: 10, feature: 'email', keywords: ['mailbox'], component: lazy(() => import('./pages/EmailAccounts')) }],
 *     admin:   [{ path: 'email/queue', title: {…}, icon: Mail, group: 'email', roles: ['super_admin'], component: lazy(…) }],
 *     account: [{ path: 'security', title: {…}, icon: Shield, group: 'security', component: lazy(…) }],
 *   });
 *
 * Manifests are discovered with import.meta.glob — nobody edits a central list.
 * URLs: admin → /admin/<path>, hosting → /hosting/:accountId/<path>, account → /account/<path>.
 */
import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  BarChart3,
  Bell,
  Boxes,
  Code,
  CreditCard,
  Database,
  FolderOpen,
  Globe,
  HardDrive,
  LayoutDashboard,
  LifeBuoy,
  Mail,
  Network,
  Package,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
  UserRound,
  Users,
  Wrench,
} from 'lucide-react';
import { createElement, useMemo, type ComponentType, type LazyExoticComponent } from 'react';
import { useParams } from 'react-router';
import { ApiError } from './api';
import { getMe, useMe, useMeta, type Me, type Role } from './auth';
import type { Msg } from './i18n';
import { useApi } from './query';
import { joinPath } from './utils';

export type Area = 'admin' | 'hosting' | 'account';
/** Who a page / group is meant for: 'customer' hides it from staff (role super_admin / admin), 'staff' from customers. */
export type Audience = 'customer' | 'staff';

export interface PageDef {
  /** Relative path inside the area ('' = area index, ':param' segments allowed). */
  path: string;
  title: Msg;
  description?: Msg;
  icon?: LucideIcon;
  /** Group key from the catalogue (unknown groups fall back to 'advanced' / 'settings' / 'profile'). */
  group?: string;
  /** Sort order inside the group (default 100). */
  order?: number;
  /** Hosting only: package feature key; the page is hidden when the account's package disables it. */
  feature?: string;
  /** Extra words for search / the command palette / the hosting home filter. */
  keywords?: string[];
  /** false = routable but not listed in navigation (detail pages like 'email/:mailboxId'). */
  nav?: boolean;
  /** Admin only: allowed roles (default ['super_admin', 'admin']). */
  roles?: Role[];
  /** Admin only: role 'admin' additionally needs this permission (super admin always passes). */
  permission?: string;
  /** Optional short badge in navigation, e.g. { id: 'Baru', en: 'New' }. */
  badge?: Msg;
  /** Limit the page to customers or staff (default: the group's audience, else everyone allowed by area/roles). */
  audience?: Audience;
  component: LazyExoticComponent<ComponentType<any>> | ComponentType<any>;
}

export interface ModuleDef {
  key: string;
  admin?: PageDef[];
  hosting?: PageDef[];
  account?: PageDef[];
}

export function defineModule(def: ModuleDef): ModuleDef {
  return def;
}

/** A page with its module and area attached. */
export interface RegisteredPage extends PageDef {
  module: string;
  area: Area;
  group: string;
  order: number;
  /** Unique id: `${area}:${path}` */
  id: string;
}

export interface GroupDef {
  key: string;
  label: Msg;
  icon: LucideIcon;
  order: number;
  /** Pages in this group are only for customers / only for staff (a page's own `audience` wins). */
  audience?: Audience;
}

const G = (key: string, id: string, en: string, icon: LucideIcon, order: number, audience?: Audience): GroupDef => ({ key, label: { id, en }, icon, order, ...(audience ? { audience } : {}) });

/** Navigation group catalogue per area. */
export const GROUPS: Record<Area, GroupDef[]> = {
  hosting: [
    G('domains', 'Domain', 'Domains', Globe, 10),
    G('email', 'Email', 'Email', Mail, 20),
    G('files', 'File', 'Files', FolderOpen, 30),
    G('databases', 'Database', 'Databases', Database, 40),
    G('security', 'Keamanan', 'Security', ShieldCheck, 50),
    G('software', 'Software', 'Software', Boxes, 60),
    G('metrics', 'Statistik', 'Metrics', BarChart3, 70),
    G('advanced', 'Lanjutan', 'Advanced', Code, 80),
    G('support', 'Bantuan', 'Support', LifeBuoy, 90),
    G('billing', 'Tagihan', 'Billing', CreditCard, 100),
  ],
  admin: [
    G('overview', 'Ringkasan', 'Overview', LayoutDashboard, 0),
    G('accounts', 'Akun Hosting', 'Hosting Accounts', Server, 10),
    G('users', 'Pengguna', 'Users', Users, 20),
    G('packages', 'Paket', 'Packages', Package, 30),
    G('domains', 'Domain', 'Domains', Globe, 40),
    G('dns', 'DNS', 'DNS', Network, 50),
    G('email', 'Email', 'Email', Mail, 60),
    G('databases', 'Database', 'Databases', Database, 70),
    G('security', 'Keamanan', 'Security', ShieldCheck, 80),
    G('software', 'Software', 'Software', Boxes, 90),
    G('server', 'Server', 'Server', Wrench, 100),
    G('metrics', 'Statistik', 'Metrics', Activity, 110),
    G('backups', 'Cadangan', 'Backups', HardDrive, 120),
    G('support', 'Bantuan', 'Support', LifeBuoy, 130),
    G('billing', 'Tagihan', 'Billing', CreditCard, 140),
    G('settings', 'Pengaturan', 'Settings', Settings, 150),
    G('logs', 'Log & Audit', 'Logs & Audit', ScrollText, 160),
  ],
  account: [
    G('profile', 'Profil', 'Profile', UserRound, 10),
    G('security', 'Keamanan', 'Security', ShieldCheck, 20),
    G('developer', 'Pengembang', 'Developer', Code, 30),
    G('notifications', 'Notifikasi', 'Notifications', Bell, 40),
    // invoices / payments of the signed-in customer; staff manage billing in /admin/billing
    G('billing', 'Tagihan', 'Billing', CreditCard, 50, 'customer'),
    G('support', 'Bantuan', 'Support', LifeBuoy, 60),
  ],
};

const FALLBACK_GROUP: Record<Area, string> = { hosting: 'advanced', admin: 'settings', account: 'profile' };

export function groupOf(area: Area, key: string | undefined): GroupDef {
  const list = GROUPS[area];
  return list.find((g) => g.key === key) ?? list.find((g) => g.key === FALLBACK_GROUP[area])!;
}

// ---------------------------------------------------------------- discovery
// Manifests are loaded lazily and in isolation: a module whose manifest fails to load (syntax error, missing
// import, runtime error) is skipped with a console error instead of blanking the whole panel — important both
// in production and while several module authors work in parallel.
//
// main.tsx awaits loadModules() before it creates the router (routes are built from PAGES).
// Never await the manifests at the top level of this file: every manifest imports defineModule from here, so a
// top-level await would be a circular import that never settles and the app would render a blank page.
const loaders = import.meta.glob<{ default: ModuleDef }>('../modules/*/index.tsx');

/** Loaded module manifests, sorted by key (filled in place by loadModules()). */
export const MODULES: ModuleDef[] = [];

/** Registered pages per area (filled in place by loadModules()). */
export const PAGES: Record<Area, RegisteredPage[]> = { admin: [], hosting: [], account: [] };

let loading: Promise<void> | undefined;

/** Loads every module manifest once, each in isolation, and registers its pages. */
export function loadModules(): Promise<void> {
  loading ??= (async () => {
    const loaded = await Promise.allSettled(Object.entries(loaders).map(async ([file, load]) => ({ file, mod: await load() })));
    const mods = loaded
      .map((r) => {
        if (r.status === 'rejected') {
          console.error('[modules] a module manifest failed to load and was skipped:', r.reason);
          return undefined;
        }
        const { file, mod } = r.value;
        if (!mod?.default?.key) console.warn(`[modules] ${file} has no default defineModule() export`);
        return mod?.default;
      })
      .filter((m): m is ModuleDef => !!m?.key)
      .sort((a, b) => a.key.localeCompare(b.key));
    MODULES.splice(0, MODULES.length, ...mods);
    for (const area of ['admin', 'hosting', 'account'] as const) PAGES[area].splice(0, PAGES[area].length, ...register(area));
  })();
  return loading;
}

function register(area: Area): RegisteredPage[] {
  const out: RegisteredPage[] = [];
  for (const m of MODULES) {
    for (const p of m[area] ?? []) {
      const path = p.path.replace(/^\/+|\/+$/g, '');
      out.push({ ...p, path, module: m.key, area, group: groupOf(area, p.group).key, order: p.order ?? 100, id: `${area}:${path}` });
    }
  }
  return out.sort((a, b) => groupOf(area, a.group).order - groupOf(area, b.group).order || a.order - b.order || a.title.id.localeCompare(b.title.id));
}

/** Find a registered page by area + path (exact path string, e.g. 'email' or 'email/:mailboxId'). */
export function findPage(area: Area, path: string): RegisteredPage | undefined {
  return PAGES[area].find((p) => p.path === path.replace(/^\/+|\/+$/g, ''));
}

/** True when a page exists (use before linking to another module's page). */
export function hasPage(area: Area, path: string): boolean {
  return !!findPage(area, path);
}

// ---------------------------------------------------------------- visibility
export interface AccountLike {
  features?: string[] | null;
}

/** Effective audience of a page: its own, else its group's (undefined = everyone the area/roles allow). */
export function pageAudience(page: Pick<PageDef, 'audience' | 'group'> & { area: Area }): Audience | undefined {
  return page.audience ?? GROUPS[page.area].find((g) => g.key === page.group)?.audience;
}

/** Can the user open this page? (hosting: also needs the feature enabled for the account) */
export function canSeePage(page: PageDef & { area: Area }, me: Me | undefined, account?: AccountLike | null): boolean {
  if (!me) return false;
  const role = me.user.role;
  const audience = pageAudience(page);
  if (audience === 'customer' && role !== 'customer') return false;
  if (audience === 'staff' && role === 'customer') return false;
  if (page.area === 'admin') {
    const roles = page.roles ?? ['super_admin', 'admin'];
    if (!roles.includes(role)) return false;
    if (role === 'admin' && page.permission && !me.user.permissions.includes(page.permission) && !me.user.permissions.includes('*')) return false;
    return true;
  }
  if (page.area === 'hosting') {
    if (page.feature && account?.features && !account.features.includes(page.feature)) return false;
    return true;
  }
  return true;
}

/** Visible pages of an area for the current user (pass the account for the hosting area). */
export function visiblePages(area: Area, me: Me | undefined = getMe(), account?: AccountLike | null, opts: { navOnly?: boolean } = {}) {
  return PAGES[area].filter((p) => (!opts.navOnly || p.nav !== false) && canSeePage(p, me, account));
}

export interface PageGroup {
  group: GroupDef;
  pages: RegisteredPage[];
}

/** Group pages by catalogue group (ordered). */
export function groupPages(area: Area, pages: RegisteredPage[]): PageGroup[] {
  const map = new Map<string, RegisteredPage[]>();
  for (const p of pages) {
    const list = map.get(p.group) ?? [];
    list.push(p);
    map.set(p.group, list);
  }
  return [...map.entries()].map(([key, list]) => ({ group: groupOf(area, key), pages: list })).sort((a, b) => a.group.order - b.group.order);
}

// ---------------------------------------------------------------- paths
export function adminPath(path = ''): string {
  return joinPath('/admin', path);
}

export function hostingPath(accountId: number | string, path = ''): string {
  return joinPath('/hosting', accountId, path);
}

export function accountPath(path = ''): string {
  return joinPath('/account', path);
}

/** URL of a registered page (fills `:params` from the given object). */
export function pageUrl(page: Pick<RegisteredPage, 'area' | 'path'>, params: Record<string, string | number> = {}): string {
  const path = page.path.replace(/:([A-Za-z0-9_]+)/g, (_, k) => String(params[k] ?? `:${k}`));
  if (page.area === 'admin') return adminPath(path);
  if (page.area === 'account') return accountPath(path);
  return hostingPath(params.accountId ?? ':accountId', path);
}

// ---------------------------------------------------------------- hosting account
/** Contract of GET /api/accounts/:accountId (docs/MODULE_GUIDE.md section 3). */
export interface HostingAccount {
  id: number;
  username: string;
  primary_domain: string;
  status: 'active' | 'suspended' | string;
  suspend_reason?: string | null;
  owner?: { id: number; username: string; name: string | null; email: string } | null;
  reseller?: { id: number; username: string; name?: string | null } | null;
  package?: { id: number; name: string } | null;
  php_version?: string;
  ip_address?: string;
  home_dir?: string;
  shell_access?: boolean;
  created_at?: string;
  next_due_date?: string | null;
  limits?: Record<string, number>;
  usage?: Record<string, number>;
  /** Enabled feature keys. Undefined = unknown (treated as all enabled). */
  features?: string[];
  server?: { hostname?: string; ns1?: string; ns2?: string };
  /** true when built from /api/auth/me because the accounts API is not available. */
  partial?: boolean;
}

/** The :accountId route param as a number (hosting area). */
export function useAccountId(): number {
  const { accountId } = useParams();
  return Number(accountId);
}

/**
 * The current hosting account (GET /api/accounts/:id). Only while the server does not run the
 * accounts module does it fall back to the entry from /api/auth/me (or, for staff, a placeholder)
 * so the shell keeps working. A real 404/403 from the accounts API ("not yours / deleted") is
 * `notFound` — never a fabricated account, which would render pages that then 404 in a loop.
 */
export function useAccount(accountId?: number | string) {
  const routeId = useAccountId();
  const id = Number(accountId ?? routeId);
  const me = useMe();
  const meta = useMeta().data;
  // Unknown module list (older server / meta not loaded) = keep the legacy fallback.
  const accountsApiMissing = meta?.modules ? !meta.modules.includes('accounts') : true;
  const q = useApi<HostingAccount>(id ? `/api/accounts/${id}` : null, { staleTime: 30_000 });
  const err = q.error;
  const fallback = useMemo((): { data?: HostingAccount; notFound: boolean } => {
    if (q.data || !err) return { notFound: false };
    const missing = accountsApiMissing && err instanceof ApiError && err.status === 404;
    if (!missing) return { notFound: true };
    const fromMe = me.accounts.find((a) => a.id === id);
    if (fromMe) return { data: { ...fromMe, partial: true }, notFound: false };
    if (me.user.role !== 'customer') return { data: { id, username: `#${id}`, primary_domain: '', status: 'active', partial: true }, notFound: false };
    return { notFound: true };
  }, [q.data, err, accountsApiMissing, me, id]);
  const data = q.data ?? fallback.data;
  return { ...q, data, account: data, notFound: fallback.notFound, isLoading: q.isLoading };
}

/** Pages of an area visible to the current user, grouped (hosting: filtered by the current account's features). */
export function useAreaPages(area: Area, account?: AccountLike | null, opts: { navOnly?: boolean } = { navOnly: true }) {
  const me = useMe();
  const pages = visiblePages(area, me, account, opts);
  return { pages, groups: groupPages(area, pages) };
}

/** Render helper for a page icon (falls back to the group icon). */
export function PageIcon({ page, className }: { page: Pick<RegisteredPage, 'icon' | 'area' | 'group'>; className?: string }) {
  const Icon = page.icon ?? groupOf(page.area, page.group).icon;
  return createElement(Icon, { className, 'aria-hidden': true });
}
