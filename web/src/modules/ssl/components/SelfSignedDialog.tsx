import { ShieldAlert } from 'lucide-react';
import { useEffect } from 'react';
import { Alert, FormDialog, FormField, Input, Select } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { COUNTRY_RE } from '../api';
import { useSiteDomains } from './hooks';

const splitNames = (s: string) => s.split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);

/** Self-signed certificate (hosting accounts). */
export default function SelfSignedDialog({ accountId, open, onOpenChange, initialDomainId }: { accountId: number; open: boolean; onOpenChange: (v: boolean) => void; initialDomainId?: number | null }) {
  const base = `/api/accounts/${accountId}/ssl`;
  const { sites } = useSiteDomains(accountId, open);
  const form = useForm({ domain_id: 0, names: '', days: 365, key_bits: 2048, organization: '', organization_unit: '', city: '', state: '', country: 'ID', email: '' }, {
    validate: (v) => ({
      domain_id: !v.domain_id && { id: 'Pilih domain', en: 'Select a domain' },
      names: splitNames(v.names).length > 20 && { id: 'Maksimal 20 nama', en: 'At most 20 names' },
      days: (!Number.isInteger(Number(v.days)) || Number(v.days) < 1 || Number(v.days) > 3650) && { id: 'Isi 1 sampai 3650 hari', en: 'Enter 1 to 3650 days' },
      country: !!v.country.trim() && !COUNTRY_RE.test(v.country.trim()) && { id: 'Isi 2 huruf, contoh ID', en: 'Enter 2 letters, e.g. ID' },
    }),
  });
  const create = useApiMutation({
    url: `${base}/selfsigned`,
    errorToast: false,
    invalidate: [base, `/api/accounts/${accountId}`],
    success: { id: 'Berhasil membuat sertifikat self-signed', en: 'Self-signed certificate created' },
  });
  useEffect(() => {
    if (open && !form.values.domain_id) {
      const first = initialDomainId ?? sites[0]?.domain_id;
      if (first) form.setValue('domain_id', first);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sites.length, initialDomainId]);
  const v = form.values;
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { onOpenChange(o); if (!o) form.reset(); }}
      icon={ShieldAlert}
      title={t('Buat sertifikat self-signed', 'Create a self-signed certificate')}
      submitLabel={t('Buat sertifikat', 'Create certificate')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (val) => {
        const body: any = { domain_id: val.domain_id, days: Number(val.days), key_bits: Number(val.key_bits) };
        const names = splitNames(val.names);
        if (names.length) body.names = names;
        (['organization', 'organization_unit', 'city', 'state', 'country', 'email'] as const).forEach((k) => { if (String(val[k]).trim()) body[k] = String(val[k]).trim(); });
        await create.mutateAsync(body);
        onOpenChange(false);
        form.reset();
      })}
    >
      <div className="grid gap-4">
        <Alert tone="warning" title={t('Hanya untuk uji coba', 'For testing only')}>
          {t('Browser akan menampilkan peringatan "tidak aman" kepada pengunjung. Untuk situs publik gunakan AutoSSL (gratis).', 'Browsers will show a "not secure" warning to visitors. For public sites use AutoSSL (free).')}
        </Alert>
        <FormField label={t('Domain', 'Domain')} error={form.errors.domain_id} required>
          <Select value={String(v.domain_id || '')} onChange={(e) => form.setValue('domain_id', Number(e.target.value))} options={sites.map((s) => ({ value: String(s.domain_id), label: s.domain }))} placeholder={t('Pilih domain', 'Select a domain')} />
        </FormField>
        <FormField label={t('Nama tambahan', 'Extra names')} hint={t('Opsional, pisahkan dengan koma atau spasi. Contoh: www.tokoanda.id', 'Optional, separated by commas or spaces. Example: www.yourshop.id')} error={form.errors.names}>
          <Input mono {...form.bind('names')} />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Masa berlaku', 'Validity')} error={form.errors.days}>
            <Input type="number" min={1} max={3650} suffix={t('hari', 'days')} {...form.bind('days')} />
          </FormField>
          <FormField label={t('Panjang kunci', 'Key size')} error={form.errors.key_bits}>
            <Select value={String(v.key_bits)} onChange={(e) => form.setValue('key_bits', Number(e.target.value))} options={['2048', '3072', '4096'].map((x) => ({ value: x, label: `RSA ${x}` }))} />
          </FormField>
          <FormField label={t('Organisasi', 'Organization')} optional error={form.errors.organization}><Input {...form.bind('organization')} /></FormField>
          <FormField label={t('Unit organisasi', 'Organization unit')} optional error={form.errors.organization_unit}><Input {...form.bind('organization_unit')} /></FormField>
          <FormField label={t('Kota', 'City')} optional error={form.errors.city}><Input {...form.bind('city')} /></FormField>
          <FormField label={t('Provinsi', 'State')} optional error={form.errors.state}><Input {...form.bind('state')} /></FormField>
          <FormField label={t('Negara', 'Country')} hint={t('2 huruf, contoh ID', '2 letters, e.g. ID')} optional error={form.errors.country}><Input maxLength={2} {...form.bind('country')} /></FormField>
          <FormField label="Email" optional error={form.errors.email}><Input type="email" {...form.bind('email')} /></FormField>
        </div>
      </div>
    </FormDialog>
  );
}
