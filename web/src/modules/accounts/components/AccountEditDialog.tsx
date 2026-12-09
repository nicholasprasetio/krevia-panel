import { Pencil } from 'lucide-react';
import { FormDialog, FormField, Input, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { t } from '@/lib/i18n';
import { invalidate } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { personName, showWarnings, type AccountsMeta, type AdminAccount } from '../api';
import { OwnerPicker } from './OwnerPicker';

/** Edit core account settings (PATCH /admin/accounts/:id). Only changed fields are sent. */
export function AccountEditDialog({ account, meta, superAdmin, onClose }: { account: AdminAccount; meta?: AccountsMeta; superAdmin: boolean; onClose: () => void }) {
  const form = useForm({
    primary_domain: account.primary_domain,
    ip_address: account.ip_address ?? '',
    php_version: account.php_version ?? '',
    next_due_date: account.next_due_date ?? '',
    billing_cycle: account.billing_cycle ?? '',
    owner_id: account.owner?.id ?? 0,
    owner_label: personName(account.owner),
    reseller_id: account.reseller ? String(account.reseller.id) : '',
  });
  const v = form.values;
  const base = `/api/admin/accounts/${account.id}`;

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      icon={Pencil}
      size="lg"
      title={t(`Ubah akun ${account.username}`, `Edit account ${account.username}`)}
      description={t('Mengganti domain utama atau IP membangun ulang konfigurasi web akun ini.', 'Changing the main domain or IP rebuilds this account web configuration.')}
      submitLabel={t('Simpan perubahan', 'Save changes')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (x) => {
        const body: Record<string, unknown> = {};
        if (x.primary_domain.trim().toLowerCase() !== account.primary_domain) body.primary_domain = x.primary_domain.trim().toLowerCase();
        if (x.ip_address !== (account.ip_address ?? '')) body.ip_address = x.ip_address;
        if (x.php_version !== (account.php_version ?? '')) body.php_version = x.php_version;
        if (x.next_due_date !== (account.next_due_date ?? '')) body.next_due_date = x.next_due_date || null;
        if (x.billing_cycle !== (account.billing_cycle ?? '')) body.billing_cycle = x.billing_cycle;
        if (x.owner_id && x.owner_id !== account.owner?.id) body.owner_id = x.owner_id;
        if (superAdmin && x.reseller_id !== (account.reseller ? String(account.reseller.id) : '')) body.reseller_id = x.reseller_id ? Number(x.reseller_id) : null;
        if (!Object.keys(body).length) return onClose();
        const res = await api(base, { method: 'PATCH', body });
        showWarnings(res);
        const { toast } = await import('sonner');
        toast.success(t('Berhasil menyimpan perubahan akun', 'Account changes saved'));
        await invalidate(base, '/api/admin/accounts', '/api/accounts');
        onClose();
      })}
    >
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Domain utama', 'Main domain')} error={form.errors.primary_domain}><Input {...form.bind('primary_domain')} /></FormField>
          <FormField label={t('Alamat IP', 'IP address')} error={form.errors.ip_address}>
            <Select value={v.ip_address} onChange={(e) => form.setValue('ip_address', e.target.value)} options={[
              ...(account.ip_address && !meta?.ips.some((i) => i.address === account.ip_address) ? [{ value: account.ip_address, label: account.ip_address }] : []),
              ...(meta?.ips ?? []).filter((i) => i.available || i.address === account.ip_address).map((i) => ({ value: i.address, label: `${i.address}${i.is_shared ? '' : ' (dedicated)'}` })),
            ]} />
          </FormField>
          <FormField label={t('Versi PHP', 'PHP version')} error={form.errors.php_version}>
            <Select value={v.php_version} onChange={(e) => form.setValue('php_version', e.target.value)} options={(account.allowed_php_versions.length ? account.allowed_php_versions : meta?.server.php_versions ?? []).map((p) => ({ value: p, label: `PHP ${p}` }))} />
          </FormField>
          <FormField label={t('Siklus tagihan', 'Billing cycle')}>
            <Select value={v.billing_cycle} onChange={(e) => form.setValue('billing_cycle', e.target.value)} options={[{ value: '', label: t('Tidak diatur', 'Not set') }, { value: 'monthly', label: t('Bulanan', 'Monthly') }, { value: 'yearly', label: t('Tahunan', 'Yearly') }]} />
          </FormField>
          <FormField label={t('Jatuh tempo berikutnya', 'Next due date')} error={form.errors.next_due_date}><Input type="date" {...form.bind('next_due_date')} /></FormField>
          {superAdmin && (
            <FormField label="Reseller" error={form.errors.reseller_id}>
              <Select value={v.reseller_id} onChange={(e) => form.setValue('reseller_id', e.target.value)} options={[{ value: '', label: t('Tanpa reseller', 'No reseller') }, ...(meta?.resellers ?? []).map((r) => ({ value: String(r.id), label: r.name || r.username }))]} />
            </FormField>
          )}
        </div>
        <FormField label={t('Pemilik akun', 'Account owner')} hint={t(`Saat ini: ${v.owner_label}`, `Currently: ${v.owner_label}`)} error={form.errors.owner_id}>
          <OwnerPicker resellerId={superAdmin ? v.reseller_id : ''} selectedId={v.owner_id} invalid={!!form.errors.owner_id} onSelect={(o) => form.setValues({ owner_id: o.id, owner_label: personName(o) })} />
        </FormField>
      </div>
    </FormDialog>
  );
}
