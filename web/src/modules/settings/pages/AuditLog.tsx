import { Download, ScrollText } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Badge, Button, Card, CardContent, CodeBlock, DataTable, Input, KeyValueList, PageHeader, Select, Sheet, Toolbar, ToolbarSpacer, type Column } from '@/components/ui';
import { formatDateTime, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useListQuery } from '@/lib/query';
import { actionGroupLabel, API, downloadUrl, qs, type AuditRow } from '../api';

const URL_ = `${API}/audit`;

export default function AuditLog() {
  const [sp] = useSearchParams();
  const list = useListQuery<AuditRow>(URL_, { perPage: 25, user: sp.get('user') ?? '', action: sp.get('action') ?? '', from: '', to: '', sort: 'id', order: 'desc' });
  const actions = useApi<{ items: { action: string; n: number }[]; groups: { group: string; count: number }[] }>(`${URL_}/actions`);
  const [row, setRow] = useState<AuditRow | null>(null);
  const p = list.params;
  const exportUrl = `${URL_}/export${qs({ search: p.search, user: String(p.user ?? ''), action: String(p.action ?? ''), from: String(p.from ?? ''), to: String(p.to ?? ''), sort: p.sort, order: p.order })}`;
  const columns: Column<AuditRow>[] = [
    { key: 'created_at', header: t('Waktu', 'Time'), sortable: true, width: '150px', render: (r) => <div><div>{formatDateTime(r.created_at)}</div><div className="text-xs text-fg-muted">{formatRelative(r.created_at)}</div></div> },
    { key: 'username', header: t('Pengguna', 'User'), sortable: true, render: (r) => <div><span className="font-medium">{r.username ?? t('sistem', 'system')}</span>{r.impersonator_id ? <Badge size="sm" tone="warning" className="ml-2">{t('menyamar', 'impersonated')}</Badge> : null}</div> },
    { key: 'action', header: t('Aksi', 'Action'), sortable: true, primary: true, render: (r) => <div className="flex flex-wrap items-center gap-2"><Badge size="sm">{actionGroupLabel(r.action)}</Badge><span className="font-mono text-xs">{r.action}</span></div> },
    { key: 'target', header: t('Target', 'Target'), hideBelowLg: true, render: (r) => <span className="font-mono text-xs">{r.target || '—'}{r.account_username ? ` · ${r.account_username}` : ''}</span> },
    { key: 'ip', header: 'IP', mono: true, hideBelowLg: true, render: (r) => r.ip || '—' },
  ];
  return (
    <div className="grid gap-6">
      <PageHeader icon={ScrollText} title={t('Log audit', 'Audit log')} description={t('Catatan siapa melakukan apa di panel. Berguna untuk menelusuri perubahan dan masalah keamanan.', 'A record of who did what in the panel. Useful for tracing changes and security issues.')}
        actions={<Button variant="outline" icon={Download} onClick={() => downloadUrl(exportUrl)}>{t('Ekspor CSV', 'Export CSV')}</Button>} />
      <DataTable list={list} columns={columns} searchable searchPlaceholder={t('Cari aksi, target, pengguna, IP…', 'Search action, target, user, IP…')} onRowClick={setRow}
        toolbar={
          <Toolbar>
            <Input aria-label={t('Pengguna', 'User')} inputSize="sm" placeholder={t('Pengguna', 'User')} className="sm:w-36" value={String(p.user ?? '')} onChange={(e) => list.setParams({ user: e.target.value })} />
            <Select aria-label={t('Jenis aksi', 'Action type')} selectSize="sm" value={String(p.action ?? '')} onChange={(e) => list.setParams({ action: e.target.value })}
              options={[{ value: '', label: t('Semua aksi', 'All actions') }, ...(actions.data?.groups ?? []).map((g) => ({ value: g.group, label: `${actionGroupLabel(g.group)} (${g.count})` }))]} />
            <label className="flex items-center gap-1.5 text-xs text-fg-muted">{t('Dari', 'From')}<Input type="date" inputSize="sm" value={String(p.from ?? '')} onChange={(e) => list.setParams({ from: e.target.value })} /></label>
            <label className="flex items-center gap-1.5 text-xs text-fg-muted">{t('Sampai', 'To')}<Input type="date" inputSize="sm" value={String(p.to ?? '')} onChange={(e) => list.setParams({ to: e.target.value })} /></label>
            <ToolbarSpacer />
            {(p.user || p.action || p.from || p.to || p.search) ? <Button size="sm" variant="ghost" onClick={() => list.reset()}>{t('Reset filter', 'Reset filters')}</Button> : null}
          </Toolbar>
        }
        empty={{ icon: ScrollText, title: t('Belum ada catatan', 'No entries yet'), description: t('Setiap perubahan penting di panel akan tercatat di sini.', 'Every important change in the panel is recorded here.') }} />
      <Sheet open={!!row} onOpenChange={(o) => !o && setRow(null)} size="lg" title={row?.action ?? ''} description={row ? formatDateTime(row.created_at) : undefined}>
        {row && (
          <div className="grid gap-4">
            <Card><CardContent><KeyValueList dense items={[
              { label: t('Pengguna', 'User'), value: row.username ?? t('sistem', 'system') },
              { label: t('Akun', 'Account'), value: row.account_username },
              { label: 'Target', value: row.target, mono: true },
              { label: 'IP', value: row.ip, mono: true, copy: row.ip ?? undefined },
              { label: 'ID', value: `#${row.id}`, mono: true },
            ]} /></CardContent></Card>
            <CodeBlock title={t('Rincian', 'Details')} code={JSON.stringify(row.details ?? {}, null, 2)} maxHeight="360px" />
          </div>
        )}
      </Sheet>
    </div>
  );
}
