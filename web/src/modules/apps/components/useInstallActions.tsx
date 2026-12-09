import { ArrowUpCircle, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Alert, Checkbox, confirm, FormDialog, FormField, Input, JobProgressDialog } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { t, type Text } from '@/lib/i18n';
import { invalidate, queryClient, useApiMutation } from '@/lib/query';
import { appsBase, locationOf, type Install, type JobRes } from '../api';

interface Watch {
  id: number;
  title: Text;
  success: Text;
  /** Runs when the job finished successfully. */
  onDone?: () => void;
  /** Runs when the dialog is closed (finished or sent to the background). */
  onClose?: () => void;
  /** Install removed by this job (not refetched afterwards). */
  deletedId?: number;
}

/**
 * Shared actions for an installation (upgrade, delete, one-click login, job progress).
 * Render `dialogs` once in the page.
 */
export function useInstallActions(accountId: number, opts: { onDeleted?: (i: Install) => boolean | void } = {}) {
  // `onDeleted` runs once the delete job finished, or when its progress dialog is sent to the background,
  // so a detail page can leave before its record disappears (no 404 refetch behind the dialog).
  const base = appsBase(accountId);
  const [watch, setWatch] = useState<Watch | null>(null);
  const [upgrading, setUpgrading] = useState<Install | null>(null);
  const [deleting, setDeleting] = useState<Install | null>(null);

  /** Refetch app data; `deletedId` = an install that no longer exists (its detail/WordPress queries would 404). */
  const refresh = (deletedId?: number) => {
    const gone = deletedId ? `${base}/installs/${deletedId}` : null;
    void queryClient.invalidateQueries({
      predicate: (q) => {
        const k = q.queryKey[0];
        return typeof k === 'string' && k.startsWith(base) && !(gone && (k === gone || k.startsWith(`${gone}/`)));
      },
    });
    // exact: a prefix would also refetch every /api/accounts/:id/... query, including the deleted install
    invalidate({ url: `/api/accounts/${accountId}`, exact: true }, `/api/accounts/${accountId}/databases`);
  };

  const upgradeMut = useApiMutation<{ i: Install; backup: boolean }, JobRes>({
    url: (v) => `${base}/installs/${v.i.id}/upgrade`,
    body: (v) => ({ backup: v.backup }),
    invalidate: [base],
  });
  const deleteMut = useApiMutation<{ i: Install; files: boolean; db: boolean }, JobRes | { ok: true }>({
    method: 'DELETE',
    url: (v) => `${base}/installs/${v.i.id}`,
    body: (v) => (v.i.status === 'failed' ? undefined : { delete_files: v.files, delete_database: v.db }),
    invalidate: [{ url: base + '/installs', exact: true }],
  });

  const watchJob = (w: Watch) => setWatch(w);

  async function startUpgrade(i: Install, backup: boolean) {
    const res = await upgradeMut.mutateAsync({ i, backup });
    setUpgrading(null);
    watchJob({ id: res.job.id, title: t(`Memperbarui ${i.app_name}`, `Updating ${i.app_name}`), success: t('Pembaruan selesai', 'Update finished') });
  }

  /** Follow a running delete job of `i`. */
  function watchDelete(i: Install, jobId: number) {
    let left = false;
    const leave = (finished: boolean) => {
      if (left) return;
      left = true;
      // the page navigates away and unmounts the progress dialog: confirm with a toast instead
      if (opts.onDeleted?.(i) && finished) toast.success(t(`Berhasil menghapus ${i.title}`, `${i.title} deleted successfully`));
    };
    watchJob({
      id: jobId,
      title: t(`Menghapus ${i.title}`, `Deleting ${i.title}`),
      success: t(`Berhasil menghapus ${i.title}`, `${i.title} deleted successfully`),
      onDone: () => leave(true),
      onClose: () => leave(false),
      deletedId: i.id,
    });
  }

  async function startDelete(i: Install, files: boolean, db: boolean) {
    const res = await deleteMut.mutateAsync({ i, files, db });
    setDeleting(null);
    if ('job' in res) watchDelete(i, res.job.id);
    else {
      toast.success(t('Berhasil menghapus catatan instalasi', 'Installation record removed'));
      opts.onDeleted?.(i);
    }
  }

  /** Open the admin area of an app. WordPress: one-click login through a temporary link. */
  async function adminLogin(i: Install, username?: string) {
    if (!i.is_wordpress) {
      if (i.admin_url) window.open(i.admin_url, '_blank', 'noopener');
      return;
    }
    const win = window.open('about:blank', '_blank');
    try {
      const res = await api<{ url: string; user: string }>(`${base}/installs/${i.id}/wp/login`, { method: 'POST', body: username ? { username } : {} });
      if (win) win.location.href = res.url;
      else window.location.href = res.url;
      toast.success(t(`Masuk sebagai ${res.user}`, `Signing in as ${res.user}`));
    } catch (e) {
      win?.close();
      toast.error(errorMessage(e));
    }
  }

  async function askUpgrade(i: Install) {
    setUpgrading(i);
  }
  function askDelete(i: Install) {
    if (i.status === 'failed') {
      void confirm({
        title: t(`Hapus catatan ${i.app_name}?`, `Remove the ${i.app_name} record?`),
        description: t('Pemasangan ini sudah dibatalkan dan dibersihkan otomatis. Yang dihapus hanya catatannya dari daftar.', 'This installation was already rolled back and cleaned up. Only the entry in the list is removed.'),
        danger: true,
        confirmLabel: t('Hapus catatan', 'Remove'),
        onConfirm: () => startDelete(i, false, false),
      });
    } else setDeleting(i);
  }

  const dialogs: ReactNode = (
    <>
      <JobProgressDialog
        jobId={watch?.id ?? null}
        onClose={() => {
          const w = watch;
          setWatch(null);
          w?.onClose?.();
          refresh(w?.deletedId);
        }}
        title={watch?.title ?? ''}
        successMessage={watch?.success}
        onDone={() => {
          watch?.onDone?.();
          refresh(watch?.deletedId);
        }}
        onFailed={() => refresh()}
      />
      {upgrading && <UpgradeDialog install={upgrading} onClose={() => setUpgrading(null)} onSubmit={(b) => startUpgrade(upgrading, b)} />}
      {deleting && <DeleteDialog install={deleting} onClose={() => setDeleting(null)} onSubmit={(f, d) => startDelete(deleting, f, d)} />}
    </>
  );

  return { dialogs, askUpgrade, askDelete, adminLogin, watchJob, watchDelete, refresh };
}

