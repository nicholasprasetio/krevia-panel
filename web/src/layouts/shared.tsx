import { matchPath, useLocation } from 'react-router';
import type { ShellCrumb } from '@/components/shell/AppShell';
import type { NavSection } from '@/components/shell/nav';
import { canSeePage, groupOf, PAGES, type AccountLike, type Area, type PageGroup, type RegisteredPage } from '@/lib/modules';
import { useMe } from '@/lib/auth';
import { joinPath } from '@/lib/utils';

/** Registered page matching the current URL (base = '/admin', '/hosting/3', '/account'). */
export function useActivePage(area: Area, base: string): RegisteredPage | undefined {
  const { pathname } = useLocation();
  const pages = PAGES[area];
  // static paths first so 'email/new' wins over 'email/:id'
  const sorted = [...pages].sort((a, b) => Number(a.path.includes(':')) - Number(b.path.includes(':')) || b.path.length - a.path.length);
  return sorted.find((p) => matchPath({ path: joinPath(base, p.path) || '/', end: true }, pathname));
}

/** Navigation sections from grouped registry pages. */
export function sectionsFromGroups(groups: PageGroup[], base: string): NavSection[] {
  return groups.map(({ group, pages }) => ({
    key: group.key,
    label: group.label,
    icon: group.icon,
    items: pages.map((p) => ({ key: p.id, label: p.title, icon: p.icon ?? group.icon, to: joinPath(base, p.path), end: p.path === '', badge: p.badge })),
  }));
}

/** area › group › page crumbs for the topbar. */
export function pageCrumbs(area: Area, root: ShellCrumb, page: RegisteredPage | undefined, extra: ShellCrumb[] = []): ShellCrumb[] {
  const out: ShellCrumb[] = [root, ...extra];
  if (page && page.path !== '') {
    const group = groupOf(area, page.group).label;
    // no "Profil / Profil" when the group and the page share a name
    if (JSON.stringify(group) !== JSON.stringify(page.title)) out.push({ label: group });
    out.push({ label: page.title });
  }
  return out;
}

/** True when the current route is a registered page this user cannot see (missing package feature / permission). */
export function useActivePageHidden(page: RegisteredPage | undefined, account?: AccountLike | null): boolean {
  const me = useMe();
  return !!page && !canSeePage(page, me, account);
}
