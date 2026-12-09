import { Flame, Inbox, LifeBuoy, MessageSquareReply, Plus, Smile, UserCheck, UserX } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { Badge, Button, DataTable, PageHeader, Select, StatCard, Tabs, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { formatNumber, formatRelative } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { useApi, useListQuery } from '@/lib/query';
import { PRIORITIES, PRIORITY_LABEL, ticketUrl, type Area, type Department, type Ticket } from '../api';
import { PriorityBadge, TicketStatusBadge } from './Badges';
import { NewTicketDialog } from './NewTicketDialog';

interface Summary {
  by_status: Record<string, number>;
  total: number;
  active: number;
  awaiting_staff: number;
  unassigned?: number;
  assigned_to_me?: number;
  escalated?: number;
  urgent?: number;
  satisfaction?: { average: number | null; count: number };
}

/** True from the `sm` breakpoint up. On phones the stat cards drop their icon so the labels are not truncated. */
const SM = '(min-width: 640px)';
function useSmUp() {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia(SM); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); },
    () => window.matchMedia(SM).matches,
    () => true,
  );
}

interface Counts { total: number; open: number; answered: number; 'customer-reply': number; 'on-hold': number; closed: number }

export function TicketList({ area, accountId, linkAccountId, listUrl = '/api/support/tickets' }: { area: Area; accountId?: number; linkAccountId?: number; listUrl?: string }) {
  const staff = area === 'admin';
  const [open, setOpen] = useState(false);
  const list = useListQuery<Ticket>(listUrl, { perPage: 20, status: staff ? 'awaiting' : 'active', priority: '', department_id: '', assignee: '', escalated: '' });
  const summary = useApi<Summary>(staff ? '/api/support/summary' : null, { refetchInterval: 60_000 });
  const depts = useApi<{ items: Department[] }>(staff ? '/api/support/departments' : null, { staleTime: 5 * 60_000 });
  const counts = (list.data as { counts?: Counts } | undefined)?.counts;
  const handler = staff && summary.data?.unassigned !== undefined;
  const status = String(list.params.status ?? '');
  const smUp = useSmUp();
  const ic = <T,>(icon: T) => (smUp ? icon : undefined);

  const tabs: { value: string; label: string; count?: number }[] = staff
    ? [
        { value: 'awaiting', label: t('Perlu dibalas', 'Needs reply'), count: counts ? counts.open + counts['customer-reply'] : undefined },
        { value: 'active', label: t('Aktif', 'Active'), count: counts ? counts.total - counts.closed : undefined },
        { value: 'answered', label: t('Dijawab', 'Answered'), count: counts?.answered },
        { value: 'on-hold', label: t('Ditunda', 'On hold'), count: counts?.['on-hold'] },
        { value: 'closed', label: t('Ditutup', 'Closed'), count: counts?.closed },
        { value: 'all', label: t('Semua', 'All'), count: counts?.total },
      ]
    : [
        { value: 'active', label: t('Aktif', 'Active'), count: counts ? counts.total - counts.closed : undefined },
        { value: 'closed', label: t('Ditutup', 'Closed'), count: counts?.closed },
        { value: 'all', label: t('Semua', 'All'), count: counts?.total },
      ];

  const columns: Column<Ticket>[] = [
    {
      key: 'subject', header: t('Tiket', 'Ticket'), sortable: true, primary: true,
      render: (r) => (
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium text-fg">{r.subject}</span>
            {r.escalated && <Badge tone="danger" size="sm" icon={Flame}>{t('Eskalasi', 'Escalated')}</Badge>}
          </div>
          <div className="font-mono text-xs text-fg-muted">{r.number}{r.account ? ` · ${r.account.primary_domain || r.account.username}` : ''}</div>
        </div>
      ),
    },
    { key: 'status', header: t('Status', 'Status'), sortable: true, render: (r) => <TicketStatusBadge status={r.status} viewer={staff ? 'staff' : 'customer'} /> },
    { key: 'priority', header: t('Prioritas', 'Priority'), sortable: true, hideBelowLg: true, render: (r) => <PriorityBadge priority={r.priority} /> },
    ...(staff
      ? ([
          { key: 'requester', header: t('Pemohon', 'Requester'), hideBelowLg: true, render: (r) => <span className="text-fg-muted">{r.requester?.name || r.requester?.username}</span> },
          { key: 'assignee', header: t('Ditangani', 'Assigned to'), hideBelowLg: true, render: (r) => (r.assignee ? r.assignee.name : <span className="text-fg-subtle">{t('Belum ditugaskan', 'Unassigned')}</span>) },
        ] as Column<Ticket>[])
      : ([{ key: 'department', header: t('Departemen', 'Department'), hideBelowLg: true, render: (r) => r.department?.name ?? '—' }] as Column<Ticket>[])),
    {
      key: 'last_reply', header: t('Balasan terakhir', 'Last reply'), sortable: 'last_reply',
      render: (r) => <span className="text-fg-muted" title={r.last_reply_at ?? undefined}>{r.last_reply_at ? formatRelative(r.last_reply_at) : '—'}</span>,
    },
  ];

  const newBtn = (
    <Button icon={Plus} onClick={() => setOpen(true)}>{t('Buat tiket', 'New ticket')}</Button>
  );
  const s = summary.data;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={LifeBuoy}
        title={staff ? t('Kotak masuk tiket', 'Ticket inbox') : t('Tiket bantuan', 'Support tickets')}
        description={staff
          ? t('Tanggapi pertanyaan pelanggan, tugaskan ke tim, dan pantau yang mendesak.', 'Answer customer questions, assign them to your team and watch what is urgent.')
          : t('Butuh bantuan? Kirim tiket dan tim kami akan menjawab lewat panel dan email.', 'Need help? Send a ticket and our team answers in the panel and by email.')}
        actions={newBtn}
      />
      {handler && s && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
          <StatCard label={t('Perlu dibalas', 'Needs reply')} value={formatNumber(s.awaiting_staff)} icon={ic(MessageSquareReply)} tone={s.awaiting_staff ? 'warning' : 'neutral'} />
          <StatCard label={t('Belum ditugaskan', 'Unassigned')} value={formatNumber(s.unassigned ?? 0)} icon={ic(UserX)} />
          <StatCard label={t('Untuk saya', 'Assigned to me')} value={formatNumber(s.assigned_to_me ?? 0)} icon={ic(UserCheck)} tone="primary" />
          <StatCard label={t('Mendesak', 'Urgent')} value={formatNumber(s.urgent ?? 0)} icon={ic(Flame)} tone={(s.urgent || s.escalated) ? 'danger' : 'neutral'} hint={t(`${s.escalated ?? 0} eskalasi`, `${s.escalated ?? 0} escalated`)} />
          <StatCard label={t('Kepuasan', 'Satisfaction')} value={s.satisfaction?.average ? `${s.satisfaction.average.toFixed(1)} / 5` : '—'} icon={ic(Smile)} hint={s.satisfaction?.count ? t(`${s.satisfaction.count} penilaian`, `${s.satisfaction.count} ratings`) : undefined} />
        </div>
      )}
      <Tabs value={status} onValueChange={(v) => list.setParams({ status: v })}>
        <TabsList variant="pills" aria-label={t('Filter status tiket', 'Ticket status filter')}>
          {tabs.map((x) => (
            <TabsTrigger key={x.value} value={x.value} count={x.count}>{x.label}</TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari subjek atau nomor tiket…', 'Search subject or ticket number…')}
        rowHref={(r) => ticketUrl(area, accountId, r.id)}
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label={t('Filter prioritas', 'Priority filter')}
              value={String(list.params.priority ?? '')}
              onChange={(e) => list.setParams({ priority: e.target.value })}
              placeholder={t('Semua prioritas', 'All priorities')}
              options={PRIORITIES.map((p) => ({ value: p, label: tm(PRIORITY_LABEL[p]) }))}
              selectSize="sm"
              className="w-40"
            />
            {staff && (
              <>
                <Select
                  aria-label={t('Filter departemen', 'Department filter')}
                  value={String(list.params.department_id ?? '')}
                  onChange={(e) => list.setParams({ department_id: e.target.value })}
                  placeholder={t('Semua departemen', 'All departments')}
                  options={(depts.data?.items ?? []).map((d) => ({ value: String(d.id), label: d.name }))}
                  selectSize="sm"
                  className="w-44"
                />
                {handler && (
                  <Select
                    aria-label={t('Filter penanggung jawab', 'Assignee filter')}
                    value={String(list.params.assignee ?? '')}
                    onChange={(e) => list.setParams({ assignee: e.target.value })}
                    placeholder={t('Semua staf', 'All staff')}
                    options={[{ value: 'me', label: t('Untuk saya', 'Assigned to me') }, { value: 'none', label: t('Belum ditugaskan', 'Unassigned') }]}
                    selectSize="sm"
                    className="w-48"
                  />
                )}
                {handler && (
                  <Button
                    size="sm"
                    variant={list.params.escalated === '1' ? 'primary' : 'outline'}
                    aria-pressed={list.params.escalated === '1'}
                    icon={Flame}
                    onClick={() => list.setParams({ escalated: list.params.escalated === '1' ? '' : '1' })}
                  >
                    {t('Eskalasi', 'Escalated')}
                  </Button>
                )}
              </>
            )}
          </div>
        }
        empty={{
          icon: Inbox,
          title: staff ? t('Tidak ada tiket di sini', 'No tickets here') : t('Belum ada tiket', 'No tickets yet'),
          description: staff
            ? t('Tiket baru dari pelanggan akan muncul di sini. Anda juga bisa membuka tiket atas nama pelanggan.', 'New tickets from customers appear here. You can also open a ticket on behalf of a customer.')
            : t('Kalau ada yang tidak berjalan semestinya, kirim tiket. Tim kami biasanya membalas dalam beberapa jam.', 'If something does not work as expected, send a ticket. Our team usually replies within a few hours.'),
          action: newBtn,
        }}
      />
      <NewTicketDialog open={open} onOpenChange={setOpen} area={area} accountId={accountId} linkAccountId={linkAccountId} />
    </div>
  );
}
