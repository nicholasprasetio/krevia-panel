import { SlidersHorizontal } from 'lucide-react';
import { Alert, ErrorState, FormField, Input, PageHeader, PageLoader, SaveBar, Section, SectionStack, Switch } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { fieldError, pl } from '../api';

interface Settings {
  invoice_prefix: string; number_padding: number; tax_enabled: boolean; tax_rate: number; tax_label: string; tax_inclusive: boolean; due_days: number;
  auto_renewal_invoices: boolean; renewal_days_before: number; send_emails: boolean; reminders_before: number[]; reminders_after: number[];
  auto_suspend: boolean; suspend_after_days: number; auto_unsuspend: boolean; terminate_enabled: boolean; terminate_after_days: number;
}
const URL = '/api/admin/billing/settings';
const KEYS: (keyof Settings)[] = ['invoice_prefix', 'number_padding', 'tax_enabled', 'tax_rate', 'tax_label', 'tax_inclusive', 'due_days', 'auto_renewal_invoices', 'renewal_days_before', 'send_emails', 'reminders_before', 'reminders_after', 'auto_suspend', 'suspend_after_days', 'auto_unsuspend', 'terminate_enabled', 'terminate_after_days'];

export default function AdminSettings() {
  const q = useApi<Settings>(URL);
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return <SettingsForm initial={q.data} />;
}

const toText = (a: number[] | undefined) => (a ?? []).join(', ');
const parseList = (s: string) => s.split(/[\s,;]+/).filter(Boolean).map(Number);

