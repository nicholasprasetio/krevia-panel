import { ArrowRight, CornerUpRight, Pencil, Plus, Trash2, Globe } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, confirm, DataTable, FormDialog, FormField, Input, PageHeader, Select, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, UsageMeter, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { hostingPath } from '@/lib/modules';
import { useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { apiErrorToField, EMAIL_RE, splitList, useEmailBase, useOverview, type Forwarder, type Overview } from '../api';

export default function Forwarders() {
  const { accountId } = useEmailBase();
  const ov = useOverview().data;
  const limitReached = !!ov && ov.forwarders.limit > 0 && ov.forwarders.used >= ov.forwarders.limit;
  const [tab, setTab] = useState('address');
  const [dialog, setDialog] = useState<{ type: 'address' | 'domain'; row?: Forwarder } | null>(null);
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={CornerUpRight}
        title={t('Penerusan Email', 'Forwarders')}
        description={t('Teruskan email yang masuk ke satu alamat atau seluruh domain ke alamat lain.', 'Send mail that arrives at one address, or a whole domain, to another address.')}
        actions={<>
          <Button variant="outline" to={hostingPath(accountId, 'email/default-address')}>{t('Alamat bawaan (catch-all)', 'Default address (catch-all)')}</Button>
          <Button icon={Plus} disabled={limitReached} onClick={() => setDialog({ type: tab === 'domain' ? 'domain' : 'address' })}>
            {tab === 'domain' ? t('Teruskan domain', 'Forward a domain') : t('Buat penerusan', 'Create forwarder')}
          </Button>
        </>}
      />
      {ov && <UsageMeter compact label={t('Penerusan terpakai', 'Forwarders used')} value={ov.forwarders.used} limit={ov.forwarders.limit} unit="count" />}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="address" icon={CornerUpRight}>{t('Per alamat', 'Per address')}</TabsTrigger>
          <TabsTrigger value="domain" icon={Globe}>{t('Seluruh domain', 'Whole domain')}</TabsTrigger>
        </TabsList>
        <TabsContent value="address" className="pt-6"><ForwarderTable type="address" onCreate={() => setDialog({ type: 'address' })} onEdit={(row) => setDialog({ type: 'address', row })} disableCreate={limitReached} /></TabsContent>
        <TabsContent value="domain" className="pt-6"><ForwarderTable type="domain" onCreate={() => setDialog({ type: 'domain' })} onEdit={(row) => setDialog({ type: 'domain', row })} disableCreate={limitReached} /></TabsContent>
      </Tabs>
      <ForwarderDialog state={dialog} onClose={() => setDialog(null)} overview={ov} />
    </div>
  );
}

function ForwarderTable({ type, onCreate, onEdit, disableCreate }: { type: 'address' | 'domain'; onCreate: () => void; onEdit: (f: Forwarder) => void; disableCreate: boolean }) {
  const { base, accountId } = useEmailBase();
  const list = useListQuery<Forwarder>(`${base}/forwarders`, { perPage: 20, type });
  const del = useApiMutation<Forwarder>({
    method: 'DELETE',
    url: (f) => `${base}/forwarders/${f.id}`,
    invalidate: [base, `/api/accounts/${accountId}`],
    success: { id: 'Berhasil menghapus penerusan', en: 'Forwarder deleted' },
  });
  const columns: Column<Forwarder>[] = [
    { key: 'source', header: type === 'domain' ? t('Domain asal', 'From domain') : t('Alamat asal', 'From address'), primary: true, render: (f) => <span className="font-medium">{type === 'domain' ? f.domain : f.source}</span> },
    {
      key: 'dest', header: t('Diteruskan ke', 'Forwarded to'),
      render: (f) => f.type === 'domain' ? (
        <span className="inline-flex items-center gap-2"><ArrowRight className="size-4 text-fg-subtle" aria-hidden />{f.target_domain}</span>
      ) : (
        <div className="flex flex-wrap items-center gap-1">
          {f.destinations.slice(0, 3).map((d) => <Badge key={d} tone="neutral" size="sm">{d}</Badge>)}
          {f.destinations.length > 3 && <Badge tone="primary" size="sm">+{f.destinations.length - 3}</Badge>}
        </div>
      ),
    },
  ];
  return (
    <DataTable
      list={list}
      columns={columns}
      searchable
      searchPlaceholder={t('Cari penerusan…', 'Search forwarders…')}
      onRowClick={onEdit}
      rowActions={(f) => [
        { label: t('Ubah tujuan', 'Edit destination'), icon: Pencil, onSelect: () => onEdit(f) },
        {
          label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
          onSelect: () => void confirm({
            title: t(`Hapus penerusan ${f.source}?`, `Delete forwarder ${f.source}?`),
            description: t('Email ke alamat ini tidak diteruskan lagi.', 'Mail to this address will no longer be forwarded.'),
            danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(f),
          }),
        },
      ]}
      empty={{
        icon: CornerUpRight,
        title: type === 'domain' ? t('Belum ada penerusan domain', 'No domain forwarders yet') : t('Belum ada penerusan', 'No forwarders yet'),
        description: type === 'domain'
          ? t('Berguna saat Anda ganti nama domain: semua email ke domain lama otomatis sampai ke domain baru.', 'Handy when you rename a domain: all mail to the old domain reaches the new one.')
          : t('Contoh: support@domainanda.id diteruskan ke Gmail Anda dan rekan kerja sekaligus.', 'Example: support@yourdomain.id goes to your Gmail and a colleague at once.'),
        action: <Button icon={Plus} disabled={disableCreate} onClick={onCreate}>{type === 'domain' ? t('Teruskan domain', 'Forward a domain') : t('Buat penerusan', 'Create forwarder')}</Button>,
      }}
    />
  );
}

