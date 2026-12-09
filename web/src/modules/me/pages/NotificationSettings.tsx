import { BellRing, Lock } from 'lucide-react';
import { Badge, Card, CardContent, ErrorState, PageHeader, Skeleton, Switch } from '@/components/ui';
import { t } from '@/lib/i18n';
import { accountPath } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import type { NotificationCategory } from '../api';

export default function NotificationSettings() {
  const q = useApi<{ categories: NotificationCategory[] }>('/api/me/notification-preferences');
  const save = useApiMutation<{ email: Record<string, boolean> }, { categories: NotificationCategory[] }>({
    method: 'PUT', url: '/api/me/notification-preferences', invalidate: ['/api/me/notification-preferences'],
    success: { id: 'Berhasil menyimpan preferensi', en: 'Preferences saved successfully' },
  });
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={BellRing}
        title={t('Preferensi notifikasi', 'Notification preferences')}
        description={t('Pilih kabar apa saja yang juga dikirim ke email Anda. Notifikasi di dalam panel selalu tampil.', 'Choose which updates are also sent to your email. In-panel notifications always show.')}
        back={{ to: accountPath('notifications'), label: t('Semua notifikasi', 'All notifications') }}
      />
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-64 w-full max-w-2xl" />
      ) : (
        <Card className="max-w-2xl">
          <CardContent className="divide-y divide-line p-0">
            {q.data.categories.map((c) => (
              <div key={c.key} className="p-4">
                <Switch
                  labelLeft
                  checked={c.email}
                  disabled={c.locked || save.isPending}
                  onCheckedChange={(on) => save.mutate({ email: { [c.key]: on } })}
                  label={<span className="flex items-center gap-2">{c.label}{c.locked && <Badge tone="neutral" icon={Lock}>{t('Selalu aktif', 'Always on')}</Badge>}</span>}
                  description={c.description}
                />
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
