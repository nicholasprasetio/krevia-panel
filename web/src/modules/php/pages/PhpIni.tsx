import { FileCog } from 'lucide-react';
import { ErrorState, FormField, PageHeader, Skeleton } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useAccount, useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { useAccountVersion, type IniView } from '../api';
import { VersionPicker } from '../components/common';
import { IniSettings } from '../components/IniSettings';

export default function PhpIni() {
  const accountId = useAccountId();
  const { account } = useAccount();
  const base = `/api/accounts/${accountId}/php`;
  const v = useAccountVersion(accountId);
  const ini = useApi<IniView>(v.version ? `${base}/ini` : null, { params: { version: v.version }, keepPrevious: true });
  const suspended = account?.status === 'suspended';

  return (
    <div className="grid gap-6 pb-24">
      <PageHeader
        icon={FileCog}
        title={t('Pengaturan PHP', 'PHP settings')}
        description={t('Atur batas memori, ukuran unggahan, zona waktu dan opsi PHP lain untuk situs Anda. Nilai dijaga dalam batas aman.', 'Set memory limit, upload size, timezone and other PHP options for your sites. Values are kept within safe limits.')}
      />
      <div className="flex flex-wrap items-end gap-3">
        <FormField label={t('Lihat nilai bawaan untuk versi', 'Show defaults for version')} hint={t('Pengaturan yang Anda simpan berlaku untuk semua versi PHP di akun ini. Versi hanya memengaruhi nilai bawaan server yang ditampilkan.', 'Settings you save apply to every PHP version on this account. The version only affects the server defaults shown.')} className="w-full sm:w-80">
          <VersionPicker versions={v.versions} value={v.version} onChange={v.setVersion} />
        </FormField>
      </div>
      {suspended && <p className="text-sm text-danger">{t('Akun ditangguhkan, pengaturan hanya bisa dilihat.', 'Account is suspended; settings are read-only.')}</p>}
      {v.error ? <ErrorState error={v.error} onRetry={v.refetch} />
        : ini.error ? <ErrorState error={ini.error} onRetry={ini.refetch} />
        : !ini.data ? <div className="grid gap-3 lg:grid-cols-2">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div>
        : (
          <IniSettings
            key={ini.data.version}
            view={ini.data}
            scope="account"
            putUrl={`${base}/ini?version=${v.version}`}
            rawUrl={`${base}/ini/raw?version=${v.version}`}
            resetAllUrl={`${base}/ini?version=${v.version}`}
            invalidatePrefix={[`${base}/ini`, base]}
            readOnly={suspended}
          />
        )}
    </div>
  );
}
