import { Upload } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, FormDialog, FormField, Input, Progress, Select, Textarea } from '@/components/ui';
import { ApiError, upload } from '@/lib/api';
import { formatIDR } from '@/lib/format';
import { t } from '@/lib/i18n';
import { invalidate } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { amountProblem, methodOptions } from '../api';

const MAX = 5 * 1024 * 1024;
export const todayJakarta = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  invoice: { id: number; number: string; balance: number } | null;
}

/** Customer: upload a proof of transfer for an unpaid invoice. */
export function ProofDialog({ open, onOpenChange, invoice }: Props) {
  if (!invoice) return null;
  return <ProofForm key={invoice.id} open={open} onOpenChange={onOpenChange} invoice={invoice} />;
}

function ProofForm({ open, onOpenChange, invoice }: Props & { invoice: NonNullable<Props['invoice']> }) {
  const form = useForm({ amount: invoice.balance, method: 'bank_transfer', bank: '', sender_name: '', reference: '', paid_date: todayJakarta(), note: '' }, {
    validate: (v) => ({
      amount: amountProblem(v.amount, invoice.balance),
      paid_date: !!v.paid_date && v.paid_date > todayJakarta() && { id: 'Tanggal transfer tidak boleh di masa depan.', en: 'The transfer date cannot be in the future.' },
    }),
  });
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState('');
  const [pct, setPct] = useState(0);

  function close(v: boolean) {
    onOpenChange(v);
    if (!v) { form.reset(); setFile(null); setFileError(''); setPct(0); }
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={close}
      icon={Upload}
      size="lg"
      title={t(`Unggah bukti bayar ${invoice.number}`, `Upload payment proof for ${invoice.number}`)}
      description={t('Kami akan memeriksa bukti Anda. Setelah dikonfirmasi, tagihan berstatus lunas dan layanan Anda diperpanjang.', 'We will check your proof. Once confirmed, the invoice is marked paid and your service is renewed.')}
      submitLabel={t('Kirim bukti', 'Send proof')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        if (!file) { setFileError(t('Pilih berkas bukti transfer dulu.', 'Choose the proof file first.')); return; }
        if (file.size > MAX) { setFileError(t('Ukuran berkas maksimal 5 MB.', 'The file can be 5 MB at most.')); return; }
        const fd = new FormData();
        fd.append('amount', String(v.amount));
        for (const k of ['method', 'bank', 'sender_name', 'reference', 'paid_date', 'note'] as const) if (v[k]) fd.append(k, String(v[k]));
        fd.append('file', file);
        try {
          await upload(`/api/me/billing/invoices/${invoice.id}/proofs`, fd, setPct);
        } catch (e) {
          setPct(0);
          // File problems (type, size, content, virus) come back as a plain 400: show them under the file input.
          if (e instanceof ApiError && e.status === 400 && !Object.keys(e.fields).length) { setFileError(e.message); return; }
          throw e;
        }
        toast.success(t('Berhasil mengirim bukti pembayaran', 'Payment proof sent successfully'));
        invalidate('/api/me/billing', '/api/accounts');
        close(false);
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Berkas bukti transfer', 'Proof file')} htmlFor="proof-file" error={fileError || form.errors.file} hint={t('Foto/screenshot (JPG, PNG, WebP) atau PDF, maksimal 5 MB.', 'Photo/screenshot (JPG, PNG, WebP) or PDF, 5 MB at most.')} required>
          <input
            id="proof-file"
            type="file"
            accept="image/png,image/jpeg,image/webp,application/pdf"
            aria-invalid={fileError ? true : undefined}
            onChange={(e) => { setFile(e.target.files?.[0] ?? null); setFileError(''); }}
            className="block w-full rounded-lg border border-line bg-surface p-2 text-sm text-fg file:mr-3 file:rounded-md file:border-0 file:bg-primary-soft file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-primary-text"
          />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Jumlah dibayar', 'Amount paid')} error={form.errors.amount} hint={t(`Sisa tagihan ${formatIDR(invoice.balance)}`, `Balance due ${formatIDR(invoice.balance)}`)}>
            <Input type="number" min={1} max={invoice.balance} prefix="Rp" {...form.bind('amount')} />
          </FormField>
          <FormField label={t('Tanggal transfer', 'Transfer date')} error={form.errors.paid_date}>
            <Input type="date" max={todayJakarta()} {...form.bind('paid_date')} />
          </FormField>
          <FormField label={t('Metode', 'Method')} error={form.errors.method}>
            <Select options={methodOptions()} {...form.bind('method')} />
          </FormField>
          <FormField label={t('Bank asal', 'Sender bank')} error={form.errors.bank} optional>
            <Input placeholder="BCA, Mandiri…" {...form.bind('bank')} />
          </FormField>
          <FormField label={t('Nama pengirim', 'Sender name')} error={form.errors.sender_name} optional>
            <Input {...form.bind('sender_name')} />
          </FormField>
          <FormField label={t('No. referensi', 'Reference no.')} error={form.errors.reference} optional>
            <Input {...form.bind('reference')} />
          </FormField>
        </div>
        <FormField label={t('Catatan', 'Note')} error={form.errors.note} optional>
          <Textarea rows={2} {...form.bind('note')} />
        </FormField>
        {form.submitting && pct > 0 && <Progress value={pct} />}
        <Alert tone="info">{t('Anda bisa menarik bukti selama belum diperiksa.', 'You can withdraw the proof as long as it has not been reviewed.')}</Alert>
      </div>
    </FormDialog>
  );
}
