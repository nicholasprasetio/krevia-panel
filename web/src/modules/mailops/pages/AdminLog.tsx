import { RefreshCw, ScrollText } from 'lucide-react';
import { useState } from 'react';
import { Button, Card, CardContent, ErrorState, Input, PageHeader, Select, Skeleton, EmptyState } from '@/components/ui';
import { formatBytes } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import { cn } from '@/lib/utils';

interface LogResponse { file: string; size: number; lines: string[] }

function lineTone(l: string): string {
  if (/\b(reject|bounced|error|fatal|panic|warning: .*(fail|denied)|NOQUEUE)\b/i.test(l)) return 'text-danger';
  if (/\b(deferred|warning|timeout|greylist)/i.test(l)) return 'text-warning';
  return 'text-fg-muted';
}

export default function AdminLog() {
  const [lines, setLines] = useState('300');
  const [level, setLevel] = useState<'all' | 'problems'>('all');
  const [program, setProgram] = useState('');
  const [search, setSearch] = useState('');
  const [auto, setAuto] = useState(false);
  const q = useApi<LogResponse>('/api/admin/mail/log', {
    params: { lines: Number(lines), level, program: program.trim() || undefined, search: search.trim() || undefined },
    staleTime: 0,
    refetchInterval: auto ? 5000 : undefined,
    keepPrevious: true,
  });

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={ScrollText}
        title={t('Log email', 'Mail log')}
        description={t('Baris terakhir dari log Postfix. Berguna untuk mencari tahu kenapa satu email gagal terkirim.', 'The latest lines of the Postfix log. Useful to find out why a message failed.')}
        actions={
          <>
            <Button variant={auto ? 'primary' : 'outline'} onClick={() => setAuto(!auto)} aria-pressed={auto}>{auto ? t('Menyegarkan otomatis', 'Auto-refreshing') : t('Segarkan otomatis', 'Auto-refresh')}</Button>
            <Button variant="outline" icon={RefreshCw} loading={q.isFetching && !q.isLoading} onClick={() => void q.refetch()}>{t('Segarkan', 'Refresh')}</Button>
          </>
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full sm:w-72"><Input aria-label={t('Cari di log', 'Search the log')} placeholder={t('Cari alamat, ID antrean, kata…', 'Search address, queue ID, word…')} value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <div className="w-full sm:w-40"><Input aria-label={t('Program', 'Program')} placeholder={t('Program: smtpd', 'Program: smtpd')} value={program} onChange={(e) => setProgram(e.target.value)} /></div>
        <div className="w-full sm:w-44"><Select aria-label={t('Tampilkan', 'Show')} value={level} onChange={(e) => setLevel(e.target.value as 'all' | 'problems')} options={[{ value: 'all', label: t('Semua baris', 'All lines') }, { value: 'problems', label: t('Hanya masalah', 'Problems only') }]} /></div>
        <div className="w-full sm:w-36"><Select aria-label={t('Jumlah baris', 'Number of lines')} value={lines} onChange={(e) => setLines(e.target.value)} options={['100', '300', '1000', '2000'].map((n) => ({ value: n, label: t(`${n} baris`, `${n} lines`) }))} /></div>
      </div>
      {q.isLoading ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : q.error || !q.data ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.lines.length === 0 ? (
        <EmptyState icon={ScrollText} title={t('Tidak ada baris yang cocok', 'No matching lines')} description={t('Ubah pencarian atau tampilkan semua baris.', 'Change the search or show all lines.')} />
      ) : (
        <Card>
          <CardContent className="grid gap-2">
            <div className="flex flex-wrap justify-between gap-2 text-xs text-fg-subtle">
              <span className="font-mono">{q.data.file}</span>
              <span>{formatBytes(q.data.size)} · {t(`${q.data.lines.length} baris ditampilkan`, `${q.data.lines.length} lines shown`)}</span>
            </div>
            <div className="max-h-[32rem] overflow-auto rounded-lg border border-line bg-surface-2 p-3" tabIndex={0} aria-label={t('Isi log email', 'Mail log content')}>
              <pre className="font-mono text-xs leading-relaxed">
                {q.data.lines.map((l, i) => <div key={i} className={cn('whitespace-pre-wrap break-all', lineTone(l))}>{l}</div>)}
              </pre>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
