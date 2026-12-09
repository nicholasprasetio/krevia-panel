import { Lock, PackageX, UserRound } from 'lucide-react';
import { Button, EmptyState } from '@/components/ui';
import { landingPath, useMe } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { canSeePage, pageAudience, type HostingAccount, type RegisteredPage } from '@/lib/modules';

/** Renders a registered module page after checking role / permission / package feature. */
export function PageRoute({ page, account }: { page: RegisteredPage; account?: HostingAccount | null }) {
  const me = useMe();
  if (!canSeePage(page, me, account)) {
    if (page.area === 'hosting')
      return (
        <EmptyState
          icon={PackageX}
          title={{ id: 'Fitur ini tidak termasuk dalam paket Anda', en: 'This feature is not included in your package' }}
          description={{ id: 'Upgrade paket hosting atau hubungi penyedia hosting Anda untuk mengaktifkannya.', en: 'Upgrade your hosting package or contact your provider to enable it.' }}
          action={
            <Button variant="outline" to={`/hosting/${account?.id ?? ''}`}>
              {t('Kembali ke beranda', 'Back to home')}
            </Button>
          }
          className="py-20"
        />
      );
    const audience = pageAudience(page);
    if (audience && (audience === 'customer') !== (me.user.role === 'customer'))
      return (
        <EmptyState
          icon={UserRound}
          title={audience === 'customer' ? { id: 'Halaman ini khusus pelanggan', en: 'This page is for customers only' } : { id: 'Halaman ini khusus staf', en: 'This page is for staff only' }}
          description={
            audience === 'customer'
              ? { id: 'Masuk sebagai pelanggan (atau gunakan "Masuk sebagai" dari Admin) untuk melihatnya.', en: 'Sign in as a customer (or use "Log in as" from Admin) to see it.' }
              : { id: 'Halaman ini hanya untuk admin dan reseller.', en: 'This page is only for admins and resellers.' }
          }
          action={
            <Button variant="outline" to={landingPath(me)}>
              {t('Ke beranda', 'Go home')}
            </Button>
          }
          className="py-20"
        />
      );
    return (
      <EmptyState
        icon={Lock}
        title={{ id: 'Anda tidak memiliki akses ke halaman ini', en: 'You do not have access to this page' }}
        description={{ id: 'Minta super admin untuk memberikan izin yang diperlukan.', en: 'Ask a super admin to grant you the required permission.' }}
        action={
          <Button variant="outline" to="/">
            {t('Ke beranda', 'Go home')}
          </Button>
        }
        className="py-20"
      />
    );
  }
  const C = page.component;
  return <C />;
}
