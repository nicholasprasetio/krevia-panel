import { Lock, OctagonX, Skull } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge, Callout, DataTable, FormDialog, FormField, PageHeader, RadioGroup, Select, Switch, type Column } from '@/components/ui';
import { formatDuration, formatMB, formatPercent } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApiMutation, useListQuery } from '@/lib/query';
import { adminPath, hasPage } from '@/lib/modules';
import { Link } from 'react-router';

interface Proc {
  pid: number; ppid: number; user: string; uid: number; account_id: number | null; state: string; cpu_percent: number; mem_mb: number; vsz_mb: number;
  threads: number; uptime_seconds: number; cpu_seconds: number; name: string; command: string; protected: boolean;
}
const BASE = '/api/admin/metrics/processes';

export default function Processes() {
  const list = useListQuery<Proc>(BASE, { perPage: 25, sort: 'cpu', order: 'desc', user: '' });
  const [auto, setAuto] = useState(true);
  const [target, setTarget] = useState<Proc | null>(null);
  const [signal, setSignal] = useState('TERM');
  const { refetch } = list;

  useEffect(() => {
    if (!auto) return;
    const id = window.setInterval(() => void refetch(), 10_000);
    return () => window.clearInterval(id);
  }, [auto, refetch]);

  const kill = useApiMutation<{ pid: number; signal: string; command: string }>({
    method: 'POST',
    url: (v) => `${BASE}/${v.pid}/kill`,
    invalidate: [BASE],
    success: { id: 'Berhasil mengirim sinyal ke proses', en: 'Signal sent to the process' },
    errorToast: true,
  });

  const columns: Column<Proc>[] = [
    { key: 'name', header: t('Proses', 'Process'), primary: true, sortable: 'command', render: (p) => (
      <div className="min-w-0">
        <div className="flex items-center gap-2 font-medium">{p.name}{p.protected && <Badge size="sm" icon={Lock} title={t('Proses sistem yang dilindungi', 'Protected system process')}>{t('Dilindungi', 'Protected')}</Badge>}</div>
        <div className="max-w-[32rem] break-all font-mono text-xs text-fg-muted" title={p.command}>{p.command.length > 140 ? `${p.command.slice(0, 140)}…` : p.command}</div>
      </div>
    ) },
    { key: 'pid', header: 'PID', mono: true, sortable: true },
    {
      key: 'user', header: t('Pengguna', 'User'), sortable: true,
      render: (p) => (p.account_id && hasPage('admin', 'accounts/:id') ? <Link className="text-primary-text hover:underline" to={adminPath(`accounts/${p.account_id}`)}>{p.user}</Link> : p.user),
    },
    { key: 'cpu_percent', header: 'CPU', align: 'right', sortable: 'cpu', render: (p) => formatPercent(p.cpu_percent, 1) },
    { key: 'mem_mb', header: t('Memori', 'Memory'), align: 'right', sortable: 'mem', render: (p) => formatMB(p.mem_mb) },
    { key: 'uptime_seconds', header: t('Berjalan', 'Running'), align: 'right', hideBelowLg: true, sortable: 'time', render: (p) => formatDuration(p.uptime_seconds) },
    { key: 'threads', header: 'Thread', align: 'right', hideBelowLg: true },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={OctagonX}
        title={t('Manajer proses', 'Process manager')}
        description={t('Lihat proses yang berjalan di server dan hentikan yang bermasalah.', 'See the processes running on the server and stop the ones that misbehave.')}
        actions={<Switch size="sm" checked={auto} onCheckedChange={setAuto} label={t('Perbarui otomatis', 'Auto-refresh')} />}
      />
      <DataTable
        list={list}
        columns={columns}
        rowKey={(r) => r.pid}
        searchable
        searchPlaceholder={t('Cari perintah, pengguna, atau PID…', 'Search command, user or PID…')}
        toolbar={
          <Select aria-label={t('Jenis pengguna', 'User type')} className="w-44" selectSize="sm" value={String(list.params.user ?? '')} onChange={(e) => list.setParams({ user: e.target.value })}
            options={[{ value: '', label: t('Semua pengguna', 'All users') }, { value: 'root', label: 'root' }, { value: 'www-data', label: 'www-data' }]} />
        }
        rowActions={(p) => [{
          label: p.protected ? t('Dilindungi', 'Protected') : t('Hentikan proses…', 'Stop process…'),
          icon: Skull, danger: true, disabled: p.protected, onSelect: () => { setSignal('TERM'); setTarget(p); },
        }]}
        empty={{ icon: OctagonX, title: t('Tidak ada proses yang cocok', 'No matching processes'), description: t('Ubah kata kunci pencarian atau filter pengguna.', 'Change the search or the user filter.') }}
      />

      <FormDialog
        open={!!target}
        onOpenChange={(v) => { if (!v) setTarget(null); }}
        icon={Skull}
        danger
        title={t(`Hentikan proses ${target?.name ?? ''}?`, `Stop process ${target?.name ?? ''}?`)}
        description={t(`PID ${target?.pid} milik ${target?.user}`, `PID ${target?.pid} owned by ${target?.user}`)}
        submitLabel={signal === 'KILL' ? t('Paksa hentikan', 'Force kill') : t('Kirim sinyal', 'Send signal')}
        submitting={kill.isPending}
        onSubmit={async () => {
          if (!target) return;
          try {
            await kill.mutateAsync({ pid: target.pid, signal, command: target.command });
            setTarget(null);
          } catch { /* the error toast is already shown */ }
        }}
      >
        <div className="grid gap-4">
          <Callout tone="warning">{t('Menghentikan proses dapat memutus layanan atau pengguna yang sedang memakainya. Proses layanan biasanya dijalankan ulang otomatis.', 'Stopping a process can interrupt the service or users relying on it. Service processes are usually restarted automatically.')}</Callout>
          <FormField label={t('Cara menghentikan', 'How to stop it')}>
            <RadioGroup
              value={signal}
              onValueChange={setSignal}
              options={[
                { value: 'TERM', label: t('Minta berhenti dengan baik (TERM)', 'Ask it to stop gracefully (TERM)'), description: t('Disarankan. Proses sempat menyimpan data.', 'Recommended. The process can save its data.') },
                { value: 'KILL', label: t('Paksa berhenti (KILL)', 'Force stop (KILL)'), description: t('Dipakai jika proses tidak merespons.', 'Use when the process does not respond.') },
                { value: 'HUP', label: t('Muat ulang konfigurasi (HUP)', 'Reload configuration (HUP)') },
                { value: 'STOP', label: t('Jeda (STOP)', 'Pause (STOP)'), description: t('Bisa dilanjutkan dengan CONT.', 'Can be resumed with CONT.') },
                { value: 'CONT', label: t('Lanjutkan (CONT)', 'Resume (CONT)') },
                { value: 'INT', label: t('Interupsi (INT)', 'Interrupt (INT)'), description: t('Sama seperti menekan Ctrl+C.', 'Same as pressing Ctrl+C.') },
                { value: 'USR1', label: t('Sinyal khusus 1 (USR1)', 'User signal 1 (USR1)'), description: t('Artinya tergantung program, misalnya membuka ulang file log.', 'Meaning depends on the program, e.g. reopen log files.') },
                { value: 'USR2', label: t('Sinyal khusus 2 (USR2)', 'User signal 2 (USR2)') },
              ]}
            />
          </FormField>
        </div>
      </FormDialog>
    </div>
  );
}
