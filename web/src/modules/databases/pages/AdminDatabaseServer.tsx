import { Activity, AlertTriangle, CheckCircle2, Database as DbIcon, KeyRound, PlugZap, RefreshCw, RotateCw, ServerCrash } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, confirm, CopyButton, EmptyState, ErrorState, FormDialog, FormField, JobProgressDialog, PageHeader, PageLoader, PasswordInput, ReadonlyField, StatCard, UsageMeter } from '@/components/ui';
import { formatBytes, formatDuration, formatNumber, formatRelative } from '@/lib/format';
import { t, tm, type Msg } from '@/lib/i18n';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ENGINE_LABEL, type Engine } from '../api';

const BASE = '/api/admin/databases';

interface Health {
  engine: Engine; running: boolean; version: string | null; uptime_s: number | null; connections: number | null; max_connections: number | null;
  slow_queries: number | null; queries_total: number | null; size_bytes: number | null; databases: number | null; error?: string;
}
interface HealthResponse { mysql: Health; postgresql: Health; checked_at: string }
interface RootPw { engine: Engine; user: string; password: string; note?: string | Msg }

export default function AdminDatabaseServer() {
  const q = useApi<HealthResponse>(`${BASE}/health`, { refetchInterval: 15_000 });
  const orphans = useApi<{ mysql: string[]; postgresql: string[] }>(`${BASE}/orphans`);
  const [job, setJob] = useState<number | null>(null);
  const [rootFor, setRootFor] = useState<Engine | null>(null);
  const [secret, setSecret] = useState<RootPw | null>(null);

  const sync = useApiMutation<void, { job: { id: number } }>({ url: `${BASE}/sync`, onSuccess: (r) => setJob(r.job.id), success: undefined });
  const restart = useApiMutation<Engine>({
    url: (e) => `${BASE}/service/${e}/restart`,
    invalidate: [`${BASE}/health`],
    success: { id: 'Berhasil memulai ulang layanan database', en: 'Database service restarted' },
  });

  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const h = q.data;
  const orphanCount = (orphans.data?.mysql.length ?? 0) + (orphans.data?.postgresql.length ?? 0);

  const askRestart = (e: Engine) => void confirm({
    title: t(`Mulai ulang ${ENGINE_LABEL[e]}?`, `Restart ${ENGINE_LABEL[e]}?`),
    description: t('Semua koneksi database ke server ini terputus beberapa detik dan website pelanggan bisa menampilkan galat sebentar.', 'Every database connection to this server drops for a few seconds and customer websites may briefly show errors.'),
    danger: true, confirmLabel: t('Mulai ulang', 'Restart'),
    onConfirm: () => restart.mutateAsync(e),
  });

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Activity}
        title={t('Server database', 'Database server')}
        description={t('Kondisi MariaDB dan PostgreSQL, sinkronisasi, dan rotasi sandi root.', 'Health of MariaDB and PostgreSQL, sync, and root password rotation.')}
        actions={
          <>
            <Button variant="outline" icon={RefreshCw} loading={q.isFetching && !q.isLoading} onClick={() => void q.refetch()}>{t('Periksa ulang', 'Check again')}</Button>
            <Button icon={PlugZap} loading={sync.isPending} onClick={() => void confirm({
              title: t('Sinkronkan database dengan panel?', 'Sync databases with the panel?'),
              description: t('Panel akan membuat ulang database, pengguna, hak akses, dan aturan akses jarak jauh yang hilang dari server. Data yang sudah ada tidak diubah.', 'The panel re-creates databases, users, grants and remote access rules that are missing on the server. Existing data is not changed.'),
              confirmLabel: t('Sinkronkan', 'Sync'),
              onConfirm: () => sync.mutateAsync(),
            })}>{t('Sinkronkan', 'Sync now')}</Button>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        {(['mysql', 'postgresql'] as Engine[]).map((e) => (
          <EngineCard key={e} h={h[e]} onRestart={() => askRestart(e)} restarting={restart.isPending && restart.variables === e} onRoot={() => setRootFor(e)} />
        ))}
      </div>

      <Card>
        <CardHeader
          icon={AlertTriangle}
          title={t('Database tanpa pemilik', 'Orphan databases')}
          description={t('Database yang ada di server tetapi tidak tercatat di panel. Panel tidak pernah menghapusnya otomatis.', 'Databases that exist on the server but are not tracked by the panel. The panel never deletes them automatically.')}
          actions={<Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => void orphans.refetch()}>{t('Muat ulang', 'Refresh')}</Button>}
        />
        <CardContent>
          {orphans.isLoading ? <PageLoader /> : orphans.error ? <ErrorState error={orphans.error} onRetry={orphans.refetch} /> : orphanCount === 0 ? (
            <EmptyState compact icon={CheckCircle2} title={t('Tidak ada database tanpa pemilik', 'No orphan databases')} description={t('Semua database di server sudah tercatat di panel.', 'Every database on the server is tracked by the panel.')} />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {(['mysql', 'postgresql'] as Engine[]).map((e) => (orphans.data?.[e].length ? (
                <div key={e} className="grid content-start gap-2">
                  <div className="text-sm font-medium">{ENGINE_LABEL[e]}</div>
                  <ul className="grid gap-1">{orphans.data[e].map((n) => <li key={n} className="flex items-center justify-between rounded-md border border-line bg-surface-2 px-3 py-1.5 font-mono text-xs">{n}<CopyButton value={n} /></li>)}</ul>
                </div>
              ) : null))}
              <Alert tone="warning" className="sm:col-span-2" title={t('Periksa sebelum menghapus', 'Check before deleting')}>
                {t('Database ini mungkin dibuat langsung lewat terminal. Hapus manual hanya jika Anda yakin tidak dipakai, atau jalankan sinkronisasi untuk menyelaraskan.', 'These may have been created directly from a terminal. Delete manually only if you are sure they are unused.')}
              </Alert>
            </div>
          )}
        </CardContent>
      </Card>

      <RootPasswordDialog engine={rootFor} onClose={() => setRootFor(null)} onDone={(r) => { setRootFor(null); setSecret(r); }} />
      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
      <JobProgressDialog
        jobId={job}
        onClose={() => setJob(null)}
        title={t('Sinkronisasi database', 'Syncing databases')}
        successMessage={t('Berhasil menyinkronkan database', 'Databases synced successfully')}
        onDone={() => void invalidate(BASE)}
      />
    </div>
  );
}

