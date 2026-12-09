import { Gauge, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  Alert, Badge, Button, Card, CardContent, CardHeader, DataTable, ErrorState, FormDialog, FormField, Input, PageHeader, PageLoader, Select, Switch, confirm, type Column,
} from '@/components/ui';
import { formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { DOMAIN_RE, EMAIL_RE, INLINE_FAILED, inlineError, outOfRange } from '../components/common';

interface Override { id: number; scope: 'mailbox' | 'domain'; target: string; per_hour: number; note: string | null }
interface PackageLimit { domain: string; per_hour: number; account_id: number; account: string }
interface Limits {
  defaults: { per_mailbox_per_hour: number; per_domain_per_hour: number; use_package_limits: boolean };
  overrides: Override[];
  package_limits: PackageLimit[];
}

const perHour = (n: number) => (n === 0 ? t('Tak terbatas', 'Unlimited') : `${formatNumber(n)} / ${t('jam', 'hour')}`);

export default function AdminLimits() {
  const q = useApi<Limits>('/api/admin/mail/limits', { staleTime: 0 });
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Override | null>(null);
  const remove = useApiMutation<Override>({
    method: 'DELETE', url: (o) => `/api/admin/mail/limits/${o.id}`, invalidate: ['/api/admin/mail/limits'],
    success: { id: 'Berhasil menghapus batas khusus', en: 'Custom limit removed successfully' },
  });

  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;

  const overrideCols: Column<Override>[] = [
    { key: 'target', header: t('Alamat / domain', 'Address / domain'), primary: true, mono: true, render: (o) => <span className="break-all font-medium">{o.target}</span> },
    { key: 'scope', header: t('Berlaku untuk', 'Applies to'), render: (o) => <Badge tone="neutral">{o.scope === 'mailbox' ? t('Kotak surat', 'Mailbox') : t('Seluruh domain', 'Whole domain')}</Badge> },
    { key: 'per_hour', header: t('Batas', 'Limit'), align: 'right', render: (o) => perHour(o.per_hour) },
    { key: 'note', header: t('Catatan', 'Note'), hideOnMobile: true, render: (o) => o.note || '—' },
  ];
  const pkgCols: Column<PackageLimit>[] = [
    { key: 'domain', header: 'Domain', primary: true, mono: true },
    { key: 'account', header: t('Akun hosting', 'Hosting account'), render: (p) => p.account },
    { key: 'per_hour', header: t('Batas dari paket', 'Package limit'), align: 'right', render: (p) => perHour(p.per_hour) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Gauge}
        title={t('Batas kirim email', 'Outbound limits')}
        description={t('Cegah satu akun yang diretas mengirim spam massal. Batas dihitung per jam untuk email yang dikirim lewat SMTP dengan login.', 'Stop one hacked account from sending mass spam. Limits are counted per hour for mail sent through authenticated SMTP.')}
        actions={<Button icon={Plus} onClick={() => setOpen(true)}>{t('Tambah batas khusus', 'Add custom limit')}</Button>}
      />

      <DefaultsCard key={JSON.stringify(d.defaults)} defaults={d.defaults} />

      <Card>
        <CardHeader title={t('Batas khusus', 'Custom limits')} description={t('Mengalahkan batas bawaan dan batas paket. Cocok untuk pelanggan yang kirim newsletter atau yang sedang diselidiki.', 'Overrides the defaults and package limits. Good for customers who send newsletters or are under investigation.')} />
        <CardContent>
          <DataTable
            rows={d.overrides}
            columns={overrideCols}
            card={false}
            pageSize={10}
            searchable
            searchText={(o) => `${o.target} ${o.note ?? ''}`}
            onRowClick={(o) => setEditing(o)}
            rowActions={(o) => [{
              label: t('Ubah batas', 'Edit limit'), icon: Pencil, onSelect: () => setEditing(o),
            }, {
              label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
              onSelect: () => void confirm({
                title: t(`Hapus batas khusus ${o.target}?`, `Remove the custom limit for ${o.target}?`),
                description: t('Batas bawaan atau batas paket akan berlaku lagi.', 'The default or package limit applies again.'),
                danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => remove.mutateAsync(o),
              }),
            }]}
            empty={{
              icon: Gauge,
              title: t('Belum ada batas khusus', 'No custom limits yet'),
              description: t('Semua akun memakai batas bawaan di atas. Tambahkan batas khusus bila perlu.', 'Every account uses the defaults above. Add a custom limit when needed.'),
              action: <Button icon={Plus} onClick={() => setOpen(true)}>{t('Tambah batas khusus', 'Add custom limit')}</Button>,
            }}
          />
        </CardContent>
      </Card>

      {d.defaults.use_package_limits && (
        <Card>
          <CardHeader title={t('Batas dari paket hosting', 'Limits from hosting packages')} description={t('Diambil dari “email per jam” di tiap paket dan berlaku untuk domain akun tersebut.', 'Taken from “emails per hour” in each package and applied to that account’s domains.')} />
          <CardContent>
            <DataTable
              rows={d.package_limits}
              columns={pkgCols}
              rowKey={(p) => p.domain}
              card={false}
              pageSize={10}
              searchable
              searchText={(p) => `${p.domain} ${p.account}`}
              rowHref={(p) => hostingPath(p.account_id, 'email')}
              empty={{ title: t('Tidak ada batas dari paket', 'No package limits'), description: t('Paket yang dipakai belum menetapkan batas email per jam.', 'The packages in use do not set an emails-per-hour limit.') }}
            />
          </CardContent>
        </Card>
      )}

      <OverrideDialog key={editing ? `edit-${editing.id}` : 'new'} open={open || !!editing} editing={editing} onOpenChange={(v) => { if (!v) { setOpen(false); setEditing(null); } }} />
    </div>
  );
}

function DefaultsCard({ defaults }: { defaults: Limits['defaults'] }) {
  const form = useForm(defaults, {
    validate: (v) => ({
      per_mailbox_per_hour: outOfRange(v.per_mailbox_per_hour, 0, 1000000),
      per_domain_per_hour: outOfRange(v.per_domain_per_hour, 0, 1000000),
    }),
  });
  // The API reports nested keys (outbound.per_mailbox_per_hour); show them under the matching field.
  const err = (k: 'per_mailbox_per_hour' | 'per_domain_per_hour') => form.errors[k] || (form.errors as Record<string, string | undefined>)[`outbound.${k}`];
  const save = useApiMutation<{ outbound: Limits['defaults'] }, unknown>({
    method: 'PUT', url: '/api/admin/mail/settings', invalidate: ['/api/admin/mail'], errorToast: false,
    success: { id: 'Berhasil menyimpan batas bawaan', en: 'Default limits saved successfully' },
  });
  return (
    <Card>
      <CardHeader title={t('Batas bawaan', 'Default limits')} description={t('Berlaku untuk semua yang tidak punya batas khusus. Isi 0 untuk tanpa batas.', 'Applies to everything without a custom limit. Enter 0 for no limit.')} />
      <CardContent>
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit(async (v) => {
          const res = await save.mutateAsync({ outbound: { per_mailbox_per_hour: Number(v.per_mailbox_per_hour), per_domain_per_hour: Number(v.per_domain_per_hour), use_package_limits: v.use_package_limits } });
          void res;
          form.reset(v);
        })}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('Per kotak surat', 'Per mailbox')} hint={t('Jumlah email maksimum per jam dari satu alamat.', 'Maximum emails per hour from one address.')} error={err('per_mailbox_per_hour')}>
              <Input type="number" min={0} max={1000000} suffix={t('/ jam', '/ hour')} {...form.bind('per_mailbox_per_hour')} />
            </FormField>
            <FormField label={t('Per domain', 'Per domain')} hint={t('Jumlah email maksimum per jam dari seluruh alamat di satu domain.', 'Maximum emails per hour from all addresses of one domain.')} error={err('per_domain_per_hour')}>
              <Input type="number" min={0} max={1000000} suffix={t('/ jam', '/ hour')} {...form.bind('per_domain_per_hour')} />
            </FormField>
          </div>
          <Switch {...form.bindCheck('use_package_limits')} label={t('Ikuti batas dari paket hosting', 'Follow hosting package limits')} description={t('Tiap paket menentukan batas per domain untuk akun yang memakainya.', 'Each package sets the per-domain limit for the accounts that use it.')} />
          <div><Button type="submit" loading={form.submitting} disabled={!form.dirty}>{t('Simpan batas bawaan', 'Save default limits')}</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}