function UpgradeDialog({ install, onClose, onSubmit }: { install: Install; onClose: () => void; onSubmit: (backup: boolean) => Promise<void> }) {
  const [backup, setBackup] = useState(true);
  const [busy, setBusy] = useState(false);
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      icon={ArrowUpCircle}
      title={t(`Perbarui ${install.app_name}?`, `Update ${install.app_name}?`)}
      description={t(`${install.title} akan diperbarui dari versi ${install.version} ke ${install.latest_version ?? 'terbaru'}.`, `${install.title} will be updated from ${install.version} to ${install.latest_version ?? 'the latest version'}.`)}
      submitLabel={t('Perbarui sekarang', 'Update now')}
      submitting={busy}
      onSubmit={async () => {
        setBusy(true);
        try {
          await onSubmit(backup);
        } catch {
          setBusy(false);
        }
      }}
    >
      <div className="grid gap-4">
        <Checkbox
          checked={backup}
          onCheckedChange={(v) => setBackup(v === true)}
          label={t('Buat cadangan dulu (disarankan)', 'Take a backup first (recommended)')}
          description={t('Jika pembaruan gagal, situs Anda otomatis dikembalikan seperti semula.', 'If the update fails, your site is restored automatically.')}
        />
        {!backup && <Alert tone="warning">{t('Tanpa cadangan, pembaruan yang gagal tidak bisa dikembalikan otomatis.', 'Without a backup, a failed update cannot be rolled back automatically.')}</Alert>}
        <p className="text-sm text-fg-muted">{t('Situs bisa terasa lambat atau tampil mode pemeliharaan selama beberapa menit.', 'The site may be slow or show a maintenance page for a few minutes.')}</p>
      </div>
    </FormDialog>
  );
}

function DeleteDialog({ install, onClose, onSubmit }: { install: Install; onClose: () => void; onSubmit: (files: boolean, db: boolean) => Promise<void> }) {
  const [files, setFiles] = useState(true);
  const [db, setDb] = useState(true);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const loc = locationOf(install);
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      icon={Trash2}
      danger
      title={t(`Hapus ${install.title}?`, `Delete ${install.title}?`)}
      description={t(`${install.app_name} di ${loc} akan dihapus. Tindakan ini tidak bisa dibatalkan.`, `${install.app_name} at ${loc} will be removed. This cannot be undone.`)}
      submitLabel={t('Hapus aplikasi', 'Delete application')}
      submitDisabled={typed.trim() !== loc}
      submitting={busy}
      onSubmit={async () => {
        setBusy(true);
        try {
          await onSubmit(files, db);
        } catch {
          setBusy(false);
        }
      }}
    >
      <div className="grid gap-4">
        <Checkbox checked={files} onCheckedChange={(v) => setFiles(v === true)} label={t('Hapus semua file aplikasi', 'Delete all application files')} description={t('Termasuk gambar dan unggahan di folder aplikasi.', 'Including images and uploads in the application folder.')} />
        {install.db && (
          <Checkbox checked={db} onCheckedChange={(v) => setDb(v === true)} label={t(`Hapus database ${install.db.name}`, `Delete database ${install.db.name}`)} description={t('Semua konten (artikel, produk, pengguna) hilang permanen.', 'All content (posts, products, users) is lost permanently.')} />
        )}
        {(!files || (install.db && !db)) && <Alert tone="info">{t('File atau database yang tidak dihapus tetap ada di akun Anda dan bisa dihapus manual.', 'Files or databases you keep stay in your account and can be removed manually.')}</Alert>}
        <FormField label={t(`Ketik ${loc} untuk konfirmasi`, `Type ${loc} to confirm`)}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} mono autoComplete="off" placeholder={loc} />
        </FormField>
      </div>
    </FormDialog>
  );
}
