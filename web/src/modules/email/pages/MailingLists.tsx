import { Plus, Trash2, Users } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Badge, Button, confirm, DataTable, FormDialog, FormField, Input, PageHeader, RadioGroup, Select, Textarea, UsageMeter, type Column } from '@/components/ui';
import { formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath } from '@/lib/modules';
import { useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { apiErrorToField, EMAIL_RE, parseMembers, useEmailBase, useOverview, type MailingList, type Overview } from '../api';

export const policyLabel = (p: string) => p === 'anyone' ? t('Siapa saja', 'Anyone') : p === 'owner' ? t('Hanya pemilik', 'Owner only') : t('Hanya anggota', 'Members only');

export default function MailingLists() {
  const { base, accountId } = useEmailBase();
  const ov = useOverview().data;
  const list = useListQuery<MailingList>(`${base}/lists`, { perPage: 20 });
  const [creating, setCreating] = useState(false);
  const nav = useNavigate();
  const limitReached = !!ov && ov.lists.limit > 0 && ov.lists.used >= ov.lists.limit;
  const del = useApiMutation<MailingList>({ method: 'DELETE', url: (l) => `${base}/lists/${l.id}`, invalidate: [base, `/api/accounts/${accountId}`], success: { id: 'Berhasil menghapus milis', en: 'Mailing list deleted' } });
  const columns: Column<MailingList>[] = [
    {
      key: 'address', header: t('Alamat milis', 'List address'), primary: true,
      render: (l) => <div><div className="font-medium">{l.address}</div>{l.title && <div className="text-xs text-fg-muted">{l.title}</div>}</div>,
    },
    { key: 'members_count', header: t('Anggota', 'Members'), align: 'right', render: (l) => formatNumber(l.members_count) },
    { key: 'post_policy', header: t('Yang boleh kirim', 'Who can post'), hideOnMobile: true, render: (l) => policyLabel(l.post_policy) },
    {
      key: 'enabled', header: t('Status', 'Status'),
      render: (l) => <Badge tone={l.enabled ? (l.members_count > 0 ? 'success' : 'warning') : 'neutral'} dot size="sm">{!l.enabled ? t('Nonaktif', 'Off') : l.members_count > 0 ? t('Aktif', 'Active') : t('Belum ada anggota', 'No members')}</Badge>,
    },
  ];
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Users}
        title={t('Milis', 'Mailing Lists')}
        description={t('Satu alamat untuk banyak penerima, cocok untuk buletin, tim, atau pelanggan setia.', 'One address for many recipients. Great for newsletters, teams or loyal customers.')}
        actions={<Button icon={Plus} disabled={limitReached} onClick={() => setCreating(true)}>{t('Buat milis', 'Create list')}</Button>}
      />
      {ov && <UsageMeter compact label={t('Milis terpakai', 'Lists used')} value={ov.lists.used} limit={ov.lists.limit} unit="count" />}
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari milis…', 'Search lists…')}
        rowHref={(l) => hostingPath(accountId, `email/lists/${l.id}`)}
        rowActions={(l) => [
          { label: t('Kelola anggota', 'Manage members'), icon: Users, onSelect: () => nav(hostingPath(accountId, `email/lists/${l.id}`)) },
          {
            label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
            onSelect: () => void confirm({
              title: t(`Hapus milis ${l.address}?`, `Delete list ${l.address}?`),
              description: t(`Daftar ${l.members_count} anggota ikut terhapus dan tidak bisa dikembalikan.`, `The list of ${l.members_count} members is deleted too and cannot be recovered.`),
              danger: true, confirmLabel: t('Hapus', 'Delete'), typeToConfirm: l.address, onConfirm: () => del.mutateAsync(l),
            }),
          },
        ]}
        empty={{
          icon: Users,
          title: t('Belum ada milis', 'No mailing lists yet'),
          description: t('Kirim satu email ke pelanggan@domainanda.id dan semua anggota menerimanya.', 'Send one email to customers@yourdomain.id and every member receives it.'),
          action: <Button icon={Plus} disabled={limitReached} onClick={() => setCreating(true)}>{t('Buat milis', 'Create list')}</Button>,
        }}
      />
      {creating && <CreateList overview={ov} onClose={() => setCreating(false)} onCreated={(id) => nav(hostingPath(accountId, `email/lists/${id}`))} />}
    </div>
  );
}

