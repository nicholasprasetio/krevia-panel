import { Archive, Copy, FilePlus2, FolderInput, FolderPlus, FolderTree as FolderTreeIcon, Pencil, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  Checkbox, confirm, FormDialog, FormField, Input, RadioGroup, Select, Switch,
} from '@/components/ui';
import { ApiError } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { cn } from '@/lib/utils';
import {
  baseName, describeMode, displayPath, joinPath, numberToOctal, octalToNumber, parentOf, PERM_BITS, stripArchiveExt, type Entry,
} from '../api';
import { FolderTree } from './FolderTree';

/** Message for an API error that belongs to a name field (validation / conflict), otherwise null (→ toast). */
function nameFieldError(e: unknown): string | null {
  if (!(e instanceof ApiError)) return null;
  const f = e.fields.path ?? e.fields.new_name ?? e.fields.name ?? e.fields.destination;
  if (f) return f;
  if ([400, 403, 409].includes(e.status)) return e.message;
  return null;
}

// ============================================================ New file / new folder / rename
export type NameMode = 'file' | 'folder' | 'rename';

export function NameDialog({
  open, onOpenChange, mode, base, cwd, entry, onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  mode: NameMode;
  base: string;
  cwd: string;
  entry?: Entry | null;
  onDone: (created?: Entry) => void;
}) {
  const form = useForm({ name: '' });
  const m = useApiMutation<{ url: string; body: unknown }, any>({ url: (v) => v.url, body: (v) => v.body, invalidate: [base], errorToast: false });

  useEffect(() => {
    if (open) form.reset({ name: mode === 'rename' ? entry?.name ?? '' : '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, entry?.path]);

  const titles = {
    file: { title: t('File baru', 'New file'), icon: FilePlus2, label: t('Buat', 'Create'), field: t('Nama file', 'File name'), hint: t('Contoh: index.html atau catatan.txt', 'Example: index.html or notes.txt') },
    folder: { title: t('Folder baru', 'New folder'), icon: FolderPlus, label: t('Buat', 'Create'), field: t('Nama folder', 'Folder name'), hint: t('Contoh: gambar atau unduhan', 'Example: images or downloads') },
    rename: { title: t('Ubah nama', 'Rename'), icon: Pencil, label: t('Simpan', 'Save'), field: t('Nama baru', 'New name'), hint: entry ? t(`Sekarang: ${entry.name}`, `Currently: ${entry.name}`) : '' },
  }[mode];

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={titles.icon}
      size="sm"
      title={titles.title}
      description={mode !== 'rename' ? t(`Akan dibuat di ${displayPath(cwd)}`, `Will be created in ${displayPath(cwd)}`) : undefined}
      submitLabel={titles.label}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const name = v.name.trim();
        if (!name) return form.setError('name', t('Nama tidak boleh kosong.', 'Name cannot be empty.'));
        if (/[\\/]/.test(name)) return form.setError('name', t('Nama tidak boleh memuat garis miring.', 'Name cannot contain slashes.'));
        try {
          if (mode === 'rename') {
            await m.mutateAsync({ url: `${base}/rename`, body: { path: entry!.path, new_name: name } });
            onDone();
          } else {
            const path = joinPath(cwd, name);
            const res = await m.mutateAsync({ url: `${base}/${mode === 'file' ? 'create' : 'mkdir'}`, body: { path } });
            onDone(res as Entry);
          }
          onOpenChange(false);
        } catch (e) {
          const msg = nameFieldError(e);
          if (!msg) throw e;
          form.setError('name', msg);
        }
      })}
    >
      <FormField label={titles.field} hint={titles.hint} error={form.errors.name} required>
        <Input autoFocus mono {...form.bind('name')} onFocus={(e) => mode === 'rename' && e.currentTarget.setSelectionRange(0, (entry?.name ?? '').replace(/\.[^.]+$/, '').length)} />
      </FormField>
    </FormDialog>
  );
}