function SettingsForm({ initial }: { initial: Settings }) {
  const superAdmin = isSuperAdmin(useMe());
  const pick = (s: Settings) => {
    const o: Record<string, any> = {};
    for (const k of KEYS) o[k] = s[k];
    o.reminders_before = toText(s.reminders_before);
    o.reminders_after = toText(s.reminders_after);
    return o as Omit<Settings, 'reminders_before' | 'reminders_after'> & { reminders_before: string; reminders_after: string };
  };
  const form = useForm(pick(initial), {
    validate: (x) => {
      const range = (val: unknown, min: number, max: number, dec = 0) => {
        const n = Number(val);
        const ok = String(val) !== '' && Number.isFinite(n) && n >= min && n <= max && (dec ? Math.round(n * 10 ** dec) === n * 10 ** dec : Number.isInteger(n));
        return !ok && { id: `Isi angka ${min}-${max}${dec ? ` (maks. ${dec} desimal)` : ''}.`, en: `Enter a number from ${min} to ${max}${dec ? ` (max ${dec} decimals)` : ''}.` };
      };
      const list = (s: string, min: number, max: number) => {
        const a = parseList(s);
        if (a.some((n) => !Number.isInteger(n) || n < min || n > max)) return { id: `Isi angka hari ${min}-${max}, pisahkan dengan koma.`, en: `Enter days from ${min} to ${max}, separated by commas.` };
        return a.length > 10 && { id: 'Maksimal 10 pengingat.', en: 'At most 10 reminders.' };
      };
      return {
        invoice_prefix: !/^[A-Za-z0-9]{1,10}$/.test(String(x.invoice_prefix)) && { id: 'Isi 1-10 huruf atau angka tanpa spasi.', en: 'Use 1-10 letters or digits, no spaces.' },
        number_padding: range(x.number_padding, 3, 10),
        tax_rate: x.tax_enabled && range(x.tax_rate, 0, 100, 2),
        tax_label: x.tax_enabled && !String(x.tax_label).trim() && { id: 'Isi nama pajak, mis. PPN.', en: 'Enter a tax name, e.g. VAT.' },
        due_days: range(x.due_days, 0, 90),
        renewal_days_before: x.auto_renewal_invoices && range(x.renewal_days_before, 0, 90),
        reminders_before: list(x.reminders_before, 0, 60),
        reminders_after: list(x.reminders_after, 1, 365),
        suspend_after_days: x.auto_suspend && range(x.suspend_after_days, 1, 365),
        terminate_after_days: x.terminate_enabled && (range(x.terminate_after_days, 1, 365)
          || (Number(x.terminate_after_days) <= Number(x.suspend_after_days) && { id: `Harus lebih dari batas penangguhan (${x.suspend_after_days} hari).`, en: `Must be more than the suspension limit (${pl(x.suspend_after_days, 'day', 'days')}).` })),
      };
    },
  });
  const v = form.values;
  const err = (k: string) => fieldError(form.errors as Record<string, string | undefined>, k);
  const save = useApiMutation<Record<string, unknown>, Settings>({ method: 'PUT', url: URL, errorToast: false, invalidate: [URL], success: { id: 'Berhasil menyimpan aturan penagihan', en: 'Billing rules saved' } });
  const num = (k: keyof Settings) => ({ ...form.bind(k as any), type: 'number' as const });
  return (
    <div className="grid gap-6 pb-24">
      <PageHeader icon={SlidersHorizontal} title={t('Aturan penagihan', 'Billing rules')} description={t('Penomoran, pajak, perpanjangan otomatis, pengingat, dan penangguhan akun yang terlambat bayar.', 'Numbering, tax, automatic renewals, reminders and suspension of late accounts.')} />
      {!superAdmin && <Alert tone="info">{t('Aturan ini berlaku untuk seluruh panel dan hanya bisa diubah oleh super admin. Anda dapat melihatnya di sini.', 'These rules apply to the whole panel and only a super admin can change them. You can review them here.')}</Alert>}
      <fieldset disabled={!superAdmin} className="min-w-0 border-0 p-0">
        <SectionStack>
          <Section title={t('Penomoran tagihan', 'Invoice numbering')} description={t('Contoh hasil: ', 'Result example: ') + `${v.invoice_prefix || 'INV'}-${new Date().getFullYear()}-${String(123).padStart(Number(v.number_padding) || 6, '0')}`}>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={t('Awalan', 'Prefix')} error={err('invoice_prefix')} hint={t('1-10 huruf atau angka.', '1-10 letters or digits.')}><Input mono {...form.bind('invoice_prefix')} /></FormField>
              <FormField label={t('Jumlah digit nomor', 'Number digits')} error={err('number_padding')} hint="3-10"><Input {...num('number_padding')} min={3} max={10} /></FormField>
            </div>
          </Section>
          <Section title={t('Pajak', 'Tax')} description={t('PPN 11% adalah bawaan untuk Indonesia.', 'PPN 11% is the default for Indonesia.')}>
            <div className="grid gap-4">
              <Switch {...form.bindCheck('tax_enabled')} label={t('Kenakan pajak pada tagihan', 'Charge tax on invoices')} />
              {v.tax_enabled && (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <FormField label={t('Nama pajak', 'Tax name')} error={err('tax_label')}><Input {...form.bind('tax_label')} /></FormField>
                    <FormField label={t('Tarif', 'Rate')} error={err('tax_rate')} hint={t('Maksimal 2 angka desimal.', 'Up to 2 decimals.')}><Input {...num('tax_rate')} min={0} max={100} step="0.01" suffix="%" /></FormField>
                  </div>
                  <Switch {...form.bindCheck('tax_inclusive')} label={t('Harga sudah termasuk pajak', 'Prices already include tax')} description={t('Pajak dihitung dari total, tidak ditambahkan di atasnya.', 'Tax is extracted from the total instead of added on top.')} />
                </>
              )}
            </div>
          </Section>
          <Section title={t('Jatuh tempo & perpanjangan', 'Due dates & renewals')}>
            <div className="grid gap-4">
              <FormField label={t('Jatuh tempo tagihan manual', 'Due date for manual invoices')} error={err('due_days')} hint={t('Jika tanggal jatuh tempo tidak diisi.', 'When no due date is given.')}><Input {...num('due_days')} min={0} max={90} suffix={t('hari', 'days')} /></FormField>
              <Switch {...form.bindCheck('auto_renewal_invoices')} label={t('Buat tagihan perpanjangan otomatis', 'Create renewal invoices automatically')} description={t('Dibuat dari paket, siklus tagihan, dan tanggal jatuh tempo akun.', 'Built from the package, billing cycle and account due date.')} />
              {v.auto_renewal_invoices && <FormField label={t('Buat tagihan sebelum jatuh tempo', 'Create the invoice before the due date')} error={err('renewal_days_before')}><Input {...num('renewal_days_before')} min={0} max={90} suffix={t('hari', 'days')} /></FormField>}
            </div>
          </Section>
          <Section title={t('Pengingat', 'Reminders')} description={t('Pelanggan selalu mendapat notifikasi di panel; email bisa dimatikan.', 'Customers always get a panel notification; email can be turned off.')}>
            <div className="grid gap-4">
              <Switch {...form.bindCheck('send_emails')} label={t('Kirim juga lewat email', 'Also send by email')} />
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label={t('Sebelum jatuh tempo', 'Before the due date')} error={err('reminders_before')} hint={t('Hari, pisahkan koma. Contoh: 7, 3, 1', 'Days, comma separated. Example: 7, 3, 1')}><Input inputMode="numeric" {...form.bind('reminders_before')} /></FormField>
                <FormField label={t('Setelah jatuh tempo', 'After the due date')} error={err('reminders_after')} hint={t('Contoh: 1, 3, 7', 'Example: 1, 3, 7')}><Input inputMode="numeric" {...form.bind('reminders_after')} /></FormField>
              </div>
            </div>
          </Section>
          <Section title={t('Penangguhan akun', 'Account suspension')} description={t('Akun yang tagihannya terlambat bisa ditangguhkan otomatis dan diaktifkan lagi setelah dibayar.', 'Accounts with a late invoice can be suspended automatically and reactivated once paid.')}>
            <div className="grid gap-4">
              <Switch {...form.bindCheck('auto_suspend')} label={t('Tangguhkan otomatis bila terlambat', 'Suspend automatically when late')} />
              {v.auto_suspend && <FormField label={t('Tangguhkan setelah terlambat', 'Suspend after being late for')} error={err('suspend_after_days')}><Input {...num('suspend_after_days')} min={1} max={365} suffix={t('hari', 'days')} /></FormField>}
              <Switch {...form.bindCheck('auto_unsuspend')} label={t('Aktifkan kembali setelah pembayaran dikonfirmasi', 'Reactivate once payment is confirmed')} />
            </div>
          </Section>
          <Section title={t('Penghapusan akun', 'Account termination')} description={t('Menghapus akun hosting yang lama menunggak, termasuk semua file, email, dan database.', 'Deletes hosting accounts that stay unpaid for long, including all files, email and databases.')}>
            <div className="grid gap-4">
              <Alert tone="warning">{t('Penghapusan tidak bisa dibatalkan. Biarkan mati kecuali Anda benar-benar membutuhkannya.', 'Deletion cannot be undone. Leave this off unless you really need it.')}</Alert>
              <Switch {...form.bindCheck('terminate_enabled')} label={t('Hapus akun yang sangat terlambat', 'Delete very late accounts')} />
              {v.terminate_enabled && <FormField label={t('Hapus setelah terlambat', 'Delete after being late for')} error={err('terminate_after_days')} hint={t('Harus lebih lama dari batas penangguhan. Pelanggan diberi peringatan 7 hari sebelumnya.', 'Must be longer than the suspension limit. Customers get a warning 7 days before.')}><Input {...num('terminate_after_days')} min={1} max={365} suffix={t('hari', 'days')} /></FormField>}
            </div>
          </Section>
        </SectionStack>
      </fieldset>
      {superAdmin && (
        <SaveBar dirty={form.dirty} saving={form.submitting} onReset={() => form.reset()}
          onSave={form.handleSubmit(async (val) => {
            const body: Record<string, unknown> = { ...val, reminders_before: parseList(val.reminders_before), reminders_after: parseList(val.reminders_after) };
            const res = await save.mutateAsync(body);
            form.reset(pick(res));
          })} />
      )}
    </div>
  );
}
