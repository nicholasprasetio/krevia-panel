import { LayoutDashboard, Wrench } from 'lucide-react';
import { AppShell } from '@/components/shell/AppShell';
import type { NavSection } from '@/components/shell/nav';
import { BrandLogo, BrandMark } from '@/components/ui';
import { useAreaPages } from '@/lib/modules';
import { pageCrumbs, sectionsFromGroups, useActivePage, useActivePageHidden } from './shared';

/** WHM-like admin area (/admin/*). */
export default function AdminLayout() {
  const { groups } = useAreaPages('admin');
  const active = useActivePage('admin', '/admin');
  const activeHidden = useActivePageHidden(active);
  const sections: NavSection[] = [
    { key: 'top', items: [{ key: 'dashboard', label: { id: 'Dasbor', en: 'Dashboard' }, icon: LayoutDashboard, to: '/admin', end: true },
        { key: 'nicholai', label: { id: 'NicholAI Tools', en: 'NicholAI Tools' }, icon: Wrench, to: '/admin/nicholai' },
      ] },
    ...sectionsFromGroups(
      groups.map((g) => ({ ...g, pages: g.pages.filter((p) => p.path !== '') })),
      '/admin',
    ),
  ];
  return (
    <AppShell
      area="admin"
      brand={({ collapsed }) => (collapsed ? <BrandMark size={32} /> : <BrandLogo tone="light" subtitle="Admin" />)}
      sections={sections}
      noActiveNav={activeHidden}
      crumbs={pageCrumbs('admin', { label: { id: 'Admin', en: 'Admin' }, to: '/admin' }, active)}
    />
  );
}
