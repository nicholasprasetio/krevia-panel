import { ArrowLeft, UserRound, Wrench } from 'lucide-react';
import { Link } from 'react-router';
import { AppShell } from '@/components/shell/AppShell';
import type { NavSection } from '@/components/shell/nav';
import { BrandLogo, BrandMark } from '@/components/ui';
import { isStaff, landingPath, useMe } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { hasPage, useAreaPages } from '@/lib/modules';
import { pageCrumbs, sectionsFromGroups, useActivePage } from './shared';

/** Personal area (/account/*) for every role. */
export default function AccountLayout() {
  const me = useMe();
  const { groups } = useAreaPages('account');
  const active = useActivePage('account', '/account');
  const sections: NavSection[] = sectionsFromGroups(groups, '/account');
  sections.unshift({ key: 'nicholai', items: [{ key: 'nicholai', label: { id: 'NicholAI Tools', en: 'NicholAI Tools' }, icon: Wrench, to: '/account/nicholai' }] });
  if (!hasPage('account', 'profile')) sections.unshift({ key: 'top', items: [{ key: 'profile', label: { id: 'Profil', en: 'Profile' }, icon: UserRound, to: '/account/profile' }] });
  return (
    <AppShell
      area="account"
      brand={({ collapsed }) => (collapsed ? <BrandMark size={32} /> : <BrandLogo tone="light" subtitle={t('Akun saya', 'My account')} />)}
      sections={sections}
      sidebarFooter={
        <Link to={landingPath(me)} className="kp-focus flex h-9 items-center gap-2 rounded-lg px-3 text-[13px] font-medium text-nav-fg hover:bg-nav-hover hover:text-white">
          <ArrowLeft className="size-4" /> {isStaff(me) ? t('Kembali ke Admin', 'Back to Admin') : t('Kembali ke Hosting', 'Back to Hosting')}
        </Link>
      }
      crumbs={pageCrumbs('account', { label: { id: 'Akun saya', en: 'My account' }, to: '/account' }, active)}
    />
  );
}
