import { Download, FileText } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Callout, DataTable, ErrorState, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { formatBytes, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccount, useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { useAccountDomains } from '../api';
import { DomainFilter } from '../components/Filters';
import LogViewer from '../components/LogViewer';

interface LogFile { domain: string; type: 'access' | 'error'; file: string; size: number; modified: string; rotated: boolean; compressed: boolean }

export default function Logs() {
  const accountId = useAccountId();
  const { account } = useAccount();
  const base = `/api/accounts/${accountId}/metrics`;
  const domains = useAccountDomains(accountId);
  const [picked, setPicked] = useState('');
  const [tab, setTab] = useState('access');
  const list = domains.length ? domains : account?.primary_domain ? [account.primary_domain] : [];
  const domain = picked || account?.primary_domain || list[0] || '';
  const files = useApi<{ items: LogFile[] }>(`${base}/logs/files`, { enabled: tab === 'files' });

  const cols: Column<LogFile>[] = [
    { key: 'file', header: t('File', 'File'), primary: true, mono: true, render: (f) => <span className="break-all">{f.file}</span> },
    { key: 'domain', header: 'Domain', hideBelowLg: true },
    { key: 'type', header: t('Jenis', 'Type'), render: (f) => <Badge tone={f.type === 'error' ? 'danger' : 'info'} size="sm">{f.type === 'error' ? 'Error' : t('Akses', 'Access')}</Badge> },
    { key: 'size', header: t('Ukuran', 'Size'), align: 'right', render: (f) => formatBytes(f.size) },
    { key: 'modified', header: t('Diubah', 'Modified'), hideBelowLg: true, render: (f) => formatDateTime(f.modified) },
    { key: 'rotated', header: t('Arsip', 'Archive'), hideBelowLg: true, render: (f) => (f.rotated ? <Badge size="sm">{f.compressed ? t('Arsip terkompres', 'Compressed archive') : t('Arsip', 'Archive')}</Badge> : <Badge tone="success" size="sm">{t('Berjalan', 'Current')}</Badge>) },
    {
      key: 'dl', header: '', label: t('Unduh', 'Download'),
      render: (f) => (
        <Button size="xs" variant="outline" icon={Download} href={`${base}/logs/download?domain=${encodeURIComponent(f.domain)}&file=${encodeURIComponent(f.file)}`}>
          {t('Unduh', 'Download')}
        </Button>
      ),
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={FileText}
        title={t('Log akses & error', 'Access & error logs')}
        description={t('Baca catatan permintaan dan error situs Anda, atau unduh log mentah untuk dianalisis sendiri.', 'Read your site\'s request and error records, or download the raw logs to analyse yourself.')}
        actions={tab !== 'files' ? <DomainFilter allowAll={false} value={domain} onChange={setPicked} domains={list} /> : undefined}
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="access">{t('Log akses', 'Access log')}</TabsTrigger>
          <TabsTrigger value="error">{t('Log error', 'Error log')}</TabsTrigger>
          <TabsTrigger value="files">{t('Unduh mentah', 'Raw downloads')}</TabsTrigger>
        </TabsList>
        <TabsContent value="access">{domain && tab === 'access' && <LogViewer key={`a-${domain}`} base={base} domain={domain} kind="access" />}</TabsContent>
        <TabsContent value="error">{domain && tab === 'error' && <LogViewer key={`e-${domain}`} base={base} domain={domain} kind="error" />}</TabsContent>
        <TabsContent value="files" className="grid gap-4">
          <Callout tone="info" title={t('Log mentah', 'Raw logs')}>
            {t('File ini berisi setiap permintaan ke situs Anda, dalam format standar yang bisa dibuka di GoAccess, AWStats, atau editor teks. Setiap unduhan dicatat.', 'These files hold every request to your site in a standard format you can open in GoAccess, AWStats or a text editor. Every download is recorded.')}
          </Callout>
          {files.error ? <ErrorState error={files.error} onRetry={() => void files.refetch()} /> : (
            <DataTable rows={files.data?.items ?? []} loading={files.isLoading} columns={cols} rowKey={(r) => r.file} pageSize={25}
              empty={{ icon: FileText, title: t('Belum ada file log', 'No log files yet'), description: t('File log muncul setelah situs Anda menerima kunjungan pertama.', 'Log files appear after your site gets its first visit.') }} />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
