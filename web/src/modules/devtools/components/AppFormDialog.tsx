import { Rocket } from 'lucide-react';
import { useMemo } from 'react';
import { Alert, FormDialog, FormField, Input, RadioGroup, Select, Switch } from '@/components/ui';
import { toast } from 'sonner';
import { t, useLocale } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { EnvEditor } from './EnvEditor';
import { RUNTIME_LABEL, msgText, type AppItem, type EnvItem, type Runtime, type RuntimesResponse } from '../api';

interface DomainRow { id: number; name: string; type: string }

/** Create (app = null) or edit an application. Runtime cannot change after creation. */
export function AppFormDialog({ accountId, app, onClose, onCreated }: { accountId: number; app: AppItem | null; onClose: () => void; onCreated?: (app: AppItem) => void }) {
  const base = `/api/accounts/${accountId}/apps`;
  const locale = useLocale();
  const runtimes = useApi<RuntimesResponse>(`${base}/runtimes`);
  const domains = useApi<{ items: DomainRow[] }>(`/api/accounts/${accountId}/domains`, { params: { perPage: 200 } });
  const domainOptions = (domains.data?.items ?? []).filter((d) => d.type !== 'alias');

  const form = useForm({
    name: app?.name ?? '',
    runtime: (app?.runtime ?? 'node') as Runtime,
    runtime_version: app?.runtime_version ?? '',
    domain_id: app?.domain_id ? String(app.domain_id) : '',
    url_path: app?.url_path ?? '/',
    app_root: app?.app_root ?? '',
    startup_file: app?.startup_file ?? '',
    start_command: app?.start_command ?? '',
    mode: (app?.mode ?? 'production') as 'production' | 'development',
    env: (app?.env ?? []) as EnvItem[],
    autostart: app?.autostart ?? true,
    scaffold: true,
    start: false,
  }, {
    validate: (v) => ({
      name: !v.name.trim() && { id: 'Nama wajib diisi', en: 'Name is required' },
      domain_id: !v.domain_id && { id: 'Pilih domain', en: 'Choose a domain' },
      app_root: !v.app_root.trim() && { id: 'Folder aplikasi wajib diisi', en: 'App folder is required' },
    }),
  });

  const versions = useMemo(() => (runtimes.data?.items ?? []).filter((r) => r.runtime === form.values.runtime), [runtimes.data, form.values.runtime]);
  const availableRuntimes = useMemo(() => [...new Set((runtimes.data?.items ?? []).map((r) => r.runtime))] as Runtime[], [runtimes.data]);
  const defaultFile = runtimes.data?.defaults?.[form.values.runtime] ?? '';
  const version = form.values.runtime_version || versions.find((v) => v.default)?.version || versions[0]?.version || '';

  const save = useApiMutation<Record<string, unknown>, AppItem & { start_error?: string | { id: string; en: string } }>({
    method: app ? 'PATCH' : 'POST',
    url: app ? `${base}/${app.id}` : base,
    invalidate: [base, `/api/accounts/${accountId}`, `/api/accounts/${accountId}/devtools`],
    errorToast: false,
    success: app ? { id: 'Berhasil menyimpan aplikasi', en: 'Application saved' } : { id: 'Berhasil membuat aplikasi', en: 'Application created' },
  });

  const domainName = domainOptions.find((d) => String(d.id) === form.values.domain_id)?.name;
  const rootTaken = form.values.url_path === '/';

  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={Rocket}
      size="2xl"
      title={app ? t('Ubah aplikasi', 'Edit application') : t('Buat aplikasi', 'Create application')}
      description={app ? undefined : t('Aplikasi berjalan di server dan diakses lewat domain Anda.', 'Your app runs on the server and is reached through your domain.')}
      submitLabel={app ? t('Simpan', 'Save') : t('Buat aplikasi', 'Create application')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const common = {
          name: v.name.trim(),
          runtime_version: version || undefined,
          domain_id: Number(v.domain_id),
          url_path: v.url_path.trim() || '/',
          app_root: v.app_root.trim(),
          startup_file: v.startup_file.trim() || undefined,
          start_command: v.start_command.trim() || undefined,
          mode: v.mode,
          env: v.env.filter((e) => e.key.trim()),
          autostart: v.autostart,
        };
        const res = app
          ? await save.mutateAsync({ ...common, startup_file: v.startup_file.trim(), start_command: v.start_command.trim() })
          : await save.mutateAsync({ ...common, runtime: v.runtime, scaffold: v.scaffold, start: v.start });
        onClose();
        if (res.start_error) toast.warning(t('Aplikasi dibuat, tetapi gagal dijalankan', 'The app was created but could not start'), { description: msgText(res.start_error, locale) });
        if (!app) onCreated?.(res);
      })}
    >
      <div className="grid gap-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Nama aplikasi', 'Application name')} required error={form.errors.name} hint={t('Contoh: toko-online', 'Example: online-shop')}>
            <Input autoFocus {...form.bind('name')} />
          </FormField>
          <FormField label={t('Folder aplikasi', 'App folder')} required error={form.errors.app_root} hint={t('Relatif terhadap folder home Anda.', 'Relative to your home folder.')}>
            <Input mono prefix="~/" placeholder="apps/toko" {...form.bind('app_root')} />
          </FormField>
        </div>

        {!app && (
          <FormField label={t('Jenis aplikasi', 'Application type')} htmlFor="app-runtime" error={form.errors.runtime}>
            <RadioGroup
              id="app-runtime"
              variant="cards"
              columns={3}
              value={form.values.runtime}
              onValueChange={(v) => form.setValues({ runtime: v as Runtime, runtime_version: '' })}
              options={(availableRuntimes.length ? availableRuntimes : (['node', 'python', 'ruby'] as Runtime[])).map((r) => ({ value: r, label: RUNTIME_LABEL[r] }))}
            />
          </FormField>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Versi', 'Version')} error={form.errors.runtime_version}>
            <Select
              value={version}
              onChange={(e) => form.setValue('runtime_version', e.target.value)}
              options={versions.length ? versions.map((v) => ({ value: v.version, label: `${RUNTIME_LABEL[v.runtime]} ${v.full_version}${v.default ? ` (${t('bawaan', 'default')})` : ''}` })) : [{ value: '', label: t('Memuat…', 'Loading…') }]}
            />
          </FormField>
          <FormField label={t('Mode', 'Mode')}>
            <Select
              value={form.values.mode}
              onChange={(e) => form.setValue('mode', e.target.value as 'production' | 'development')}
              options={[{ value: 'production', label: t('Produksi (untuk pengunjung)', 'Production (for visitors)') }, { value: 'development', label: t('Pengembangan (untuk uji coba)', 'Development (for testing)') }]}
            />
          </FormField>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Domain', 'Domain')} required error={form.errors.domain_id}>
            <Select
              value={form.values.domain_id}
              onChange={(e) => form.setValue('domain_id', e.target.value)}
              placeholder={t('Pilih domain', 'Choose a domain')}
              options={domainOptions.map((d) => ({ value: String(d.id), label: d.name }))}
            />
          </FormField>
          <FormField label={t('Alamat (path)', 'Address (path)')} error={form.errors.url_path} hint={t('"/" = seluruh domain. Contoh sub-alamat: /api', '"/" = the whole domain. Sub-path example: /api')}>
            <Input mono prefix={domainName ?? 'domain'} {...form.bind('url_path')} />
          </FormField>
        </div>
        {rootTaken && domainName && (
          <Alert tone="warning" title={t('Aplikasi ini akan mengambil alih seluruh domain', 'This app will take over the whole domain')}>
            {t(`Situs PHP atau statis di ${domainName} tidak akan tampil selama aplikasi aktif. Pakai sub-alamat seperti /api bila ingin berbagi domain.`, `PHP or static sites on ${domainName} will not show while the app is active. Use a sub-path such as /api to share the domain.`)}
          </Alert>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('File awal', 'Startup file')} optional error={form.errors.startup_file} hint={t('Bawaan:', 'Default:') + ` ${defaultFile}`}>
            <Input mono placeholder={defaultFile} {...form.bind('startup_file')} />
          </FormField>
          <FormField label={t('Perintah mulai kustom', 'Custom start command')} optional error={form.errors.start_command} hint={t('Mengganti file awal. Contoh: npm run start', 'Replaces the startup file. Example: npm run start')}>
            <Input mono {...form.bind('start_command')} />
          </FormField>
        </div>

        <FormField label={t('Variabel lingkungan', 'Environment variables')} htmlFor="env-editor" hint={t('Nilai "Rahasia" disembunyikan setelah disimpan.', '"Secret" values are hidden once saved.')}>
          <div id="env-editor"><EnvEditor value={form.values.env} onChange={(v) => form.setValue('env', v)} error={form.errors.env} /></div>
        </FormField>

        <div className="grid gap-3">
          <Switch {...form.bindCheck('autostart')} label={t('Jalankan otomatis saat server menyala', 'Start automatically when the server boots')} />
          {!app && <Switch {...form.bindCheck('scaffold')} label={t('Buat file contoh bila folder masih kosong', 'Create sample files if the folder is empty')} />}
          {!app && <Switch {...form.bindCheck('start')} label={t('Langsung jalankan setelah dibuat', 'Start right after creating')} />}
        </div>
      </div>
    </FormDialog>
  );
}
