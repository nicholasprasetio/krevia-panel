import { CornerUpRight, Hammer, HardDrive, Mail, RefreshCw, Server, Users } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, Card, CardContent, CardHeader, confirm, DataTable, ErrorState, JobProgressDialog, KeyValueList, PageHeader, PageLoader, StatCard, StatusBadge, type Column } from '@/components/ui';
import { formatBytes, formatDateTime, formatMB, formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { invalidate, useApi, useApiMutation } from '@/lib/query';

interface Status {
  services: Record<string, string>;
  files: { path: string; exists: boolean; bytes: number }[];
  totals: { mailboxes: number; forwarders: number; lists: number; domains: number; usage_mb: number };
  last_rebuild: { at: string | null; error: string | null; changed: string[] } | null;
  mode: string;
}

export default function MailServer() {
  const q = useApi<Status>('/api/admin/email/status');
  const [jobId, setJobId] = useState<number | null>(null);
  const rebuild = useApiMutation<void, { job: { id: number } }>({ url: '/api/admin/email/rebuild', body: () => ({}), onSuccess: (r) => setJobId(r.job.id) });
  const refresh = useApiMutation({ url: '/api/admin/email/usage/refresh', invalidate: ['/api/admin/email'], success: (r: { updated: number }) => ({ id: `Berhasil memperbarui pemakaian ${r.updated} kotak surat`, en: `Usage refreshed for ${r.updated} mailbox(es)` }) });
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const files: Column<Status['files'][number]>[] = [
    { key: 'path', header: t('Berkas', 'File'), primary: true, mono: true, render: (f) => f.path },
    { key: 'exists', header: t('Status', 'Status'), render: (f) => <StatusBadge status={f.exists ? 'active' : 'error'} label={f.exists ? t('Ada', 'Present') : t('Belum ada', 'Missing')} /> },
    { key: 'bytes', header: t('Ukuran', 'Size'), align: 'right', render: (f) => formatBytes(f.bytes) },
  ];
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Server}
        title={t('Server Email', 'Mail Server')}
        description={t('Status Postfix dan Dovecot, serta tombol untuk membangun ulang konfigurasi email.', 'Postfix and Dovecot status, plus a button to rebuild the mail configuration.')}
        actions={<>
          <Button variant="outline" icon={RefreshCw} loading={refresh.isPending} onClick={() => refresh.mutate({})}>{t('Perbarui pemakaian', 'Refresh usage')}</Button>
          <Button icon={Hammer} loading={rebuild.isPending} onClick={async () => {
            if (await confirm({ title: t('Bangun ulang konfigurasi email?', 'Rebuild mail configuration?'), description: t('Semua peta Postfix, pengguna Dovecot dan skrip Sieve ditulis ulang dari database. Aman dijalankan ulang, biasanya dipakai setelah restore atau migrasi.', 'All Postfix maps, Dovecot users and Sieve scripts are rewritten from the database. Safe to repeat, usually used after a restore or migration.'), confirmLabel: t('Bangun ulang', 'Rebuild') })) rebuild.mutate();
          }}>{t('Bangun ulang', 'Rebuild')}</Button>
        </>}
      />
      {s.last_rebuild?.error && <Alert tone="danger" title={t('Pembangunan ulang terakhir bermasalah', 'The last rebuild had problems')}>{s.last_rebuild.error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard icon={Mail} label={t('Kotak surat', 'Mailboxes')} value={formatNumber(s.totals.mailboxes)} />
        <StatCard icon={CornerUpRight} label={t('Penerusan', 'Forwarders')} value={formatNumber(s.totals.forwarders)} />
        <StatCard icon={Users} label={t('Milis', 'Lists')} value={formatNumber(s.totals.lists)} hint={t(`${s.totals.domains} domain`, `${s.totals.domains} domains`)} />
        <StatCard icon={HardDrive} label={t('Penyimpanan terpakai', 'Storage used')} value={formatMB(s.totals.usage_mb)} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('Layanan', 'Services')} />
          <CardContent>
            <KeyValueList items={[
              ...Object.entries(s.services).map(([k, v]) => ({ label: k === 'postfix' ? 'Postfix' : k === 'dovecot' ? 'Dovecot' : k, value: <StatusBadge status={v === 'active' ? 'active' : 'error'} label={v === 'active' ? t('Berjalan', 'Running') : v === 'inactive' ? t('Berhenti', 'Stopped') : v} /> })),
              { label: t('Mode', 'Mode'), value: s.mode === 'sim' ? t('Simulasi', 'Simulation') : s.mode === 'linux' ? 'Linux' : s.mode },
              { label: t('Terakhir dibangun ulang', 'Last rebuild'), value: s.last_rebuild?.at ? formatDateTime(s.last_rebuild.at) : t('Belum pernah', 'Never') },
            ]} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader title={t('Berkas terakhir berubah', 'Files changed last time')} />
          <CardContent>
            {s.last_rebuild?.changed?.length ? <ul className="grid gap-1 font-mono text-xs">{s.last_rebuild.changed.map((p) => <li key={p}>{p}</li>)}</ul> : <p className="text-sm text-fg-muted">{t('Tidak ada perubahan.', 'No changes.')}</p>}
          </CardContent>
        </Card>
      </div>
      <DataTable rows={s.files} columns={files} rowKey={(f) => f.path} pageSize={0} caption={t('Berkas konfigurasi email', 'Mail configuration files')} />
      <JobProgressDialog jobId={jobId} onClose={() => setJobId(null)} title={t('Membangun ulang konfigurasi email', 'Rebuilding mail configuration')}
        successMessage={t('Konfigurasi email berhasil dibangun ulang', 'Mail configuration rebuilt successfully')} onDone={() => void invalidate('/api/admin/email')} />
    </div>
  );
}