function EngineCard({ h, onRestart, restarting, onRoot }: { h: Health; onRestart: () => void; restarting: boolean; onRoot: () => void }) {
  return (
    <Card>
      <CardHeader
        icon={h.running ? DbIcon : ServerCrash}
        title={ENGINE_LABEL[h.engine]}
        description={h.running ? t(`Versi ${h.version ?? '-'} · aktif ${formatDuration(h.uptime_s)}`, `Version ${h.version ?? '-'} · up ${formatDuration(h.uptime_s)}`) : t('Server tidak dapat dihubungi', 'Server cannot be reached')}
        actions={<Badge tone={h.running ? 'success' : 'danger'} dot pulse={h.running}>{h.running ? t('Berjalan', 'Running') : t('Mati', 'Down')}</Badge>}
      />
      <CardContent className="grid gap-4">
        {!h.running ? (
          <Alert tone="danger" title={t('Layanan tidak merespons', 'Service is not responding')}>
            {h.error || t('Coba mulai ulang layanan. Jika tetap gagal, periksa log server.', 'Try restarting the service. If it keeps failing, check the server log.')}
          </Alert>
        ) : (
          <>
            <UsageMeter label={t('Koneksi aktif', 'Active connections')} unit="count" value={h.connections ?? 0} limit={h.max_connections ?? 0} />
            <div className="grid grid-cols-2 gap-3">
              <StatCard label={t('Database', 'Databases')} value={formatNumber(h.databases ?? 0)} />
              <StatCard label={t('Total ukuran', 'Total size')} value={formatBytes(h.size_bytes ?? 0)} />
              <StatCard label={t('Query lambat', 'Slow queries')} value={formatNumber(h.slow_queries ?? 0)} tone={(h.slow_queries ?? 0) > 100 ? 'warning' : undefined} />
              <StatCard label={t('Total query', 'Total queries')} value={formatNumber(h.queries_total ?? 0)} />
            </div>
          </>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" icon={KeyRound} onClick={onRoot}>{t('Ganti sandi root', 'Rotate root password')}</Button>
          <Button variant="danger-outline" icon={RotateCw} loading={restarting} onClick={onRestart}>{t('Mulai ulang layanan', 'Restart service')}</Button>
        </div>
      </CardContent>
    </Card>
  );
}

function RootPasswordDialog({ engine, onClose, onDone }: { engine: Engine | null; onClose: () => void; onDone: (r: RootPw) => void }) {
  const form = useForm({ password: '' });
  const m = useApiMutation<{ engine: Engine; password?: string }, RootPw>({ url: `${BASE}/root-password`, errorToast: false, success: undefined });
  return (
    <FormDialog
      open={!!engine}
      onOpenChange={(v) => { if (!v) { onClose(); form.reset(); } }}
      icon={KeyRound}
      title={t(`Ganti sandi root ${engine ? ENGINE_LABEL[engine] : ''}`, `Rotate ${engine ? ENGINE_LABEL[engine] : ''} root password`)}
      description={t('Panel tetap berjalan lewat unix socket, jadi pergantian ini tidak memengaruhi pelanggan.', 'The panel keeps working through the unix socket, so this does not affect customers.')}
      submitLabel={t('Ganti sandi', 'Rotate password')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const r = await m.mutateAsync({ engine: engine as Engine, ...(v.password ? { password: v.password } : {}) });
        form.reset();
        onDone(r);
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Sandi baru', 'New password')} hint={t('Kosongkan agar panel membuat sandi acak 24 karakter.', 'Leave empty and the panel generates a random 24-character password.')} error={form.errors.password} optional>
          <PasswordInput generate showStrength value={form.values.password} onValueChange={(v) => form.setValue('password', v)} autoComplete="new-password" />
        </FormField>
        <Alert tone="warning">{t('Sandi hanya ditampilkan sekali setelah ini. Simpan di pengelola sandi Anda.', 'The password is shown only once afterwards. Store it in your password manager.')}</Alert>
      </div>
    </FormDialog>
  );
}

function SecretDialog({ secret, onClose }: { secret: RootPw | null; onClose: () => void }) {
  return (
    <FormDialog
      open={!!secret}
      onOpenChange={(v) => { if (!v) onClose(); }}
      icon={CheckCircle2}
      title={t('Sandi root baru', 'New root password')}
      description={t('Salin sekarang. Setelah dialog ini ditutup, sandi tidak bisa dilihat lagi.', 'Copy it now. Once this dialog is closed the password cannot be viewed again.')}
      submitLabel={t('Sudah saya simpan', 'I have saved it')}
      cancelLabel={t('Tutup', 'Close')}
      onSubmit={(e) => { e.preventDefault(); onClose(); }}
    >
      {secret && (
        <div className="grid gap-4">
          <FormField label={t('Pengguna', 'User')}><ReadonlyField value={secret.user} /></FormField>
          <FormField label={t('Sandi', 'Password')}><ReadonlyField value={secret.password} /></FormField>
          {secret.note && <p className="text-sm text-fg-muted">{typeof secret.note === 'string' ? secret.note : tm(secret.note)}</p>}
          <p className="text-xs text-fg-subtle">{t(`Diganti ${formatRelative(new Date())}`, `Rotated ${formatRelative(new Date())}`)}</p>
        </div>
      )}
    </FormDialog>
  );
}
