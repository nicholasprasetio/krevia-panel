import { Database, Eraser, KeyRound, Play, Power, RotateCw, Save, Square, Zap } from 'lucide-react';
import { useState } from 'react';
import {
  Alert, Button, Card, CardContent, CardHeader, Dialog, EmptyState, ErrorState, FormDialog, FormField, Input, KeyValueList, PageHeader, PageLoader, ReadonlyField,
  StatCard, StatusBadge, confirm,
} from '@/components/ui';
import { formatDuration, formatNumber } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import type { RedisOverview } from '../api';

export default function Redis() {
  const accountId = useAccountId();
  const url = `/api/accounts/${accountId}/redis`;
  const { data, isLoading, error, refetch } = useApi<RedisOverview>(url, { refetchInterval: 10_000 });
  const [secret, setSecret] = useState<{ password: string; note?: unknown } | null>(null);
  const [memOpen, setMemOpen] = useState(false);
  const [enableOpen, setEnableOpen] = useState(false);

  const act = useApiMutation<'start' | 'stop' | 'restart', RedisOverview>({
    url: (a) => `${url}/${a}`, invalidate: [url],
    success: (_r, a) => ({ start: { id: 'Berhasil menjalankan Redis', en: 'Redis started' }, stop: { id: 'Berhasil menghentikan Redis', en: 'Redis stopped' }, restart: { id: 'Berhasil memulai ulang Redis', en: 'Redis restarted' } })[a],
  });
  const reset = useApiMutation<void, { password: string; password_note?: string }>({ url: `${url}/reset-password`, onSuccess: (r) => setSecret({ password: r.password, note: r.password_note }) });
  const flush = useApiMutation<void>({ url: `${url}/flush`, invalidate: [url], success: { id: 'Berhasil mengosongkan data Redis', en: 'Redis data cleared' } });
  const disable = useApiMutation<void>({ method: 'DELETE', url, invalidate: [url, `/api/accounts/${accountId}/devtools`], success: { id: 'Berhasil menonaktifkan Redis', en: 'Redis turned off' } });

  if (isLoading) return <PageLoader />;
  if (error || !data) return <ErrorState error={error} onRetry={refetch} />;
  const header = (actions?: React.ReactNode) => (
    <PageHeader icon={Zap} title="Redis" description={t('Penyimpanan cache super cepat khusus untuk akun Anda, cocok untuk WordPress, Laravel, dan aplikasi Node.js.', 'A very fast cache store just for your account, great for WordPress, Laravel and Node.js apps.')} actions={actions}
      badge={data.enabled ? <StatusBadge status={data.status === 'running' ? 'running' : 'disabled'} label={data.status === 'running' ? t('Berjalan', 'Running') : t('Berhenti', 'Stopped')} /> : undefined} />
  );

  if (!data.enabled) {
    return (
      <div className="grid gap-6">
        {header()}
        <EmptyState
          icon={Database}
          title={t('Redis belum diaktifkan', 'Redis is not turned on')}
          description={t('Aktifkan satu instance Redis pribadi. Anda tetapkan batas memorinya, dan kata sandi dibuat otomatis.', 'Turn on a private Redis instance. You choose the memory limit and the password is generated for you.')}
          action={<Button icon={Power} onClick={() => setEnableOpen(true)}>{t('Aktifkan Redis', 'Turn on Redis')}</Button>}
        />
        {enableOpen && <MemoryDialog mode="enable" url={url} data={data} onClose={() => setEnableOpen(false)} onPassword={(p, n) => setSecret({ password: p, note: n })} accountId={accountId} />}
        <SecretDialog secret={secret} onClose={() => setSecret(null)} />
      </div>
    );
  }

  const running = data.status === 'running';
  const mem = data.stats?.used_memory_mb ?? 0;
  return (
    <div className="grid gap-6">
      {header(
        <div className="flex flex-wrap gap-2">
          {running && <Button variant="outline" icon={Square} loading={act.isPending && act.variables === 'stop'} onClick={() => act.mutate('stop')}>{t('Hentikan', 'Stop')}</Button>}
          {running
            ? <Button icon={RotateCw} loading={act.isPending && act.variables === 'restart'} onClick={() => act.mutate('restart')}>{t('Mulai ulang', 'Restart')}</Button>
            : <Button icon={Play} loading={act.isPending && act.variables === 'start'} onClick={() => act.mutate('start')}>{t('Mulai', 'Start')}</Button>}
        </div>,
      )}
      {running && data.stats && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label={t('Memori terpakai', 'Memory used')} value={`${formatNumber(mem)} / ${formatNumber(data.maxmemory_mb ?? 0)} MB`} icon={Database} />
          <StatCard label={t('Jumlah key', 'Keys')} value={formatNumber(data.stats.keys)} icon={KeyRound} />
          <StatCard label={t('Koneksi aktif', 'Connected clients')} value={formatNumber(data.stats.connected_clients)} icon={Zap} />
          <StatCard label="Uptime" value={formatDuration(data.stats.uptime_seconds)} icon={Power} />
        </div>
      )}
      {!running && <Alert tone="warning" title={t('Redis sedang berhenti', 'Redis is stopped')}>{t('Aplikasi yang memakai Redis tidak akan bisa tersambung sampai Anda menjalankannya lagi.', 'Apps using Redis cannot connect until you start it again.')}</Alert>}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('Cara menyambung', 'How to connect')} description={t('Redis hanya bisa diakses dari dalam server lewat unix socket, demi keamanan.', 'For security, Redis is only reachable from inside the server through a unix socket.')} />
          <CardContent className="grid gap-3">
            <FormField label="Socket" htmlFor="redis-socket"><ReadonlyField id="redis-socket" value={data.connect?.socket ?? data.socket_path ?? ''} /></FormField>
            {data.connect?.url_template && <FormField label={t('Format URL', 'URL format')} hint={t('Ganti PASSWORD dengan kata sandi Redis Anda.', 'Replace PASSWORD with your Redis password.')} htmlFor="redis-url"><ReadonlyField id="redis-url" value={data.connect.url_template} /></FormField>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader title={t('Pengaturan', 'Settings')} />
          <CardContent className="grid gap-4">
            <KeyValueList dense items={[
              { label: t('Batas memori', 'Memory limit'), value: `${data.maxmemory_mb} MB`, hint: t('Bila penuh, key lama dibuang otomatis (allkeys-lru).', 'When full, old keys are evicted automatically (allkeys-lru).') },
              { label: t('Maksimum paket/server', 'Package/server maximum'), value: `${data.max_mb} MB` },
              { label: t('Unit layanan', 'Service unit'), value: data.unit, mono: true, hidden: !data.unit },
            ]} />
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" icon={Save} onClick={() => setMemOpen(true)}>{t('Ubah batas memori', 'Change memory limit')}</Button>
              <Button variant="outline" size="sm" icon={KeyRound} loading={reset.isPending} onClick={() => void confirm({ title: t('Buat kata sandi Redis baru?', 'Generate a new Redis password?'), description: t('Kata sandi lama langsung tidak berlaku. Perbarui juga di semua aplikasi yang memakainya.', 'The old password stops working immediately. Update it in every app that uses it.'), confirmLabel: t('Buat baru', 'Generate new'), onConfirm: () => reset.mutateAsync() })}>{t('Reset kata sandi', 'Reset password')}</Button>
            </div>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader title={t('Zona berbahaya', 'Danger zone')} />
        <CardContent className="flex flex-wrap gap-2">
          <Button variant="danger-outline" icon={Eraser} disabled={!running} onClick={() => void confirm({ title: t('Kosongkan semua data Redis?', 'Clear all Redis data?'), description: t('Semua key dihapus (FLUSHALL). Cache akan dibangun ulang oleh aplikasi, tetapi data yang hanya ada di Redis hilang permanen.', 'All keys are deleted (FLUSHALL). Apps rebuild their cache, but data stored only in Redis is lost for good.'), danger: true, confirmLabel: t('Kosongkan', 'Clear all'), onConfirm: () => flush.mutateAsync() })}>{t('Kosongkan data', 'Clear data')}</Button>
          <Button variant="danger-outline" icon={Power} onClick={() => void confirm({ title: t('Nonaktifkan Redis?', 'Turn off Redis?'), description: t('Instance dihentikan dan dihapus. Folder data tetap ada, tetapi aplikasi yang memakai Redis akan error sampai Anda mengaktifkannya lagi.', 'The instance is stopped and removed. The data folder is kept, but apps using Redis will fail until you turn it on again.'), danger: true, typeToConfirm: 'redis', confirmLabel: t('Nonaktifkan', 'Turn off'), onConfirm: () => disable.mutateAsync() })}>{t('Nonaktifkan Redis', 'Turn off Redis')}</Button>
        </CardContent>
      </Card>
      {memOpen && <MemoryDialog mode="update" url={url} data={data} onClose={() => setMemOpen(false)} accountId={accountId} />}
      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
    </div>
  );
}

