import { CalendarClock, FolderClock, Timer } from 'lucide-react';
import { Alert, Badge, Card, CardContent, CardHeader, DataTable, EmptyState, ErrorState, PageHeader, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import { ADMIN } from '../api';

interface CronEntry { source: string; schedule: string; user: string; command: string }
interface CronTimer { unit: string; activates: string; line: string }
interface CronResponse { entries: CronEntry[]; directories: Record<string, string[]>; timers: CronTimer[] }

export default function SystemCron() {
  const q = useApi<CronResponse>(`${ADMIN}/cron`);
  const d = q.data;
  const entryCols: Column<CronEntry>[] = [
    { key: 'schedule', header: t('Jadwal', 'Schedule'), mono: true, primary: true, render: (e) => <span className="whitespace-nowrap">{e.schedule}</span> },
    { key: 'user', header: t('Pengguna', 'User'), mono: true },
    { key: 'command', header: t('Perintah', 'Command'), mono: true, render: (e) => <span className="break-all">{e.command}</span> },
    { key: 'source', header: t('Sumber', 'Source'), mono: true, hideBelowLg: true },
  ];
  const timerCols: Column<CronTimer>[] = [
    { key: 'unit', header: 'Timer', mono: true, primary: true },
    { key: 'activates', header: t('Menjalankan', 'Activates'), mono: true },
    { key: 'line', header: t('Jadwal berikutnya', 'Next run'), hideBelowLg: true, render: (x) => <span className="text-fg-muted">{x.line}</span> },
  ];
  const dirs = Object.entries(d?.directories ?? {});
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={CalendarClock}
        title={t('Tugas terjadwal sistem', 'System scheduled tasks')}
        description={t('Daftar cron dan timer milik sistem operasi. Halaman ini hanya untuk dilihat.', 'Cron jobs and timers that belong to the operating system. This page is read only.')}
      />
      <Alert tone="info">{t('Cron milik akun hosting dikelola pelanggan dari akunnya masing-masing, bukan di sini.', 'Cron jobs of hosting accounts are managed by customers inside their own accounts, not here.')}</Alert>
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <Tabs defaultValue="entries">
          <TabsList>
            <TabsTrigger value="entries" icon={CalendarClock} count={d?.entries.length}>{t('Jadwal cron', 'Cron schedule')}</TabsTrigger>
            <TabsTrigger value="dirs" icon={FolderClock}>{t('Folder cron', 'Cron folders')}</TabsTrigger>
            <TabsTrigger value="timers" icon={Timer} count={d?.timers.length}>{t('Timer systemd', 'systemd timers')}</TabsTrigger>
          </TabsList>
          <TabsContent value="entries">
            <DataTable<CronEntry>
              rows={d?.entries ?? []}
              rowKey={(e) => `${e.source}|${e.schedule}|${e.user}|${e.command}`}
              columns={entryCols}
              loading={q.isLoading}
              searchable
              searchPlaceholder={t('Cari perintah…', 'Search commands…')}
              empty={{ icon: CalendarClock, title: t('Tidak ada jadwal cron', 'No cron entries'), description: t('Belum ada tugas cron di /etc/crontab, /etc/cron.d, atau crontab root.', 'Nothing in /etc/crontab, /etc/cron.d or the root crontab.') }}
            />
          </TabsContent>
          <TabsContent value="dirs">
            {q.isLoading ? (
              <Skeleton className="h-40 w-full" />
            ) : dirs.length === 0 ? (
              <EmptyState icon={FolderClock} title={t('Folder cron kosong', 'Cron folders are empty')} />
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                {dirs.map(([name, files]) => (
                  <Card key={name}>
                    <CardHeader icon={FolderClock} title={<span className="font-mono">{name}</span>} actions={<Badge>{files.length}</Badge>} />
                    <CardContent>
                      {files.length ? (
                        <ul className="grid gap-1 font-mono text-sm">
                          {files.map((f) => (
                            <li key={f} className="break-all">{f}</li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-sm text-fg-muted">{t('Kosong', 'Empty')}</p>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>
          <TabsContent value="timers">
            <DataTable<CronTimer>
              rows={d?.timers ?? []}
              rowKey={(x) => x.unit}
              columns={timerCols}
              loading={q.isLoading}
              searchable
              empty={{ icon: Timer, title: t('Tidak ada timer', 'No timers') }}
            />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
