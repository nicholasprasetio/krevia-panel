import { ArrowRight, HardDrive, Server } from 'lucide-react';
import { Link } from 'react-router';
import { Button, Card, EmptyState, PageHeader, Skeleton, StatusBadge, UsageMeter } from '@/components/ui';
import { isStaff, useMe, type AccountSummary } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { hostingPath, type HostingAccount } from '@/lib/modules';
import { useApi } from '@/lib/query';

function AccountCard({ summary }: { summary: AccountSummary }) {
  const q = useApi<HostingAccount>(`/api/accounts/${summary.id}`, { retry: false, staleTime: 30_000 });
  const a = q.data;
  return (
    <Card interactive className="group relative flex flex-col p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary-text">
          <Server className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <Link to={hostingPath(summary.id)} className="kp-focus block truncate rounded text-base font-semibold text-fg after:absolute after:inset-0 after:content-['']">
            {summary.primary_domain || summary.username}
          </Link>
          <div className="mt-0.5 flex items-center gap-2 text-[13px] text-fg-muted">
            <span className="font-mono">{summary.username}</span>
            {a?.package?.name && <span>· {a.package.name}</span>}
          </div>
        </div>
        <StatusBadge status={summary.status} />
      </div>
      <div className="mt-5 grid gap-3">
        {q.isLoading ? (
          <Skeleton className="h-9" />
        ) : a?.usage ? (
          <UsageMeter label={t('Ruang disk', 'Disk space')} icon={HardDrive} value={a.usage.disk_mb} limit={a.limits?.disk_mb} unit="mb" />
        ) : null}
      </div>
      <div className="mt-5 flex items-center justify-end text-sm font-semibold text-primary-text">
        {t('Kelola', 'Manage')} <ArrowRight className="ml-1 size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
      </div>
    </Card>
  );
}

/** /hosting — choose one of the user's hosting accounts. */
export default function HostingPicker() {
  const me = useMe();
  return (
    <div>
      <PageHeader title={t('Hosting saya', 'My hosting')} description={t('Pilih akun hosting yang ingin Anda kelola.', 'Choose the hosting account you want to manage.')} />
      {me.accounts.length === 0 ? (
        <EmptyState
          icon={Server}
          title={{ id: 'Belum ada akun hosting', en: 'No hosting accounts yet' }}
          description={
            isStaff(me)
              ? { id: 'Akun hosting pelanggan dikelola dari area admin.', en: 'Customer hosting accounts are managed from the admin area.' }
              : { id: 'Akun hosting Anda akan muncul di sini setelah dibuat oleh penyedia hosting.', en: 'Your hosting accounts will appear here once your provider creates them.' }
          }
          action={isStaff(me) ? <Button to="/admin">{t('Ke area admin', 'Go to admin')}</Button> : undefined}
          className="rounded-xl border border-dashed border-line bg-surface py-16"
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {me.accounts.map((a) => (
            <AccountCard key={a.id} summary={a} />
          ))}
        </div>
      )}
    </div>
  );
}
