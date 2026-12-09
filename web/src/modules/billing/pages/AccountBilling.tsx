import { CreditCard, Landmark } from 'lucide-react';
import { Button, PageHeader } from '@/components/ui';
import { isStaff, useMe } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { accountPath } from '@/lib/modules';
import { StaffBillingNotice } from '../components/common';
import { CustomerBillingView } from '../components/CustomerBillingView';

export default function AccountBilling() {
  const me = useMe();
  if (isStaff(me)) {
    return (
      <div className="grid gap-6">
        <PageHeader icon={CreditCard} title={t('Tagihan', 'Billing')} />
        <StaffBillingNotice />
      </div>
    );
  }
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={CreditCard}
        title={t('Tagihan', 'Billing')}
        description={t('Semua tagihan layanan hosting Anda dan cara membayarnya.', 'All invoices for your hosting services and how to pay them.')}
        actions={<Button variant="outline" icon={Landmark} to={accountPath('billing/instructions')}>{t('Cara pembayaran', 'How to pay')}</Button>}
      />
      <CustomerBillingView summaryUrl="/api/me/billing/summary" listUrl="/api/me/billing/invoices" linkFor={(i) => accountPath(`billing/${i.id}`)} showAccount />
    </div>
  );
}
