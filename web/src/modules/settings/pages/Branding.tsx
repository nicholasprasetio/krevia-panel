import { ImageOff, Palette, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, confirm, FileDropzone, FormField, Input, PageHeader, PageLoader, Section, SectionStack, SaveBar, Textarea, ErrorState } from '@/components/ui';
import { formatBytes, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { fe, API, type Branding as BrandingData, type ImageInfo } from '../api';

const URL_ = `${API}/settings/branding`;
const FIELDS = ['company_name', 'panel_name', 'short_name', 'tagline', 'primary_color', 'support_email', 'support_url', 'footer_text', 'login_message'] as const;
type Values = Record<(typeof FIELDS)[number], string>;
const pick = (b: BrandingData): Values => Object.fromEntries(FIELDS.map((k) => [k, b[k] ?? ''])) as Values;
const HEX = /^#[0-9a-fA-F]{6}$/;
/** WCAG contrast ratio of white text on the given colour (1 = invisible .. 21). */
function contrastWithWhite(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

export default function Branding() {
  const q = useApi<BrandingData>(URL_);
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return q.data ? <BrandingForm data={q.data} /> : <PageLoader />;
}

function BrandingForm({ data }: { data: BrandingData }) {
  const form = useForm<Values>(pick(data), {
    validate: (v) => ({
      company_name: !v.company_name.trim() && { id: 'Nama perusahaan wajib diisi', en: 'Company name is required' },
      panel_name: !v.panel_name.trim() && { id: 'Nama panel wajib diisi', en: 'Panel name is required' },
      short_name: !v.short_name.trim() && { id: 'Nama singkat wajib diisi', en: 'Short name is required' },
      primary_color: !HEX.test(v.primary_color) && { id: 'Gunakan format #RRGGBB, contoh #2563eb', en: 'Use the #RRGGBB format, e.g. #2563eb' },
    }),
  });
  const [warnings, setWarnings] = useState<string[]>([]);
  const save = useApiMutation<Values, BrandingData>({
    method: 'PUT', url: URL_, errorToast: false, invalidate: [URL_, '/api/auth/meta'],
    success: { id: 'Berhasil menyimpan branding', en: 'Branding saved' },
  });
  const v = form.values;
  const contrast = HEX.test(v.primary_color) ? contrastWithWhite(v.primary_color) : null;
  const tooLight = contrast !== null && contrast < 3;

  return (
    <div className="grid gap-6 pb-24">
      <PageHeader icon={Palette} title={t('Branding', 'Branding')} description={t('Atur nama, logo, dan warna agar panel tampil sebagai milik perusahaan Anda.', 'Set the name, logo and colors so the panel looks like your own company.')} />
      {!tooLight && warnings.map((w) => <Alert key={w} tone="warning">{w}</Alert>)}

      <SectionStack>
        <Section title={t('Identitas', 'Identity')} description={t('Nama yang tampil di halaman login, sidebar, dan email.', 'Names shown on the login page, sidebar and emails.')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('Nama perusahaan', 'Company name')} error={fe(form.errors.company_name)} required><Input maxLength={120} {...form.bind('company_name')} /></FormField>
            <FormField label={t('Nama panel', 'Panel name')} error={fe(form.errors.panel_name)} required><Input maxLength={60} {...form.bind('panel_name')} /></FormField>
            <FormField label={t('Nama singkat', 'Short name')} hint={t('Dipakai di tempat sempit, maksimal 20 huruf.', 'Used in tight spaces, 20 characters at most.')} error={fe(form.errors.short_name)} required><Input maxLength={20} {...form.bind('short_name')} /></FormField>
            <FormField label="Tagline" hint={t('Kalimat pendek di bawah logo.', 'A short line under the logo.')} error={fe(form.errors.tagline)} optional><Input maxLength={160} {...form.bind('tagline')} /></FormField>
          </div>
        </Section>

        <Section title="Logo & favicon" description={t('Logo tampil di sidebar dan halaman login. Favicon adalah ikon kecil di tab browser.', 'The logo appears in the sidebar and on the login page. The favicon is the small icon in the browser tab.')}>
          <div className="grid gap-6 md:grid-cols-2">
            <ImageSlot kind="logo" info={data.logo} url={data.logo_url} accept="image/png,image/jpeg,image/webp,image/svg+xml"
              title="Logo" hint={t('PNG, JPG, WebP atau SVG.', 'PNG, JPG, WebP or SVG.')} maxSize={2 * 1024 * 1024} />
            <ImageSlot kind="favicon" info={data.favicon} url={data.favicon_url} accept="image/png,image/x-icon,image/vnd.microsoft.icon,image/svg+xml,image/webp,image/jpeg,.ico"
              title="Favicon" hint={t('PNG, ICO atau SVG persegi.', 'A square PNG, ICO or SVG.')} maxSize={512 * 1024} />
          </div>
        </Section>

        <Section title={t('Warna utama', 'Primary color')} description={t('Dipakai pada tombol utama dan tautan. Pilih warna yang cukup gelap agar teks putih tetap terbaca.', 'Used for primary buttons and links. Pick a color dark enough for white text to stay readable.')}>
          <div className="grid gap-5 lg:grid-cols-2">
            <div className="grid content-start gap-3">
            <FormField label={t('Kode warna', 'Color code')} hint={contrast !== null ? t(`Format #RRGGBB. Kontras dengan teks putih ${contrast.toFixed(1).replace('.', ',')} : 1.`, `#RRGGBB format. Contrast with white text ${contrast.toFixed(1)} : 1.`) : t('Format #RRGGBB.', '#RRGGBB format.')} error={fe(form.errors.primary_color)} required>
              <Input mono maxLength={7} icon={undefined} trailing={
                <input type="color" aria-label={t('Pilih warna', 'Pick a color')} value={HEX.test(v.primary_color) ? v.primary_color : '#2563eb'}
                  onChange={(e) => form.setValue('primary_color', e.target.value)} className="size-7 cursor-pointer rounded border border-line bg-transparent p-0" />
              } {...form.bind('primary_color')} />
            </FormField>
            {tooLight && <Alert tone="warning">{t('Warna ini terlalu terang: teks putih di tombol akan sulit dibaca. Pilih warna yang lebih gelap (kontras minimal 3 : 1).', 'This color is too light: white text on buttons will be hard to read. Pick a darker color (contrast of at least 3 : 1).')}</Alert>}
            </div>
            <Preview v={v} logoUrl={data.logo_url} />
          </div>
        </Section>

        <Section title={t('Kontak & teks', 'Contact & texts')} description={t('Ditampilkan kepada pelanggan di halaman login dan footer.', 'Shown to customers on the login page and footer.')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('Email bantuan', 'Support email')} error={fe(form.errors.support_email)} optional><Input type="email" placeholder="support@perusahaan.id" {...form.bind('support_email')} /></FormField>
            <FormField label={t('Alamat pusat bantuan', 'Support URL')} error={fe(form.errors.support_url)} optional><Input type="url" placeholder="https://" {...form.bind('support_url')} /></FormField>
            <FormField className="sm:col-span-2" label={t('Teks footer', 'Footer text')} error={fe(form.errors.footer_text)} optional><Input maxLength={300} {...form.bind('footer_text')} /></FormField>
            <FormField className="sm:col-span-2" label={t('Pesan di halaman login', 'Login page message')} hint={t('Misalnya info maintenance atau sambutan. Maksimal 500 huruf.', 'For example a maintenance note or a welcome. 500 characters at most.')} error={fe(form.errors.login_message)} optional>
              <Textarea rows={3} maxLength={500} {...form.bind('login_message')} />
            </FormField>
          </div>
        </Section>
      </SectionStack>

      <SaveBar dirty={form.dirty} saving={form.submitting} onReset={() => form.reset()}
        onSave={form.handleSubmit(async (vals) => { const res = await save.mutateAsync(vals); setWarnings(res.warnings ?? []); form.reset(pick(res)); })} />
    </div>
  );
}

function Preview({ v, logoUrl }: { v: Values; logoUrl: string | null }) {
  const color = HEX.test(v.primary_color) ? v.primary_color : '#2563eb';
  return (
    <div className="grid gap-2" aria-label={t('Pratinjau', 'Preview')}>
      <span className="text-sm font-medium">{t('Pratinjau langsung', 'Live preview')}</span>
      <div className="overflow-hidden rounded-xl border border-line bg-canvas">
        <div className="flex items-center gap-2.5 border-b border-line bg-surface px-4 py-3">
          {logoUrl ? <img src={logoUrl} alt="" className="h-7 max-w-28 object-contain" /> : (
            <span className="grid size-7 place-items-center rounded-md text-sm font-bold text-white" style={{ backgroundColor: color }} aria-hidden>{(v.short_name || v.panel_name || 'K').slice(0, 1).toUpperCase()}</span>
          )}
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{v.panel_name || t('Nama panel', 'Panel name')}</div>
            <div className="truncate text-xs text-fg-muted">{v.tagline || v.company_name}</div>
          </div>
        </div>
        <div className="grid gap-3 p-4">
          <div className="text-sm font-medium">{t('Masuk ke akun Anda', 'Sign in to your account')}</div>
          {v.login_message && <div className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-fg-muted">{v.login_message}</div>}
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex h-9 items-center rounded-lg px-4 text-sm font-medium text-white" style={{ backgroundColor: color }}>{t('Masuk', 'Sign in')}</span>
            <span className="text-sm font-medium underline-offset-2 hover:underline" style={{ color }}>{t('Lupa kata sandi?', 'Forgot password?')}</span>
          </div>
          {v.footer_text && <div className="border-t border-line pt-2 text-xs text-fg-subtle">{v.footer_text}</div>}
        </div>
      </div>
    </div>
  );
}

function ImageSlot({ kind, info, url, accept, title, hint, maxSize }: { kind: 'logo' | 'favicon'; info: ImageInfo; url: string | null; accept: string; title: string; hint: string; maxSize: number }) {
  const endpoint = `${URL_}/${kind}`;
  const remove = useApiMutation<void>({ method: 'DELETE', url: endpoint, invalidate: [URL_, '/api/auth/meta'],
    success: kind === 'logo' ? { id: 'Berhasil menghapus logo', en: 'Logo removed' } : { id: 'Berhasil menghapus favicon', en: 'Favicon removed' } });
  const done = () => void invalidate(URL_, '/api/auth/meta');
  return (
    <div className="grid content-start gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{title}</span>
        {info.set && (
          <Button size="xs" variant="ghost" icon={Trash2} loading={remove.isPending}
            onClick={async () => { if (await confirm({ title: t(`Hapus ${title}?`, `Remove the ${title}?`), description: t('Panel akan kembali memakai tampilan bawaan.', 'The panel goes back to its default look.'), danger: true, confirmLabel: t('Hapus', 'Remove'), onConfirm: () => remove.mutateAsync() })) { /* done */ } }}>
            {t('Hapus', 'Remove')}
          </Button>
        )}
      </div>
      <div className="flex min-h-24 items-center justify-center gap-4 rounded-xl border border-dashed border-line bg-surface-2 p-4">
        {url ? <img src={url} alt={title} className={kind === 'logo' ? 'max-h-16 max-w-full object-contain' : 'size-12 object-contain'} />
          : <div className="flex flex-col items-center gap-1 text-fg-subtle"><ImageOff className="size-6" aria-hidden /><span className="text-xs">{t('Belum ada gambar', 'No image yet')}</span></div>}
      </div>
      {info.set && <p className="text-xs text-fg-muted">{info.type} · {formatBytes(info.size)}{info.updated_at ? ` · ${formatRelative(info.updated_at)}` : ''}</p>}
      <FileDropzone url={endpoint} field="file" multiple={false} accept={accept} maxSize={maxSize} hint={hint} compact onComplete={done} />
    </div>
  );
}
