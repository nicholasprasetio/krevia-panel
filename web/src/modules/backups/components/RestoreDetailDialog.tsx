import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, CodeBlock, CopyButton, Dialog, ErrorState, KeyValueList, Skeleton } from '@/components/ui';
import { formatDateTime, formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { restoreKindLabel, type Restore } from '../api';
import { RunStatusBadge } from './badges';

interface Props {
  /** Detail URL of the restore, or null when closed. */
  url: string | null;
  /** Staff only: URL of the one-time credentials endpoint. */
  credentialsUrl?: string;
  onClose: () => void;
}

interface Creds { account_password: string; db_users: { engine: string; username: string; password: string }[] }

export function RestoreDetailDialog({ url, credentialsUrl, onClose }: Props) {
  const q = useApi<Restore>(url, { staleTime: 0, refetchInterval: (query: any) => (['queued', 'running'].includes(query.state.data?.status) ? 2000 : false) });
  const r = q.data;
  const [creds, setCreds] = useState<Creds | null>(null);
  const reveal = useApiMutation<void, Creds>({ url: credentialsUrl ?? '', invalidate: url ? [url] : [] });
  const res = r?.result;

  return (
    <Dialog open={!!url} onOpenChange={(v) => { if (!v) { setCreds(null); onClose(); } }} size="xl" title={t('Rincian pemulihan', 'Restore details')}
      description={r ? `${restoreKindLabel(r.kind)} · ${r.username}` : undefined}>
      {q.isLoading && !r ? <div className="grid gap-2"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-24 w-full" /></div>
        : q.error && !r ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : r && (
          <div className="grid gap-4">
            <KeyValueList columns={2} items={[
              { label: t('Status', 'Status'), value: <RunStatusBadge status={r.status} /> },
              { label: t('Cadangan', 'Backup'), value: r.backup_id ? `#${r.backup_id}` : null },
              { label: t('Diminta', 'Requested'), value: formatDateTime(r.created_at) },
              { label: t('Selesai', 'Finished'), value: r.finished_at ? formatDateTime(r.finished_at) : null },
            ]} />
            {res?.error && <Alert tone="danger" title={t('Pemulihan gagal', 'Restore failed')}>{res.error}</Alert>}
            {res && (
              <ul className="grid gap-1 rounded-lg border border-line bg-surface-2 p-3 text-sm">
                {res.files && <li>{t(`File: ${formatNumber(res.files.copied)} dipulihkan, ${formatNumber(res.files.skipped)} dilewati`, `Files: ${formatNumber(res.files.copied)} restored, ${formatNumber(res.files.skipped)} skipped`)}</li>}
                {res.databases?.map((d) => <li key={d.name} className={d.ok ? '' : 'text-danger'}>{t('Database', 'Database')} <span className="font-mono">{d.name}</span>: {d.ok ? t('berhasil', 'restored') : d.error ?? t('gagal', 'failed')}</li>)}
                {res.mail && <li>{t(`Email: ${res.mail.mailboxes} kotak surat, ${res.mail.forwarders} penerusan`, `Email: ${res.mail.mailboxes} mailboxes, ${res.mail.forwarders} forwarders`)}</li>}
                {res.dns && <li>{t(`DNS: ${res.dns.zones} zona, ${res.dns.records} record`, `DNS: ${res.dns.zones} zones, ${res.dns.records} records`)}</li>}
                {res.domains && <li>{t(`Domain: ${res.domains.created} dibuat, ${res.domains.skipped} dilewati`, `Domains: ${res.domains.created} created, ${res.domains.skipped} skipped`)}</li>}
              </ul>
            )}
            {res?.warnings && res.warnings.length > 0 && (
              <Alert tone="warning" title={t('Perlu perhatian', 'Needs attention')}>
                <ul className="list-disc pl-5">{res.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
              </Alert>
            )}
            {credentialsUrl && r.has_credentials && !creds && (
              <Alert tone="info" title={t('Kata sandi baru tersedia', 'New passwords available')}
                action={<Button size="sm" icon={KeyRound} loading={reveal.isPending} onClick={async () => setCreds(await reveal.mutateAsync(undefined as any))}>{t('Tampilkan sekali', 'Show once')}</Button>}>
                {t('Akun dan pengguna database dibuat ulang dengan kata sandi baru. Kata sandi hanya ditampilkan satu kali.', 'The account and database users were recreated with new passwords. They are shown only once.')}
              </Alert>
            )}
            {creds && (
              <Alert tone="success" title={t('Simpan sekarang — tidak akan ditampilkan lagi', 'Save these now — they will not be shown again')}>
                <div className="mt-2 grid gap-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2"><span>{t('Kata sandi akun:', 'Account password:')}</span><code className="font-mono">{creds.account_password}</code><CopyButton value={creds.account_password} /></div>
                  {creds.db_users.map((u) => (
                    <div key={u.engine + u.username} className="flex flex-wrap items-center gap-2"><span>{u.engine}:</span><code className="font-mono">{u.username}</code><code className="font-mono">{u.password}</code><CopyButton value={u.password} /></div>
                  ))}
                </div>
              </Alert>
            )}
            {r.log && <CodeBlock title={t('Log', 'Log')} code={r.log} maxHeight="240px" wrap />}
          </div>
        )}
    </Dialog>
  );
}
