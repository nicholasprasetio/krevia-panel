import { Globe2, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, confirm, DataTable, ErrorState, FormDialog, FormField, Input, PageHeader, PageLoader, UsageMeter, type Column } from '@/components/ui';
import { formatDate } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { dbBase, enabledEngines, ENGINE_LABEL, useDbMeta, type Engine, type RemoteHost, type RemoteResponse } from '../api';
import { ConnectionInfo, EngineSwitch, inlineApiError, NoEngineAlert, useEngineParam } from '../components/common';

const KIND: Record<string, { id: string; en: string }> = {
  ip: { id: 'Alamat IP', en: 'IP address' },
  cidr: { id: 'Rentang IP', en: 'IP range' },
  wildcard: { id: 'Pola', en: 'Pattern' },
  hostname: { id: 'Nama host', en: 'Hostname' },
  any: { id: 'Semua alamat', en: 'Any address' },
};

export default function RemoteAccess() {
  const accountId = useAccountId();
  const metaQ = useDbMeta(accountId);
  const meta = metaQ.data;
  const engines = enabledEngines(meta);
  const [engine, setEngine] = useEngineParam(engines);
  const base = dbBase(accountId);
  const q = useApi<RemoteResponse>(meta ? `${base}/remote` : null, { params: { engine } });
  const [open, setOpen] = useState(false);
  const del = useApiMutation<RemoteHost>({ method: 'DELETE', url: (h) => `${base}/remote/${h.id}`, invalidate: [`${base}/remote`], success: { id: 'Berhasil menghapus host', en: 'Host removed' } });

  if (metaQ.isLoading) return <PageLoader />;
  if (metaQ.error || !meta) return <ErrorState error={metaQ.error} onRetry={metaQ.refetch} />;
  if (!engines.length) return <div className="grid gap-6"><PageHeader title={t('Akses jarak jauh', 'Remote access')} /><NoEngineAlert /></div>;

  const data = q.data;
  const full = !!data && data.items.length >= data.max_hosts;
  const canAdd = !!data?.allowed && !full;

  const columns: Column<RemoteHost>[] = [
    { key: 'host', header: t('Alamat yang diizinkan', 'Allowed address'), primary: true, mono: true, render: (h) => <span className="font-medium">{h.host}</span> },
    { key: 'kind', header: t('Jenis', 'Type'), hideOnMobile: true, render: (h) => <Badge tone={h.kind === 'any' ? 'warning' : 'neutral'} size="sm">{KIND[h.kind] ? t(KIND[h.kind]!.id, KIND[h.kind]!.en) : h.kind}</Badge> },
    { key: 'note', header: t('Catatan', 'Note'), render: (h) => h.note || <span className="text-fg-subtle">-</span> },
    { key: 'created_at', header: t('Ditambahkan', 'Added'), hideBelowLg: true, render: (h) => formatDate(h.created_at) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Globe2}
        title={t('Akses jarak jauh', 'Remote access')}
        description={t('Izinkan komputer atau server lain terhubung langsung ke database Anda, misalnya dari aplikasi desktop atau server lain.', 'Allow other computers or servers to connect straight to your databases, for example from a desktop app or another server.')}
        actions={<Button icon={Plus} disabled={!canAdd} onClick={() => setOpen(true)}>{t('Tambah host', 'Add host')}</Button>}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <EngineSwitch engines={engines} value={engine} onChange={setEngine} />
        {data && <div className="w-full sm:w-64"><UsageMeter compact label={t('Host terdaftar', 'Hosts registered')} value={data.items.length} limit={data.max_hosts} unit="count" /></div>}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : (
        <>
          {data && !data.allowed && (
            <Alert tone="warning" title={t('Akses jarak jauh dimatikan oleh penyedia hosting', 'Remote access is turned off by your hosting provider')}>
              {t('Database hanya bisa diakses dari website di server ini (localhost).', 'Databases can only be reached from sites on this server (localhost).')}
            </Alert>
          )}
          {data && data.allowed && full && <Alert tone="info">{t(`Batas ${data.max_hosts} host tercapai. Hapus host yang tidak dipakai untuk menambah yang baru.`, `The limit of ${data.max_hosts} hosts is reached. Remove an unused host to add a new one.`)}</Alert>}
          <Alert tone="info" title={t('localhost selalu diizinkan', 'localhost is always allowed')}>
            {t('Website di server ini sudah bisa terhubung tanpa pengaturan tambahan. Daftar di bawah hanya untuk koneksi dari luar server.', 'Sites on this server can already connect without extra setup. The list below is only for connections from outside the server.')}
          </Alert>
          <DataTable
            rows={data?.items ?? []}
            loading={q.isLoading}
            columns={columns}
            hidePagination
            rowActions={(h) => [
              { label: t('Hapus host', 'Remove host'), icon: Trash2, danger: true, onSelect: () => void confirm({
                title: t(`Hapus ${h.host}?`, `Remove ${h.host}?`),
                description: t('Alamat ini tidak bisa lagi terhubung ke database Anda dari luar server.', 'This address can no longer connect to your databases from outside the server.'),
                danger: true, confirmLabel: t('Hapus', 'Remove'), onConfirm: () => del.mutateAsync(h),
              }) },
            ]}
            empty={{
              icon: Globe2,
              title: t(`Belum ada host untuk ${ENGINE_LABEL[engine]}`, `No hosts for ${ENGINE_LABEL[engine]} yet`),
              description: t('Tambahkan alamat IP komputer atau server yang boleh terhubung. Berlaku untuk semua pengguna database jenis ini.', 'Add the IP address of the computer or server that may connect. Applies to every user of this database engine.'),
              action: canAdd ? <Button icon={Plus} onClick={() => setOpen(true)}>{t('Tambah host', 'Add host')}</Button> : undefined,
            }}
          />
          {data && (
            <Card>
              <CardHeader title={t('Data koneksi dari luar', 'Connecting from outside')} description={t('Gunakan data ini di aplikasi klien Anda setelah IP-nya diizinkan.', 'Use these in your client app once its IP is allowed.')} />
              <CardContent><ConnectionInfo engine={engine} connection={data.connection[engine]} /></CardContent>
            </Card>
          )}
        </>
      )}
      <AddHostDialog accountId={accountId} engine={engine} open={open} onOpenChange={setOpen} allowAny={!!data?.allow_any_host} />
    </div>
  );
}

