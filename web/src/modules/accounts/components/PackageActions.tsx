/** Clone / delete (with "move accounts to…") / reorder helpers for packages. */
import { ArrowDown, ArrowUp, ListOrdered, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button, confirm, Dialog, FormDialog, FormField, Input, Select } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatMB } from '@/lib/format';
import { t } from '@/lib/i18n';
import { invalidate, useApi } from '@/lib/query';
import { cn } from '@/lib/utils';
import { invalidateExcept, type PackageRow } from '../api';

type Dlg = { kind: 'clone'; pkg: PackageRow } | { kind: 'delete'; pkg: PackageRow } | { kind: 'order' } | null;

export function usePackageActions(opts: { onDeleted?: () => void; onCloned?: (p: PackageRow) => void } = {}) {
  const [dlg, setDlg] = useState<Dlg>(null);
  const close = () => setDlg(null);

  const remove = async (pkg: PackageRow) => {
    if (pkg.accounts_count > 0) return setDlg({ kind: 'delete', pkg });
    await confirm({
      title: t(`Hapus paket ${pkg.name}?`, `Delete package ${pkg.name}?`),
      description: t('Paket ini tidak dipakai akun mana pun. Tindakan ini tidak bisa dibatalkan.', 'No account uses this package. This cannot be undone.'),
      danger: true,
      icon: Trash2,
      confirmLabel: t('Hapus paket', 'Delete package'),
      onConfirm: async () => {
        await api(`/api/admin/packages/${pkg.id}`, { method: 'DELETE' });
        // Leave the (now deleted) package page before refetching, so its query does not 404.
        opts.onDeleted?.();
        const { toast } = await import('sonner');
        toast.success(t(`Berhasil menghapus paket ${pkg.name}`, `Package ${pkg.name} deleted`));
        void invalidateExcept(`/api/admin/packages/${pkg.id}`, '/api/admin/packages', '/api/admin/accounts/meta');
      },
    });
  };

  const dialogs: ReactNode = (
    <>
      {dlg?.kind === 'clone' && <CloneDialog pkg={dlg.pkg} onClose={close} onCloned={opts.onCloned} />}
      {dlg?.kind === 'delete' && <DeleteDialog pkg={dlg.pkg} onClose={close} onDeleted={opts.onDeleted} />}
      {dlg?.kind === 'order' && <OrderDialog onClose={close} />}
    </>
  );
  return { dialogs, clone: (pkg: PackageRow) => setDlg({ kind: 'clone', pkg }), remove, reorder: () => setDlg({ kind: 'order' }) };
}

