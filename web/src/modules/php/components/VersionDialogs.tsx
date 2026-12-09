import { CloudDownload, Trash2, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Alert, Checkbox, FormDialog, FormField, Input, Select } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { GROUP_LABELS, type AdminVersion, type CatalogExtension } from '../api';

interface JobRes { job: { id: number } | null; version: string }

/** Install a PHP version (background job) with optional extra extensions. */
export function InstallDialog({ open, onOpenChange, versions, initialVersion, onJob }: {
  open: boolean; onOpenChange: (v: boolean) => void; versions: AdminVersion[]; initialVersion?: string; onJob: (id: number, title: string) => void;
}) {
  const candidates = versions.filter((v) => !v.installed && v.status !== 'installing');
  const reference = versions.find((v) => v.installed);
  const catalog = useApi<{ extensions: CatalogExtension[] }>(open && reference ? `/api/admin/php/versions/${reference.version}` : null);
  const extras = (catalog.data?.extensions ?? []).filter((e) => !e.default);
  const form = useForm({ version: initialVersion ?? '', extensions: [] as string[], confirm_eol: false });
  const chosen = candidates.find((v) => v.version === (form.values.version || initialVersion || candidates[0]?.version));
  const version = chosen?.version ?? '';
  const install = useApiMutation<{ version: string; extensions: string[]; confirm_eol: boolean }, JobRes>({
    url: '/api/admin/php/versions', invalidate: ['/api/admin/php'], errorToast: false,
  });
  const close = (v: boolean) => { onOpenChange(v); if (!v) form.reset(); };
  return (
    <FormDialog
      open={open}
      onOpenChange={close}
      icon={CloudDownload}
      size="lg"
      title={t('Pasang versi PHP', 'Install a PHP version')}
      description={t('PHP dipasang di server lewat apt sebagai proses latar belakang. Situs yang sudah berjalan tidak terganggu.', 'PHP is installed on the server with apt as a background job. Running sites are not affected.')}
      submitLabel={t('Pasang', 'Install')}
      submitting={form.submitting}
      submitDisabled={!version || (chosen?.eol === true && !form.values.confirm_eol)}
      onSubmit={form.handleSubmit(async (v) => {
        const res = await install.mutateAsync({ version, extensions: v.extensions, confirm_eol: v.confirm_eol });
        onOpenChange(false);
        form.reset();
        if (res.job) onJob(res.job.id, t(`Memasang PHP ${version}`, `Installing PHP ${version}`));
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Versi', 'Version')} error={form.errors.version} required>
          <Select
            value={version}
            onChange={(e) => form.setValue('version', e.target.value)}
            placeholder={t('Pilih versi…', 'Choose a version…')}
            options={candidates.map((v) => ({ value: v.version, label: `${v.label}${v.status === 'failed' ? ' · ' + t('gagal sebelumnya', 'previously failed') : ''}${v.eol ? ' · EOL' : ''}` }))}
          />
        </FormField>
        {chosen?.requires_ppa && (
          <p className="text-sm text-fg-muted">{t('Versi ini berasal dari repositori Ondřej Surý (ppa:ondrej/php). Panel menambahkannya otomatis bila belum ada.', 'This version comes from the Ondřej Surý repository (ppa:ondrej/php). The panel adds it automatically if needed.')}</p>
        )}
        {chosen?.eol && (
          <Alert tone="warning" icon={TriangleAlert} title={t('Versi ini sudah EOL', 'This version is end-of-life')}>
            <p>{t('PHP ini tidak lagi menerima pembaruan keamanan. Pasang hanya bila pelanggan benar-benar membutuhkannya.', 'This PHP no longer receives security updates. Install it only if customers truly need it.')}</p>
            <div className="mt-2">
              <Checkbox checked={form.values.confirm_eol} onCheckedChange={(c) => form.setValue('confirm_eol', c === true)} label={t('Saya paham risikonya dan tetap ingin memasang', 'I understand the risk and still want to install')} />
            </div>
          </Alert>
        )}
        <div className="grid gap-2">
          <p className="text-sm font-medium">{t('Ekstensi tambahan', 'Extra extensions')}</p>
          <p className="text-xs text-fg-muted">{t('Ekstensi umum (mysql, curl, mbstring, gd, imagick, redis, dll.) selalu ikut dipasang.', 'Common extensions (mysql, curl, mbstring, gd, imagick, redis, etc.) are always installed.')}</p>
          {extras.length === 0 ? (
            <p className="text-sm text-fg-subtle">{catalog.isLoading ? t('Memuat daftar…', 'Loading list…') : t('Tidak ada ekstensi tambahan yang bisa dipilih.', 'No extra extensions to choose from.')}</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {extras.map((e) => (
                <Checkbox
                  key={e.key}
                  checked={form.values.extensions.includes(e.key)}
                  onCheckedChange={(c) => form.setValue('extensions', c === true ? [...form.values.extensions, e.key] : form.values.extensions.filter((k) => k !== e.key))}
                  label={tm(e.label)}
                  description={`${tm(GROUP_LABELS[e.group] ?? e.group)}`}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </FormDialog>
  );
}

/** Remove a PHP version: choose where accounts move to, type the version to confirm. */
export function RemoveDialog({ version, versions, onClose, onJob }: {
  version: AdminVersion | null; versions: AdminVersion[]; onClose: () => void; onJob: (id: number, title: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const [migrate, setMigrate] = useState('');
  const inUse = (version?.in_use.accounts ?? 0) + (version?.in_use.domains ?? 0) > 0;
  const targets = versions.filter((v) => v.installed && v.status === 'installed' && v.version !== version?.version);
  const remove = useApiMutation<{ version: string; migrate_to?: string }, JobRes>({
    method: 'DELETE', url: (v) => `/api/admin/php/versions/${v.version}`, body: (v) => (v.migrate_to ? { migrate_to: v.migrate_to } : undefined), invalidate: ['/api/admin/php'],
  });
  const expected = version ? `PHP ${version.version}` : '';
  const ready = typed.trim() === expected && (!inUse || !!migrate);
  const close = () => { setTyped(''); setMigrate(''); onClose(); };
  return (
    <FormDialog
      open={!!version}
      onOpenChange={(v) => { if (!v) close(); }}
      icon={Trash2}
      tone="danger"
      danger
      title={t(`Hapus PHP ${version?.version ?? ''}?`, `Remove PHP ${version?.version ?? ''}?`)}
      description={t('Paket PHP ini dihapus dari server beserta konfigurasi globalnya. Tindakan ini tidak bisa dibatalkan, tetapi versi bisa dipasang lagi nanti.', 'This PHP is purged from the server together with its global configuration. This cannot be undone, but you can install the version again later.')}
      submitLabel={t('Hapus versi', 'Remove version')}
      submitDisabled={!ready}
      submitting={remove.isPending}
      onSubmit={async () => {
        if (!version) return;
        const res = await remove.mutateAsync({ version: version.version, migrate_to: inUse ? migrate : undefined });
        const v = version.version;
        close();
        if (res.job) onJob(res.job.id, t(`Menghapus PHP ${v}`, `Removing PHP ${v}`));
      }}
    >
      <div className="grid gap-4">
        {inUse && (
          <>
            <Alert tone="warning" title={t('Masih dipakai', 'Still in use')}>
              {t(`${version?.in_use.accounts ?? 0} akun dan ${version?.in_use.domains ?? 0} domain memakai versi ini. Pilih versi tujuan agar mereka dipindahkan otomatis.`, `${version?.in_use.accounts ?? 0} account(s) and ${version?.in_use.domains ?? 0} domain(s) use this version. Choose a target so they are moved automatically.`)}
            </Alert>
            <FormField label={t('Pindahkan ke', 'Move to')} required>
              <Select value={migrate} onChange={(e) => setMigrate(e.target.value)} placeholder={t('Pilih versi tujuan…', 'Choose a target version…')} options={targets.map((v) => ({ value: v.version, label: `${v.label}${v.eol ? ' · EOL' : ''}` }))} />
            </FormField>
          </>
        )}
        <FormField label={t(`Ketik "${expected}" untuk melanjutkan`, `Type "${expected}" to continue`)}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={expected} autoComplete="off" mono />
        </FormField>
      </div>
    </FormDialog>
  );
}
