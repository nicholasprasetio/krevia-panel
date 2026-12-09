import { ArrowUpRight, Download, Lock, Pencil, RotateCcw, Send, Star, Trash2, UserCheck, XCircle } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import {
  Alert, Avatar, Badge, Button, Card, CardContent, CardHeader, confirm, ErrorState, FormDialog, FormField, IconButton, Input, KeyValueList,
  PageHeader, PageLoader, Select, Switch, Textarea,
} from '@/components/ui';
import { useMe } from '@/lib/auth';
import { formatBytes, formatDateTime, formatRelative } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { cn } from '@/lib/utils';
import { useForm } from '@/lib/useForm';
import {
  PRIORITIES, PRIORITY_LABEL, STATUS_LABEL, ticketsUrl, type Area, type Attachment, type Department, type TicketDetail, type TicketEvent, type TicketMessage, type TicketStatus,
} from '../api';
import { AttachmentPicker, useAttachments } from './Attachments';
import { PriorityBadge, TicketStatusBadge } from './Badges';
import { PlainText } from './Markdown';

interface Canned { id: number; title: string; body: string; department_id: number | null; shared: boolean }
interface Staff { id: number; name: string | null; username: string; role: string }

const REFRESH = ['/api/support/tickets', '/api/support/summary'];