function CloneDialog({ pkg, onClose, onCloned }: { pkg: PackageRow; onClose: () => void; onCloned?: (p: PackageRow) => void }) {
  const [name, setName] = useState(t(`${pkg.name} (salinan)`, `${pkg.name} (copy)`));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={t(`Gandakan paket ${pkg.name}`, `Clone package ${pkg.name}`)}
      description={pkg.scope === 'global' && !pkg.editable ? t('Salinan menjadi paket pribadi Anda dan bisa diubah bebas.', 'The copy becomes your own private package and can be edited freely.') : t('Semua batas dan fitur disalin ke paket baru.', 'All limits and features are copied to the new package.')}
      submitLabel={t('Gandakan', 'Clone')}
      submitting={busy}
      onSubmit={async (e) => {
        e?.preventDefault();
        setBusy(true);
        setError(undefined);
        try {
          const p = await api<PackageRow>(`/api/admin/packages/${pkg.id}/clone`, { method: 'POST', body: { name } });
          await invalidate('/api/admin/packages', '/api/admin/accounts/meta');
          const { toast } = await import('sonner');
          toast.success(t(`Berhasil menggandakan paket menjadi ${p.name}`, `Package cloned as ${p.name}`));
          onClose();
          onCloned?.(p);
        } catch (err) {
          setError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <FormField label={t('Nama paket baru', 'New package name')} error={error} required>
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
      </FormField>
    </FormDialog>
  );
}

function DeleteDialog({ pkg, onClose, onDeleted }: { pkg: PackageRow; onClose: () => void; onDeleted?: () => void }) {
  const all = useApi<{ items: PackageRow[] }>('/api/admin/packages', { params: { perPage: 200 } });
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const options = (all.data?.items ?? []).filter((p) => p.id !== pkg.id).map((p) => ({ value: String(p.id), label: `${p.name} · ${formatMB(p.disk_mb, { zeroIsUnlimited: true })}` }));
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={Trash2}
      danger
      title={t(`Hapus paket ${pkg.name}?`, `Delete package ${pkg.name}?`)}
      description={t(`${pkg.accounts_count} akun masih memakai paket ini. Pindahkan dulu ke paket lain; batas mereka akan mengikuti paket baru.`, `${pkg.accounts_count} accounts still use this package. Move them to another package first; their limits follow the new package.`)}
      submitLabel={t('Pindahkan lalu hapus', 'Move and delete')}
      submitDisabled={!target}
      submitting={busy}
      onSubmit={async (e) => {
        e?.preventDefault();
        setBusy(true);
        try {
          const res = await api<{ moved: number }>(`/api/admin/packages/${pkg.id}`, { method: 'DELETE', query: { move_to: target } });
          onClose();
          onDeleted?.();
          const { toast } = await import('sonner');
          toast.success(t(`Berhasil menghapus paket ${pkg.name} dan memindahkan ${res.moved} akun`, `Package ${pkg.name} deleted and ${res.moved} accounts moved`));
          void invalidateExcept(`/api/admin/packages/${pkg.id}`, '/api/admin/packages', '/api/admin/accounts', '/api/accounts');
        } catch (err) {
          const { toast } = await import('sonner');
          toast.error(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <FormField label={t('Pindahkan akun ke paket', 'Move accounts to package')} required>
        <Select placeholder={t('Pilih paket tujuan…', 'Choose a target package…')} value={target} onChange={(e) => setTarget(e.target.value)} options={options} />
      </FormField>
    </FormDialog>
  );
}

function OrderDialog({ onClose }: { onClose: () => void }) {
  const q = useApi<{ items: PackageRow[] }>('/api/admin/packages', { params: { perPage: 200, sort: 'order', order: 'asc' } });
  const [ids, setIds] = useState<number[] | null>(null);
  const [busy, setBusy] = useState(false);
  const items = q.data?.items.filter((p) => p.editable) ?? [];
  const order = ids ?? items.map((p) => p.id);
  const byId = new Map(items.map((p) => [p.id, p]));
  const move = (i: number, d: number) => {
    const next = [...order];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    setIds(next);
  };
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={ListOrdered}
      title={t('Urutkan paket', 'Reorder packages')}
      description={t('Urutan ini dipakai di pilihan paket dan halaman pemesanan. Hanya paket milik Anda yang bisa diurutkan.', 'This order is used in package pickers and order pages. Only packages you own can be reordered.')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t('Batal', 'Cancel')}</Button>
          <Button
            loading={busy}
            disabled={!ids}
            onClick={async () => {
              setBusy(true);
              try {
                await api('/api/admin/packages/order', { method: 'PUT', body: { ids: order } });
                await invalidate('/api/admin/packages', '/api/admin/accounts/meta');
                const { toast } = await import('sonner');
                toast.success(t('Berhasil menyimpan urutan paket', 'Package order saved'));
                onClose();
              } catch (err) {
                const { toast } = await import('sonner');
                toast.error(errorMessage(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('Simpan urutan', 'Save order')}
          </Button>
        </>
      }
    >
      <ol className="grid max-h-96 gap-1 overflow-auto">
        {order.map((id, i) => {
          const p = byId.get(id);
          if (!p) return null;
          return (
            <li key={id} className={cn('flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2')}>
              <span className="w-6 text-center text-xs text-fg-muted">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{p.name}</span>
              <Button size="xs" variant="ghost" icon={ArrowUp} disabled={i === 0} aria-label={t('Naikkan', 'Move up')} onClick={() => move(i, -1)} />
              <Button size="xs" variant="ghost" icon={ArrowDown} disabled={i === order.length - 1} aria-label={t('Turunkan', 'Move down')} onClick={() => move(i, 1)} />
            </li>
          );
        })}
        {!q.isLoading && order.length === 0 && <p className="p-3 text-sm text-fg-muted">{t('Belum ada paket milik Anda.', 'You do not own any package yet.')}</p>}
      </ol>
    </Dialog>
  );
}
