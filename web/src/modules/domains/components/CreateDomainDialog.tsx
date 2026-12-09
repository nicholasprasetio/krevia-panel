import { Globe } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Alert, FormDialog, FormField, Input, RadioGroup, Select, Switch } from '@/components/ui';
import { api, isApiError } from '@/lib/api';
import { isSuperAdmin, isStaff, useMe } from '@/lib/auth';
import { t, tm } from '@/lib/i18n';
import { useApiMutation, useDebouncedValue } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { base, domainNameError, looksLikeDomain, showWarnings, subdomainLabelError, TYPE_META, WWW_OPTIONS, type Domain, type DomainSummary, type DomainType, type WwwMode } from '../api';
import { DocRootPicker } from './DocRootPicker';

type Creatable = Exclude<DomainType, 'primary'>;
const ORDER: Creatable[] = ['addon', 'subdomain', 'alias'];
const FEATURE: Record<Creatable, string> = { addon: 'domains', subdomain: 'subdomains', alias: 'aliases' };

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  accountId: number;
  summary?: DomainSummary;
  /** Domains of the account (to choose a parent site). */
  sites: Domain[];
  features?: string[] | null;
  initialType?: Creatable;
  onCreated?: (d: Domain) => void;
}

export function CreateDomainDialog({ open, onOpenChange, accountId, summary, sites, features, initialType, onCreated }: Props) {
  const me = useMe();
  const staff = !!me && isStaff(me);
  const superAdmin = !!me && isSuperAdmin(me);
  const form = useForm({
    type: 'addon' as Creatable, name: '', label: '', parent_id: '', document_root: '', php_version: '', www_mode: 'both' as WwwMode, override_blocklist: false,
  }, {
    validate: (x) => {
      const pick = { id: 'Pilih domainnya.', en: 'Choose the domain.' };
      if (x.type === 'subdomain') return { label: subdomainLabelError(x.label), parent_id: !x.parent_id && pick };
      return { name: domainNameError(x.name), parent_id: x.type === 'alias' && !x.parent_id && pick };
    },
  });
  const [docTouched, setDocTouched] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const v = form.values;

  const reached = (type: Creatable) => {
    const k = type as 'addon' | 'subdomain' | 'alias';
    const limit = summary?.limits?.[k] ?? 0;
    return !staff && limit > 0 && (summary?.used?.[k] ?? 0) >= limit;
  };
  const allowed = (type: Creatable) => staff || !features || features.includes(FEATURE[type]);
  const disabledReason = (type: Creatable) =>
    !allowed(type)
      ? t('Tidak termasuk dalam paket hosting Anda.', 'Not included in your hosting package.')
      : reached(type) ? t('Batas paket sudah tercapai.', 'Package limit reached.') : undefined;

  // Choose a sensible type when opening.
  useEffect(() => {
    if (!open) return;
    const first = (initialType && !disabledReason(initialType) ? initialType : ORDER.find((x) => !disabledReason(x))) ?? 'addon';
    form.setValue('type', first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const parents = useMemo(
    () => sites.filter((d) => (v.type === 'subdomain' ? d.type === 'primary' || d.type === 'addon' : d.type !== 'alias')),
    [sites, v.type],
  );
  const parent = parents.find((p) => String(p.id) === v.parent_id);
  useEffect(() => {
    if (v.type === 'addon') return;
    if (!parent && parents.length) form.setValue('parent_id', String(parents.find((p) => p.type === 'primary')?.id ?? parents[0].id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.type, parents.length]);

  const fullName = v.type === 'subdomain' ? (v.label && parent ? `${v.label.trim().toLowerCase()}.${parent.name}` : '') : v.name.trim().toLowerCase();
  const debouncedName = useDebouncedValue(fullName, 400);
  useEffect(() => {
    if (!open || docTouched || v.type === 'alias' || !looksLikeDomain(debouncedName)) return;
    let cancelled = false;
    api<{ document_root: string }>(`${base(accountId)}/domains/suggest`, { query: { type: v.type, name: debouncedName } })
      .then((r) => { if (!cancelled) form.setValue('document_root', r.document_root); })
      .catch(() => undefined);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedName, v.type, open, docTouched]);

  const create = useApiMutation<Record<string, unknown>, Domain & { warnings?: string[] }>({
    url: `${base(accountId)}/domains`,
    invalidate: [`${base(accountId)}/domains`, base(accountId)],
    errorToast: false,
    success: { id: 'Berhasil menambahkan domain', en: 'Domain added successfully' },
  });

  const close = (val: boolean) => {
    onOpenChange(val);
    if (!val) { form.reset(); setDocTouched(false); setBlocked(false); }
  };

  const submit = form.handleSubmit(async (x) => {
    const body: Record<string, unknown> = { type: x.type };
    if (x.type === 'addon') {
      body.name = x.name.trim().toLowerCase();
      if (x.document_root) body.document_root = x.document_root;
      if (x.php_version) body.php_version = x.php_version;
      body.www_mode = x.www_mode;
    } else if (x.type === 'subdomain') {
      body.parent_id = Number(x.parent_id);
      body.label = x.label.trim().toLowerCase();
      if (x.document_root) body.document_root = x.document_root;
      if (x.php_version) body.php_version = x.php_version;
    } else {
      body.parent_id = Number(x.parent_id);
      body.name = x.name.trim().toLowerCase();
    }
    if (x.override_blocklist) body.override_blocklist = true;
    try {
      const res = await create.mutateAsync(body);
      showWarnings(res);
      close(false);
      onCreated?.(res);
    } catch (e) {
      if (isApiError(e) && e.code === 'domain_blocked') {
        // Explained by the inline alert below; skip the duplicate toast from handleSubmit.
        setBlocked(true);
        (e as { __toasted?: boolean }).__toasted = true;
      }
      throw e;
    }
  });

  const needsRoot = v.type !== 'alias';
  const php = summary?.php_versions ?? [];

  return (
    <FormDialog
      open={open}
      onOpenChange={close}
      icon={Globe}
      size="lg"
      title={t('Tambah domain', 'Add domain')}
      description={t('Pilih jenis yang sesuai kebutuhan Anda, lalu isi detailnya.', 'Pick the type that fits your need, then fill in the details.')}
      submitLabel={t('Tambah domain', 'Add domain')}
      submitting={form.submitting}
      submitDisabled={ORDER.every((x) => !!disabledReason(x))}
      onSubmit={submit}
    >
      <div className="grid gap-5">
        <RadioGroup
          variant="cards"
          columns={3}
          value={v.type}
          onValueChange={(val) => { form.setValue('type', val as Creatable); form.clearErrors(); setDocTouched(false); form.setValue('document_root', ''); }}
          aria-label={t('Jenis domain', 'Domain type')}
          options={ORDER.map((type) => ({
            value: type,
            label: tm(TYPE_META[type].label),
            icon: TYPE_META[type].icon,
            description: disabledReason(type) ?? tm(TYPE_META[type].short),
            disabled: !!disabledReason(type),
          }))}
        />
        <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-fg-muted">{tm(TYPE_META[v.type].help)}</p>

        {v.type === 'addon' && (
          <FormField label={t('Nama domain', 'Domain name')} hint={t('Contoh: tokoanda.id (tanpa http:// dan www).', 'Example: yourshop.com (without http:// and www).')} error={form.errors.name} required>
            <Input autoFocus placeholder="tokoanda.id" mono autoCapitalize="off" spellCheck={false} {...form.bind('name')} />
          </FormField>
        )}

        {v.type === 'subdomain' && (
          <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
            <FormField label={t('Nama subdomain', 'Subdomain name')} hint={t('Contoh: blog, toko, atau katalog.', 'Example: blog, shop or catalog.')} error={form.errors.label ?? form.errors.name} required>
              <Input autoFocus placeholder="blog" mono suffix={parent ? `.${parent.name}` : undefined} autoCapitalize="off" spellCheck={false} {...form.bind('label')} />
            </FormField>
            <FormField label={t('Di bawah domain', 'Under domain')} error={form.errors.parent_id} required className="sm:min-w-56">
              <Select options={parents.map((p) => ({ value: String(p.id), label: p.name }))} {...form.bind('parent_id')} />
            </FormField>
          </div>
        )}

        {v.type === 'alias' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('Nama alias', 'Alias name')} hint={t('Domain yang akan membuka website yang sama.', 'The domain that will open the same website.')} error={form.errors.name} required>
              <Input autoFocus placeholder="tokoanda.com" mono autoCapitalize="off" spellCheck={false} {...form.bind('name')} />
            </FormField>
            <FormField label={t('Arahkan ke website', 'Point to website')} error={form.errors.parent_id} required>
              <Select options={parents.map((p) => ({ value: String(p.id), label: p.name }))} {...form.bind('parent_id')} />
            </FormField>
          </div>
        )}

        {needsRoot && (
          <>
            <FormField
              label={t('Folder dokumen', 'Document root')}
              hint={t('Folder di akun hosting tempat file website disimpan. Dibuat otomatis jika belum ada.', 'The folder in your hosting account where the website files live. Created automatically if missing.')}
              error={form.errors.document_root}
            >
              <DocRootPicker accountId={accountId} value={v.document_root} invalid={!!form.errors.document_root}
                onChange={(val) => { setDocTouched(true); form.setValue('document_root', val); }} />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="PHP" hint={t('Bisa diubah kapan saja.', 'You can change this any time.')} error={form.errors.php_version}>
                <Select
                  value={v.php_version}
                  onChange={(e) => form.setValue('php_version', e.target.value)}
                  options={[
                    { value: '', label: t(`Ikuti akun (PHP ${summary?.account_php_version ?? ''})`, `Follow account (PHP ${summary?.account_php_version ?? ''})`) },
                    ...php.map((p) => ({ value: p, label: `PHP ${p}` })),
                  ]}
                />
              </FormField>
              {v.type === 'addon' && (
                <FormField label={t('Tampilan alamat', 'Address style')} error={form.errors.www_mode}>
                  <Select value={v.www_mode} onChange={(e) => form.setValue('www_mode', e.target.value as WwwMode)}
                    options={WWW_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} />
                </FormField>
              )}
            </div>
          </>
        )}

        {blocked && (
          <Alert tone="warning" title={t('Nama ini ada di daftar blokir', 'This name is on the blocklist')}>
            {superAdmin ? (
              <Switch {...form.bindCheck('override_blocklist')} label={t('Tetap buat (abaikan daftar blokir)', 'Create anyway (override the blocklist)')} />
            ) : (
              t('Hubungi penyedia hosting jika Anda pemilik sah domain ini.', 'Contact your hosting provider if you are the rightful owner of this domain.')
            )}
          </Alert>
        )}
      </div>
    </FormDialog>
  );
}
