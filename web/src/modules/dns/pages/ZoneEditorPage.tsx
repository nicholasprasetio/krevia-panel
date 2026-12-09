import { Globe, Network } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { Button, EmptyState, ErrorState, FormField, PageHeader, Select, Skeleton } from '@/components/ui';
import { t } from '@/lib/i18n';
import { canSeePage, findPage, hostingPath, useAccount, useAccountId } from '@/lib/modules';
import { useMe } from '@/lib/auth';
import { useHostingZones } from '../api';
import ZoneWorkspace from '../components/ZoneWorkspace';

/** Hosting: Zone Editor for the domains of the account. */
export default function ZoneEditorPage() {
  const accountId = useAccountId();
  const [sp, setSp] = useSearchParams();
  const { account } = useAccount();
  const me = useMe();
  // hasPage() ignores package features; canSeePage() also hides pages the account's package disables.
  const showPage = (path: string) => {
    const p = findPage('hosting', path);
    return !!p && canSeePage(p, me, account);
  };
  const { data, isLoading, error, refetch } = useHostingZones(accountId);
  const zones = data?.items ?? [];
  // Default to the account's main domain (the list is sorted by name, so zones[0] is often a subdomain).
  const fallback = zones.find((z) => z.name === account?.primary_domain) ?? zones[0];
  const wanted = Number(sp.get('zone'));
  const zone = (wanted ? zones.find((z) => z.id === wanted) : undefined) ?? fallback;
  const base = `/api/accounts/${accountId}/dns`;

  const header = (
    <PageHeader
      icon={Network}
      title={t('Editor Zona DNS', 'DNS Zone Editor')}
      description={t('Atur ke mana domain Anda mengarah: website, email, dan layanan lain.', 'Control where your domain points: website, email and other services.')}
      actions={showPage('dns/ddns') ? <Button variant="outline" to={hostingPath(accountId, 'dns/ddns')}>{t('Dynamic DNS', 'Dynamic DNS')}</Button> : undefined}
    />
  );

  if (isLoading) {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-6">
        {header}
        <Skeleton className="h-28" />
        <Skeleton className="h-72" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-6">
        {header}
        <ErrorState error={error} onRetry={refetch} />
      </div>
    );
  }
  if (!zone) {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-6">
        {header}
        <EmptyState
          icon={Globe}
          title={t('Belum ada zona DNS', 'No DNS zones yet')}
          description={t('Zona DNS dibuat otomatis saat Anda menambahkan domain. Tambahkan domain dulu, lalu kembali ke sini.', 'A DNS zone is created automatically when you add a domain. Add a domain first, then come back here.')}
          action={showPage('domains') ? <Button to={hostingPath(accountId, 'domains')}>{t('Kelola domain', 'Manage domains')}</Button> : undefined}
        />
      </div>
    );
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      {header}
      {zones.length > 1 && (
        <div className="max-w-sm">
          <FormField label={t('Domain', 'Domain')}>
            <Select
              value={String(zone.id)}
              onChange={(e) => setSp({ zone: e.target.value }, { replace: true })}
              options={zones.map((z) => ({ value: String(z.id), label: z.name }))}
            />
          </FormField>
        </div>
      )}
      <ZoneWorkspace key={zone.id} zone={zone} base={base} staff={false} />
    </div>
  );
}
