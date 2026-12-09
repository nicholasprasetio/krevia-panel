import { DatabaseBackup, Plus } from 'lucide-react';
import { useState } from 'react';
import { Button, ErrorState, JobProgressDialog, PageHeader, PageLoader } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { invalidate } from '@/lib/query';
import { dbBase, enabledEngines, useDbMeta } from '../api';
import { NoEngineAlert } from '../components/common';
import { BackupsTable, PickBackupDialog } from '../components/Operations';

export default function DatabaseBackups() {
  const accountId = useAccountId();
  const metaQ = useDbMeta(accountId);
  const meta = metaQ.data;
  const [pick, setPick] = useState(false);
  const [job, setJob] = useState<{ id: number; name: string } | null>(null);

  if (metaQ.isLoading) return <PageLoader />;
  if (metaQ.error || !meta) return <ErrorState error={metaQ.error} onRetry={metaQ.refetch} />;
  const none = !meta.features.databases && !meta.features.postgresql;

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={DatabaseBackup}
        title={t('Cadangan database', 'Database backups')}
        description={t('Simpan salinan database Anda, unduh sebagai file .sql.gz, atau pulihkan kapan saja.', 'Keep copies of your databases, download them as .sql.gz files, or restore any time.')}
        actions={!none ? <Button icon={Plus} onClick={() => setPick(true)}>{t('Buat cadangan', 'Create backup')}</Button> : undefined}
      />
      {none ? <NoEngineAlert /> : <BackupsTable accountId={accountId} meta={meta} />}
      <PickBackupDialog accountId={accountId} engines={enabledEngines(meta)} open={pick} onOpenChange={setPick} onJob={(id, name) => setJob({ id, name })} />
      <JobProgressDialog
        jobId={job?.id ?? null}
        title={t(`Mencadangkan ${job?.name ?? ''}`, `Backing up ${job?.name ?? ''}`)}
        successMessage={t('Cadangan selesai dibuat', 'Backup created successfully')}
        onClose={() => setJob(null)}
        onDone={() => void invalidate(dbBase(accountId))}
      />
    </div>
  );
}
