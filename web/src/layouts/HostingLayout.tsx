import { ArrowLeft, Check, ChevronsUpDown, House, Lock, Server, Wrench } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { AppShell } from '@/components/shell/AppShell';
import type { NavSection } from '@/components/shell/nav';
import { BrandLogo, BrandMark, Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger, EmptyState, PageLoader, StatusBadge } from '@/components/ui';
import { isStaff, useMe } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { hostingPath, useAccount, useAreaPages, type HostingAccount } from '@/lib/modules';
import { pageCrumbs, sectionsFromGroups, useActivePage, useActivePageHidden } from './shared';

function AccountSwitcher({ account }: { account: HostingAccount }) {
  const me = useMe();
  const navigate = useNavigate();
  if (isStaff(me))
    return (
      <div className="hidden shrink-0 items-center gap-1.5 md:flex">
        <span className="hidden h-8 max-w-[10rem] items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2.5 font-mono text-[12px] font-semibold text-fg lg:inline-flex" title={account.username}>
          <Server className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
          <span className="truncate">{account.username}</span>
        </span>
        <Button variant="ghost" size="sm" icon={ArrowLeft} to={`/admin/accounts/${account.id}`} className="px-2 2xl:px-3" aria-label={t('Kembali ke Admin', 'Back to Admin')} title={t('Kembali ke Admin', 'Back to Admin')}>
          <span className="hidden 2xl:inline">{t('Kembali ke Admin', 'Back to Admin')}</span>
        </Button>
      </div>
    );
  if (me.accounts.length < 2) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="kp-focus hidden h-9 max-w-[11rem] shrink-0 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-[13px] font-semibold text-fg shadow-xs hover:bg-surface-2 sm:flex">
          <Server className="size-4 shrink-0 text-fg-subtle" aria-hidden />
          <span className="truncate">{account.primary_domain || account.username}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>{t('Ganti akun hosting', 'Switch hosting account')}</DropdownMenuLabel>
        {me.accounts.map((a) => (
          <DropdownMenuItem key={a.id} icon={a.id === account.id ? Check : Server} onSelect={() => navigate(hostingPath(a.id))}>
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{a.primary_domain || a.username}</span>
              <span className="truncate text-xs text-fg-subtle">{a.username}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** cPanel-like hosting area (/hosting/:accountId/*). */
export default function HostingLayout() {
  const me = useMe();
  const q = useAccount();
  const account = q.account;
  const base = hostingPath(account?.id ?? q.data?.id ?? 0);
  const { groups } = useAreaPages('hosting', account);
  const active = useActivePage('hosting', base);
  const activeHidden = useActivePageHidden(active, account);
  const brand = ({ collapsed }: { collapsed: boolean }) => (collapsed ? <BrandMark size={32} /> : <BrandLogo tone="light" subtitle="Hosting" />);

  if (q.isLoading && !account)
    return (
      <AppShell area="hosting" brand={brand} sections={[]} crumbs={[{ label: { id: 'Hosting', en: 'Hosting' } }]}>
        <PageLoader />
      </AppShell>
    );
  if (!account || q.notFound)
    return (
      <AppShell area="hosting" brand={brand} sections={[]} crumbs={[{ label: { id: 'Hosting', en: 'Hosting' }, to: '/hosting' }]}>
        <EmptyState
          icon={Server}
          title={{ id: 'Akun hosting tidak ditemukan', en: 'Hosting account not found' }}
          description={{ id: 'Akun ini mungkin sudah dihapus atau Anda tidak memiliki akses.', en: 'It may have been removed, or you do not have access to it.' }}
          action={<Button to={isStaff(me) ? '/admin' : '/hosting'}>{t('Kembali', 'Go back')}</Button>}
          className="py-20"
        />
      </AppShell>
    );

  const sections: NavSection[] = [
    {
      key: 'top',
      items: [
        { key: 'home', label: { id: 'Beranda', en: 'Home' }, icon: House, to: base, end: true },
        { key: 'nicholai', label: { id: 'NicholAI Tools', en: 'NicholAI Tools' }, icon: Wrench, to: '/api/integrations/nicholai/sso', newTab: true },
      ],
    },
    ...sectionsFromGroups(groups, base),
  ];
  const suspended = account.status === 'suspended';

  return (
    <AppShell
      area="hosting"
      brand={brand}
      sections={sections}
      palette={{ accountId: account.id, account }}
      noActiveNav={activeHidden}
      sidebarFooter={
        isStaff(me) ? (
          <>
            {/* below lg the topbar hides the account chip: tell staff which account they are acting on (drawer) */}
            <div className="mb-1 flex items-center gap-2 px-3 text-[12px] text-nav-fg/80 lg:hidden">
              <Server className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">
                {t('Mengelola', 'Managing')} <span className="font-mono font-semibold text-white">{account.username}</span>
              </span>
            </div>
            <Link to={`/admin/accounts/${account.id}`} className="kp-focus flex h-9 items-center gap-2 rounded-lg px-3 text-[13px] font-medium text-nav-fg hover:bg-nav-hover hover:text-white">
              <ArrowLeft className="size-4" /> {t('Kembali ke Admin', 'Back to Admin')}
            </Link>
          </>
        ) : me.accounts.length > 1 ? (
          <Link to="/hosting" className="kp-focus flex h-9 items-center gap-2 rounded-lg px-3 text-[13px] font-medium text-nav-fg hover:bg-nav-hover hover:text-white">
            <Server className="size-4" /> {t('Semua akun hosting', 'All hosting accounts')}
          </Link>
        ) : undefined
      }
      crumbs={pageCrumbs('hosting', { label: account.primary_domain || account.username, to: base }, active)}
      topbarExtra={
        <>
          {suspended && <StatusBadge status="suspended" className="hidden sm:inline-flex" />}
          <AccountSwitcher account={account} />
        </>
      }
      banner={
        suspended ? (
          <div role="alert" className="flex items-start gap-3 border-b border-danger/25 bg-danger-soft px-4 py-3 text-sm text-danger sm:px-8">
            <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
            <div>
              <b className="font-semibold">{t('Akun hosting ini sedang ditangguhkan.', 'This hosting account is suspended.')}</b>{' '}
              {account.suspend_reason ? <span>({account.suspend_reason}) </span> : null}
              {me.user.role === 'super_admin'
                ? t(
                    'Pelanggan dan reseller hanya bisa melihat data. Sebagai super admin Anda tetap bisa melakukan perubahan.',
                    'The customer and the reseller can only view data. As super admin you can still make changes.',
                  )
                : me.user.role === 'admin'
                  ? t(
                      'Anda masih bisa melihat data, tetapi perubahan dinonaktifkan sampai akun diaktifkan kembali.',
                      'You can still view data, but changes are disabled until the account is reactivated.',
                    )
                  : t(
                      'Website dan email mungkin tidak dapat diakses. Anda masih bisa melihat data, tetapi perubahan dinonaktifkan sampai akun diaktifkan kembali. Hubungi penyedia hosting Anda.',
                      'Websites and email may be unreachable. You can still view data, but changes are disabled until the account is reactivated. Please contact your hosting provider.',
                    )}
            </div>
          </div>
        ) : undefined
      }
    />
  );
}

/** /hosting — picker shell (no account selected yet). */
export function HostingPickerLayout() {
  const me = useMe();
  const sections: NavSection[] = [
    {
      key: 'accounts',
      label: { id: 'Akun hosting', en: 'Hosting accounts' },
      icon: Server,
      items: me.accounts.map((a) => ({ key: `a${a.id}`, label: a.primary_domain || a.username, icon: Server, to: hostingPath(a.id) })),
    },
  ];
  return (
    <AppShell
      area="hosting"
      brand={({ collapsed }) => (collapsed ? <BrandMark size={32} /> : <BrandLogo tone="light" subtitle="Hosting" />)}
      sections={sections}
      crumbs={[{ label: { id: 'Hosting saya', en: 'My hosting' } }]}
    />
  );
}
