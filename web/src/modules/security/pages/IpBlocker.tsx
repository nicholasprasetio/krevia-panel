import { Ban, Plus, ShieldOff, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button, confirm, DataTable, FormDialog, FormField, Input, PageHeader, UsageMeter, type Column } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { api } from '@/lib/api';
import { invalidate, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { safe } from '../api';

interface BlockedIp { id: number; ip: string; note: string | null; created_by: string | number | null; created_at: string }

export default function IpBlocker() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/security/blocked-ips`;
  const list = useListQuery<BlockedIp>(base, { perPage: 20, sort: 'created_at', order: 'desc' });
  const [open, setOpen] = useState(false);
  const limit = (list.data as { limit?: number } | undefined)?.limit ?? 1000;
  const refresh = () => invalidate(base, `/api/accounts/${accountId}/security/overview`, `/api/accounts/${accountId}`);

  const del = useApiMutation<BlockedIp>({ method: 'DELETE', url: (r) => `${base}/${r.id}`, invalidate: [base, `/api/accounts/${accountId}/security/overview`, `/api/accounts/${accountId}`], success: { id: 'Berhasil membuka blokir IP', en: 'IP unblocked successfully' } });

  const columns: Column<BlockedIp>[] = [
    { key: 'ip', header: t('Alamat IP', 'IP address'), sortable: true, primary: true, mono: true },
    { key: 'note', header: t('Catatan', 'Note'), sortable: true, render: (r) => r.note || <span className="text-fg-subtle">-</span> },
    { key: 'created_at', header: t('Diblokir pada', 'Blocked on'), sortable: true, hideBelowLg: true, render: (r) => formatDateTime(r.created_at) },
  ];

  const unblock = (r: BlockedIp) =>
    void confirm({
      title: t(`Buka blokir ${r.ip}?`, `Unblock ${r.ip}?`),
      description: t('Alamat ini bisa mengakses situs Anda lagi segera setelah nginx dimuat ulang.', 'This address can reach your sites again as soon as nginx reloads.'),
      confirmLabel: t('Buka blokir', 'Unblock'),
      onConfirm: () => del.mutateAsync(r),
    });

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Ban}
        title={t('Blokir IP', 'IP blocker')}
        description={t('Tolak pengunjung dari alamat IP tertentu di semua situs Anda, misalnya penyerang atau bot yang mengganggu.', 'Deny visitors from specific IP addresses on all your sites, such as attackers or noisy bots.')}
        actions={<Button icon={Plus} onClick={() => setOpen(true)}>{t('Blokir IP', 'Block an IP')}</Button>}
      />
      <UsageMeter compact label={t('IP diblokir', 'Blocked IPs')} value={list.data?.total ?? 0} limit={limit} icon={Ban} />
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari IP atau catatan…', 'Search IP or note…')}
        selectable
        bulkActions={[
          {
            label: t('Buka blokir', 'Unblock'), icon: ShieldOff, danger: true,
            onSelect: async (rows, clear) => {
              const ok = await confirm({
                title: t(`Buka blokir ${rows.length} IP?`, `Unblock ${rows.length} IPs?`),
                description: t('Semua alamat terpilih bisa mengakses situs Anda lagi.', 'All selected addresses can reach your sites again.'),
                confirmLabel: t('Buka blokir', 'Unblock'),
              });
              if (!ok) return;
              const res = await safe(() => api(`${base}/remove`, { method: 'POST', body: { ids: rows.map((r) => r.id) } }));
              if (res) { toast.success(t('Berhasil membuka blokir IP', 'IPs unblocked successfully')); clear(); void refresh(); }
            },
          },
        ]}
        rowActions={(r) => [{ label: t('Buka blokir', 'Unblock'), icon: Trash2, danger: true, onSelect: () => unblock(r) }]}
        empty={{
          icon: Ban,
          title: t('Belum ada IP yang diblokir', 'No blocked IPs yet'),
          description: t('Blokir alamat IP, rentang (CIDR) atau rentang a-b agar tidak bisa membuka situs Anda.', 'Block an IP address, a CIDR range or an a-b range so it cannot open your sites.'),
          action: <Button icon={Plus} onClick={() => setOpen(true)}>{t('Blokir IP', 'Block an IP')}</Button>,
        }}
      />
      <BlockDialog open={open} onOpenChange={setOpen} base={base} onDone={() => void refresh()} />
    </div>
  );
}

function BlockDialog({ open, onOpenChange, base, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; base: string; onDone: () => void }) {
  const form = useForm({ ip: '', note: '' }, { validate: (v) => ({ ip: !v.ip.trim() && { id: 'Wajib diisi', en: 'Required' } }) });
  const add = useApiMutation<{ ip: string; note?: string }, { items: unknown[]; skipped: { ip: string }[] }>({ url: base, errorToast: false });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
      icon={Ban}
      title={t('Blokir alamat IP', 'Block an IP address')}
      description={t('Pengunjung dari alamat ini akan menerima 403 Forbidden di semua situs Anda.', 'Visitors from this address get 403 Forbidden on all your sites.')}
      submitLabel={t('Blokir', 'Block')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const res = await add.mutateAsync({ ip: v.ip.trim(), note: v.note.trim() || undefined });
        if (res.items.length) toast.success(t(`Berhasil memblokir ${res.items.length} entri`, `Blocked ${res.items.length} entr${res.items.length === 1 ? 'y' : 'ies'} successfully`));
        if (res.skipped.length) toast.info(t(`${res.skipped.length} dilewati karena sudah diblokir`, `${res.skipped.length} skipped, already blocked`));
        onDone();
        onOpenChange(false);
        form.reset();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Alamat IP', 'IP address')} error={form.errors.ip} required hint={t('Satu IP (203.0.113.7), rentang CIDR (203.0.113.0/24) atau rentang (203.0.113.1-203.0.113.50).', 'A single IP (203.0.113.7), a CIDR range (203.0.113.0/24) or a range (203.0.113.1-203.0.113.50).')}>
          <Input mono autoFocus placeholder="203.0.113.7" {...form.bind('ip')} />
        </FormField>
        <FormField label={t('Catatan', 'Note')} error={form.errors.note} optional>
          <Input maxLength={120} placeholder={t('Mis. bot scraper', 'e.g. scraper bot')} {...form.bind('note')} />
        </FormField>
      </div>
    </FormDialog>
  );
}
