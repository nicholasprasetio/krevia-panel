import { ImageOff } from 'lucide-react';
import { Alert, FormField, Input, PageHeader, PageLoader, Section, SectionStack, SaveBar, Switch, Textarea, ErrorState } from '@/components/ui';
import { formatDate } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { ApiError } from '@/lib/api';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { accountBase } from '../api';

interface Hotlink {
  enabled: boolean; allowed_urls: string[]; extensions: string[]; allow_direct: boolean; redirect_url: string | null;
  own_domains: string[]; default_extensions: string[]; updated_at: string | null;
}

export default function HotlinkProtection() {
  const accountId = useAccountId();
  const base = `${accountBase(accountId)}/hotlink`;
  const q = useApi<Hotlink>(base);
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return q.data ? <HotlinkForm base={base} initial={q.data} /> : <PageLoader />;
}

const toForm = (h: Hotlink) => ({
  enabled: h.enabled,
  allowed: h.allowed_urls.join('\n'),
  extensions: h.extensions.join(', '),
  allow_direct: h.allow_direct,
  redirect_url: h.redirect_url ?? '',
});

function HotlinkForm({ base, initial }: { base: string; initial: Hotlink }) {
  const form = useForm(toForm(initial));
  const save = useApiMutation<unknown, Hotlink>({
    method: 'PUT', url: base, invalidate: [base], errorToast: false,
    success: { id: 'Berhasil menyimpan perlindungan hotlink', en: 'Hotlink protection saved' },
  });
  const split = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  const v = form.values;
  return (
    <div className="grid gap-6 pb-24">
      <PageHeader
        title={t('Perlindungan Hotlink', 'Hotlink Protection')}
        description={t('Cegah website lain menampilkan gambar Anda langsung dari server ini dan memakai kuota Anda.', 'Stop other websites from showing your images straight from this server and using your bandwidth.')}
        icon={ImageOff}
      />
      <SectionStack>
        <Section title={t('Status', 'Status')} description={t('Berlaku untuk semua website di akun ini.', 'Applies to every website in this account.')}>
          <Switch {...form.bindCheck('enabled')} label={t('Aktifkan perlindungan hotlink', 'Turn on hotlink protection')}
            description={t('Permintaan dari situs yang tidak diizinkan akan ditolak atau dialihkan.', 'Requests from sites that are not allowed are refused or redirected.')} />
          {initial.own_domains.length > 0 && (
            <div className="mt-3 grid gap-2 text-sm text-fg-muted">
              <span>{t('Domain Anda selalu diizinkan, termasuk subdomainnya:', 'Your own domains are always allowed, including their subdomains:')}</span>
              <ul className="flex flex-wrap gap-1.5" aria-label={t('Domain Anda', 'Your domains')}>
                {initial.own_domains.map((d) => (
                  <li key={d} className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-xs text-fg">{d}</li>
                ))}
              </ul>
            </div>
          )}
        </Section>
        <Section title={t('Situs yang diizinkan', 'Allowed sites')} description={t('Situs lain yang boleh menampilkan file Anda, misalnya mesin pencari atau media sosial.', 'Other sites that may show your files, for example search engines or social media.')}>
          <div className="grid gap-4">
            <FormField label={t('Alamat situs (satu per baris)', 'Site addresses (one per line)')} hint={t('Contoh: google.com atau https://facebook.com. Subdomain ikut diizinkan.', 'Example: google.com or https://facebook.com. Subdomains are allowed too.')} error={form.errors.allowed_urls}>
              <Textarea mono rows={5} disabled={!v.enabled} {...form.bind('allowed')} placeholder={'google.com\nfacebook.com'} />
            </FormField>
            <Switch {...form.bindCheck('allow_direct')} disabled={!v.enabled}
              label={t('Izinkan akses langsung', 'Allow direct access')}
              description={t('Biarkan permintaan tanpa asal situs, misalnya saat gambar dibuka langsung di browser atau lewat aplikasi email.', 'Let requests with no referring site through, for example when an image is opened directly in the browser or in an email app.')} />
          </div>
        </Section>
        <Section title={t('Jenis file yang dilindungi', 'Protected file types')} description={t('Pisahkan dengan koma.', 'Separate with commas.')}>
          <div className="grid gap-4">
            <FormField label={t('Ekstensi file', 'File extensions')}
              hint={t(`Kosongkan untuk memakai bawaan: ${initial.default_extensions.join(', ')}.`, `Leave empty for the default: ${initial.default_extensions.join(', ')}.`)}
              error={form.errors.extensions}>
              <Input mono disabled={!v.enabled} {...form.bind('extensions')} placeholder={initial.default_extensions.join(', ')} />
            </FormField>
            <FormField label={t('Alihkan ke gambar pengganti', 'Redirect to a replacement image')} optional
              hint={t('Kosongkan untuk menampilkan pesan "dilarang" (403).', 'Leave empty to answer "forbidden" (403).')} error={form.errors.redirect_url}>
              <Input mono disabled={!v.enabled} {...form.bind('redirect_url')} placeholder="https://contoh.com/dilarang.png" />
            </FormField>
          </div>
        </Section>
      </SectionStack>
      {v.enabled && !v.allow_direct && (
        <Alert tone="warning">{t('Tanpa akses langsung, gambar tidak muncul bagi pengunjung yang menyembunyikan asal situsnya (beberapa browser dan aplikasi).', 'Without direct access, images will not load for visitors who hide the referring site (some browsers and apps).')}</Alert>
      )}
      <SaveBar
        dirty={form.dirty}
        saving={form.submitting}
        onReset={() => form.reset()}
        message={initial.updated_at ? t(`Terakhir disimpan ${formatDate(initial.updated_at)}`, `Last saved ${formatDate(initial.updated_at)}`) : undefined}
        onSave={form.handleSubmit(async (x) => {
          let res: Hotlink;
          try {
            res = await save.mutateAsync({
              enabled: x.enabled,
              allowed_urls: split(x.allowed),
              extensions: split(x.extensions).map((e) => e.replace(/^\./, '')),
              allow_direct: x.allow_direct,
              redirect_url: x.redirect_url.trim() || null,
            });
          } catch (e) {
            // The server names the bad value in its message but sends no field key: put it under the right input.
            if (e instanceof ApiError && e.status === 400 && !Object.keys(e.fields).length) {
              if (/ekstensi|extension/i.test(e.message)) return form.setError('extensions', e.message);
              if (/pengalihan|redirect/i.test(e.message)) return form.setError('redirect_url', e.message);
              if (/domain/i.test(e.message)) return form.setError('allowed_urls', e.message);
            }
            throw e;
          }
          form.reset(toForm(res));
        })}
      />
    </div>
  );
}
