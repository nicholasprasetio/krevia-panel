import { Plus, RotateCw, ShieldAlert, TerminalSquare, Unplug } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, DataTable, EmptyState, ErrorState, PageLoader, Select, confirm, type Column } from '@/components/ui';
import { formatBytes, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { isStaff, isSuperAdmin, useCan, useMe } from '@/lib/auth';
import { useApi, useApiMutation } from '@/lib/query';
import { END_REASONS, TerminalView, type TermReady, type TerminalHandle, type TermStatus } from './TerminalView';
import type { TerminalInfo, TerminalSession } from '../api';

const KEYS: Array<{ label: string; data: string; aria: string }> = [
  { label: 'Tab', data: '\t', aria: 'Tab' },
  { label: 'Esc', data: '\x1b', aria: 'Escape' },
  { label: 'Ctrl+C', data: '\x03', aria: 'Control C' },
  { label: 'Ctrl+D', data: '\x04', aria: 'Control D' },
  { label: '↑', data: '\x1b[A', aria: 'Arrow up' },
  { label: '↓', data: '\x1b[B', aria: 'Arrow down' },
  { label: '←', data: '\x1b[D', aria: 'Arrow left' },
  { label: '→', data: '\x1b[C', aria: 'Arrow right' },
];

/** Terminal + session list. `base` is `/api/accounts/:id/terminal` or `/api/admin/terminal`. */
export function TerminalPanel({ base, admin }: { base: string; admin?: boolean }) {
  const me = useMe();
  const mayOpen = useCan('devtools.terminal');
  // A reseller needs the devtools.terminal permission for customer terminals; skip the requests that would only 403.
  const staffBlocked = !admin && isStaff(me) && !isSuperAdmin(me) && !mayOpen;
  // The plain terminal GET answers 403 without shell access; the ungated devtools summary tells us first.
  const summary = useApi<{ terminal: { shell_access: boolean } }>(admin || staffBlocked ? null : base.replace(/\/terminal$/, '/devtools'), { staleTime: 0 });
  const noShell = summary.data?.terminal.shell_access === false;
  const skip = staffBlocked || noShell || (!admin && !summary.data);
  const info = useApi<TerminalInfo>(skip ? null : base, { staleTime: 0 });
  const handle = useRef<TerminalHandle>(null);
  const [run, setRun] = useState(0);
  /** Decided once when the info first loads: do not open a socket the server will refuse (429). */
  const [blocked, setBlocked] = useState<boolean | null>(null);
  const [status, setStatus] = useState<TermStatus>('connecting');
  const [ready, setReady] = useState<TermReady | null>(null);
  const [scope, setScope] = useState('');
  const sessions = useApi<{ items: TerminalSession[] }>(skip ? null : `${base}/sessions`, { params: scope ? { scope } : undefined, refetchInterval: 10_000, staleTime: 0 });
  const kill = useApiMutation<TerminalSession>({ method: 'DELETE', url: (s) => `${base}/sessions/${s.id}`, invalidate: [`${base}/sessions`, base], success: { id: 'Berhasil menutup sesi', en: 'Session closed' } });

  useEffect(() => {
    if (blocked === null && info.data) setBlocked(!admin && info.data.max_sessions > 0 && info.data.active >= info.data.max_sessions);
  }, [info.data, blocked, admin]);

  if (staffBlocked) {
    return (
      <EmptyState
        icon={ShieldAlert}
        title={t('Anda belum punya izin membuka terminal pelanggan', 'You do not have permission to open customer terminals')}
        description={t('Minta super admin mengaktifkan izin "devtools.terminal" untuk akun reseller Anda.', 'Ask the super admin to grant the "devtools.terminal" permission to your reseller account.')}
      />
    );
  }
  if (summary.error) return <ErrorState error={summary.error} onRetry={summary.refetch} />;
  if (summary.isLoading || info.isLoading) return <PageLoader />;
  if (info.error) return <ErrorState error={info.error} onRetry={info.refetch} />;
  const d = info.data;
  if (noShell || !d || d.shell_access === false) {
    return (
      <EmptyState
        icon={ShieldAlert}
        title={t('Akses terminal belum aktif untuk paket ini', 'Terminal access is not enabled for this package')}
        description={t('Terminal membutuhkan akses shell. Hubungi penyedia hosting Anda atau naikkan paket untuk mengaktifkannya.', 'The terminal needs shell access. Contact your hosting provider or upgrade your package to enable it.')}
      />
    );
  }
  const full = blocked === true;
  const newSession = () => { setRun((n) => n + 1); setBlocked(false); setStatus('connecting'); setReady(null); void info.refetch(); };
  const shownStatus: TermStatus = full ? 'ended' : status;

  const columns: Column<TerminalSession>[] = [
    { key: 'started_at', header: t('Mulai', 'Started'), primary: true, render: (s) => formatDateTime(s.started_at) },
    ...(admin ? [{ key: 'username', header: t('Pengguna', 'User'), render: (s: TerminalSession) => s.username ?? '—' } as Column<TerminalSession>] : []),
    { key: 'ip', header: 'IP', mono: true, hideBelowLg: true, render: (s) => s.ip ?? '—' },
    { key: 'bytes', header: t('Data', 'Data'), hideBelowLg: true, render: (s) => `↑ ${formatBytes(s.bytes_in)} · ↓ ${formatBytes(s.bytes_out)}` },
    {
      key: 'active', header: t('Status', 'Status'),
      render: (s) => (s.active ? <Badge tone="success" dot pulse size="sm">{t('Aktif', 'Active')}</Badge> : <span className="text-sm text-fg-muted">{END_REASONS[s.end_reason ?? ''] ? t(...END_REASONS[s.end_reason!]) : t('Selesai', 'Ended')}</span>),
    },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <Card>
        <CardHeader
          icon={TerminalSquare}
          title={ready?.user ? `${ready.user}@${ready.scope === 'root' ? 'server' : 'hosting'}` : t('Terminal', 'Terminal')}
          description={d.mode === 'sim' ? t('Mode simulasi: shell terbatas di folder sandbox. Ketik help untuk daftar perintah.', 'Simulation mode: a limited shell inside the sandbox. Type help for the commands.') : t(`Shell sungguhan. Sesi ditutup otomatis setelah ${d.idle_minutes || '∞'} menit tidak aktif.`, `A real shell. Sessions close automatically after ${d.idle_minutes || '∞'} minutes idle.`)}
        />
        <CardContent className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge tone={shownStatus === 'open' ? 'success' : shownStatus === 'connecting' ? 'info' : 'neutral'} dot pulse={shownStatus === 'connecting'}>{shownStatus === 'open' ? t('Tersambung', 'Connected') : shownStatus === 'connecting' ? t('Menyambung…', 'Connecting…') : t('Terputus', 'Disconnected')}</Badge>
            <Button size="sm" variant={shownStatus === 'ended' ? 'primary' : 'outline'} icon={shownStatus === 'ended' ? Plus : RotateCw} onClick={newSession}>{shownStatus === 'ended' ? t('Sesi baru', 'New session') : t('Mulai ulang sesi', 'Restart session')}</Button>
          </div>
          {admin && <Alert tone="warning" icon={ShieldAlert} title={t('Terminal root', 'Root terminal')}>{t('Anda bekerja sebagai root. Perintah di sini berpengaruh ke seluruh server dan tercatat di log audit.', 'You are working as root. Commands here affect the whole server and are recorded in the audit log.')}</Alert>}
          {full ? (
            <Alert tone="warning" title={t('Batas sesi tercapai', 'Session limit reached')}>{t(`Anda sudah memakai ${d.active} dari ${d.max_sessions} sesi. Tutup salah satu sesi aktif di daftar bawah, lalu klik Sesi baru.`, `You are using ${d.active} of ${d.max_sessions} sessions. Close an active session in the list below, then click New session.`)}</Alert>
          ) : (
            <TerminalView key={run} ref={handle} url={d.path || base} height="min(60vh, 520px)" onStatus={(s) => { setStatus(s); if (s === 'ended') void sessions.refetch(); }} onReady={(r) => { setReady(r); void sessions.refetch(); }} onRefused={() => void info.refetch()} />
          )}
          <div className="flex flex-wrap gap-1.5" role="toolbar" aria-label={t('Tombol tambahan', 'Extra keys')}>
            {KEYS.map((k) => (
              <Button key={k.aria} type="button" size="xs" variant="outline" aria-label={k.aria} disabled={shownStatus !== 'open'} onClick={() => { handle.current?.send(k.data); handle.current?.focus(); }}>{k.label}</Button>
            ))}
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">{t('Sesi terminal', 'Terminal sessions')}</h2>
          {admin && (
            <div className="w-56">
              <Select aria-label={t('Cakupan sesi', 'Session scope')} value={scope} onChange={(e) => setScope(e.target.value)} options={[{ value: '', label: t('Terminal root saja', 'Root terminal only') }, { value: 'all', label: t('Semua terminal', 'All terminals') }]} />
            </div>
          )}
        </div>
        <DataTable
          rows={sessions.data?.items ?? []}
          loading={sessions.isLoading}
          columns={columns}
          rowActions={(s) => [{
            label: t('Tutup sesi', 'Close session'), icon: Unplug, danger: true, hidden: !s.active,
            onSelect: () => void confirm({ title: t('Tutup sesi terminal ini?', 'Close this terminal session?'), description: t('Program yang sedang berjalan di sesi itu akan berhenti.', 'Programs running in that session will stop.'), danger: true, confirmLabel: t('Tutup sesi', 'Close session'), onConfirm: () => kill.mutateAsync(s) }),
          }]}
          pageSize={10}
          empty={{ icon: TerminalSquare, title: t('Belum ada sesi', 'No sessions yet'), description: t('Riwayat sesi terminal muncul di sini.', 'Your terminal session history shows up here.') }}
        />
      </div>
    </div>
  );
}
