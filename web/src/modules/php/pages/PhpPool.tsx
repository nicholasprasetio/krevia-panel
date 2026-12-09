import { ServerCog } from 'lucide-react';
import { Alert, Badge, Callout, Card, CardContent, CardHeader, ErrorState, FormField, PageHeader, Skeleton } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { useAccountVersion, type PoolView } from '../api';
import { VersionPicker } from '../components/common';
import { PoolForm } from '../components/PoolForm';

export default function PhpPool() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/php/fpm`;
  const v = useAccountVersion(accountId);
  const pool = useApi<PoolView>(v.version ? base : null, { params: { version: v.version }, keepPrevious: true });
  const data = pool.data;

  return (
    <div className="grid gap-6 pb-24">
      <PageHeader
        icon={ServerCog}
        title={t('Proses PHP (PHP-FPM)', 'PHP processes (PHP-FPM)')}
        description={t('Berapa banyak proses PHP yang boleh berjalan untuk akun Anda. Biasanya tidak perlu diubah, kecuali situs terasa lambat saat ramai.', 'How many PHP processes may run for your account. You rarely need to change this, unless your site slows down under load.')}
      />
      <FormField label={t('Versi PHP', 'PHP version')} className="w-full sm:w-80">
        <VersionPicker versions={v.versions} value={v.version} onChange={v.setVersion} />
      </FormField>
      {v.error ? <ErrorState error={v.error} onRetry={v.refetch} />
        : pool.error ? <ErrorState error={pool.error} onRetry={pool.refetch} />
        : !data ? <Skeleton className="h-72" />
        : (
          <>
            {data.warnings?.map((w, i) => <Alert key={i} tone="warning">{tm(w)}</Alert>)}
            {data.can_edit ? (
              <PoolForm
                key={data.version}
                view={data}
                putUrl={`${base}?version=${v.version}`}
                resetUrl={`${base}?version=${v.version}`}
                invalidatePrefix={[base, `/api/accounts/${accountId}/php`]}
              />
            ) : <PoolReadOnly view={data} />}
          </>
        )}
    </div>
  );
}

function PoolReadOnly({ view }: { view: PoolView }) {
  const overrides = view.overrides ?? {};
  return (
    <div className="grid gap-4">
      <Callout tone="info" title={t('Pengaturan ini dikelola oleh penyedia hosting', 'These settings are managed by your hosting provider')}>
        {t('Jika situs Anda sering lambat atau menampilkan error 503 saat ramai, hubungi dukungan untuk menaikkan batas proses.', 'If your site often slows down or shows 503 errors under load, contact support to raise the process limit.')}
      </Callout>
      <Card>
        <CardHeader title={t('Pengaturan yang berlaku', 'Current settings')} description={t('Nilai yang dipakai PHP-FPM untuk akun Anda saat ini.', 'The values PHP-FPM uses for your account right now.')} />
        <CardContent>
          <dl className="grid gap-3 lg:grid-cols-2">
            {view.fields.map((f) => (
              <div key={f.key} className="grid content-start gap-1 rounded-lg border border-line p-4">
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <dt className="min-w-0 text-sm font-medium">{tm(f.label)}</dt>
                  <dd className="flex flex-wrap items-center gap-2">
                    {f.key in overrides && <Badge tone="primary" size="sm">{t('Khusus akun', 'Account-specific')}</Badge>}
                    <span className="font-mono text-sm font-semibold">{String(view.effective[f.key])}{f.unit ? ` ${f.unit}` : ''}</span>
                  </dd>
                </div>
                <p className="text-sm text-fg-muted">{tm(f.description)}</p>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}