// ============================================================ Permissions
export function PermissionsDialog({
  open, onOpenChange, entries, base, onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  entries: Entry[];
  base: string;
  onDone: () => void;
}) {
  const hasDir = entries.some((e) => e.type === 'dir');
  const form = useForm({ mode: '644', recursive: false, apply_to: 'all' });
  const m = useApiMutation<any, any>({ url: `${base}/chmod`, invalidate: [base], errorToast: false, success: { id: 'Berhasil mengubah izin akses', en: 'Permissions updated' } });

  useEffect(() => {
    if (open) {
      const first = entries[0];
      form.reset({ mode: first ? first.mode.replace(/^0+(?=[0-7]{3})/, '') : '644', recursive: false, apply_to: 'all' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entries[0]?.path]);

  const valid = /^[0-7]{3}$/.test(form.values.mode);
  const bits = octalToNumber(form.values.mode);
  const toggle = (shift: number, bit: number, on: boolean) => {
    const cur = valid ? bits : 0;
    const next = on ? cur | (bit << shift) : cur & ~(bit << shift);
    form.setValue('mode', numberToOctal(next));
  };
  const hint = valid ? describeMode(form.values.mode) : '';
  const risky = valid && (bits & 0o002) !== 0;

  const rows = [
    { key: 4, label: t('Baca', 'Read') },
    { key: 2, label: t('Tulis', 'Write') },
    { key: 1, label: t('Jalankan', 'Execute') },
  ];

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={ShieldCheck}
      size="md"
      title={t('Izin akses (permissions)', 'Permissions')}
      description={entries.length === 1 ? entries[0]!.path || entries[0]!.name : t(`${entries.length} item dipilih`, `${entries.length} items selected`)}
      submitLabel={t('Terapkan', 'Apply')}
      submitting={form.submitting}
      submitDisabled={!valid}
      onSubmit={form.handleSubmit(async (v) => {
        try {
          await m.mutateAsync({
            paths: entries.map((e) => e.path),
            mode: v.mode,
            ...(v.recursive && hasDir ? { recursive: true, apply_to: v.apply_to } : {}),
          });
          onDone();
          onOpenChange(false);
        } catch (e) {
          const msg = nameFieldError(e);
          if (!msg) throw e;
          form.setError('mode', msg);
        }
      })}
    >
      <div className="grid gap-5">
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-left text-xs text-fg-muted">
                <th className="px-3 py-2 font-medium"><span className="sr-only">{t('Siapa', 'Who')}</span></th>
                {rows.map((r) => <th key={r.key} className="px-3 py-2 text-center font-medium">{r.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {PERM_BITS.map((p) => (
                <tr key={p.who} className="border-t border-line">
                  <th scope="row" className="px-3 py-2.5 text-left font-medium">{p.label()}</th>
                  {rows.map((r) => (
                    <td key={r.key} className="px-3 py-2.5 text-center">
                      <Checkbox
                        aria-label={`${p.label()} - ${r.label}`}
                        checked={valid && (bits & (r.key << p.shift)) !== 0}
                        onCheckedChange={(v) => toggle(p.shift, r.key, v === true)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <FormField label={t('Kode angka (octal)', 'Numeric code (octal)')} hint={hint || t('Tiga angka 0-7, contoh 644 atau 755.', 'Three digits 0-7, e.g. 644 or 755.')} error={form.errors.mode ?? (!valid ? t('Isi tiga angka antara 0 dan 7.', 'Enter three digits between 0 and 7.') : undefined)}>
          <Input mono maxLength={3} inputMode="numeric" className="w-28" {...form.bind('mode')} />
        </FormField>
        {risky && (
          <p className="rounded-md bg-warning-soft px-3 py-2 text-[13px] text-warning">
            {t('Izin tulis untuk publik berisiko: siapa saja di server bisa mengubahnya.', 'Public write access is risky: anyone on the server can modify it.')}
          </p>
        )}

        {hasDir && (
          <div className="grid gap-3 rounded-lg border border-line p-3">
            <Switch
              {...form.bindCheck('recursive')}
              label={t('Terapkan juga ke isi folder', 'Also apply to folder contents')}
              description={t('Semua file dan sub-folder di dalamnya ikut berubah.', 'Every file and sub-folder inside changes too.')}
            />
            {form.values.recursive && (
              <FormField label={t('Terapkan ke', 'Apply to')}>
                <Select
                  value={form.values.apply_to}
                  onChange={(e) => form.setValue('apply_to', e.target.value)}
                  options={[
                    { value: 'all', label: t('File dan folder', 'Files and folders') },
                    { value: 'files', label: t('Hanya file', 'Files only') },
                    { value: 'dirs', label: t('Hanya folder', 'Folders only') },
                  ]}
                />
              </FormField>
            )}
          </div>
        )}
      </div>
    </FormDialog>
  );
}

// ============================================================ Copy / Move
export function TransferDialog({
  open, onOpenChange, mode, entries, base, cwd, onDone, onJob,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  mode: 'copy' | 'move';
  entries: Entry[];
  base: string;
  cwd: string;
  onDone: () => void;
  onJob: (jobId: number) => void;
}) {
  const [dest, setDest] = useState(cwd);
  const [overwrite, setOverwrite] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const m = useApiMutation<any, any>({ url: (v) => `${base}/${v.op}`, body: (v) => v.body, invalidate: [base], errorToast: false });

  useEffect(() => {
    if (open) {
      setDest(cwd);
      setOverwrite(false);
      setError('');
    }
  }, [open, cwd]);

  const disabled = useMemo(() => (mode === 'move' ? entries.filter((e) => e.type === 'dir').map((e) => e.path) : entries.filter((e) => e.type === 'dir').map((e) => e.path)), [entries, mode]);
  const isCopy = mode === 'copy';
  const same = !isCopy && entries.every((e) => parentOf(e.path) === dest);

  const run = async (ow: boolean) => {
    const res = await m.mutateAsync({ op: mode, body: { paths: entries.map((e) => e.path), destination: dest, overwrite: ow, ...(isCopy && entries.some((e) => e.type === 'dir') ? { background: true } : {}) } });
    onOpenChange(false);
    if (res?.job?.id) onJob(res.job.id);
    else {
      const { toast } = await import('sonner');
      toast.success(isCopy ? t('Berhasil menyalin', 'Copied successfully') : t('Berhasil memindahkan', 'Moved successfully'));
    }
    onDone();
  };

  const submit = async () => {
    setSubmitting(true);
    setError('');
    try {
      await run(overwrite);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && !overwrite) {
        const ok = await confirm({
          title: t('Ada nama yang sama di tujuan', 'Same names already exist at the destination'),
          description: t('Beberapa item sudah ada di folder tujuan. Timpa item tersebut? File lama akan diganti.', 'Some items already exist in the destination folder. Replace them? The old files will be overwritten.'),
          confirmLabel: t('Timpa', 'Replace'),
          danger: true,
        });
        if (ok) {
          try {
            await run(true);
          } catch (e2) {
            setError(e2 instanceof ApiError ? e2.message : t('Gagal. Coba lagi.', 'Failed. Please try again.'));
          }
        }
      } else setError(e instanceof ApiError ? e.message : t('Gagal. Coba lagi.', 'Failed. Please try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={isCopy ? Copy : FolderInput}
      size="md"
      title={isCopy ? t('Salin ke…', 'Copy to…') : t('Pindahkan ke…', 'Move to…')}
      description={entries.length === 1 ? entries[0]!.name : t(`${entries.length} item dipilih`, `${entries.length} items selected`)}
      submitLabel={isCopy ? t('Salin ke sini', 'Copy here') : t('Pindahkan ke sini', 'Move here')}
      submitting={submitting}
      submitDisabled={same}
      onSubmit={submit}
    >
      <div className="grid gap-4">
        <div>
          <div className="mb-1.5 text-[13px] font-medium">{t('Pilih folder tujuan', 'Choose destination folder')}</div>
          <div className="max-h-64 overflow-auto rounded-lg border border-line bg-surface-2/40 p-2">
            <FolderTree base={base} current={dest} onSelect={setDest} disabledPaths={disabled} />
          </div>
          <p className="mt-2 flex items-center gap-1.5 text-[13px] text-fg-muted">
            <FolderTreeIcon className="size-3.5" aria-hidden />
            {t('Tujuan:', 'Destination:')} <span className="font-mono text-fg">{displayPath(dest)}</span>
          </p>
          {same && <p className="mt-1 text-[13px] text-warning">{t('Item sudah berada di folder ini.', 'Items are already in this folder.')}</p>}
        </div>
        <Switch checked={overwrite} onCheckedChange={setOverwrite} label={t('Timpa file dengan nama sama', 'Overwrite files with the same name')} description={t('Jika mati, Anda akan ditanya saat ada nama yang bentrok.', 'If off, you are asked when names clash.')} />
        {error && <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</p>}
      </div>
    </FormDialog>
  );
}

// ============================================================ Compress
export function CompressDialog({
  open, onOpenChange, entries, base, cwd, onJob,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  entries: Entry[];
  base: string;
  cwd: string;
  onJob: (jobId: number) => void;
}) {
  const form = useForm({ name: '', format: 'zip' });
  const m = useApiMutation<any, { job: { id: number } }>({ url: `${base}/compress`, errorToast: false });
  const parent = entries[0] ? parentOf(entries[0].path) : cwd;

  useEffect(() => {
    if (open) form.reset({ name: entries.length === 1 ? stripArchiveExt(entries[0]!.name) : baseName(parent) || 'arsip', format: 'zip' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entries[0]?.path, entries.length]);

  const ext = form.values.format === 'zip' ? '.zip' : '.tar.gz';
  const clean = form.values.name.trim().replace(/\.(zip|tar\.gz|tgz)$/i, '');

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={Archive}
      size="sm"
      title={t('Kompres ke arsip', 'Compress to archive')}
      description={entries.length === 1 ? entries[0]!.name : t(`${entries.length} item dipilih`, `${entries.length} items selected`)}
      submitLabel={t('Kompres', 'Compress')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const name = v.name.trim().replace(/\.(zip|tar\.gz|tgz)$/i, '');
        if (!name) return form.setError('name', t('Nama arsip tidak boleh kosong.', 'Archive name cannot be empty.'));
        if (/[\\/]/.test(name)) return form.setError('name', t('Nama tidak boleh memuat garis miring.', 'Name cannot contain slashes.'));
        try {
          const res = await m.mutateAsync({ paths: entries.map((e) => e.path), destination: joinPath(parent, name + ext), format: v.format });
          onOpenChange(false);
          if (res?.job?.id) onJob(res.job.id);
        } catch (e) {
          const msg = nameFieldError(e);
          if (!msg) throw e;
          form.setError('name', msg);
        }
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Nama arsip', 'Archive name')} error={form.errors.name} hint={t(`Akan disimpan sebagai ${clean || 'arsip'}${ext}`, `Will be saved as ${clean || 'archive'}${ext}`)} required>
          <Input autoFocus mono {...form.bind('name')} />
        </FormField>
        <FormField label={t('Format', 'Format')}>
          <RadioGroup
            value={form.values.format}
            onValueChange={(v) => form.setValue('format', v)}
            options={[
              { value: 'zip', label: 'ZIP', description: t('Paling umum, bisa dibuka di semua komputer.', 'Most common, opens on every computer.') },
              { value: 'tar.gz', label: 'TAR.GZ', description: t('Lebih kecil, umum di Linux.', 'Smaller, common on Linux.') },
            ]}
          />
        </FormField>
      </div>
    </FormDialog>
  );
}

// ============================================================ Extract
export function ExtractDialog({
  open, onOpenChange, entry, base, onJob,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  entry: Entry | null;
  base: string;
  onJob: (jobId: number) => void;
}) {
  const form = useForm({ where: 'new', overwrite: false });
  const m = useApiMutation<any, { job: { id: number } }>({ url: `${base}/extract`, errorToast: false });
  useEffect(() => {
    if (open) form.reset({ where: 'new', overwrite: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entry?.path]);
  if (!entry) return null;
  const parent = parentOf(entry.path);
  const folder = joinPath(parent, stripArchiveExt(entry.name));

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={Archive}
      size="md"
      title={t('Ekstrak arsip', 'Extract archive')}
      description={entry.name}
      submitLabel={t('Ekstrak', 'Extract')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        try {
          const res = await m.mutateAsync({ path: entry.path, destination: v.where === 'new' ? folder : parent, overwrite: v.overwrite });
          onOpenChange(false);
          if (res?.job?.id) onJob(res.job.id);
        } catch (e) {
          const msg = nameFieldError(e);
          if (!msg) throw e;
          form.setError('where', msg);
        }
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Ekstrak ke mana?', 'Where to extract?')} error={form.errors.where}>
          <RadioGroup
            value={form.values.where}
            onValueChange={(v) => form.setValue('where', v)}
            options={[
              { value: 'new', label: t(`Folder baru: ${displayPath(folder)}`, `New folder: ${displayPath(folder)}`), description: t('Disarankan, isi arsip tidak bercampur dengan file lain.', 'Recommended, the contents stay separate from other files.') },
              { value: 'here', label: t(`Folder ini: ${displayPath(parent)}`, `This folder: ${displayPath(parent)}`), description: t('Isi arsip langsung ditaruh di sini.', 'Contents are placed right here.') },
            ]}
          />
        </FormField>
        <Switch {...form.bindCheck('overwrite')} label={t('Timpa file yang sudah ada', 'Overwrite existing files')} description={t('Jika mati, file dengan nama sama dilewati.', 'If off, files with the same name are skipped.')} />
      </div>
    </FormDialog>
  );
}

export { cn };
