import { Check, Plus, Search, UserRound, X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, Card, CardContent, CardFooter, CardHeader, EmptyState, FormField, Input, PageHeader, SearchInput, Select, Skeleton, Switch, Textarea } from '@/components/ui';
import { formatDate, formatIDR } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useApiMutation, useDebouncedValue } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { computeTotals, cycleLabel, fieldError, validateItems, type Invoice, type InvoiceItem } from '../api';
import { ItemsEditor, BILLING_INVALIDATE } from '../components/AdminDialogs';
import { todayJakarta } from '../components/ProofDialog';

interface Cust { id: number; name: string; username: string; email: string; company?: string; accounts: { id: number; username: string; primary_domain: string; status: string; billing_cycle: string | null; next_due_date: string | null; package?: string | null }[] }
interface Settings { tax_enabled: boolean; tax_rate: number; tax_label: string; tax_inclusive: boolean; due_days: number }

const CYCLE_MONTHS: Record<string, number> = { monthly: 1, quarterly: 3, semiannually: 6, yearly: 12, annually: 12, biennially: 24 };
function addMonths(date: string, months: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

export default function AdminInvoiceCreate() {
  const nav = useNavigate();
  const [search, setSearch] = useState('');
  const dsearch = useDebouncedValue(search, 250);
  const [customer, setCustomer] = useState<Cust | null>(null);
  const customers = useApi<{ items: Cust[] }>(customer ? null : '/api/admin/billing/customers', { params: { search: dsearch } });
  const settings = useApi<Settings>('/api/admin/billing/settings');
  const s = settings.data;
  const form = useForm({
    items: [{ description: '', quantity: 1, unit_price: 0 }] as InvoiceItem[],
    account_id: '', discount: 0, due_date: '', notes: '', internal_notes: '', suspend_exempt: false, draft: false, send: true, extend: false, period_start: '', period_end: '',
  }, {
    validate: (v) => {
      const lines = validateItems(v.items);
      const tot = computeTotals(v.items, Number(v.discount) || 0, !!s?.tax_enabled, s?.tax_rate ?? 0, !!s?.tax_inclusive);
      const disc = Number(v.discount);
      return {
        customer_id: !customer && { id: 'Pilih pelanggan dulu.', en: 'Choose a customer first.' },
        ...lines,
        items: !Object.values(lines).some(Boolean) && tot.total <= 0 && { id: 'Total tagihan harus lebih dari Rp 0. Isi harga minimal satu baris.', en: 'The invoice total must be above Rp 0. Enter a price on at least one line.' },
        discount: (String(v.discount) !== '' && (!Number.isInteger(disc) || disc < 0)) ? { id: 'Isi diskon dalam rupiah bulat.', en: 'Enter the discount in whole rupiah.' }
          : disc > tot.subtotal && { id: 'Diskon tidak boleh lebih besar dari subtotal.', en: 'The discount cannot exceed the subtotal.' },
        due_date: !v.draft && !!v.due_date && v.due_date < todayJakarta() && { id: 'Jatuh tempo tidak boleh di masa lalu.', en: 'The due date cannot be in the past.' },
        period: v.extend && !!v.account_id && ((!v.period_start || !v.period_end) ? { id: 'Isi tanggal mulai dan jatuh tempo baru.', en: 'Enter both the start and the new due date.' }
          : v.period_end <= v.period_start && { id: 'Jatuh tempo baru harus setelah tanggal mulai.', en: 'The new due date must be after the start.' }),
      } as Record<string, { id: string; en: string } | false | undefined>;
    },
  });
  const create = useApiMutation<Record<string, unknown>, Invoice>({ url: '/api/admin/billing/invoices', invalidate: BILLING_INVALIDATE, errorToast: false, success: { id: 'Berhasil membuat tagihan', en: 'Invoice created' } });

  const items = form.values.items;
  const errs = form.errors as Record<string, string | undefined>;
  const totals = computeTotals(items, form.values.discount, !!s?.tax_enabled, s?.tax_rate ?? 0, !!s?.tax_inclusive);
  const account = customer?.accounts.find((a) => String(a.id) === form.values.account_id);

  function toggleExtend(on: boolean) {
    form.setValue('extend', on);
    if (on && account?.next_due_date && !form.values.period_start) {
      form.setValues({ period_start: account.next_due_date, period_end: addMonths(account.next_due_date, CYCLE_MONTHS[account.billing_cycle ?? 'monthly'] ?? 1) });
    }
  }

  const submit = form.handleSubmit(async (v) => {
    if (!customer) return;
    const body: Record<string, unknown> = {
      customer_id: customer.id,
      items: v.items.map((i) => ({ description: i.description.trim(), quantity: Number(i.quantity) || 1, unit_price: Number(i.unit_price) || 0 })),
      discount: Number(v.discount) || 0, draft: v.draft, send: v.send && !v.draft, suspend_exempt: v.suspend_exempt,
    };
    if (v.account_id) body.account_id = Number(v.account_id);
    if (v.due_date) body.due_date = v.due_date;
    if (v.notes) body.notes = v.notes;
    if (v.internal_notes) body.internal_notes = v.internal_notes;
    if (v.account_id && v.extend && v.period_start && v.period_end) body.period = { start: v.period_start, end: v.period_end };
    const inv = await create.mutateAsync(body);
    nav(adminPath(`billing/${inv.id}`));
  });

  return (
    <form onSubmit={submit} className="grid gap-6" noValidate>
      <PageHeader back={{ to: adminPath('billing'), label: t('Semua tagihan', 'All invoices') }} title={t('Buat tagihan', 'Create invoice')} description={t('Untuk biaya setup, layanan tambahan, atau tagihan khusus. Tagihan perpanjangan dibuat otomatis.', 'For setup fees, extra services or special charges. Renewal invoices are created automatically.')} />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid gap-6">
          <Card>
            <CardHeader title={t('1. Pelanggan', '1. Customer')} icon={UserRound} />
            <CardContent className="grid gap-4">
              {customer ? (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 p-3">
                  <div className="min-w-0"><div className="truncate font-medium">{customer.name}</div><div className="truncate text-sm text-fg-muted">{customer.username} · {customer.email}</div></div>
                  <Button type="button" variant="outline" size="sm" icon={X} onClick={() => { setCustomer(null); form.setValue('account_id', ''); }}>{t('Ganti', 'Change')}</Button>
                </div>
              ) : (
                <FormField label={t('Cari pelanggan', 'Find a customer')} error={form.errors.customer_id} hint={t('Ketik nama, username, atau email.', 'Type a name, username or email.')} required>
                  <div className="grid gap-2">
                    <SearchInput value={search} onValueChange={setSearch} placeholder={t('Cari pelanggan…', 'Search customers…')} />
                    <div className="max-h-64 overflow-auto rounded-lg border border-line">
                      {customers.isLoading ? <Skeleton className="m-3 h-10" /> : (customers.data?.items.length ?? 0) === 0 ? (
                        <EmptyState compact icon={Search} title={t('Pelanggan tidak ditemukan', 'No customers found')} description={t('Coba kata kunci lain.', 'Try another keyword.')} />
                      ) : customers.data!.items.map((c) => (
                        <button key={c.id} type="button" onClick={() => { setCustomer(c); form.setError('customer_id', undefined); }} className="flex w-full items-center justify-between gap-3 border-b border-line px-3 py-2.5 text-left last:border-0 hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:-outline-offset-2">
                          <span className="min-w-0"><span className="block truncate text-sm font-medium">{c.name}</span><span className="block truncate text-xs text-fg-muted">{c.username} · {c.email}</span></span>
                          <span className="shrink-0 text-xs text-fg-subtle">{t(`${c.accounts.length} akun`, `${c.accounts.length} accounts`)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </FormField>
              )}
              {customer && (
                <FormField label={t('Akun hosting', 'Hosting account')} error={errs.account_id} hint={t('Pilih bila tagihan ini untuk layanan tertentu.', 'Choose one if this invoice is for a specific service.')} optional>
                  <Select placeholder={t('Tanpa akun tertentu', 'No specific account')} options={[{ value: '', label: t('Tanpa akun tertentu', 'No specific account') }, ...customer.accounts.map((a) => ({ value: String(a.id), label: `${a.primary_domain} (${a.username})` }))]} value={form.values.account_id}
                    onChange={(e) => { form.setValue('account_id', e.target.value); form.setValues({ extend: false, period_start: '', period_end: '' }); }} />
                </FormField>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader title={t('2. Rincian tagihan', '2. Invoice details')} />
            <CardContent className="grid gap-4">
              <ItemsEditor items={items} onChange={(next) => form.setValue('items', next)} errors={errs} onClearError={(k) => form.setError(k, undefined)} />
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label={t('Diskon', 'Discount')} error={form.errors.discount}><Input type="number" min={0} prefix="Rp" {...form.bind('discount')} /></FormField>
                <FormField label={t('Jatuh tempo', 'Due date')} error={form.errors.due_date} hint={t(`Kosongkan untuk ${s?.due_days ?? 7} hari dari hari ini.`, `Leave empty for ${s?.due_days ?? 7} days from today.`)} optional><Input type="date" {...form.bind('due_date')} /></FormField>
              </div>
              {account && (
                <div className="grid gap-3 rounded-lg border border-line p-3">
                  <Switch checked={form.values.extend} onCheckedChange={toggleExtend} label={t('Perpanjang masa aktif akun setelah dibayar', 'Renew the account once paid')}
                    description={t(`Jatuh tempo akun sekarang ${account.next_due_date ? formatDate(account.next_due_date) : 'belum diatur'} (${cycleLabel(account.billing_cycle)}).`, `Account is currently due ${account.next_due_date ? formatDate(account.next_due_date) : 'on no date'} (${cycleLabel(account.billing_cycle)}).`)} />
                  {form.values.extend && (
                    <div className="grid gap-4 sm:grid-cols-2">
                      <FormField label={t('Periode mulai', 'Period start')} error={fieldError(errs, 'period')}><Input type="date" {...form.bind('period_start')} /></FormField>
                      <FormField label={t('Jatuh tempo baru', 'New due date')}><Input type="date" {...form.bind('period_end')} /></FormField>
                    </div>
                  )}
                </div>
              )}
              <FormField label={t('Catatan untuk pelanggan', 'Note for the customer')} error={form.errors.notes} optional><Textarea rows={2} {...form.bind('notes')} /></FormField>
              <FormField label={t('Catatan internal', 'Internal note')} error={form.errors.internal_notes} hint={t('Hanya terlihat oleh staf.', 'Only staff can see this.')} optional><Textarea rows={2} {...form.bind('internal_notes')} /></FormField>
            </CardContent>
          </Card>
        </div>

        <Card className="lg:sticky lg:top-20">
          <CardHeader title={t('3. Ringkasan', '3. Summary')} />
          <CardContent className="grid gap-3 text-sm">
            <div className="flex justify-between"><span className="text-fg-muted">Subtotal</span><span className="tabular-nums">{formatIDR(totals.subtotal)}</span></div>
            {Number(form.values.discount) > 0 && <div className="flex justify-between"><span className="text-fg-muted">{t('Diskon', 'Discount')}</span><span className="tabular-nums">− {formatIDR(Number(form.values.discount))}</span></div>}
            {s?.tax_enabled && <div className="flex justify-between"><span className="text-fg-muted">{s.tax_label} {s.tax_rate}%{s.tax_inclusive ? t(' (sudah termasuk)', ' (included)') : ''}</span><span className="tabular-nums">{formatIDR(totals.tax)}</span></div>}
            <div className="flex justify-between border-t border-line pt-3 text-base font-semibold"><span>Total</span><span className="tabular-nums">{formatIDR(totals.total)}</span></div>
            <Switch {...form.bindCheck('draft')} label={t('Simpan sebagai draf', 'Save as draft')} description={t('Pelanggan belum bisa melihatnya.', 'The customer cannot see it yet.')} />
            {!form.values.draft && <Switch {...form.bindCheck('send')} label={t('Kirim ke pelanggan', 'Send to the customer')} description={t('Notifikasi dan email.', 'Notification and email.')} />}
            <Switch {...form.bindCheck('suspend_exempt')} label={t('Bebas penangguhan', 'Exempt from suspension')} description={t('Akun tidak ditangguhkan walau terlambat.', 'The account is not suspended when late.')} />
          </CardContent>
          <CardFooter className="flex-col items-stretch gap-2">
            <Button type="submit" icon={form.values.draft ? Plus : Check} loading={form.submitting}>{form.values.draft ? t('Simpan draf', 'Save draft') : t('Buat tagihan', 'Create invoice')}</Button>
            <Button type="button" variant="ghost" to={adminPath('billing')}>{t('Batal', 'Cancel')}</Button>
          </CardFooter>
        </Card>
      </div>
    </form>
  );
}
