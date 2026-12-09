import { CalendarClock, Check, Megaphone, Pin } from 'lucide-react';
import { Alert, Badge, Button, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { cn } from '@/lib/utils';
import { levelLabel } from '../api';
import { Markdown } from '../components/Markdown';

export interface Announcement {
  id: number; title: string; body: string; level: 'info' | 'success' | 'warning' | 'danger'; pinned: boolean; audience: string;
  author: { id: number; name: string | null } | null; starts_at: string | null; ends_at: string | null; created_at: string; updated_at: string; dismissed?: boolean;
}

export default function Announcements() {
  const q = useApi<{ items: Announcement[] }>('/api/announcements', { params: { include_dismissed: 1, limit: 50 } });
  const dismiss = useApiMutation<Announcement>({
    url: (a) => `/api/announcements/${a.id}/dismiss`,
    invalidate: ['/api/announcements'],
    success: { id: 'Berhasil menyembunyikan pengumuman', en: 'Announcement hidden' },
  });
  const items = q.data?.items ?? [];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Megaphone}
        title={t('Pengumuman', 'Announcements')}
        description={t('Kabar terbaru dari kami: jadwal pemeliharaan, fitur baru, dan info penting lainnya.', 'The latest from us: maintenance windows, new features and other important news.')}
      />
      {q.error && !q.data ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.isLoading ? (
        <div className="grid gap-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : items.length === 0 ? (
        <EmptyState icon={Megaphone} title={t('Belum ada pengumuman', 'No announcements yet')} description={t('Kami akan mengabari Anda di sini saat ada pemeliharaan terjadwal atau fitur baru.', 'We will tell you here about scheduled maintenance or new features.')} />
      ) : (
        <ul className="grid gap-3">
          {items.map((a) => (
            <li key={a.id} className={cn(a.dismissed && 'opacity-70')}>
              <Alert
                tone={a.level}
                title={
                  <span className="inline-flex flex-wrap items-center gap-2">
                    {a.title}
                    {a.pinned && <Badge tone="primary" icon={Pin}>{t('Disematkan', 'Pinned')}</Badge>}
                    <Badge outline>{levelLabel(a.level)}</Badge>
                  </span>
                }
              >
                <div className="grid gap-3">
                  <Markdown source={a.body} />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
                      <CalendarClock className="size-3" aria-hidden />
                      {formatRelative(a.starts_at ?? a.created_at)}
                      {a.author?.name ? ` · ${a.author.name}` : ''}
                    </span>
                    {a.dismissed ? (
                      <span className="inline-flex items-center gap-1 text-xs text-fg-muted"><Check className="size-3" aria-hidden /> {t('Disembunyikan dari beranda', 'Hidden from home')}</span>
                    ) : !a.pinned ? (
                      <Button size="xs" variant="outline" loading={dismiss.isPending && dismiss.variables?.id === a.id} onClick={() => dismiss.mutate(a)}>{t('Sembunyikan', 'Hide')}</Button>
                    ) : null}
                  </div>
                </div>
              </Alert>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