function ForwarderDialog({ state, onClose, overview }: { state: { type: 'address' | 'domain'; row?: Forwarder } | null; onClose: () => void; overview?: Overview }) {
  if (!state) return null;
  return <ForwarderForm key={`${state.type}-${state.row?.id ?? 'new'}`} state={state} onClose={onClose} overview={overview} />;
}

function ForwarderForm({ state, onClose, overview }: { state: { type: 'address' | 'domain'; row?: Forwarder }; onClose: () => void; overview?: Overview }) {
  const { base, accountId } = useEmailBase();
  const { type, row } = state;
  const domains = overview?.domains ?? [];
  const form = useForm(
    { local: row?.local ?? '', domain: row?.domain ?? domains[0]?.domain ?? '', destinations: row?.destinations.join('\n') ?? '', target_domain: row?.target_domain ?? '' },
    {
      validate: (v) => {
        if (type === 'domain') return { target_domain: !v.target_domain.trim() && { id: 'Isi domain tujuan', en: 'Enter the target domain' } };
        const list = splitList(v.destinations);
        return {
          local: !row && !v.local.trim() && { id: 'Isi nama alamat', en: 'Enter the address name' },
          destinations: list.length === 0 ? { id: 'Isi minimal satu alamat tujuan', en: 'Enter at least one destination' }
            : list.length > 20 ? { id: 'Maksimal 20 alamat tujuan', en: 'At most 20 destinations' }
            : list.find((x) => !EMAIL_RE.test(x)) ? { id: `"${list.find((x) => !EMAIL_RE.test(x))}" bukan alamat email yang valid`, en: `"${list.find((x) => !EMAIL_RE.test(x))}" is not a valid email address` } : false,
        };
      },
    },
  );
  const save = useApiMutation({
    method: row ? 'PUT' : 'POST',
    url: row ? `${base}/forwarders/${row.id}` : `${base}/forwarders`,
    invalidate: [base, `/api/accounts/${accountId}`],
    errorToast: false,
    success: row ? { id: 'Berhasil menyimpan penerusan', en: 'Forwarder saved' } : { id: 'Berhasil membuat penerusan', en: 'Forwarder created' },
  });
  const isDomain = type === 'domain';
  return (
    <FormDialog
      open
      onOpenChange={(v) => { if (!v) onClose(); }}
      icon={isDomain ? Globe : CornerUpRight}
      title={row ? t('Ubah penerusan', 'Edit forwarder') : isDomain ? t('Teruskan seluruh domain', 'Forward a whole domain') : t('Buat penerusan', 'Create forwarder')}
      description={isDomain
        ? t('Semua email ke domain ini diteruskan ke alamat yang sama di domain tujuan.', 'All mail to this domain goes to the same address at the target domain.')
        : t('Email ke alamat ini akan dikirim ulang ke semua alamat tujuan.', 'Mail to this address is re-sent to every destination.')}
      submitLabel={row ? t('Simpan', 'Save') : t('Buat', 'Create')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        try {
          if (isDomain) await save.mutateAsync(row ? { target_domain: v.target_domain.trim() } : { type: 'domain', domain: v.domain, target_domain: v.target_domain.trim() });
          else await save.mutateAsync(row ? { destinations: splitList(v.destinations) } : { type: 'address', local: v.local.trim().toLowerCase(), domain: v.domain, destinations: splitList(v.destinations) });
        } catch (e) {
          // 409 = address/domain already taken, 400 without fields = forwarding loop.
          if (apiErrorToField(e, [409], (m) => form.setError(isDomain ? 'domain' : row ? 'destinations' : 'local', m))) return;
          if (apiErrorToField(e, [400], (m) => form.setError(isDomain ? 'target_domain' : 'destinations', m))) return;
          throw e;
        }
        onClose();
      })}
    >
      <div className="grid gap-4">
        {row ? (
          <FormField label={isDomain ? t('Domain asal', 'From domain') : t('Alamat asal', 'From address')}><Input value={isDomain ? row.domain : row.source} readOnly /></FormField>
        ) : isDomain ? (
          <FormField label={t('Domain asal', 'From domain')} error={form.errors.domain}>
            <Select value={form.values.domain} onChange={(e) => form.setValue('domain', e.target.value)} options={domains.map((d) => ({ value: d.domain, label: d.domain }))} />
          </FormField>
        ) : (
          <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
            <FormField label={t('Alamat asal', 'From address')} error={form.errors.local} required>
              <Input autoFocus placeholder="support" suffix="@" autoCapitalize="none" spellCheck={false} {...form.bind('local')} />
            </FormField>
            <FormField label={t('Domain', 'Domain')} error={form.errors.domain}>
              <Select value={form.values.domain} onChange={(e) => form.setValue('domain', e.target.value)} options={domains.map((d) => ({ value: d.domain, label: d.domain }))} />
            </FormField>
          </div>
        )}
        {isDomain ? (
          <FormField label={t('Domain tujuan', 'Target domain')} error={form.errors.target_domain} hint={t('Contoh: tokokopi.id', 'Example: tokokopi.id')} required>
            <Input placeholder="tokokopi.id" autoCapitalize="none" spellCheck={false} {...form.bind('target_domain')} />
          </FormField>
        ) : (
          <FormField label={t('Teruskan ke', 'Forward to')} error={form.errors.destinations} hint={t('Satu alamat per baris (maksimal 20). Boleh alamat di luar domain Anda.', 'One address per line (up to 20). Outside addresses are fine.')} required>
            <Textarea rows={4} placeholder={'cs@domainanda.id\nbudi@example.com'} {...form.bind('destinations')} />
          </FormField>
        )}
      </div>
    </FormDialog>
  );
}
