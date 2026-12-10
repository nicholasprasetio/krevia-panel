import { Plus, Trash2, UserMinus, Users } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Alert, Badge, Button, Card, CardContent, CardHeader, confirm, DataTable, ErrorState, FormDialog, FormField, Input, KeyValueList, PageHeader, PageLoader, RadioGroup, Switch, Textarea, type Column } from '@/components/ui';
import { formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath } from '@/lib/modules';
import { invalidate, useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { EMAIL_RE, parseMembers, useEmailBase, type ListMember, type MailingList } from '../api';
import { policyLabel } from './MailingLists';

export default function ListDetail() {
  const { base, accountId } = useEmailBase();
  const { listId } = useParams();
  const url = `${base}/lists/${listId}`;
  const [deleted, setDeleted] = useState(false);
  const q = useApi<MailingList>(deleted ? null : url);
  const nav = useNavigate();
  const [adding, setAdding] = useState(false);
  // No automatic invalidation: refetching this (now deleted) list before leaving the page would 404.
  const del = useApiMutation<MailingList>({ method: 'DELETE', url, success: { id: 'Berhasil menghapus milis', en: 'Mailing list deleted' } });
  if (q.isLoading || deleted) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const l = q.data;
  return (
    <div className="grid gap-6">
      <PageHeader
        back={{ to: hostingPath(accountId, 'email/lists'), label: t('Semua milis', 'All lists') }}
        icon={Users}
        title={l.address}
        description={l.title || undefined}
        badge={<Badge tone={l.enabled ? 'success' : 'neutral'} dot>{l.enabled ? t('Aktif', 'Active') : t('Nonaktif', 'Off')}</Badge>}
        actions={<>
          <Button variant="danger-outline" icon={Trash2} onClick={() => void confirm({
            title: t(`Hapus milis ${l.address}?`, `Delete list ${l.address}?`),
            description: t('Semua anggota ikut terhapus dan tidak bisa dikembalikan.', 'All members are removed too and this cannot be undone.'),
            danger: true, confirmLabel: t('Hapus milis', 'Delete list'), typeToConfirm: l.address,
            onConfirm: async () => {
              await del.mutateAsync(l);
              setDeleted(true);
              nav(hostingPath(accountId, 'email/lists'));
              setTimeout(() => void invalidate(base, `/api/accounts/${accountId}`), 50);
            },
          })}>{t('Hapus milis', 'Delete list')}</Button>
          <Button icon={Plus} onClick={() => setAdding(true)}>{t('Tambah anggota', 'Add members')}</Button>
        </>}
      />
      {!l.enabled && <Alert tone="warning">{t('Milis nonaktif: email yang masuk dibuang dan tidak diteruskan ke anggota.', 'The list is off: incoming mail is discarded and not sent to members.')}</Alert>}
      {l.enabled && l.members_count === 0 && <Alert tone="warning">{t('Milis belum punya anggota, jadi email yang masuk dibuang. Tambahkan anggota dulu.', 'The list has no members yet, so incoming mail is discarded. Add members first.')}</Alert>}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Members list={l} base={base} adding={adding} setAdding={setAdding} />
        <div className="grid content-start gap-6">
          <SettingsCard key={l.id} list={l} url={url} base={base} />
          <Card>
            <CardHeader title={t('Ringkasan', 'Summary')} />
            <CardContent>
              <KeyValueList dense items={[
                { label: t('Alamat pemilik', 'Owner address'), value: `${l.local}-owner@${l.domain}`, copy: `${l.local}-owner@${l.domain}`, mono: true },
                { label: t('Anggota', 'Members'), value: formatNumber(l.members_count) },
                { label: t('Yang boleh kirim', 'Who can post'), value: policyLabel(l.post_policy) },
              ]} />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function Members({ list, base, adding, setAdding }: { list: MailingList; base: string; adding: boolean; setAdding: (v: boolean) => void }) {
  const { accountId } = useEmailBase();
  const murl = `${base}/lists/${list.id}/members`;
  const q = useListQuery<ListMember>(murl, { perPage: 20 });
  const remove = useApiMutation<ListMember>({ method: 'DELETE', url: (m) => `${murl}/${m.id}`, invalidate: [base, `/api/accounts/${accountId}`], success: { id: 'Berhasil mengeluarkan anggota', en: 'Member removed' } });
  const columns: Column<ListMember>[] = [
    { key: 'email', header: t('Email', 'Email'), primary: true, render: (m) => <span className="font-medium">{m.email}</span> },
    { key: 'name', header: t('Nama', 'Name'), render: (m) => m.name || <span className="text-fg-subtle">—</span> },
  ];
  return (
    <div className="grid min-w-0 content-start gap-4">
      <DataTable list={q} columns={columns} searchable searchPlaceholder={t('Cari anggota…', 'Search members…')} caption={t('Anggota milis', 'List members')}
        rowActions={(m) => [{
          label: t('Keluarkan dari milis', 'Remove from list'), icon: UserMinus, danger: true,
          onSelect: () => void confirm({
            title: t(`Keluarkan ${m.email}?`, `Remove ${m.email}?`), description: t('Orang ini tidak lagi menerima email dari milis.', 'This person will stop receiving list mail.'), danger: true, confirmLabel: t('Keluarkan', 'Remove'), onConfirm: () => remove.mutateAsync(m),
          }),
        }]}
        empty={{ icon: Users, title: t('Belum ada anggota', 'No members yet'), description: t('Tempel daftar email sekaligus, satu per baris.', 'Paste a list of emails at once, one per line.'), action: <Button icon={Plus} onClick={() => setAdding(true)}>{t('Tambah anggota', 'Add members')}</Button> }} />
      {adding && <AddMembers url={murl} base={base} accountId={accountId} onClose={() => setAdding(false)} />}
    </div>
  );
}

function AddMembers({ url, base, accountId, onClose }: { url: string; base: string; accountId: number; onClose: () => void }) {
  const form = useForm({ text: '' }, {
    validate: (v) => {
      const m = parseMembers(v.text);
      return { text: m.length === 0 ? { id: 'Isi minimal satu alamat email', en: 'Enter at least one email address' } : m.length > 500 ? { id: 'Maksimal 500 anggota sekali tambah', en: 'At most 500 members at a time' } : m.find((x) => !EMAIL_RE.test(x.email)) && { id: 'Ada alamat yang tidak valid', en: 'Some addresses are not valid' } };
    },
  });
  const add = useApiMutation<unknown, { added: number; skipped: number; total: number }>({
    url, invalidate: [base, `/api/accounts/${accountId}`], errorToast: false,
    success: (r) => ({ id: `Berhasil menambah ${r.added} anggota${r.skipped ? ` (${r.skipped} sudah ada)` : ''}`, en: `Added ${r.added} member(s)${r.skipped ? ` (${r.skipped} already on the list)` : ''}` }),
  });
  const count = parseMembers(form.values.text).length;
  return (
    <FormDialog open onOpenChange={(v) => { if (!v) onClose(); }} icon={Users} title={t('Tambah anggota', 'Add members')} submitLabel={count ? t(`Tambah ${count} anggota`, `Add ${count} member(s)`) : t('Tambah', 'Add')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => { await add.mutateAsync({ members: parseMembers(v.text) }); onClose(); })}>
      <FormField label={t('Daftar email', 'Email list')} error={form.errors.text} hint={t('Satu per baris: email atau "email, Nama". Duplikat dilewati otomatis.', 'One per line: email or "email, Name". Duplicates are skipped.')}>
        <Textarea autoFocus rows={8} mono placeholder={'siti@example.com, Siti\nbudi@example.net'} {...form.bind('text')} />
      </FormField>
    </FormDialog>
  );
}

function SettingsCard({ list, url, base }: { list: MailingList; url: string; base: string }) {
  const { accountId } = useEmailBase();
  const form = useForm({ title: list.title ?? '', description: list.description ?? '', owner_email: list.owner_email, post_policy: list.post_policy as string, reply_to: list.reply_to as string, subject_prefix: list.subject_prefix ?? '', enabled: list.enabled }, {
    validate: (v) => ({ owner_email: !EMAIL_RE.test(v.owner_email.trim()) && { id: 'Isi alamat email pemilik yang valid', en: 'Enter a valid owner email' } }),
  });
  const save = useApiMutation({ method: 'PATCH', url, invalidate: [base, `/api/accounts/${accountId}`], errorToast: false, success: { id: 'Berhasil menyimpan pengaturan milis', en: 'List settings saved' } });
  return (
    <Card>
      <CardHeader title={t('Pengaturan milis', 'List settings')} />
      <CardContent className="grid gap-4">
        <Switch {...form.bindCheck('enabled')} label={t('Milis aktif', 'List enabled')} />
        <FormField label={t('Nama milis', 'List name')} error={form.errors.title} optional><Input {...form.bind('title')} /></FormField>
        <FormField label={t('Deskripsi', 'Description')} error={form.errors.description} optional><Textarea rows={2} {...form.bind('description')} /></FormField>
        <FormField label={t('Email pemilik', 'Owner email')} error={form.errors.owner_email}><Input type="email" {...form.bind('owner_email')} /></FormField>
        <FormField label={t('Yang boleh mengirim', 'Who can post')}>
          <RadioGroup value={form.values.post_policy} onValueChange={(v) => form.setValue('post_policy', v)}
            options={[{ value: 'members', label: t('Hanya anggota', 'Members only') }, { value: 'owner', label: t('Hanya pemilik', 'Owner only') }, { value: 'anyone', label: t('Siapa saja', 'Anyone') }]} />
        </FormField>
        <FormField label={t('Saat anggota membalas', 'When a member replies')}>
          <RadioGroup value={form.values.reply_to} onValueChange={(v) => form.setValue('reply_to', v)}
            options={[{ value: 'list', label: t('Balasan ke seluruh milis', 'Reply goes to the whole list') }, { value: 'sender', label: t('Balasan hanya ke pengirim', 'Reply goes to the sender only') }]} />
        </FormField>
        <FormField label={t('Awalan subjek', 'Subject prefix')} error={form.errors.subject_prefix} optional hint={form.values.subject_prefix ? `[${form.values.subject_prefix}] …` : t('Contoh: Pelanggan → [Pelanggan] Judul email', 'Example: Customers → [Customers] Subject')}><Input {...form.bind('subject_prefix')} /></FormField>
        <Button loading={form.submitting} disabled={!form.dirty} onClick={form.handleSubmit(async (v) => {
          await save.mutateAsync({ title: v.title.trim(), description: v.description.trim(), owner_email: v.owner_email.trim(), post_policy: v.post_policy, reply_to: v.reply_to, subject_prefix: v.subject_prefix.trim(), enabled: v.enabled });
          form.reset(v);
        })}>{t('Simpan pengaturan', 'Save settings')}</Button>
      </CardContent>
    </Card>
  );
}
