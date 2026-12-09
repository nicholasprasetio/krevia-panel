import { CalendarClock } from 'lucide-react';
import { useEffect } from 'react';
import { FormDialog, FormField, Input, RadioGroup, Select, Switch } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { t, tm } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ADMIN, BACKUP_TYPES, WEEKDAYS, itemsOf, type Policy } from '../api';
import { AccountMultiPicker } from './AccountMultiPicker';

const EMPTY = { name: '', scope: 'all', account_ids: [] as number[], exclude_account_ids: [] as number[], type: 'full', schedule: 'daily', weekday: 0, monthday: 1, time: '02:00', retention: '' as number | string, destination_id: '', keep_local: true, allow_customer_restore: true, notify_on_failure: true, enabled: true };

export function PolicyDialog({ open, policy, onClose }: { open: boolean; policy: Policy | null; onClose: () => void }) {
  const me = useMe();
  const dests = useApi<any>(open ? `${ADMIN}/destinations` : null);
  // Panel-wide default retention (settings are super-admin only; the server applies the same default when omitted).
  const defaults = useApi<{ default_retention: number }>(open && !policy && isSuperAdmin(me) ? `${ADMIN}/settings` : null);
  const destItems = itemsOf<{ id: number; name: string; type: string }>(dests.data);
  const form = useForm(EMPTY);
  const save = useApiMutation<any, Policy>({ method: policy ? 'PUT' : 'POST', url: policy ? `${ADMIN}/policies/${policy.id}` : `${ADMIN}/policies`, invalidate: [`${ADMIN}/policies`, `${ADMIN}/summary`], errorToast: false,
    success: policy ? { id: 'Berhasil menyimpan jadwal', en: 'Schedule saved' } : { id: 'Berhasil membuat jadwal', en: 'Schedule created' } });
  useEffect(() => {
    if (!open) return;
    form.reset(policy ? { name: policy.name, scope: policy.scope, account_ids: policy.account_ids ?? [], exclude_account_ids: policy.exclude_account_ids ?? [], type: policy.type, schedule: policy.schedule, weekday: policy.weekday ?? 0, monthday: policy.monthday ?? 1, time: policy.time, retention: policy.retention, destination_id: policy.destination_id ? String(policy.destination_id) : '', keep_local: policy.keep_local, allow_customer_restore: policy.allow_customer_restore, notify_on_failure: policy.notify_on_failure, enabled: policy.enabled } : EMPTY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, policy?.id]);
  const v = form.values;

  return (
    <FormDialog open={open} onOpenChange={(o) => !o && onClose()} icon={CalendarClock} size="xl" title={policy ? t('Ubah jadwal', 'Edit schedule') : t('Buat jadwal cadangan', 'Create backup schedule')}
      description={t('Cadangan dibuat otomatis sesuai jadwal, lalu cadangan lama dibersihkan sesuai jumlah yang disimpan.', 'Backups are made automatically on schedule, and old ones are cleaned up by the number you keep.')}
      submitLabel={policy ? t('Simpan', 'Save') : t('Buat jadwal', 'Create schedule')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (x) => {
        const body: any = { name: x.name.trim(), scope: x.scope, type: x.type, schedule: x.schedule, time: x.time, destination_id: x.destination_id ? Number(x.destination_id) : null,
          keep_local: x.keep_local, allow_customer_restore: x.allow_customer_restore, notify_on_failure: x.notify_on_failure, enabled: x.enabled,
          account_ids: x.scope === 'accounts' ? x.account_ids : [], exclude_account_ids: x.scope === 'all' ? x.exclude_account_ids : [] };
        if (String(x.retention).trim() !== '') body.retention = Number(x.retention);
        else if (policy) body.retention = policy.retention;
        if (x.schedule === 'weekly') body.weekday = Number(x.weekday);
        if (x.schedule === 'monthly') body.monthday = Number(x.monthday);
        await save.mutateAsync(body);
        onClose();
      })}>
      <div className="grid gap-5">
        <FormField label={t('Nama jadwal', 'Schedule name')} error={form.errors.name} required><Input autoFocus placeholder={t('Cadangan harian semua akun', 'Daily backup of all accounts')} {...form.bind('name')} /></FormField>
        <FormField label={t('Akun yang dicadangkan', 'Accounts to back up')} error={form.errors.account_ids as any}>
          <div className="grid gap-3">
            <RadioGroup value={v.scope} onValueChange={(s) => form.setValue('scope', s)} aria-label={t('Cakupan', 'Scope')} orientation="horizontal"
              options={[{ value: 'all', label: t('Semua akun', 'All accounts') }, { value: 'accounts', label: t('Akun tertentu', 'Specific accounts') }]} />
            {v.scope === 'accounts'
              ? <AccountMultiPicker label={t('Akun', 'Accounts')} value={v.account_ids} onChange={(ids) => form.setValue('account_ids', ids)} />
              : <details className="rounded-lg border border-line px-3 py-2"><summary className="cursor-pointer text-sm font-medium">{t(`Kecualikan akun (${v.exclude_account_ids.length})`, `Exclude accounts (${v.exclude_account_ids.length})`)}</summary>
                  <div className="pt-3"><AccountMultiPicker label={t('Akun yang dikecualikan', 'Excluded accounts')} value={v.exclude_account_ids} onChange={(ids) => form.setValue('exclude_account_ids', ids)} /></div></details>}
          </div>
        </FormField>
        <FormField label={t('Isi cadangan', 'Backup contents')} error={form.errors.type}>
          <Select value={v.type} onChange={(e) => form.setValue('type', e.target.value)} options={BACKUP_TYPES.map((x) => ({ value: x.value, label: `${tm(x.label)} — ${tm(x.description)}` }))} />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label={t('Seberapa sering', 'How often')} error={form.errors.schedule}>
            <Select value={v.schedule} onChange={(e) => form.setValue('schedule', e.target.value)} options={[{ value: 'daily', label: t('Setiap hari', 'Daily') }, { value: 'weekly', label: t('Setiap minggu', 'Weekly') }, { value: 'monthly', label: t('Setiap bulan', 'Monthly') }]} />
          </FormField>
          {v.schedule === 'weekly' && <FormField label={t('Hari', 'Day')} error={form.errors.weekday}><Select value={String(v.weekday)} onChange={(e) => form.setValue('weekday', Number(e.target.value))} options={WEEKDAYS.map((d, i) => ({ value: String(i), label: tm(d) }))} /></FormField>}
          {v.schedule === 'monthly' && <FormField label={t('Tanggal', 'Day of month')} error={form.errors.monthday} hint={t('Tanggal 31 menyesuaikan akhir bulan.', 'Day 31 adjusts to the month end.')}><Input type="number" min={1} max={31} {...form.bind('monthday')} /></FormField>}
          <FormField label={t('Jam (waktu server)', 'Time (server time)')} error={form.errors.time}><Input type="time" {...form.bind('time')} /></FormField>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Jumlah cadangan disimpan', 'Backups to keep')} error={form.errors.retention} hint={policy ? t('Per akun. Yang paling lama dihapus otomatis.', 'Per account. The oldest are removed automatically.') : t('Per akun. Yang paling lama dihapus otomatis. Kosongkan untuk memakai jumlah bawaan panel.', 'Per account. The oldest are removed automatically. Leave empty to use the panel default.')}><Input type="number" min={1} max={365} placeholder={defaults.data ? String(defaults.data.default_retention) : undefined} {...form.bind('retention')} /></FormField>
          <FormField label={t('Salin ke tujuan luar', 'Copy to remote destination')} error={form.errors.destination_id} hint={t('Kosong = hanya disimpan di server ini.', 'Empty = kept on this server only.')}>
            <Select value={v.destination_id} onChange={(e) => form.setValue('destination_id', e.target.value)} placeholder={t('Hanya di server ini', 'This server only')} options={destItems.map((d) => ({ value: String(d.id), label: `${d.name} (${d.type.toUpperCase()})` }))} />
          </FormField>
        </div>
        <div className="grid gap-3 rounded-lg border border-line p-3">
          {v.destination_id && <Switch label={t('Simpan juga salinan di server ini', 'Also keep a copy on this server')} description={t('Jika mati, arsip dihapus dari server setelah terkirim dan diambil lagi saat dibutuhkan.', 'When off, the archive is removed from this server after upload and fetched again when needed.')} {...form.bindCheck('keep_local')} />}
          <Switch label={t('Pelanggan boleh memulihkan', 'Customers may restore')} description={t('Cadangan terlihat oleh pemilik akun dan bisa dipulihkan sendiri.', 'The account owner sees these backups and can restore them.')} {...form.bindCheck('allow_customer_restore')} />
          <Switch label={t('Beri tahu jika gagal', 'Notify on failure')} {...form.bindCheck('notify_on_failure')} />
          <Switch label={t('Jadwal aktif', 'Schedule enabled')} {...form.bindCheck('enabled')} />
        </div>
      </div>
    </FormDialog>
  );
}
