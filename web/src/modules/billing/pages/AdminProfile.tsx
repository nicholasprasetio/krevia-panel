import { Landmark, Plus, QrCode, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, confirm, ErrorState, FileDropzone, FormField, IconButton, Input, PageHeader, PageLoader, SaveBar, Section, SectionStack, Switch, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { t } from '@/lib/i18n';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import type { BankAccount } from '../api';

interface Profile {
  company_name: string; legal_address: string; npwp: string; email: string; phone: string; instructions: string; footer_note: string;
  bank_accounts: BankAccount[];
  qris: { name: string; mime: string; size: number; uploaded_at: string; url: string } | null;
}
const URL = '/api/admin/billing/profile';

export default function AdminProfile() {
  const q = useApi<Profile>(URL);
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return <ProfileForm initial={q.data} />;
}

function ProfileForm({ initial }: { initial: Profile }) {
  const pick = (p: Profile) => ({
    company_name: p.company_name ?? '', legal_address: p.legal_address ?? '', npwp: p.npwp ?? '', email: p.email ?? '', phone: p.phone ?? '', instructions: p.instructions ?? '', footer_note: p.footer_note ?? '',
    bank_accounts: p.bank_accounts.map((b) => ({ id: b.id, bank: b.bank, account_number: b.account_number, account_name: b.account_name, branch: b.branch ?? '', note: b.note ?? '', active: b.active !== false })),
  });
  const form = useForm(pick(initial), {
    validate: (v) => {
      const out: Record<string, { id: string; en: string } | false | undefined> = {
        npwp: !/^[0-9.\-\s]*$/.test(v.npwp) && { id: 'NPWP hanya boleh berisi angka, titik, dan strip.', en: 'NPWP may only contain digits, dots and dashes.' },
        email: !!v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email) && { id: 'Format email tidak valid.', en: 'This email address is not valid.' },
      };
      v.bank_accounts.forEach((b, i) => {
        if (!b.bank.trim()) out[`bank_accounts.${i}.bank`] = { id: 'Isi nama bank.', en: 'Enter the bank name.' };
        if (!/^[0-9A-Za-z .-]{3,34}$/.test(b.account_number.trim())) out[`bank_accounts.${i}.account_number`] = { id: '3-34 angka/huruf (boleh spasi, titik, strip).', en: '3-34 digits/letters (spaces, dots, dashes allowed).' };
        if (!b.account_name.trim()) out[`bank_accounts.${i}.account_name`] = { id: 'Isi nama pemilik rekening.', en: 'Enter the account holder.' };
      });
      return out;
    },
  });
  const [qris, setQris] = useState(initial.qris);
  const save = useApiMutation<Record<string, unknown>, Profile>({ method: 'PUT', url: URL, errorToast: false, invalidate: [URL], success: { id: 'Berhasil menyimpan profil pembayaran', en: 'Payment profile saved' } });
  const removeQris = useApiMutation({ method: 'DELETE', url: `${URL}/qris`, invalidate: [URL], success: { id: 'Berhasil menghapus gambar QRIS', en: 'QRIS image removed' }, onSuccess: () => setQris(null) });
  const banks = form.values.bank_accounts;
  const setBanks = (next: typeof banks) => form.setValue('bank_accounts', next);
  const setBank = (i: number, patch: Partial<(typeof banks)[number]>) => setBanks(banks.map((b, idx) => (idx === i ? { ...b, ...patch } : b)));
  const bankErr = (i: number, f: string) => form.errors[`bank_accounts.${i}.${f}`] ?? form.errors[`bank_accounts[${i}].${f}`];

  return (
    <div className="grid gap-6 pb-24">
      <PageHeader icon={Landmark} title={t('Rekening & QRIS', 'Bank accounts & QRIS')} description={t('Data penjual yang tampil di tagihan dan cara pembayaran yang dilihat pelanggan Anda.', 'The seller details shown on invoices and the payment options your customers see.')} />
      <SectionStack>
        <Section title={t('Data perusahaan', 'Company details')} description={t('Tercetak di bagian "Dari" pada tagihan. Kosongkan untuk memakai data branding panel.', 'Printed in the "From" part of invoices. Leave empty to use the panel branding.')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('Nama perusahaan', 'Company name')} error={form.errors.company_name}><Input {...form.bind('company_name')} /></FormField>
            <FormField label="NPWP" error={form.errors.npwp} hint={t('Angka, titik, dan strip.', 'Digits, dots and dashes.')} optional><Input mono {...form.bind('npwp')} /></FormField>
            <FormField label={t('Email penagihan', 'Billing email')} error={form.errors.email}><Input type="email" {...form.bind('email')} /></FormField>
            <FormField label={t('Telepon', 'Phone')} error={form.errors.phone} optional><Input {...form.bind('phone')} /></FormField>
            <div className="sm:col-span-2"><FormField label={t('Alamat', 'Address')} error={form.errors.legal_address} optional><Textarea rows={2} {...form.bind('legal_address')} /></FormField></div>
          </div>
        </Section>
        <Section title={t('Rekening bank', 'Bank accounts')} description={t('Pelanggan melihat rekening yang aktif saat membayar. Maksimal 10.', 'Customers see the active accounts when paying. Up to 10.')}>
          <div className="grid gap-3">
            {banks.length === 0 && <Alert tone="info">{t('Belum ada rekening. Tambahkan minimal satu agar pelanggan tahu ke mana harus transfer.', 'No accounts yet. Add at least one so customers know where to transfer.')}</Alert>}
            {banks.map((b, i) => (
              <div key={b.id ?? `n${i}`} className="grid gap-3 rounded-lg border border-line p-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <FormField label={t('Bank', 'Bank')} error={bankErr(i, 'bank')} required><Input value={b.bank} placeholder="BCA" onChange={(e) => setBank(i, { bank: e.target.value })} /></FormField>
                  <FormField label={t('Nomor rekening', 'Account number')} error={bankErr(i, 'account_number')} required><Input mono value={b.account_number} onChange={(e) => setBank(i, { account_number: e.target.value })} /></FormField>
                  <FormField label={t('Atas nama', 'Account holder')} error={bankErr(i, 'account_name')} required><Input value={b.account_name} onChange={(e) => setBank(i, { account_name: e.target.value })} /></FormField>
                  <FormField label={t('Cabang', 'Branch')} error={bankErr(i, 'branch')} optional><Input value={b.branch} onChange={(e) => setBank(i, { branch: e.target.value })} /></FormField>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Switch checked={b.active} onCheckedChange={(v) => setBank(i, { active: v })} label={t('Tampilkan ke pelanggan', 'Show to customers')} />
                  <IconButton icon={Trash2} variant="ghost" label={t(`Hapus rekening ${b.bank || i + 1}`, `Remove account ${b.bank || i + 1}`)} onClick={() => setBanks(banks.filter((_, idx) => idx !== i))} />
                </div>
              </div>
            ))}
            {form.errors.bank_accounts && <p role="alert" className="text-sm text-danger">{form.errors.bank_accounts}</p>}
            <div><Button type="button" variant="outline" icon={Plus} disabled={banks.length >= 10} onClick={() => setBanks([...banks, { id: undefined, bank: '', account_number: '', account_name: '', branch: '', note: '', active: true }])}>{t('Tambah rekening', 'Add account')}</Button></div>
          </div>
        </Section>
        <Section title={t('Instruksi & catatan kaki', 'Instructions & footer')}>
          <div className="grid gap-4">
            <FormField label={t('Petunjuk pembayaran', 'Payment instructions')} error={form.errors.instructions} hint={t('Tampil di samping rekening, mis. "Mohon cantumkan nomor tagihan pada berita transfer."', 'Shown next to the accounts, e.g. "Please put the invoice number in the transfer note."')} optional><Textarea rows={3} {...form.bind('instructions')} /></FormField>
            <FormField label={t('Catatan kaki tagihan', 'Invoice footer')} error={form.errors.footer_note} optional><Textarea rows={2} {...form.bind('footer_note')} /></FormField>
          </div>
        </Section>
      </SectionStack>
      <SaveBar dirty={form.dirty} saving={form.submitting} onReset={() => form.reset()}
        onSave={form.handleSubmit(async (v) => {
          const body = { ...v, bank_accounts: v.bank_accounts.map((b) => ({ ...(b.id ? { id: b.id } : {}), bank: b.bank, account_number: b.account_number, account_name: b.account_name, branch: b.branch || undefined, note: b.note || undefined, active: b.active })) };
          const res = await save.mutateAsync(body);
          form.reset(pick(res));
        })} />
      <Section title="QRIS" description={t('Unggah gambar QRIS toko Anda. Pelanggan memindainya untuk membayar.', 'Upload your shop QRIS image. Customers scan it to pay.')}>
        <div className="grid gap-4 sm:grid-cols-[220px_minmax(0,1fr)] sm:items-start">
          {qris ? (
            <div className="grid justify-items-center gap-2">
              <img src={`${qris.url}${qris.url.includes('?') ? '&' : '?'}v=${encodeURIComponent(qris.uploaded_at)}`} alt={t('QRIS saat ini', 'Current QRIS')} className="size-52 rounded-lg border border-line bg-white object-contain p-2" />
              <Button variant="danger-outline" size="sm" icon={Trash2} loading={removeQris.isPending} onClick={() => void confirm({ title: t('Hapus gambar QRIS?', 'Remove the QRIS image?'), description: t('Pelanggan tidak lagi melihat QRIS saat membayar. Anda bisa mengunggah lagi nanti.', 'Customers will no longer see QRIS when paying. You can upload again later.'), danger: true, confirmLabel: t('Hapus', 'Remove'), onConfirm: () => removeQris.mutateAsync(undefined) })}>{t('Hapus QRIS', 'Remove QRIS')}</Button>
            </div>
          ) : (
            <div className="grid justify-items-center gap-2 rounded-lg border border-dashed border-line p-6 text-center text-sm text-fg-muted"><QrCode className="size-8" aria-hidden />{t('Belum ada QRIS', 'No QRIS yet')}</div>
          )}
          <FileDropzone url={`${URL}/qris`} accept="image/png,image/jpeg,image/webp" maxSize={2 * 1024 * 1024} compact
            hint={t('PNG, JPG atau WebP, maksimal 2 MB. Gambar lama akan diganti.', 'PNG, JPG or WebP, 2 MB at most. The old image is replaced.')}
            onComplete={() => { invalidate(URL); void fetchQris(setQris); }} />
        </div>
      </Section>
    </div>
  );
}

async function fetchQris(set: (q: Profile['qris']) => void) {
  try { const p = await api<Profile>(URL); set(p.qris); } catch { /* shown on next load */ }
}
