import { AlertTriangle, Bell, Check, CheckCheck, CheckCircle2, Info, OctagonAlert, Settings2, Trash2, X } from 'lucide-react';
import { useNavigate } from 'react-router';
import { Badge, Button, Card, confirm, EmptyState, ErrorState, IconButton, PageHeader, Pagination, SearchInput, Select, Skeleton, Tabs, TabsList, TabsTrigger } from '@/components/ui';
import { refreshMe } from '@/lib/auth';
import { formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { accountPath } from '@/lib/modules';
import { invalidate, useApiMutation, useListQuery } from '@/lib/query';
import { cn } from '@/lib/utils';
import type { NotificationRow } from '../api';

const LEVEL = {
  info: { icon: Info, cls: 'bg-info-soft text-info' },
  success: { icon: CheckCircle2, cls: 'bg-success-soft text-success' },
  warning: { icon: AlertTriangle, cls: 'bg-warning-soft text-warning' },
  danger: { icon: OctagonAlert, cls: 'bg-danger-soft text-danger' },
} as const;

function done() {
  void invalidate('/api/me/notifications');
  void refreshMe();
}

export default function Notifications() {
  const navigate = useNavigate();
  const list = useListQuery<NotificationRow>('/api/me/notifications', { perPage: 20, unread: '', level: '' });
  const unread = (list.data as { unread?: number } | undefined)?.unread ?? 0;
  const markRead = useApiMutation<NotificationRow>({ url: (n) => `/api/me/notifications/${n.id}/read`, onSuccess: done });
  const markAll = useApiMutation<Record<string, never>, { marked: number }>({
    url: '/api/me/notifications/read-all', onSuccess: done,
    success: (r) => (r.marked ? { id: `Berhasil menandai ${r.marked} notifikasi dibaca`, en: `Marked ${r.marked} notifications as read successfully` } : null),
  });
  const del = useApiMutation<NotificationRow>({ method: 'DELETE', url: (n) => `/api/me/notifications/${n.id}`, onSuccess: done });
  const clear = useApiMutation<Record<string, never>, { deleted: number }>({
    method: 'DELETE', url: '/api/me/notifications', onSuccess: done,
    success: (r) => ({ id: `Berhasil menghapus ${r.deleted} notifikasi terbaca`, en: `Deleted ${r.deleted} read notifications successfully` }),
  });

  const open = (n: NotificationRow) => {
    if (!n.read) markRead.mutate(n);
    if (n.link) {
      if (/^https?:/i.test(n.link)) window.open(n.link, '_blank', 'noopener');
      else navigate(n.link);
    }
  };
  const filtered = !!(list.params.unread || list.params.level || list.params.search);

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Bell}
        title={t('Notifikasi', 'Notifications')}
        description={t('Kabar terbaru tentang akun, domain, tagihan, dan keamanan Anda.', 'Latest news about your account, domains, billing and security.')}
        badge={unread ? <Badge tone="primary">{t(`${unread} belum dibaca`, `${unread} unread`)}</Badge> : undefined}
        actions={
          <>
            <Button variant="ghost" icon={Settings2} to={accountPath('notification-settings')}>{t('Preferensi', 'Preferences')}</Button>
            <Button variant="outline" icon={Trash2} loading={clear.isPending} onClick={() => void confirm({
              title: t('Hapus semua notifikasi yang sudah dibaca?', 'Delete all read notifications?'),
              description: t('Notifikasi yang belum dibaca tidak ikut terhapus. Tidak bisa dibatalkan.', 'Unread notifications are kept. This cannot be undone.'),
              danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => clear.mutateAsync({}),
            })}>{t('Hapus yang terbaca', 'Clear read')}</Button>
            <Button icon={CheckCheck} loading={markAll.isPending} disabled={!unread} onClick={() => markAll.mutate({})}>{t('Tandai semua dibaca', 'Mark all read')}</Button>
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-3">
        <Tabs value={String(list.params.unread || '')} onValueChange={(x) => list.setParams({ unread: x })}>
          <TabsList variant="pills">
            <TabsTrigger value="">{t('Semua', 'All')}</TabsTrigger>
            <TabsTrigger value="1" count={unread || undefined}>{t('Belum dibaca', 'Unread')}</TabsTrigger>
          </TabsList>
        </Tabs>
        <Select
          aria-label={t('Filter jenis', 'Filter type')}
          className="w-44"
          value={String(list.params.level ?? '')}
          onChange={(e) => list.setParams({ level: e.target.value })}
          options={[
            { value: '', label: t('Semua jenis', 'All types') },
            { value: 'danger', label: t('Penting', 'Critical') },
            { value: 'warning', label: t('Peringatan', 'Warning') },
            { value: 'success', label: t('Berhasil', 'Success') },
            { value: 'info', label: t('Info', 'Info') },
          ]}
        />
        <SearchInput className="min-w-48 flex-1 sm:max-w-xs" value={list.params.search} onValueChange={(x) => list.setParams({ search: x })} placeholder={t('Cari notifikasi…', 'Search notifications…')} />
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.isLoading && !list.data ? (
        <Card><div className="grid divide-y divide-line">{[0, 1, 2, 3].map((i) => <div key={i} className="p-4"><Skeleton className="h-10 w-full" /></div>)}</div></Card>
      ) : list.items.length === 0 ? (
        <EmptyState
          icon={Bell}
          title={filtered ? t('Tidak ada notifikasi yang cocok', 'No matching notifications') : t('Belum ada notifikasi', 'No notifications yet')}
          description={t('Pemberitahuan penting seperti SSL, tagihan, dan login baru akan muncul di sini.', 'Important updates such as SSL, billing and new sign-ins will show up here.')}
        />
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {list.items.map((n) => {
              const L = LEVEL[n.level] ?? LEVEL.info;
              return (
                <li key={n.id} className={cn('flex items-start gap-3 p-4', !n.read && 'bg-primary-soft/40')}>
                  <span className={cn('mt-0.5 grid size-8 shrink-0 place-items-center rounded-full', L.cls)}><L.icon className="size-4" aria-hidden /></span>
                  <button type="button" onClick={() => open(n)} className="kp-focus min-w-0 flex-1 rounded text-left">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className={cn('text-sm', n.read ? 'font-medium' : 'font-semibold')}>{n.title}</span>
                      {!n.read && <span className="size-2 rounded-full bg-primary" aria-label={t('Belum dibaca', 'Unread')} />}
                    </span>
                    {n.body && <span className="mt-0.5 block text-sm text-fg-muted">{n.body}</span>}
                    <span className="mt-1 block text-xs text-fg-subtle">{formatRelative(n.created_at)}</span>
                  </button>
                  <div className="flex shrink-0 gap-1">
                    {!n.read && <IconButton icon={Check} label={t('Tandai dibaca', 'Mark as read')} variant="ghost" onClick={() => markRead.mutate(n)} />}
                    <IconButton icon={X} label={t('Hapus notifikasi', 'Delete notification')} variant="ghost" onClick={() => del.mutate(n)} />
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      {list.total > list.params.perPage && (
        <Pagination page={list.params.page} perPage={list.params.perPage} total={list.total} onPageChange={(p) => list.setParams({ page: p })} onPerPageChange={(n) => list.setParams({ perPage: n })} />
      )}
    </div>
  );
}
