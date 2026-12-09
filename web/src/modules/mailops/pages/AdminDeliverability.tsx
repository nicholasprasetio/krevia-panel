import { ArrowUpRight, MailCheck, Wand2 } from 'lucide-react';
import { useState } from 'react';
import { Button, DataTable, JobProgressDialog, PageHeader, StatCard, confirm, type Column } from '@/components/ui';
import { formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath, hostingPath } from '@/lib/modules';
import { invalidate, useApiMutation, useListQuery } from '@/lib/query';
import { type Health, type RepairResult } from '../api';
import { HealthBadge } from '../components/common';

interface Row {
  domain_id: number; domain: string; account_id: number; account_username: string; overall: Health;
  dkim: { status: Health; selector: string | null }; spf: { status: Health }; dmarc: { status: Health }; zone_local: boolean;
}
interface Summary { ok: number; warning: number; error: number; missing: number }

export default function AdminDeliverability() {
  const list = useListQuery<Row>('/api/admin/mail/deliverability', { perPage: 25, status: '' });
  const summary = ((list.data as unknown as { summary?: Summary } | undefined)?.summary) ?? null;
  const [jobId, setJobId] = useState<number | null>(null);
  const active = String(list.params.status || '');
  const problems = summary ? summary.warning + summary.error + summary.missing : 0;

  const one = useApiMutation<Row, RepairResult>({
    url: (r) => `/api/admin/mail/deliverability/${r.domain_id}/repair`, body: () => ({}),
    invalidate: ['/api/admin/mail/deliverability'],
    success: (r, row) => (r.fixed.length ? { id: `Berhasil memperbaiki ${row.domain}`, en: `Fixed ${row.domain} successfully` } : { id: `${row.domain} sudah benar`, en: `${row.domain} is already correct` }),
  });
  const bulk = useApiMutation<{ domain_ids?: number[] }, { ok?: boolean; queued: number; job?: { id: number } }>({
    url: '/api/admin/mail/deliverability/repair',
    onSuccess: (r) => { if (r.job) setJobId(r.job.id); else invalidate('/api/admin/mail/deliverability'); },
    success: (r) => (r.job ? null : { id: 'Tidak ada domain yang perlu diperbaiki', en: 'No domains need fixing' }),
  });

  const columns: Column<Row>[] = [
    { key: 'domain', header: 'Domain', primary: true, render: (r) => <span className="font-medium">{r.domain}</span> },
    { key: 'account_username', header: t('Akun', 'Account'), hideOnMobile: true, render: (r) => r.account_username },
    { key: 'dkim', header: 'DKIM', render: (r) => <HealthBadge status={r.dkim.status} size="sm" /> },
    { key: 'spf', header: 'SPF', render: (r) => <HealthBadge status={r.spf.status} size="sm" /> },
    { key: 'dmarc', header: 'DMARC', render: (r) => <HealthBadge status={r.dmarc.status} size="sm" /> },
    { key: 'overall', header: t('Keseluruhan', 'Overall'), hideBelowLg: true, render: (r) => <HealthBadge status={r.overall} /> },
  ];

  const tile = (key: keyof Summary, label: string, tone: 'success' | 'warning' | 'danger' | 'neutral') => (
    <button
      type="button"
      aria-pressed={active === key}
      onClick={() => list.setParams({ status: active === key ? '' : key })}
      className={'block rounded-xl text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ' + (active === key ? 'ring-2 ring-primary' : '')}
    >
      <StatCard label={label} value={summary ? formatNumber(summary[key]) : '—'} tone={tone} />
    </button>
  );

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={MailCheck}
        title={t('Keandalan email', 'Email deliverability')}
        description={t('Pantau DKIM, SPF dan DMARC semua domain pelanggan dan perbaiki yang bermasalah dengan satu klik.', 'Monitor DKIM, SPF and DMARC for every customer domain and fix problems in one click.')}
        actions={
          <Button
            icon={Wand2}
            loading={bulk.isPending}
            disabled={summary != null && problems === 0}
            onClick={() => void confirm({
              title: t(`Perbaiki ${problems || 'semua'} domain bermasalah?`, `Fix ${problems || 'all'} problem domain(s)?`),
              description: t('Kami membuat kunci DKIM, SPF dan DMARC yang hilang atau salah. Record yang sudah benar tidak diubah. Prosesnya berjalan di latar belakang.', 'We create the missing or wrong DKIM keys, SPF and DMARC. Records that are already correct are left alone. This runs in the background.'),
              confirmLabel: t('Perbaiki semua', 'Fix all'),
              onConfirm: () => bulk.mutateAsync({}),
            })}
          >
            {t('Perbaiki semua yang bermasalah', 'Fix all problems')}
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {tile('ok', t('Sehat', 'Healthy'), 'success')}
        {tile('warning', t('Perlu perhatian', 'Needs attention'), 'warning')}
        {tile('error', t('Bermasalah', 'Problem'), 'danger')}
        {tile('missing', t('Belum diatur', 'Not set up'), 'neutral')}
      </div>

      <DataTable
        list={list}
        columns={columns}
        rowKey={(r) => r.domain_id}
        searchable
        searchPlaceholder={t('Cari domain…', 'Search domains…')}
        selectable
        bulkActions={[{
          label: t('Perbaiki yang dipilih', 'Fix selected'), icon: Wand2,
          onSelect: (rows, clear) => { bulk.mutate({ domain_ids: rows.map((r) => r.domain_id) }); clear(); },
        }]}
        rowActions={(r) => [
          { label: t('Perbaiki otomatis', 'Fix automatically'), icon: Wand2, onSelect: () => one.mutate(r), hidden: r.overall === 'ok' },
          { label: t('Buka detail domain', 'Open domain details'), icon: ArrowUpRight, to: hostingPath(r.account_id, `deliverability/${r.domain_id}`) },
          { label: t('Lihat pengiriman akun', 'View account deliveries'), icon: ArrowUpRight, to: `${adminPath('mail/deliveries')}?account_id=${r.account_id}` },
        ]}
        toolbar={active ? <Button variant="ghost" size="sm" onClick={() => list.setParams({ status: '' })}>{t('Hapus filter', 'Clear filter')}</Button> : undefined}
        empty={{
          icon: MailCheck,
          title: t('Belum ada domain', 'No domains yet'),
          description: t('Domain pelanggan yang memakai email akan muncul di sini.', 'Customer domains that use email will appear here.'),
        }}
      />

      <JobProgressDialog
        jobId={jobId}
        onClose={() => setJobId(null)}
        title={t('Memperbaiki domain', 'Fixing domains')}
        successMessage={t('Berhasil memperbaiki domain', 'Domains fixed successfully')}
        onDone={() => invalidate('/api/admin/mail/deliverability')}
      />
    </div>
  );
}
