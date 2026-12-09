import { ShieldPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Alert, Checkbox, FormDialog, FormField, RadioGroup, Select } from '@/components/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { PemField } from './PemField';
import { useSiteDomains, useSslKeys } from './hooks';

export default function InstallCertDialog({ accountId, open, onOpenChange, initialDomainId }: { accountId: number; open: boolean; onOpenChange: (v: boolean) => void; initialDomainId?: number | null }) {
  const base = `/api/accounts/${accountId}/ssl`;
  const { sites } = useSiteDomains(accountId, open);
  const { keys } = useSslKeys(accountId, open);
  const form = useForm({ domain_id: 0, certificate: '', keySource: 'auto' as 'auto' | 'paste' | 'stored', private_key: '', key_id: 0, ca_bundle: '', also_apply_to: [] as number[] }, {
    validate: (v) => ({
      domain_id: !v.domain_id && { id: 'Pilih domain', en: 'Select a domain' },
      certificate: !v.certificate.trim() ? { id: 'Wajib diisi', en: 'Required' } : !v.certificate.includes('-----BEGIN CERTIFICATE-----') && { id: 'Tempel sertifikat format PEM (diawali -----BEGIN CERTIFICATE-----)', en: 'Paste a PEM certificate (starting with -----BEGIN CERTIFICATE-----)' },
      private_key: v.keySource === 'paste' && !v.private_key.trim() && { id: 'Wajib diisi', en: 'Required' },
      key_id: v.keySource === 'stored' && !v.key_id && { id: 'Pilih kunci', en: 'Select a key' },
    }),
  });
  const install = useApiMutation<any, { warnings?: string[]; applied_to?: string[]; domain?: string }>({
    url: `${base}/install`,
    errorToast: false,
    invalidate: [base, `/api/accounts/${accountId}`],
  });

  useEffect(() => {
    if (open && !form.values.domain_id) {
      const first = initialDomainId ?? sites[0]?.domain_id;
      if (first) form.setValue('domain_id', first);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sites.length, initialDomainId]);

  const [apiError, setApiError] = useState<string | null>(null);
  const v = form.values;
  const others = sites.filter((s) => s.domain_id !== v.domain_id);

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { onOpenChange(o); if (!o) { form.reset(); setApiError(null); } }}
      icon={ShieldPlus}
      size="xl"
      title={t('Pasang sertifikat sendiri', 'Install your own certificate')}
      description={t('Gunakan sertifikat dari penerbit lain (misalnya Sectigo atau DigiCert). Sertifikat dan kunci harus cocok.', 'Use a certificate from another issuer (e.g. Sectigo or DigiCert). The certificate and key must match.')}
      submitLabel={t('Pasang sertifikat', 'Install certificate')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (val) => {
        const body: any = { domain_id: val.domain_id, certificate: val.certificate.trim() };
        if (val.keySource === 'paste') body.private_key = val.private_key.trim();
        if (val.keySource === 'stored') body.key_id = val.key_id;
        if (val.ca_bundle.trim()) body.ca_bundle = val.ca_bundle.trim();
        if (val.also_apply_to.length) body.also_apply_to = val.also_apply_to;
        setApiError(null);
        let res: { warnings?: string[] };
        try {
          res = await install.mutateAsync(body);
        } catch (e) {
          // Validation problems without a field (unreadable PEM, key mismatch, expired…) stay visible inside the dialog.
          if (e instanceof ApiError && !Object.keys(e.fields ?? {}).length) { setApiError(errorMessage(e)); return; }
          throw e;
        }
        toast.success(t('Berhasil memasang sertifikat', 'Certificate installed successfully'));
        (res.warnings ?? []).forEach((w) => toast.warning(w));
        onOpenChange(false);
        form.reset();
        setApiError(null);
      })}
    >
      <div className="grid gap-4">
        {apiError && <Alert tone="danger" title={t('Sertifikat belum bisa dipasang', 'The certificate could not be installed')}>{apiError}</Alert>}
        <FormField label={t('Domain', 'Domain')} error={form.errors.domain_id} required>
          <Select
            value={String(v.domain_id || '')}
            onChange={(e) => form.setValue('domain_id', Number(e.target.value))}
            options={sites.map((s) => ({ value: String(s.domain_id), label: s.domain }))}
            placeholder={t('Pilih domain', 'Select a domain')}
          />
        </FormField>
        <PemField label={t('Sertifikat (CRT)', 'Certificate (CRT)')} value={v.certificate} onChange={(x) => form.setValue('certificate', x)} error={form.errors.certificate} required />
        <FormField label={t('Kunci pribadi', 'Private key')} error={form.errors.private_key ?? form.errors.key_id}>
          <RadioGroup
            value={v.keySource}
            onValueChange={(x) => form.setValue('keySource', x as any)}
            options={[
              { value: 'auto', label: t('Cari otomatis', 'Find automatically'), description: t('Dari kunci yang Anda buat di panel (setelah membuat CSR).', 'From keys you generated in the panel (after creating a CSR).') },
              { value: 'stored', label: t('Pilih kunci tersimpan', 'Use a stored key'), disabled: keys.length === 0 },
              { value: 'paste', label: t('Tempel kunci pribadi', 'Paste a private key'), description: t('Format PEM tanpa kata sandi.', 'PEM format, not password protected.') },
            ]}
          />
        </FormField>
        {v.keySource === 'stored' && (
          <FormField label={t('Kunci tersimpan', 'Stored key')} error={form.errors.key_id} required>
            <Select
              value={String(v.key_id || '')}
              onChange={(e) => form.setValue('key_id', Number(e.target.value))}
              options={keys.map((k) => ({ value: String(k.id), label: `${k.name} (RSA ${k.key_bits})` }))}
              placeholder={t('Pilih kunci', 'Select a key')}
            />
          </FormField>
        )}
        {v.keySource === 'paste' && (
          <PemField label={t('Kunci pribadi (KEY)', 'Private key (KEY)')} value={v.private_key} onChange={(x) => form.setValue('private_key', x)} error={form.errors.private_key} placeholder="-----BEGIN PRIVATE KEY-----" required />
        )}
        <PemField label={t('CA bundle', 'CA bundle')} hint={t('Sertifikat perantara dari penerbit. Biasanya sudah ada di email penerbit.', 'Intermediate certificates from the issuer, usually included in their email.')} value={v.ca_bundle} onChange={(x) => form.setValue('ca_bundle', x)} error={form.errors.ca_bundle} optional rows={4} />
        {others.length > 0 && (
          <FormField label={t('Pakai juga untuk domain lain', 'Also apply to other domains')} hint={t('Berguna untuk sertifikat wildcard atau multi-domain.', 'Useful for wildcard or multi-domain certificates.')}>
            <div className="grid gap-2 sm:grid-cols-2">
              {others.map((o) => (
                <Checkbox
                  key={o.domain_id}
                  label={o.domain}
                  checked={v.also_apply_to.includes(o.domain_id)}
                  onCheckedChange={(c) => form.setValue('also_apply_to', c === true ? [...v.also_apply_to, o.domain_id] : v.also_apply_to.filter((i) => i !== o.domain_id))}
                />
              ))}
            </div>
          </FormField>
        )}
        <Alert tone="info">{t('Sertifikat kustom tidak diganti AutoSSL selama masih berlaku.', 'AutoSSL will not replace a custom certificate while it is still valid.')}</Alert>
      </div>
    </FormDialog>
  );
}
