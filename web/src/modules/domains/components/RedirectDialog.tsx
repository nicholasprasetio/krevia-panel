import { ArrowRight, ArrowRightLeft } from 'lucide-react';
import { FormDialog, FormField, Input, RadioGroup, Select, Switch, Textarea } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { base, type Domain, type Redirect } from '../api';

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  accountId: number;
  redirect: Redirect | null;
  domains: Domain[];
  defaultDomainId?: number;
}

export function RedirectDialog({ open, onOpenChange, accountId, redirect, domains, defaultDomainId }: Props) {
  const editing = !!redirect;
  const form = useForm({
    domain_id: String(redirect?.domain_id ?? defaultDomainId ?? domains.find((d) => d.type === 'primary')?.id ?? domains[0]?.id ?? ''),
    source_path: redirect?.source_path ?? '/',
    destination: redirect?.destination ?? '',
    status_code: String(redirect?.status_code ?? 301),
    wildcard: redirect?.wildcard ?? false,
    www_handling: redirect?.www_handling ?? 'both',
    enabled: redirect?.enabled ?? true,
    note: redirect?.note ?? '',
  }, {
    validate: (x) => ({
      domain_id: !x.domain_id && { id: 'Pilih domainnya.', en: 'Choose the domain.' },
      source_path: x.source_path.trim() && !x.source_path.trim().startsWith('/') && { id: 'Path harus diawali garis miring, mis. /promo', en: 'The path must start with a slash, e.g. /promo' },
      destination: !x.destination.trim()
        ? { id: 'Isi alamat tujuan.', en: 'Enter the destination.' }
        : !/^(https?:\/\/\S+|\/\S*)$/i.test(x.destination.trim()) && { id: 'Tulis URL lengkap (https://…) atau path yang diawali /.', en: 'Enter a full URL (https://…) or a path starting with /.' },
    }),
  });
  const v = form.values;
  const dom = domains.find((d) => String(d.id) === v.domain_id);
  const save = useApiMutation<Record<string, unknown>, Redirect>({
    method: editing ? 'PATCH' : 'POST',
    url: editing ? `${base(accountId)}/redirects/${redirect!.id}` : `${base(accountId)}/redirects`,
    invalidate: [`${base(accountId)}/redirects`, `${base(accountId)}/domains`],
    errorToast: false,
    success: editing ? { id: 'Berhasil menyimpan pengalihan', en: 'Redirect saved' } : { id: 'Berhasil membuat pengalihan', en: 'Redirect created' },
  });
  const close = (val: boolean) => { onOpenChange(val); if (!val) form.reset(); };
  const isSub = dom?.type === 'subdomain';

  return (
    <FormDialog
      open={open}
      onOpenChange={close}
      icon={ArrowRightLeft}
      size="lg"
      title={editing ? t('Ubah pengalihan', 'Edit redirect') : t('Buat pengalihan', 'Create redirect')}
      description={t('Kirim pengunjung dari satu alamat ke alamat lain.', 'Send visitors from one address to another.')}
      submitLabel={editing ? t('Simpan', 'Save') : t('Buat pengalihan', 'Create redirect')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (x) => {
        await save.mutateAsync({
          domain_id: Number(x.domain_id),
          source_path: x.source_path.trim() || '/',
          destination: x.destination.trim(),
          status_code: Number(x.status_code),
          wildcard: x.wildcard,
          www_handling: x.www_handling,
          enabled: x.enabled,
          note: x.note.trim() || null,
        });
        close(false);
      })}
    >
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Dari domain', 'From domain')} error={form.errors.domain_id} required>
            <Select value={v.domain_id} onChange={(e) => form.setValue('domain_id', e.target.value)} options={domains.map((d) => ({ value: String(d.id), label: d.name }))} />
          </FormField>
          <FormField label={t('Dari alamat (path)', 'From path')} hint={t('Gunakan / untuk seluruh website. Contoh: /promo', 'Use / for the whole website. Example: /promo')} error={form.errors.source_path} required>
            <Input mono autoFocus autoCapitalize="off" spellCheck={false} {...form.bind('source_path')} />
          </FormField>
        </div>
        <Switch
          {...form.bindCheck('wildcard')}
          label={t('Termasuk semua halaman di bawahnya', 'Include everything below it')}
          description={t('Contoh: /blog/artikel-1 ikut dialihkan ke destinasi + /artikel-1.', 'Example: /blog/post-1 also goes to the destination + /post-1.')}
        />
        <FormField label={t('Ke alamat tujuan', 'To destination')} hint={t('URL lengkap (https://…) atau path di website ini (/halaman).', 'A full URL (https://…) or a path on this website (/page).')} error={form.errors.destination} required>
          <Input mono placeholder="https://contoh.id/halaman" autoCapitalize="off" spellCheck={false} {...form.bind('destination')} />
        </FormField>
        <FormField label={t('Jenis pengalihan', 'Redirect type')} error={form.errors.status_code}>
          <RadioGroup
            variant="cards"
            columns={2}
            value={v.status_code}
            onValueChange={(x) => form.setValue('status_code', x)}
            options={[
              { value: '301', label: t('301 Permanen', '301 Permanent'), description: t('Alamat pindah selamanya. Disarankan untuk SEO.', 'The address moved for good. Best for SEO.') },
              { value: '302', label: t('302 Sementara', '302 Temporary'), description: t('Hanya pindah sementara, mis. untuk promo.', 'Only moved for now, e.g. a campaign.') },
              { value: '308', label: t('308 Permanen (metode sama)', '308 Permanent (keep method)'), description: t('Seperti 301, tapi form POST tetap POST.', 'Like 301, but POST forms stay POST.') },
              { value: '307', label: t('307 Sementara (metode sama)', '307 Temporary (keep method)'), description: t('Seperti 302, tapi form POST tetap POST.', 'Like 302, but POST forms stay POST.') },
            ]}
          />
        </FormField>
        {!isSub && (
          <FormField label={t('Berlaku untuk', 'Applies to')} hint={t('Bagaimana awalan www diperlakukan.', 'How the www prefix is treated.')} error={form.errors.www_handling}>
            <Select
              value={v.www_handling}
              onChange={(e) => form.setValue('www_handling', e.target.value as Redirect['www_handling'])}
              options={[
                { value: 'both', label: t('Dengan dan tanpa www', 'With and without www') },
                { value: 'only_www', label: t('Hanya www', 'Only www') },
                { value: 'no_www', label: t('Hanya tanpa www', 'Only without www') },
              ]}
            />
          </FormField>
        )}
        <FormField label={t('Catatan', 'Note')} optional error={form.errors.note}>
          <Textarea rows={2} maxLength={200} {...form.bind('note')} />
        </FormField>
        <Switch {...form.bindCheck('enabled')} label={t('Aktif', 'Enabled')} />
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 font-mono text-xs text-fg-muted">
          <span className="break-all">{dom?.name ?? '…'}{v.source_path || '/'}{v.wildcard ? '*' : ''}</span>
          <ArrowRight className="size-3.5 shrink-0" aria-hidden />
          <span className="break-all">{v.destination || '…'}</span>
          <span className="ml-auto rounded bg-surface px-1.5 py-0.5 text-fg">{v.status_code}</span>
        </div>
      </div>
    </FormDialog>
  );
}
