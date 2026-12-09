import { Contact, Mail, NotebookPen, Phone, Pencil, Pin, PinOff, Plus, StickyNote, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, CardContent, CardHeader, Checkbox, confirm, EmptyState, ErrorState, FormDialog, FormField, IconButton, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { formatDateTime, formatRelative } from '@/lib/format';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ROLE_LABEL } from '../api';

interface ContactRow { id: number; name: string; email: string | null; phone: string | null; role: string; notes: string | null; updated_at: string }
interface NoteRow { id: number; body: string; pinned: boolean; author: { id: number; name: string | null } | null; created_at: string; updated_at: string }

const ROLES = ['owner', 'billing', 'technical', 'other'];

// ------------------------------------------------------------------ contacts
export function ContactsPanel({ userId }: { userId: number }) {
  const url = `/api/admin/users/${userId}/contacts`;
  const q = useApi<{ items: ContactRow[] }>(url);
  const [editing, setEditing] = useState<ContactRow | 'new' | null>(null);
  const del = useApiMutation<ContactRow>({
    method: 'DELETE',
    url: (c) => `${url}/${c.id}`,
    invalidate: [url, `/api/admin/customers/${userId}`],
    success: { id: 'Berhasil menghapus kontak', en: 'Contact deleted successfully' },
  });
  const items = q.data?.items ?? [];
  return (
    <Card>
      <CardHeader
        icon={Contact}
        title={t('Kontak', 'Contacts')}
        description={t('Orang lain yang bisa dihubungi untuk akun ini, misalnya bagian keuangan. Tidak terlihat oleh pengguna.', 'Other people to reach about this account, such as billing. Never visible to the user.')}
        actions={<Button size="sm" variant="outline" icon={Plus} onClick={() => setEditing('new')}>{t('Tambah kontak', 'Add contact')}</Button>}
      />
      <CardContent>
        {q.isLoading ? (
          <div className="grid gap-3"><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div>
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState compact icon={Contact} title={t('Belum ada kontak', 'No contacts yet')} description={t('Catat siapa yang mengurus tagihan atau urusan teknis.', 'Record who handles billing or technical matters.')}
            action={<Button size="sm" icon={Plus} onClick={() => setEditing('new')}>{t('Tambah kontak', 'Add contact')}</Button>} />
        ) : (
          <ul className="divide-y divide-line">
            {items.map((c) => (
              <li key={c.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-fg">{c.name}</span>
                    <Badge tone="primary" outline>{tm(ROLE_LABEL[c.role] ?? ROLE_LABEL.other)}</Badge>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-fg-muted">
                    {c.email && <span className="inline-flex items-center gap-1.5"><Mail className="size-3.5" aria-hidden />{c.email}</span>}
                    {c.phone && <span className="inline-flex items-center gap-1.5"><Phone className="size-3.5" aria-hidden />{c.phone}</span>}
                  </div>
                  {c.notes && <p className="mt-1 text-sm text-fg-muted">{c.notes}</p>}
                </div>
                <div className="flex gap-1">
                  <IconButton icon={Pencil} label={t('Ubah kontak', 'Edit contact')} variant="ghost" size="sm" onClick={() => setEditing(c)} />
                  <IconButton
                    icon={Trash2}
                    label={t('Hapus kontak', 'Delete contact')}
                    variant="ghost"
                    size="sm"
                    onClick={() => void confirm({
                      title: t(`Hapus kontak ${c.name}?`, `Delete contact ${c.name}?`),
                      description: t('Kontak ini dihapus dari catatan.', 'This contact is removed from the records.'),
                      danger: true,
                      confirmLabel: t('Hapus', 'Delete'),
                      onConfirm: () => del.mutateAsync(c),
                    })}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {editing && <ContactDialog url={url} userId={userId} contact={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function ContactDialog({ url, userId, contact, onClose }: { url: string; userId: number; contact: ContactRow | null; onClose: () => void }) {
  const form = useForm(
    { name: contact?.name ?? '', email: contact?.email ?? '', phone: contact?.phone ?? '', role: contact?.role ?? 'billing', notes: contact?.notes ?? '' },
    { validate: (v) => ({ name: !v.name.trim() && { id: 'Isi nama kontak.', en: 'Enter the contact name.' } }) },
  );
  const save = useApiMutation<Record<string, unknown>>({
    method: contact ? 'PATCH' : 'POST',
    url: contact ? `${url}/${contact.id}` : url,
    invalidate: [url, `/api/admin/customers/${userId}`],
    errorToast: false,
    success: contact ? { id: 'Berhasil menyimpan kontak', en: 'Contact saved successfully' } : { id: 'Berhasil menambah kontak', en: 'Contact added successfully' },
  });
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={Contact}
      title={contact ? t('Ubah kontak', 'Edit contact') : t('Tambah kontak', 'Add contact')}
      submitLabel={t('Simpan', 'Save')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await save.mutateAsync({ name: v.name.trim(), email: v.email.trim() || null, phone: v.phone.trim() || null, role: v.role, notes: v.notes.trim() || null });
        onClose();
      })}
    >
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Nama', 'Name')} error={form.errors.name} required><Input autoFocus {...form.bind('name')} /></FormField>
          <FormField label={t('Peran', 'Role')} error={form.errors.role}>
            <Select value={form.values.role} onChange={(e) => form.setValue('role', e.target.value)} options={ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))} />
          </FormField>
          <FormField label="Email" error={form.errors.email} optional><Input type="email" {...form.bind('email')} /></FormField>
          <FormField label={t('Telepon', 'Phone')} error={form.errors.phone} optional><Input type="tel" {...form.bind('phone')} /></FormField>
        </div>
        <FormField label={t('Catatan', 'Notes')} error={form.errors.notes} optional><Textarea rows={2} {...form.bind('notes')} /></FormField>
      </div>
    </FormDialog>
  );
}

// ------------------------------------------------------------------ staff notes
export function NotesPanel({ userId }: { userId: number }) {
  const me = useMe();
  const url = `/api/admin/users/${userId}/notes`;
  const q = useApi<{ items: NoteRow[] }>(url);
  const [editing, setEditing] = useState<NoteRow | null>(null);
  const form = useForm({ body: '', pinned: false });
  const add = useApiMutation<{ body: string; pinned: boolean }>({ url, invalidate: [url, `/api/admin/customers/${userId}`], errorToast: false, success: { id: 'Berhasil menambah catatan', en: 'Note added successfully' } });
  const pin = useApiMutation<NoteRow>({ method: 'PATCH', url: (n) => `${url}/${n.id}`, body: (n) => ({ pinned: !n.pinned }), invalidate: [url]  });
  const del = useApiMutation<NoteRow>({ method: 'DELETE', url: (n) => `${url}/${n.id}`, invalidate: [url, `/api/admin/customers/${userId}`], success: { id: 'Berhasil menghapus catatan', en: 'Note deleted successfully' } });
  const items = q.data?.items ?? [];
  const mine = (n: NoteRow) => isSuperAdmin(me) || n.author?.id === me.user.id;
  return (
    <Card>
      <CardHeader
        icon={StickyNote}
        title={t('Catatan staf', 'Staff notes')}
        description={t('Catatan internal, mis. riwayat percakapan atau kesepakatan. Tidak terlihat oleh pengguna.', 'Internal notes, e.g. conversation history or agreements. Never visible to the user.')}
      />
      <CardContent className="grid gap-4">
        <form
          className="grid gap-3"
          onSubmit={form.handleSubmit(async (v) => {
            if (!v.body.trim()) return;
            await add.mutateAsync({ body: v.body.trim(), pinned: v.pinned });
            form.reset();
          })}
        >
          <FormField label={t('Catatan baru', 'New note')} error={form.errors.body}>
            <Textarea rows={2} maxLength={4000} placeholder={t('Tulis catatan…', 'Write a note…')} {...form.bind('body')} />
          </FormField>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Checkbox checked={form.values.pinned} onCheckedChange={(v) => form.setValue('pinned', v)} label={t('Sematkan di atas', 'Pin to the top')} />
            <Button type="submit" size="sm" icon={NotebookPen} loading={form.submitting} disabled={!form.values.body.trim()}>{t('Tambah catatan', 'Add note')}</Button>
          </div>
        </form>
        {q.isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : items.length === 0 ? (
          <p className="rounded-md border border-dashed border-line px-4 py-6 text-center text-sm text-fg-muted">{t('Belum ada catatan.', 'No notes yet.')}</p>
        ) : (
          <ul className="grid gap-3">
            {items.map((n) => (
              <li key={n.id} className="rounded-md border border-line bg-surface-2 p-3">
                <p className="whitespace-pre-wrap break-words text-sm text-fg">{n.body}</p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                    {n.pinned && <Badge tone="warning" icon={Pin} size="sm">{t('Disematkan', 'Pinned')}</Badge>}
                    {n.author?.name ?? t('Staf', 'Staff')} · <span title={formatDateTime(n.created_at)}>{formatRelative(n.created_at)}</span>
                  </span>
                  <span className="flex gap-1">
                    <IconButton icon={n.pinned ? PinOff : Pin} label={n.pinned ? t('Lepas sematan', 'Unpin') : t('Sematkan', 'Pin')} variant="ghost" size="sm" onClick={() => pin.mutate(n)} />
                    {mine(n) && <IconButton icon={Pencil} label={t('Ubah catatan', 'Edit note')} variant="ghost" size="sm" onClick={() => setEditing(n)} />}
                    {mine(n) && (
                      <IconButton
                        icon={Trash2}
                        label={t('Hapus catatan', 'Delete note')}
                        variant="ghost"
                        size="sm"
                        onClick={() => void confirm({ title: t('Hapus catatan ini?', 'Delete this note?'), description: t('Catatan dihapus permanen.', 'The note is deleted permanently.'), danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(n) })}
                      />
                    )}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {editing && <EditNoteDialog url={url} userId={userId} note={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function EditNoteDialog({ url, userId, note, onClose }: { url: string; userId: number; note: NoteRow; onClose: () => void }) {
  const form = useForm({ body: note.body });
  const save = useApiMutation<{ body: string }>({ method: 'PATCH', url: `${url}/${note.id}`, invalidate: [url, `/api/admin/customers/${userId}`], errorToast: false, success: { id: 'Berhasil menyimpan catatan', en: 'Note saved successfully' } });
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={StickyNote}
      title={t('Ubah catatan', 'Edit note')}
      submitLabel={t('Simpan', 'Save')}
      submitting={form.submitting}
      submitDisabled={!form.values.body.trim()}
      onSubmit={form.handleSubmit(async (v) => { await save.mutateAsync({ body: v.body.trim() }); onClose(); })}
    >
      <FormField label={t('Catatan', 'Note')} error={form.errors.body}><Textarea rows={5} maxLength={4000} autoFocus {...form.bind('body')} /></FormField>
    </FormDialog>
  );
}
