import { ShieldAlert } from 'lucide-react';
import { Badge, DataTable, type Column } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';

export interface ModsecEvent {
  id: number; occurred_at: string; host: string; client_ip: string; uri: string; rule_id: number | null; message: string; severity: string; action: string; account_id: number | null;
}

const sevTone = (s: string) => (/crit|emerg|alert|error/i.test(s) ? 'danger' : /warn/i.test(s) ? 'warning' : 'info') as 'danger' | 'warning' | 'info';

export function ModsecEvents({ rows, loading, error, onRetry }: { rows: ModsecEvent[]; loading?: boolean; error?: unknown; onRetry?: () => void }) {
  const columns: Column<ModsecEvent>[] = [
    { key: 'occurred_at', header: t('Waktu', 'Time'), sortValue: (e) => e.occurred_at, hideBelowLg: true, render: (e) => formatDateTime(e.occurred_at) },
    { key: 'host', header: 'Host', primary: true, render: (e) => <span className="font-medium">{e.host}</span> },
    { key: 'client_ip', header: 'IP', mono: true },
    { key: 'uri', header: 'URI', mono: true, render: (e) => <span className="break-all text-xs">{e.uri}</span> },
    { key: 'rule_id', header: t('Aturan', 'Rule'), mono: true, render: (e) => e.rule_id ?? '-' },
    { key: 'message', header: t('Pesan', 'Message'), hideBelowLg: true, render: (e) => <span className="text-sm">{e.message}</span> },
    { key: 'severity', header: t('Tingkat', 'Severity'), render: (e) => <Badge tone={sevTone(e.severity)}>{e.severity}</Badge> },
    { key: 'action', header: t('Tindakan', 'Action'), hideBelowLg: true },
  ];
  return (
    <DataTable rows={rows} loading={loading} error={error} onRetry={onRetry} columns={columns} searchable pageSize={15} rowKey={(e) => e.id}
      searchText={(e) => `${e.host} ${e.client_ip} ${e.uri} ${e.rule_id ?? ''} ${e.message}`}
      searchPlaceholder={t('Cari host, IP, URI atau aturan…', 'Search host, IP, URI or rule…')}
      caption={t('Peristiwa ModSecurity', 'ModSecurity events')}
      empty={{ icon: ShieldAlert, title: t('Belum ada serangan terdeteksi', 'No attacks detected yet'), description: t('Permintaan mencurigakan yang diblokir atau dicatat ModSecurity akan muncul di sini.', 'Suspicious requests blocked or logged by ModSecurity will show up here.') }} />
  );
}
