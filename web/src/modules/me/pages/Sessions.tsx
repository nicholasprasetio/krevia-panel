import { Globe, LogOut, Monitor, Smartphone, Tablet, Terminal as TerminalIcon, XCircle } from 'lucide-react';
import { Badge, Button, confirm, DataTable, PageHeader, type Column } from '@/components/ui';
import { formatDateTime, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import type { SessionRow } from '../api';
import { useSessionOnly } from '../api';
import { SessionOnlyNotice } from '../components/SessionOnlyNotice';

const ICON = { desktop: Monitor, mobile: Smartphone, tablet: Tablet, api: TerminalIcon, unknown: Globe };

export default function Sessions() {
  const q = useApi<{ items: SessionRow[]; total: number }>('/api/me/sessions');
  const { blocked } = useSessionOnly();
  const revoke = useApiMutation<SessionRow>({ method: 'DELETE', url: (s) => `/api/me/sessions/${s.id}`, invalidate: ['/api/me/sessions', '/api/me/security'], success: { id: 'Berhasil mengeluarkan perangkat', en: 'Device signed out successfully' } });
  const revokeOthers = useApiMutation<Record<string, never>, { revoked: number }>({
    url: '/api/me/sessions/revoke-others', invalidate: ['/api/me/sessions', '/api/me/security'],
    success: (r) => ({ id: `Berhasil mengeluarkan ${r.revoked} perangkat lain`, en: `Signed out ${r.revoked} other devices successfully` }),
  });
  const rows = q.data?.items ?? [];
  const others = rows.filter((s) => !s.current).length;

  const columns: Column<SessionRow>[] = [
    {
      key: 'label', header: t('Perangkat', 'Device'), primary: true,
      render: (s) => {
        const Icon = ICON[s.device] ?? Globe;
        return (
          <div className="flex items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-3 text-fg-muted"><Icon className="size-4" aria-hidden /></span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{s.label || t('Perangkat tidak dikenal', 'Unknown device')}</span>
                {s.current && <Badge tone="success" dot>{t('Perangkat ini', 'This device')}</Badge>}
                {s.impersonated && <Badge tone="warning">{t('Masuk sebagai', 'Impersonated')}</Badge>}
              </div>
              {s.user_agent && <p className="max-w-xs truncate text-xs text-fg-subtle" title={s.user_agent}>{s.user_agent}</p>}
            </div>
          </div>
        );
      },
    },
    { key: 'ip', header: t('Alamat IP', 'IP address'), mono: true, render: (s) => s.ip ?? '-' },
    { key: 'created_at', header: t('Login', 'Signed in'), hideBelowLg: true, render: (s) => formatDateTime(s.created_at) },
    { key: 'last_seen_at', header: t('Terakhir aktif', 'Last active'), render: (s) => (s.last_seen_at ? formatRelative(s.last_seen_at) : '-') },
    { key: 'expires_at', header: t('Berakhir', 'Expires'), hideBelowLg: true, render: (s) => (s.expires_at ? formatDateTime(s.expires_at) : '-') },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Smartphone}
        title={t('Perangkat & sesi', 'Devices & sessions')}
        description={t('Daftar perangkat yang sedang login ke akun Anda. Keluarkan yang tidak Anda kenali.', 'Devices currently signed in to your account. Sign out any you do not recognise.')}
        actions={
          <Button
            variant="danger-outline"
            icon={LogOut}
            disabled={blocked || others === 0}
            onClick={() => void confirm({
              title: t('Keluarkan semua perangkat lain?', 'Sign out all other devices?'),
              description: t(`${others} perangkat lain akan keluar dan harus login ulang. Perangkat ini tetap login.`, `${others} other devices will be signed out and must sign in again. This device stays signed in.`),
              danger: true,
              confirmLabel: t('Keluarkan semua', 'Sign out all'),
              onConfirm: () => revokeOthers.mutateAsync({}),
            })}
          >
            {t('Keluarkan perangkat lain', 'Sign out other devices')}
          </Button>
        }
      />
      <SessionOnlyNotice />
      <DataTable<SessionRow>
        rows={rows}
        columns={columns}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => void q.refetch()}
        rowKey={(s) => s.id}
        pageSize={0}
        rowActions={(s) => [
          {
            label: t('Keluarkan perangkat ini', 'Sign out this device'), icon: XCircle, danger: true, hidden: s.current, disabled: blocked,
            onSelect: () => void confirm({
              title: t(`Keluarkan ${s.label || 'perangkat ini'}?`, `Sign out ${s.label || 'this device'}?`),
              description: t('Perangkat itu langsung keluar dan harus login ulang.', 'That device is signed out immediately and must sign in again.'),
              danger: true, confirmLabel: t('Keluarkan', 'Sign out'),
              onConfirm: () => revoke.mutateAsync(s),
            }),
          },
        ]}
        empty={{ icon: Smartphone, title: t('Tidak ada sesi aktif', 'No active sessions') }}
      />
    </div>
  );
}