function AttachmentList({ items }: { items: Attachment[] }) {
  if (!items.length) return null;
  return (
    <ul className="mt-3 flex flex-wrap gap-2">
      {items.map((a) => {
        const url = `/api/support/attachments/${a.id}/download`;
        const isImg = /^image\/(png|jpe?g|gif|webp)$/.test(a.mime);
        return (
          <li key={a.id} className="max-w-full">
            {isImg && (
              <a href={url} download={a.filename} className="mb-1 block overflow-hidden rounded-lg border border-line">
                <img src={`${url}?inline=1`} alt={a.filename} loading="lazy" className="max-h-40 max-w-full object-contain" />
              </a>
            )}
            <a href={url} download={a.filename} className="inline-flex max-w-full items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-2">
              <Download className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{a.filename}</span>
              <span className="shrink-0 font-normal text-fg-muted">{formatBytes(a.size)}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

function MessageCard({ m, requesterId }: { m: TicketMessage; requesterId: number }) {
  const system = m.author_role === 'system';
  const staffMsg = m.author_role === 'staff';
  if (system) {
    return (
      <li className="rounded-lg border border-dashed border-line px-4 py-3 text-center text-sm text-fg-muted">
        <PlainText text={m.body} className="text-fg-muted" />
        <div className="mt-1 text-xs text-fg-subtle">{formatDateTime(m.created_at)}</div>
      </li>
    );
  }
  return (
    <li
      className={cn(
        'rounded-xl border p-4',
        m.internal ? 'border-warning/40 bg-warning-soft' : staffMsg ? 'border-primary/25 bg-primary-soft' : 'border-line bg-surface',
      )}
    >
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <Avatar name={m.author?.name ?? '?'} size="sm" />
        <span className="text-sm font-semibold text-fg">{m.author?.name ?? t('Pengguna', 'User')}</span>
        {m.internal ? (
          <Badge tone="warning" icon={Lock}>{t('Catatan internal', 'Internal note')}</Badge>
        ) : (
          <Badge tone={staffMsg ? 'primary' : 'neutral'} outline>{staffMsg ? t('Tim dukungan', 'Support team') : m.author?.id === requesterId ? t('Pemohon', 'Requester') : t('Pelanggan', 'Customer')}</Badge>
        )}
        <span className="text-xs text-fg-muted" title={formatDateTime(m.created_at)}>{formatRelative(m.created_at)}</span>
      </div>
      <PlainText text={m.body} />
      <AttachmentList items={m.attachments ?? []} />
    </li>
  );
}

function eventText(e: TicketEvent, staff: { id: number; name: string | null }[]): string {
  const d = e.detail ?? {};
  const st = (v: unknown) => tm(STATUS_LABEL[v as TicketStatus] ?? { id: String(v), en: String(v) });
  const pr = (v: unknown) => tm(PRIORITY_LABEL[v as keyof typeof PRIORITY_LABEL] ?? { id: String(v), en: String(v) });
  const who = (id: unknown) => (id ? staff.find((s) => s.id === id)?.name ?? t(`staf #${id}`, `staff #${id}`) : null);
  switch (e.type) {
    case 'status': return t(`Status: ${st(d.from)} → ${st(d.to)}`, `Status: ${st(d.from)} → ${st(d.to)}`);
    case 'priority': return t(`Prioritas: ${pr(d.from)} → ${pr(d.to)}`, `Priority: ${pr(d.from)} → ${pr(d.to)}`);
    case 'department': return t(`Dipindah ke departemen ${d.name ?? ''}`, `Moved to department ${d.name ?? ''}`);
    case 'assign': {
      const to = who(d.to);
      return to ? (d.auto ? t(`Otomatis ditugaskan ke ${to}`, `Automatically assigned to ${to}`) : t(`Ditugaskan ke ${to}`, `Assigned to ${to}`)) : t('Penugasan dilepas', 'Unassigned');
    }
    case 'escalate': return t('Dieskalasi ke super admin', 'Escalated to the super admin');
    case 'rating': return t(`Pelanggan memberi nilai ${d.rating} dari 5`, `Customer rated ${d.rating} out of 5`);
    default: return e.type;
  }
}

function Stars({ value, onChange, size = 'md' }: { value: number; onChange?: (v: number) => void; size?: 'sm' | 'md' }) {
  return (
    <div className="inline-flex gap-1" role={onChange ? 'radiogroup' : 'img'} aria-label={t(`Nilai ${value} dari 5`, `Rating ${value} out of 5`)}>
      {[1, 2, 3, 4, 5].map((n) => {
        const icon = <Star className={cn(size === 'sm' ? 'size-4' : 'size-6', n <= value ? 'fill-warning text-warning' : 'text-fg-subtle')} aria-hidden />;
        return onChange ? (
          <button key={n} type="button" role="radio" aria-checked={n === value} aria-label={t(`${n} bintang`, `${n} stars`)} onClick={() => onChange(n)} className="rounded p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
            {icon}
          </button>
        ) : (
          <span key={n}>{icon}</span>
        );
      })}
    </div>
  );
}

export function TicketThread({ area, accountId, ticketId }: { area: Area; accountId?: number; ticketId: string }) {
  const me = useMe();
  const navigate = useNavigate();
  const url = `/api/support/tickets/${ticketId}`;
  const q = useApi<TicketDetail>(url, { refetchInterval: 30_000 });
  const tk = q.data;
  const can = tk?.can;
  const handler = !!(can && (can.edit || can.internal_note));
  const viewer = handler ? 'staff' : 'customer';

  const staffQ = useApi<{ items: Staff[] }>(handler ? '/api/support/staff' : null, { retry: false, staleTime: 60_000 });
  const deptsQ = useApi<{ items: Department[] }>(can?.edit ? '/api/support/departments' : null, { staleTime: 5 * 60_000 });
  const cannedQ = useApi<{ items: Canned[] }>(can?.internal_note ? '/api/admin/support/canned-replies' : null, { retry: false, staleTime: 60_000 });
  const staff = staffQ.data?.items ?? [];

  // Open-ticket counters of the linked account (usage + the account-scoped list) change with status.
  const refresh = tk?.account ? [...REFRESH, `/api/accounts/${tk.account.id}`] : REFRESH;
  const form = useForm({ message: '', internal: false, status: 'answered', canned: '' });
  const att = useAttachments();
  const [subjectOpen, setSubjectOpen] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [escOpen, setEscOpen] = useState(false);

  const mut = <V,>(path: string, success: { id: string; en: string }, method: 'POST' | 'PATCH' = 'POST', errorToast = true) =>
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useApiMutation<V, TicketDetail>({ method, url: `${url}${path}`, invalidate: refresh, success, errorToast });
  const reply = mut<Record<string, unknown>>('/replies', { id: 'Berhasil mengirim balasan', en: 'Reply sent' }, 'POST', false);
  const patch = mut<Record<string, unknown>>('', { id: 'Berhasil menyimpan perubahan', en: 'Changes saved' }, 'PATCH');
  const closeM = mut<void>('/close', { id: 'Berhasil menutup tiket', en: 'Ticket closed' });
  const reopenM = mut<void>('/reopen', { id: 'Berhasil membuka kembali tiket', en: 'Ticket reopened' });
  const rateM = mut<{ rating: number; comment?: string }>('/rating', { id: 'Terima kasih atas penilaian Anda', en: 'Thank you for your rating' }, 'POST', false);
  const escM = mut<{ note?: string }>('/escalate', { id: 'Berhasil mengeskalasi tiket', en: 'Ticket escalated' }, 'POST', false);
  const del = useApiMutation({ method: 'DELETE', url, invalidate: [{ url: '/api/support/tickets', exact: true }, '/api/support/summary', ...(tk?.account ? [`/api/accounts/${tk.account.id}`] : [])], success: { id: 'Berhasil menghapus tiket', en: 'Ticket deleted' } });

  const subjectForm = useForm({ subject: '' });
  const rateForm = useForm({ rating: 5, comment: '' });
  const escForm = useForm({ note: '' });

  if (q.isLoading) return <PageLoader />;
  if (q.error || !tk || !can) return <ErrorState error={q.error} onRetry={() => void q.refetch()} backTo={ticketsUrl(area, accountId)} />;

  const closed = tk.status === 'closed';
  // Event details only carry user ids: resolve names from staff, message authors, the assignee and event actors
  // (a reseller only gets himself from /support/staff).
  const people = [
    ...staff,
    ...(tk.assignee ? [tk.assignee] : []),
    ...(tk.messages ?? []).flatMap((m) => (m.author ? [m.author] : [])),
    ...(tk.events ?? []).flatMap((e) => (e.user ? [e.user] : [])),
  ].filter((p) => p.name);
  const messages = tk.messages ?? [];
  const canned = (cannedQ.data?.items ?? []).filter((c) => !c.department_id || c.department_id === tk.department?.id);

  const sendReply = form.handleSubmit(async (v) => {
    const body: Record<string, unknown> = { message: v.message, attachments: att.ids.length ? att.ids : undefined };
    if (handler && v.internal) body.internal = true;
    else if (handler && v.status !== 'answered') body.status = v.status;
    await reply.mutateAsync(body);
    att.clear();
    form.setValues({ message: '', internal: false, canned: '' });
  });

  const setStaffField = (field: string, value: unknown) => patch.mutate({ [field]: value });
  const takeIt = () => patch.mutate({ assignee_id: me.user.id });
  const canTake = can.assign && tk.assignee?.id !== me.user.id && staff.some((s) => s.id === me.user.id);

  const doClose = async () => {
    await confirm({
      title: t('Tutup tiket ini?', 'Close this ticket?'),
      description: handler
        ? t('Pemohon diberi tahu. Tiket bisa dibuka kembali kapan saja.', 'The requester is notified. The ticket can be reopened at any time.')
        : t('Tutup tiket jika masalah Anda sudah selesai. Anda masih bisa membukanya kembali nanti.', 'Close the ticket if your problem is solved. You can reopen it later.'),
      confirmLabel: t('Tutup tiket', 'Close ticket'),
      onConfirm: () => closeM.mutateAsync(undefined as never),
    });
  };
  const doDelete = async () => {
    const ok = await confirm({
      title: t(`Hapus tiket ${tk.number}?`, `Delete ticket ${tk.number}?`),
      description: t('Semua pesan, lampiran, dan riwayat tiket ikut terhapus permanen. Tindakan ini tidak bisa dibatalkan.', 'All messages, attachments and history are deleted permanently. This cannot be undone.'),
      danger: true,
      confirmLabel: t('Hapus tiket', 'Delete ticket'),
      typeToConfirm: tk.number,
      onConfirm: () => del.mutateAsync(undefined as never),
    });
    if (ok) navigate(ticketsUrl(area, accountId));
  };

  return (
    <div className="grid gap-6">
      <PageHeader
        back={{ to: ticketsUrl(area, accountId), label: t('Semua tiket', 'All tickets') }}
        title={tk.subject}
        description={<span className="font-mono">{tk.number}</span>}
        badge={<span className="inline-flex flex-wrap items-center gap-1.5"><TicketStatusBadge status={tk.status} viewer={viewer} /><PriorityBadge priority={tk.priority} />{tk.escalated && <Badge tone="danger">{t('Eskalasi', 'Escalated')}</Badge>}</span>}
        actions={
          <>
            {can.edit && <IconButton icon={Pencil} label={t('Ubah subjek', 'Edit subject')} variant="outline" onClick={() => { subjectForm.reset({ subject: tk.subject }); setSubjectOpen(true); }} />}
            {can.reopen && <Button variant="outline" icon={RotateCcw} loading={reopenM.isPending} onClick={() => reopenM.mutate(undefined as never)}>{t('Buka kembali', 'Reopen')}</Button>}
            {can.close && !closed && <Button variant="outline" icon={XCircle} onClick={() => void doClose()}>{t('Tutup tiket', 'Close ticket')}</Button>}
          </>
        }
      />

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid gap-4">
          <ol className="grid gap-3" aria-label={t('Percakapan', 'Conversation')}>
            {messages.map((m, i) => <MessageCard key={m.id ?? i} m={m} requesterId={tk.requester.id} />)}
          </ol>

          {closed && !can.reply && (
            <Alert tone="neutral" title={t('Tiket ini sudah ditutup', 'This ticket is closed')}>
              {can.reopen ? t('Masih ada yang perlu dibantu? Buka kembali tiket ini.', 'Still need help? Reopen this ticket.') : t('Buat tiket baru jika Anda masih memerlukan bantuan.', 'Create a new ticket if you still need help.')}
            </Alert>
          )}

          {can.reply && (
            <Card>
              <CardHeader title={form.values.internal ? t('Tulis catatan internal', 'Write an internal note') : closed ? t('Balas dan buka kembali', 'Reply and reopen') : t('Balas tiket', 'Reply')} />
              <CardContent>
                <form onSubmit={(e) => { e.preventDefault(); void sendReply(); }} className="grid gap-4">
                  {can.internal_note && canned.length > 0 && !form.values.internal && (
                    <FormField label={t('Balasan cepat', 'Canned reply')}>
                      <Select
                        value={form.values.canned}
                        placeholder={t('Sisipkan balasan cepat…', 'Insert a canned reply…')}
                        onChange={(e) => {
                          const c = canned.find((x) => String(x.id) === e.target.value);
                          if (c) form.setValues({ message: form.values.message ? `${form.values.message}\n\n${c.body}` : c.body, canned: '' });
                        }}
                        options={canned.map((c) => ({ value: String(c.id), label: c.title }))}
                      />
                    </FormField>
                  )}
                  <FormField label={form.values.internal ? t('Catatan (hanya terlihat staf)', 'Note (staff only)') : t('Pesan', 'Message')} error={form.errors.message} htmlFor="tk-message">
                    <Textarea id="tk-message" rows={6} maxLength={20000} value={form.values.message} onChange={(e) => form.setValue('message', e.target.value)} placeholder={handler ? t('Tulis balasan untuk pelanggan…', 'Write a reply to the customer…') : t('Tulis balasan Anda…', 'Write your reply…')} />
                  </FormField>
                  {!form.values.internal && <AttachmentPicker att={att} />}
                  {can.internal_note && (
                    <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
                      <Switch checked={form.values.internal} onCheckedChange={(v) => form.setValue('internal', v)} label={t('Catatan internal', 'Internal note')} description={t('Tidak terlihat oleh pelanggan.', 'Not visible to the customer.')} />
                      {!form.values.internal && (
                        <FormField label={t('Setelah dikirim, ubah status menjadi', 'After sending, set status to')}>
                          <Select
                            value={form.values.status}
                            onChange={(e) => form.setValue('status', e.target.value)}
                            options={(['answered', 'on-hold', 'open', 'closed'] as TicketStatus[]).map((s) => ({ value: s, label: tm(STATUS_LABEL[s]) }))}
                          />
                        </FormField>
                      )}
                    </div>
                  )}
                  <div className="flex justify-end">
                    <Button type="submit" icon={form.values.internal ? Lock : Send} loading={form.submitting} disabled={att.busy || !form.values.message.trim()}>
                      {form.values.internal ? t('Simpan catatan', 'Save note') : t('Kirim balasan', 'Send reply')}
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}
        </div>

        <aside className="grid gap-4">
          <Card>
            <CardHeader title={t('Detail tiket', 'Ticket details')} />
            <CardContent>
              <KeyValueList
                dense
                items={[
                  { label: t('Pemohon', 'Requester'), value: <span>{tk.requester.name || tk.requester.username}{tk.requester.email && <span className="block text-xs text-fg-muted">{tk.requester.email}</span>}</span> },
                  { label: t('Departemen', 'Department'), value: tk.department?.name },
                  { label: t('Akun hosting', 'Hosting account'), value: tk.account ? (tk.account.primary_domain || tk.account.username) : null },
                  { label: t('Ditangani oleh', 'Handled by'), value: tk.assignee?.name ?? t('Belum ditugaskan', 'Unassigned') },
                  { label: t('Dibuat', 'Created'), value: formatDateTime(tk.created_at) },
                  { label: t('Balasan terakhir', 'Last reply'), value: tk.last_reply_at ? formatRelative(tk.last_reply_at) : null },
                  { label: t('Ditutup', 'Closed'), value: tk.closed_at ? formatDateTime(tk.closed_at) : null, hidden: !tk.closed_at },
                ]}
              />
            </CardContent>
          </Card>

          {can.edit && (
            <Card>
              <CardHeader title={t('Kelola tiket', 'Manage ticket')} />
              <CardContent className="grid gap-4">
                <FormField label={t('Status', 'Status')}>
                  <Select
                    value={tk.status}
                    disabled={patch.isPending}
                    onChange={(e) => setStaffField('status', e.target.value)}
                    options={(['open', 'answered', 'customer-reply', 'on-hold', 'closed'] as TicketStatus[])
                      // "customer-reply" is set by the system only: show it when current, never offer it.
                      .filter((s) => s !== 'customer-reply' || tk.status === s)
                      .map((s) => ({ value: s, label: tm(STATUS_LABEL[s]), disabled: s === 'customer-reply' }))}
                  />
                </FormField>
                <FormField label={t('Prioritas', 'Priority')}>
                  <Select value={tk.priority} disabled={patch.isPending} onChange={(e) => setStaffField('priority', e.target.value)} options={PRIORITIES.map((p) => ({ value: p, label: tm(PRIORITY_LABEL[p]) }))} />
                </FormField>
                <FormField label={t('Departemen', 'Department')}>
                  <Select value={String(tk.department?.id ?? '')} disabled={patch.isPending} onChange={(e) => setStaffField('department_id', Number(e.target.value))} options={(deptsQ.data?.items ?? []).map((d) => ({ value: String(d.id), label: d.name }))} />
                </FormField>
                {can.assign && (
                  <FormField label={t('Ditangani oleh', 'Assigned to')}>
                    <Select
                      value={String(tk.assignee?.id ?? '')}
                      disabled={patch.isPending}
                      onChange={(e) => setStaffField('assignee_id', e.target.value ? Number(e.target.value) : null)}
                      placeholder={t('Belum ditugaskan', 'Unassigned')}
                      options={staff.map((s) => ({ value: String(s.id), label: `${s.name || s.username}${s.role === 'super_admin' ? '' : ` (${t('reseller', 'reseller')})`}` }))}
                    />
                  </FormField>
                )}
                {canTake && <Button variant="outline" icon={UserCheck} loading={patch.isPending} onClick={takeIt}>{t('Tangani tiket ini', 'Take this ticket')}</Button>}
              </CardContent>
            </Card>
          )}

          {(can.rate || tk.rating) && (
            <Card>
              <CardHeader title={t('Penilaian layanan', 'Service rating')} />
              <CardContent className="grid gap-3">
                {tk.rating ? (
                  <>
                    <Stars value={tk.rating} size="sm" />
                    {tk.rating_comment && <PlainText text={tk.rating_comment} className="text-fg-muted" />}
                  </>
                ) : (
                  <p className="text-sm text-fg-muted">{t('Bagaimana pengalaman Anda dengan jawaban kami?', 'How was your experience with our answer?')}</p>
                )}
                {can.rate && <Button variant="outline" icon={Star} onClick={() => { rateForm.reset({ rating: tk.rating ?? 5, comment: tk.rating_comment ?? '' }); setRateOpen(true); }}>{tk.rating ? t('Ubah penilaian', 'Change rating') : t('Beri penilaian', 'Rate this answer')}</Button>}
              </CardContent>
            </Card>
          )}

          {(can.escalate || can.delete || (handler && tk.escalated)) && (
            <Card>
              <CardHeader title={t('Tindakan lanjutan', 'More actions')} />
              <CardContent className="grid gap-2">
                {can.escalate && !tk.escalated && (
                  <Button variant="outline" icon={ArrowUpRight} onClick={() => { escForm.reset(); setEscOpen(true); }}>{t('Eskalasi ke super admin', 'Escalate to super admin')}</Button>
                )}
                {tk.escalated && <p className="text-sm text-fg-muted">{t('Tiket ini sudah dieskalasi.', 'This ticket is already escalated.')}</p>}
                {can.delete && <Button variant="danger-outline" icon={Trash2} onClick={() => void doDelete()}>{t('Hapus tiket', 'Delete ticket')}</Button>}
              </CardContent>
            </Card>
          )}

          {handler && (tk.events?.length ?? 0) > 0 && (
            <Card>
              <CardHeader title={t('Riwayat', 'History')} />
              <CardContent>
                <ul className="grid gap-3">
                  {tk.events!.map((e) => (
                    <li key={e.id} className="text-sm">
                      <div className="text-fg">{eventText(e, people)}</div>
                      <div className="text-xs text-fg-muted">{e.user?.name ?? t('Sistem', 'System')} · {formatRelative(e.created_at)}</div>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </aside>
      </div>

      <FormDialog
        open={subjectOpen}
        onOpenChange={setSubjectOpen}
        title={t('Ubah subjek', 'Edit subject')}
        submitLabel={t('Simpan', 'Save')}
        submitting={subjectForm.submitting}
        onSubmit={subjectForm.handleSubmit(async (v) => { await patch.mutateAsync({ subject: v.subject.trim() }); setSubjectOpen(false); })}
      >
        <FormField label={t('Subjek', 'Subject')} error={subjectForm.errors.subject} required>
          <Input autoFocus maxLength={200} {...subjectForm.bind('subject')} />
        </FormField>
      </FormDialog>

      <FormDialog
        open={rateOpen}
        onOpenChange={setRateOpen}
        icon={Star}
        title={t('Beri penilaian', 'Rate our support')}
        description={t('Penilaian Anda membantu kami meningkatkan layanan.', 'Your rating helps us improve our service.')}
        submitLabel={t('Kirim penilaian', 'Submit rating')}
        submitting={rateForm.submitting}
        onSubmit={rateForm.handleSubmit(async (v) => { await rateM.mutateAsync({ rating: v.rating, comment: v.comment.trim() || undefined }); setRateOpen(false); })}
      >
        <div className="grid gap-4">
          <FormField label={t('Nilai', 'Rating')} htmlFor="rate-stars" error={rateForm.errors.rating}>
            <div id="rate-stars"><Stars value={rateForm.values.rating} onChange={(v) => rateForm.setValue('rating', v)} /></div>
          </FormField>
          <FormField label={t('Komentar', 'Comment')} optional error={rateForm.errors.comment}>
            <Textarea rows={3} maxLength={1000} {...rateForm.bind('comment')} />
          </FormField>
        </div>
      </FormDialog>

      <FormDialog
        open={escOpen}
        onOpenChange={setEscOpen}
        icon={ArrowUpRight}
        title={t('Eskalasi ke super admin', 'Escalate to super admin')}
        description={t('Semua super admin diberi tahu. Catatan Anda tersimpan sebagai catatan internal.', 'Every super admin is notified. Your note is saved as an internal note.')}
        submitLabel={t('Eskalasi', 'Escalate')}
        submitting={escForm.submitting}
        onSubmit={escForm.handleSubmit(async (v) => { await escM.mutateAsync({ note: v.note.trim() || undefined }); setEscOpen(false); })}
      >
        <FormField label={t('Catatan untuk super admin', 'Note for the super admin')} optional error={escForm.errors.note}>
          <Textarea rows={4} maxLength={2000} autoFocus {...escForm.bind('note')} />
        </FormField>
      </FormDialog>
    </div>
  );
}
