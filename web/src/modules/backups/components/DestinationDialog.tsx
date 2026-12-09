import { CloudUpload } from 'lucide-react';
import { useEffect } from 'react';
import { Alert, FormDialog, FormField, Input, PasswordInput, RadioGroup, ReadonlyField, Switch, Textarea } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ADMIN, type Destination } from '../api';

const EMPTY = { name: '', type: 'local', enabled: true, reseller_visible: false, path: '', host: '', port: 22, username: '', remote_dir: '', use_rsync: true, key_mode: 'generate', private_key: '', endpoint: '', region: 'us-east-1', bucket: '', prefix: '', access_key: '', secret_key: '', path_style: false };

export function DestinationDialog({ open, dest, onClose, onCreated }: { open: boolean; dest: Destination | null; onClose: () => void; onCreated: (d: Destination & { generated_public_key?: string }) => void }) {
  const form = useForm(EMPTY);
  const edit = !!dest;
  const save = useApiMutation<any, Destination & { generated_public_key?: string }>({ method: edit ? 'PUT' : 'POST', url: edit ? `${ADMIN}/destinations/${dest!.id}` : `${ADMIN}/destinations`, invalidate: [`${ADMIN}/destinations`, `${ADMIN}/summary`], errorToast: false,
    success: edit ? { id: 'Berhasil menyimpan tujuan', en: 'Destination saved' } : { id: 'Berhasil menambah tujuan', en: 'Destination added' } });
  useEffect(() => {
    if (!open) return;
    if (!dest) { form.reset(EMPTY); return; }
    const c = dest.config ?? {};
    form.reset({ ...EMPTY, name: dest.name, type: dest.type, enabled: dest.enabled, reseller_visible: dest.reseller_visible, path: c.path ?? '', host: c.host ?? '', port: c.port ?? 22, username: c.username ?? '', remote_dir: c.remote_dir ?? '', use_rsync: c.use_rsync ?? true, key_mode: 'keep',
      endpoint: c.endpoint ?? '', region: c.region ?? 'us-east-1', bucket: c.bucket ?? '', prefix: c.prefix ?? '', access_key: c.access_key ?? '', path_style: !!c.path_style });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, dest?.id]);
  const v = form.values;

  return (
    <FormDialog open={open} onOpenChange={(o) => !o && onClose()} icon={CloudUpload} size="lg" title={edit ? t('Ubah tujuan cadangan', 'Edit backup destination') : t('Tambah tujuan cadangan', 'Add backup destination')}
      description={t('Tujuan adalah tempat salinan cadangan disimpan di luar server ini, supaya aman jika server bermasalah.', 'A destination stores copies of backups outside this server, so they survive a server failure.')}
      submitLabel={edit ? t('Simpan', 'Save') : t('Tambah', 'Add')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (x) => {
        const config: Record<string, unknown> = {};
        if (x.type === 'local') config.path = x.path.trim();
        if (x.type === 'sftp') {
          Object.assign(config, { host: x.host.trim(), port: Number(x.port) || 22, username: x.username.trim(), remote_dir: x.remote_dir.trim(), use_rsync: x.use_rsync });
          if (x.key_mode === 'generate' && !edit) config.generate_key = true;
          if (x.key_mode === 'generate' && edit) config.generate_key = true;
          if (x.key_mode === 'paste' && x.private_key.trim()) config.private_key = x.private_key;
        }
        if (x.type === 's3') {
          Object.assign(config, { endpoint: x.endpoint.trim() || undefined, region: x.region.trim(), bucket: x.bucket.trim(), prefix: x.prefix.trim(), access_key: x.access_key.trim(), path_style: x.path_style });
          if (x.secret_key) config.secret_key = x.secret_key;
        }
        const body: any = edit ? { name: x.name.trim(), enabled: x.enabled, reseller_visible: x.reseller_visible, config } : { name: x.name.trim(), type: x.type, enabled: x.enabled, reseller_visible: x.reseller_visible, config };
        try {
          const res = await save.mutateAsync(body);
          onClose();
          onCreated(res);
        } catch (e) {
          if (e instanceof ApiError && e.status === 409 && !Object.keys(e.fields ?? {}).length) throw new ApiError(e.status, e.code, e.message, { name: e.message });
          if (e instanceof ApiError && Object.keys(e.fields).length) {
            const f: Record<string, string> = {};
            for (const [k, m] of Object.entries(e.fields)) f[k.replace(/^config\./, '')] = m;
            throw new ApiError(e.status, e.code, e.message, f);
          }
          throw e;
        }
      })}>
      <div className="grid gap-4">
        <FormField label={t('Nama', 'Name')} error={form.errors.name} required><Input autoFocus placeholder={t('Mis. Cadangan Wasabi', 'e.g. Wasabi backups')} {...form.bind('name')} /></FormField>
        {!edit && (
          <FormField label={t('Jenis tujuan', 'Destination type')} error={form.errors.type}>
            <RadioGroup variant="cards" columns={3} value={v.type} onValueChange={(x) => form.setValue('type', x)} aria-label={t('Jenis tujuan', 'Destination type')}
              options={[{ value: 'local', label: t('Folder server', 'Server folder'), description: t('Disk lain di server ini', 'Another disk on this server') }, { value: 'sftp', label: 'SFTP', description: t('Server lain lewat SSH', 'Another server over SSH') }, { value: 's3', label: 'S3', description: t('AWS, Wasabi, MinIO, dll.', 'AWS, Wasabi, MinIO, etc.') }]} />
          </FormField>
        )}
        {v.type === 'local' && <FormField label={t('Lokasi folder', 'Folder path')} error={form.errors.path} required hint={t('Path absolut, mis. /mnt/backup. Folder sistem seperti /etc atau /home ditolak.', 'Absolute path, e.g. /mnt/backup. System folders such as /etc or /home are refused.')}><Input mono placeholder="/mnt/backup" {...form.bind('path')} /></FormField>}
        {v.type === 'sftp' && (
          <>
            <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
              <FormField label={t('Alamat server', 'Server host')} error={form.errors.host} required><Input mono placeholder="backup.example.com" {...form.bind('host')} /></FormField>
              <FormField label="Port" error={form.errors.port}><Input type="number" min={1} max={65535} {...form.bind('port')} /></FormField>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={t('Nama pengguna', 'Username')} error={form.errors.username} required><Input mono {...form.bind('username')} /></FormField>
              <FormField label={t('Folder tujuan', 'Remote folder')} error={form.errors.remote_dir} optional hint={t('Contoh: /backups/krevia', 'Example: /backups/krevia')}><Input mono {...form.bind('remote_dir')} /></FormField>
            </div>
            <Switch label={t('Pakai rsync', 'Use rsync')} description={t('Matikan jika server tujuan tidak punya rsync; panel memakai scp.', 'Turn off when the remote has no rsync; the panel then uses scp.')} {...form.bindCheck('use_rsync')} />
            {edit && dest?.config?.public_key && <FormField label={t('Kunci publik saat ini', 'Current public key')}><ReadonlyField value={dest.config.public_key} /></FormField>}
            <FormField label={t('Kunci SSH', 'SSH key')} error={form.errors.private_key}>
              <RadioGroup value={v.key_mode} onValueChange={(x) => form.setValue('key_mode', x)} aria-label={t('Kunci SSH', 'SSH key')}
                options={[...(edit ? [{ value: 'keep', label: t('Pakai kunci yang sekarang', 'Keep the current key') }] : []), { value: 'generate', label: t('Buat kunci baru (disarankan)', 'Generate a new key (recommended)'), description: t('Kunci publik ditampilkan agar Anda tempel di authorized_keys server tujuan.', 'The public key is shown so you can add it to the remote authorized_keys.') }, { value: 'paste', label: t('Tempel kunci privat sendiri', 'Paste my own private key') }]} />
            </FormField>
            {v.key_mode === 'paste' && <Textarea mono rows={5} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" aria-label={t('Kunci privat', 'Private key')} {...form.bind('private_key')} />}
          </>
        )}
        {v.type === 's3' && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Bucket" error={form.errors.bucket} required><Input mono {...form.bind('bucket')} /></FormField>
              <FormField label={t('Folder dalam bucket', 'Prefix')} error={form.errors.prefix} optional><Input mono placeholder="krevia/" {...form.bind('prefix')} /></FormField>
              <FormField label="Endpoint" error={form.errors.endpoint} optional hint={t('Kosongkan untuk AWS. Isi untuk Wasabi, MinIO, dll.', 'Leave empty for AWS. Fill in for Wasabi, MinIO, etc.')}><Input mono placeholder="https://s3.example.com" {...form.bind('endpoint')} /></FormField>
              <FormField label="Region" error={form.errors.region}><Input mono {...form.bind('region')} /></FormField>
              <FormField label="Access key" error={form.errors.access_key} required><Input mono autoComplete="off" {...form.bind('access_key')} /></FormField>
              <FormField label="Secret key" error={form.errors.secret_key} required={!edit} hint={edit ? t('Kosongkan untuk tetap memakai yang tersimpan.', 'Leave empty to keep the stored one.') : undefined}>
                <PasswordInput autoComplete="new-password" value={v.secret_key} onValueChange={(x) => form.setValue('secret_key', x)} />
              </FormField>
            </div>
            <Switch label={t('Alamat path-style', 'Path-style addressing')} description={t('Dibutuhkan oleh MinIO dan banyak layanan kompatibel S3.', 'Needed by MinIO and many S3-compatible services.')} {...form.bindCheck('path_style')} />
          </>
        )}
        <div className="grid gap-3 rounded-lg border border-line p-3">
          <Switch label={t('Aktif', 'Enabled')} {...form.bindCheck('enabled')} />
          <Switch label={t('Boleh dipakai reseller', 'Reseller can use it')} description={t('Reseller bisa memilih tujuan ini di jadwal cadangan milik mereka.', 'Resellers can pick this destination in their own schedules.')} {...form.bindCheck('reseller_visible')} />
        </div>
        {!edit && v.type === 'sftp' && <Alert tone="info">{t('Setelah disimpan, jalankan "Uji koneksi" untuk memeriksa akses dan menyetujui sidik jari server.', 'After saving, run "Test connection" to check access and approve the server fingerprint.')}</Alert>}
      </div>
    </FormDialog>
  );
}