function MemoryDialog({ mode, url, data, onClose, onPassword, accountId }: { mode: 'enable' | 'update'; url: string; data: RedisOverview; onClose: () => void; onPassword?: (p: string, n?: unknown) => void; accountId: number }) {
  const form = useForm({ maxmemory_mb: mode === 'update' ? (data.maxmemory_mb ?? 64) : (data.default_mb ?? 64) }, {
    validate: (v) => {
      const n = Number(v.maxmemory_mb);
      return { maxmemory_mb: (!Number.isInteger(n) || n < 16 || n > data.max_mb) && { id: `Isi angka bulat antara 16 dan ${data.max_mb} MB`, en: `Enter a whole number between 16 and ${data.max_mb} MB` } };
    },
  });
  const save = useApiMutation<{ maxmemory_mb: number }, RedisOverview>({
    method: mode === 'enable' ? 'POST' : 'PATCH', url, invalidate: [url, `/api/accounts/${accountId}/devtools`], errorToast: false,
    success: mode === 'enable' ? { id: 'Berhasil mengaktifkan Redis', en: 'Redis turned on' } : { id: 'Berhasil mengubah batas memori', en: 'Memory limit updated' },
  });
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={Database}
      title={mode === 'enable' ? t('Aktifkan Redis', 'Turn on Redis') : t('Ubah batas memori', 'Change memory limit')}
      submitLabel={mode === 'enable' ? t('Aktifkan', 'Turn on') : t('Simpan', 'Save')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const res = await save.mutateAsync({ maxmemory_mb: Number(v.maxmemory_mb) });
        if (mode === 'enable' && res.password) onPassword?.(res.password, res.password_note);
        onClose();
      })}
    >
      <FormField label={t('Batas memori', 'Memory limit')} error={form.errors.maxmemory_mb} hint={t(`16 sampai ${data.max_mb} MB. Mengubahnya memulai ulang Redis yang sedang berjalan.`, `16 to ${data.max_mb} MB. Changing it restarts a running Redis.`)}>
        <Input type="number" min={16} max={data.max_mb} suffix="MB" autoFocus {...form.bind('maxmemory_mb')} />
      </FormField>
    </FormDialog>
  );
}

function SecretDialog({ secret, onClose }: { secret: { password: string; note?: unknown } | null; onClose: () => void }) {
  return (
    <Dialog open={!!secret} onOpenChange={(v) => !v && onClose()} icon={KeyRound} title={t('Kata sandi Redis Anda', 'Your Redis password')} footer={<Button onClick={onClose}>{t('Sudah saya simpan', "I've saved it")}</Button>} dismissable={false}>
      <div className="grid gap-3">
        <Alert tone="warning" title={t('Hanya tampil sekali', 'Shown only once')}>{secret?.note ? tm(secret.note as never) : t('Salin dan simpan sekarang. Bila hilang, Anda perlu mereset kata sandi.', 'Copy and store it now. If you lose it you will need to reset the password.')}</Alert>
        <FormField label={t('Kata sandi', 'Password')} htmlFor="redis-pass"><ReadonlyField id="redis-pass" value={secret?.password ?? ''} /></FormField>
      </div>
    </Dialog>
  );
}

