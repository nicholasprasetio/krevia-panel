import { Cloud, CloudUpload, Folder, Pencil, Plus, Plug, Server, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { ActionMenu, Alert, Badge, Button, Card, CardContent, Dialog, EmptyState, ErrorState, PageHeader, ReadonlyField, Skeleton, confirm } from '@/components/ui';
import { api } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { ADMIN, type Destination } from '../api';
import { DestinationDialog } from '../components/DestinationDialog';

const ICON = { local: Folder, sftp: Server, s3: Cloud } as const;

function summaryOf(d: Destination): ReactNode {
  const c = d.config ?? {};
  if (d.type === 'local') return <span className="font-mono">{c.path}</span>;
  if (d.type === 'sftp') return <span className="font-mono">{c.username}@{c.host}:{c.port ?? 22}{c.remote_dir ? c.remote_dir : ''}</span>;
  return <span className="font-mono">{c.bucket}{c.prefix ? `/${c.prefix}` : ''}{c.endpoint ? ` · ${c.endpoint}` : ''}</span>;
}

export default function AdminDestinations() {
  const q = useApi<{ items: Destination[] }>(`${ADMIN}/destinations`);
  const [edit, setEdit] = useState<Destination | 'new' | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [testing, setTesting] = useState<number | null>(null);
  const remove = useApiMutation<Destination>({ method: 'DELETE', url: (d) => `${ADMIN}/destinations/${d.id}`, invalidate: [{ url: `${ADMIN}/destinations`, exact: true }, `${ADMIN}/summary`], success: { id: 'Berhasil menghapus tujuan', en: 'Destination deleted' } });
  const items = q.data?.items ?? [];

  const test = async (d: Destination, accept = false) => {
    setTesting(d.id);
    try {
      const r = await api<{ ok: boolean; message: string; needs_host_key: boolean; fingerprint: string | null }>(`${ADMIN}/destinations/${d.id}/test`, { method: 'POST', body: accept ? { accept_host_key: true } : {} });
      if (r.needs_host_key) {
        const ok = await confirm({
          title: t('Percayai server ini?', 'Trust this server?'),
          description: t(`Ini pertama kali panel terhubung ke ${d.config.host}. Pastikan sidik jari berikut sama dengan milik server Anda: ${r.fingerprint ?? ''}`, `This is the first time the panel connects to ${d.config.host}. Make sure this fingerprint matches your server: ${r.fingerprint ?? ''}`),
          confirmLabel: t('Percayai dan uji', 'Trust and test'),
        });
        if (ok) { setTesting(null); return test(d, true); }
      } else if (r.ok) toast.success(t('Berhasil terhubung ke tujuan', 'Connected to the destination successfully'), { description: r.message });
      else toast.error(t('Koneksi gagal', 'Connection failed'), { description: r.message });
    } catch (e: any) {
      toast.error(e?.message ?? String(e));
    } finally {
      setTesting(null);
      invalidate(`${ADMIN}/destinations`);
    }
  };

  const add = <Button icon={Plus} onClick={() => setEdit('new')}>{t('Tambah tujuan', 'Add destination')}</Button>;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader icon={CloudUpload} title={t('Tujuan cadangan', 'Backup destinations')} description={t('Simpan salinan cadangan di luar server ini: folder lain, server SFTP, atau penyimpanan S3.', 'Keep backup copies outside this server: another folder, an SFTP server, or S3 storage.')} actions={add} />
      {q.isLoading ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-44 w-full" />)}</div>
        : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : items.length === 0 ? <EmptyState icon={CloudUpload} title={t('Belum ada tujuan', 'No destinations yet')} description={t('Tanpa tujuan luar, cadangan hanya ada di server ini. Tambahkan tujuan agar cadangan tetap aman jika server rusak.', 'Without a remote destination, backups only live on this server. Add one to stay safe if the server fails.')} action={add} />
        : (
          <div className="grid gap-4 md:grid-cols-[repeat(2,minmax(0,1fr))] xl:grid-cols-[repeat(3,minmax(0,1fr))]">
            {items.map((d) => {
              const Icon = (ICON as any)[d.type] ?? Cloud;
              return (
                <Card key={d.id} className="min-w-0">
                  <CardContent className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
                    <div className="flex items-start gap-3">
                      <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary-text"><Icon className="size-5" aria-hidden /></span>
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate font-semibold">{d.name}</h3>
                        <p className="truncate text-sm text-fg-muted">{summaryOf(d)}</p>
                      </div>
                      <ActionMenu items={[
                        { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => setEdit(d) },
                        { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => void confirm({
                          title: t(`Hapus tujuan "${d.name}"?`, `Delete destination "${d.name}"?`),
                          description: t('Hanya konfigurasi yang dihapus, bukan file di tujuan. Tujuan yang masih dipakai jadwal atau cadangan tidak bisa dihapus.', 'Only the configuration is removed, not the files at the destination. A destination still used by schedules or backups cannot be deleted.'),
                          danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => remove.mutateAsync(d) }) },
                      ]} />
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <Badge tone="primary" outline>{d.type === 'local' ? t('Folder server', 'Server folder') : d.type.toUpperCase()}</Badge>
                      <Badge tone={d.enabled ? 'success' : 'neutral'} dot>{d.enabled ? t('Aktif', 'Enabled') : t('Nonaktif', 'Disabled')}</Badge>
                      {d.reseller_visible && <Badge tone="info">{t('Untuk reseller', 'Reseller-visible')}</Badge>}
                    </div>
                    <p className="text-sm" aria-live="polite">
                      {d.last_test_at
                        ? <span className={d.last_test_ok ? 'text-success' : 'text-danger'}>{d.last_test_ok ? t('Terakhir diuji: berhasil', 'Last test: passed') : t('Terakhir diuji: gagal', 'Last test: failed')} · {formatRelative(d.last_test_at)}</span>
                        : <span className="text-fg-muted">{t('Belum pernah diuji', 'Never tested')}</span>}
                    </p>
                    {d.last_test_at && !d.last_test_ok && d.last_test_message && <p className="text-xs text-fg-muted">{d.last_test_message}</p>}
                    <Button variant="outline" size="sm" icon={Plug} loading={testing === d.id} onClick={() => test(d)}>{t('Uji koneksi', 'Test connection')}</Button>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      <DestinationDialog open={!!edit} dest={edit && edit !== 'new' ? edit : null} onClose={() => setEdit(null)} onCreated={(d) => { if (d.generated_public_key) setNewKey(d.generated_public_key); }} />
      <Dialog open={!!newKey} onOpenChange={(o) => !o && setNewKey(null)} title={t('Tambahkan kunci ini ke server tujuan', 'Add this key to the remote server')} description={t('Tempel kunci publik berikut ke file ~/.ssh/authorized_keys milik pengguna SFTP di server tujuan, lalu klik "Uji koneksi".', 'Paste this public key into ~/.ssh/authorized_keys of the SFTP user on the remote server, then click "Test connection".')}>
        <div className="grid gap-3"><ReadonlyField value={newKey ?? ''} /><Alert tone="info">{t('Kunci privat disimpan terenkripsi di panel dan tidak pernah ditampilkan.', 'The private key is stored encrypted in the panel and is never shown.')}</Alert></div>
      </Dialog>
    </div>
  );
}