function CreateList({ overview, onClose, onCreated }: { overview?: Overview; onClose: () => void; onCreated: (id: number) => void }) {
  const { base, accountId } = useEmailBase();
  const domains = overview?.domains ?? [];
  const form = useForm(
    { local: '', domain: domains[0]?.domain ?? '', owner_email: '', title: '', post_policy: 'members', reply_to: 'list', subject_prefix: '', members: '' },
    {
      validate: (v) => {
        const m = parseMembers(v.members);
        return {
          local: !v.local.trim() && { id: 'Isi nama alamat milis', en: 'Enter the list address name' },
          owner_email: !EMAIL_RE.test(v.owner_email.trim()) && { id: 'Isi alamat email pemilik yang valid', en: 'Enter a valid owner email' },
          members: m.length > 500 ? { id: 'Maksimal 500 anggota', en: 'At most 500 members' } : m.find((x) => !EMAIL_RE.test(x.email)) && { id: 'Ada alamat anggota yang tidak valid', en: 'Some member addresses are not valid' },
        };
      },
    },
  );
  const create = useApiMutation<unknown, MailingList>({ url: `${base}/lists`, invalidate: [base, `/api/accounts/${accountId}`], errorToast: false, success: { id: 'Berhasil membuat milis', en: 'Mailing list created' } });
  return (
    <FormDialog
      open
      onOpenChange={(v) => { if (!v) onClose(); }}
      icon={Users}
      size="lg"
      title={t('Buat milis', 'Create mailing list')}
      submitLabel={t('Buat milis', 'Create list')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        let res: MailingList;
        try {
          res = await create.mutateAsync({
          local: v.local.trim().toLowerCase(), domain: v.domain, owner_email: v.owner_email.trim(), title: v.title.trim() || undefined,
          post_policy: v.post_policy, reply_to: v.reply_to, subject_prefix: v.subject_prefix.trim() || undefined,
          members: parseMembers(v.members),
          });
        } catch (e) {
          if (apiErrorToField(e, [409], (m) => form.setError('local', m))) return;
          throw e;
        }
        onClose();
        onCreated(res.id);
      })}
    >
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <FormField label={t('Alamat milis', 'List address')} error={form.errors.local} required>
            <Input autoFocus placeholder="pelanggan" suffix="@" autoCapitalize="none" spellCheck={false} {...form.bind('local')} />
          </FormField>
          <FormField label={t('Domain', 'Domain')} error={form.errors.domain}>
            <Select value={form.values.domain} onChange={(e) => form.setValue('domain', e.target.value)} options={domains.map((d) => ({ value: d.domain, label: d.domain }))} />
          </FormField>
        </div>
        <FormField label={t('Email pemilik', 'Owner email')} error={form.errors.owner_email} hint={t('Pengelola milis. Pesan ke alamat -owner dikirim ke sini.', 'The list manager. Mail to the -owner address goes here.')} required>
          <Input type="email" placeholder="admin@domainanda.id" {...form.bind('owner_email')} />
        </FormField>
        <FormField label={t('Nama milis', 'List name')} error={form.errors.title} optional><Input placeholder={t('Info Pelanggan', 'Customer updates')} {...form.bind('title')} /></FormField>
        <FormField label={t('Siapa yang boleh mengirim?', 'Who can post?')}>
          <RadioGroup value={form.values.post_policy} onValueChange={(v) => form.setValue('post_policy', v)}
            options={[
              { value: 'members', label: t('Hanya anggota', 'Members only'), description: t('Paling aman, mencegah spam dari luar.', 'Safest, keeps outside spam out.') },
              { value: 'owner', label: t('Hanya pemilik', 'Owner only'), description: t('Cocok untuk buletin satu arah.', 'Good for one-way newsletters.') },
              { value: 'anyone', label: t('Siapa saja', 'Anyone'), description: t('Terbuka, tetapi rawan spam.', 'Open, but prone to spam.') },
            ]} />
        </FormField>
        <FormField label={t('Anggota awal', 'Initial members')} error={form.errors.members} optional hint={t('Satu per baris: email atau "email, Nama". Bisa ditambah nanti.', 'One per line: email or "email, Name". You can add more later.')}>
          <Textarea rows={4} placeholder={'siti@example.com, Siti\nbudi@example.net'} {...form.bind('members')} />
        </FormField>
      </div>
    </FormDialog>
  );
}