function OverrideDialog({ open, onOpenChange, editing }: { open: boolean; onOpenChange: (v: boolean) => void; editing: Override | null }) {
  const form = useForm(
    { scope: (editing?.scope ?? 'mailbox') as 'mailbox' | 'domain', target: editing?.target ?? '', per_hour: editing?.per_hour ?? 100, note: editing?.note ?? '' },
    {
      validate: (v) => {
        const target = v.target.trim();
        return {
          target: !target
            ? { id: v.scope === 'mailbox' ? 'Isi alamat email' : 'Isi nama domain', en: v.scope === 'mailbox' ? 'Enter an email address' : 'Enter a domain name' }
            : v.scope === 'mailbox' ? !EMAIL_RE.test(target) && { id: 'Alamat email tidak valid, contoh info@contoh.id', en: 'Invalid email address, e.g. info@example.com' }
            : !DOMAIN_RE.test(target) && { id: 'Domain tidak valid, contoh contoh.id', en: 'Invalid domain, e.g. example.com' },
          per_hour: outOfRange(v.per_hour, 0, 1000000),
        };
      },
    },
  );
  const save = useApiMutation<{ scope: string; target: string; per_hour: number; note?: string }, Override>({
    method: 'PUT', url: '/api/admin/mail/limits', invalidate: ['/api/admin/mail/limits'], errorToast: false,
    success: { id: 'Berhasil menyimpan batas khusus', en: 'Custom limit saved successfully' },
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
      icon={Gauge}
      title={editing ? t('Ubah batas khusus', 'Edit custom limit') : t('Tambah batas khusus', 'Add custom limit')}
      description={editing ? editing.target : t('Jika alamat atau domain ini sudah punya batas khusus, nilainya diganti.', 'If this address or domain already has a custom limit, its value is replaced.')}
      submitLabel={t('Simpan', 'Save')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const res = await inlineError(form, 'target', () => save.mutateAsync({ scope: v.scope, target: v.target.trim().toLowerCase(), per_hour: Number(v.per_hour), note: v.note.trim() || undefined }));
        if (res === INLINE_FAILED) return;
        onOpenChange(false);
        form.reset();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Berlaku untuk', 'Applies to')} error={form.errors.scope}>
          <Select disabled={!!editing} value={form.values.scope} onChange={(e) => form.setValue('scope', e.target.value as 'mailbox' | 'domain')} options={[{ value: 'mailbox', label: t('Satu kotak surat', 'One mailbox') }, { value: 'domain', label: t('Seluruh domain', 'A whole domain') }]} />
        </FormField>
        <FormField label={form.values.scope === 'mailbox' ? t('Alamat email', 'Email address') : 'Domain'} required error={form.errors.target}>
          <Input mono autoFocus={!editing} readOnly={!!editing} placeholder={form.values.scope === 'mailbox' ? 'info@contoh.id' : 'contoh.id'} {...form.bind('target')} />
        </FormField>
        <FormField label={t('Maksimum email per jam', 'Maximum emails per hour')} hint={t('0 = tanpa batas.', '0 = no limit.')} error={form.errors.per_hour}>
          <Input type="number" min={0} max={1000000} autoFocus={!!editing} suffix={t('/ jam', '/ hour')} {...form.bind('per_hour')} />
        </FormField>
        <FormField label={t('Catatan', 'Note')} optional hint={t('Contoh: pelanggan newsletter, disetujui 2 Des.', 'Example: newsletter customer, approved 2 Dec.')} error={form.errors.note}>
          <Input {...form.bind('note')} />
        </FormField>
        <Alert tone="info" icon={false}>{t('Batas hanya berlaku untuk email yang dikirim dengan login SMTP, bukan email antar kotak surat di server ini.', 'Limits only apply to mail sent with SMTP login, not to mail between mailboxes on this server.')}</Alert>
      </div>
    </FormDialog>
  );
}