function AddHostDialog({ accountId, engine, open, onOpenChange, allowAny }: { accountId: number; engine: Engine; open: boolean; onOpenChange: (v: boolean) => void; allowAny: boolean }) {
  const base = dbBase(accountId);
  const form = useForm({ host: '', note: '' }, { validate: (v) => ({ host: !v.host.trim() && { id: 'Wajib diisi', en: 'Required' } }) });
  const add = useApiMutation<any>({ url: `${base}/remote`, invalidate: [`${base}/remote`], errorToast: false, success: { id: 'Berhasil menambah host', en: 'Host added' } });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
      icon={Globe2}
      title={t(`Izinkan host baru (${ENGINE_LABEL[engine]})`, `Allow a new host (${ENGINE_LABEL[engine]})`)}
      description={t('Alamat ini akan bisa mencoba masuk memakai pengguna database Anda. Hanya tambahkan alamat yang Anda percaya.', 'This address will be able to try signing in with your database users. Only add addresses you trust.')}
      submitLabel={t('Tambah host', 'Add host')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        try { await add.mutateAsync({ engine, host: v.host.trim(), note: v.note.trim() || undefined }); } catch (e) { return inlineApiError(e, [400, 409], (m) => form.setError('host', m)); }
        onOpenChange(false);
        form.reset();
      })}
    >
      <div className="grid gap-4">
        <FormField
          label={t('Alamat IP atau host', 'IP address or host')}
          error={form.errors.host}
          required
          hint={allowAny
            ? t('Contoh: 203.0.113.7, 203.0.113.0/24, 192.168.%, db.kantor.example, atau % untuk semua.', 'Examples: 203.0.113.7, 203.0.113.0/24, 192.168.%, db.office.example, or % for any.')
            : t('Contoh: 203.0.113.7, 203.0.113.0/24, 192.168.%, atau db.kantor.example.', 'Examples: 203.0.113.7, 203.0.113.0/24, 192.168.%, or db.office.example.')}
        >
          <Input mono autoFocus placeholder="203.0.113.7" {...form.bind('host')} />
        </FormField>
        <FormField label={t('Catatan', 'Note')} optional error={form.errors.note} hint={t('Contoh: Kantor Jakarta.', 'Example: Jakarta office.')}>
          <Input maxLength={100} {...form.bind('note')} />
        </FormField>
      </div>
    </FormDialog>
  );
}
