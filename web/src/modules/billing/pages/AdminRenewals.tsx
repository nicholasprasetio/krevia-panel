import { CalendarClock, Eye, History, Play, ShieldAlert, Zap } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Alert, Badge, Button, Card, CardContent, CardHeader, confirm, DataTable, EmptyState, JobProgressDialog, PageHeader, Select, Tabs, TabsContent, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { invalidate, useApi, useApiMutation, useListQuery, type Job } from '@/lib/query';
import { cycleLabel, logLabel, logText, type AutomationReport, pl } from '../api';
import { Money } from '../components/common';

interface Renewal { account_id: number; username: string; primary_domain: string; owner_name: string; package: string | null; billing_cycle: string; next_due_date: string; days_until_due: number; price: number; period_end: string; invoice: { id: number; number: string; status: string } | null; will_invoice_on: string | null }
interface Suspension { id: number; account_id: number; username: string; primary_domain: string; account_status: string; invoice_id: number; invoice_number: string; suspended_at: string }
interface LogRow { id: number; action: string; invoice_id: number | null; account_id: number | null; message: string; created_at: string }

export default function AdminRenewals() {
  const superAdmin = isSuperAdmin(useMe());
  return (
    <div className="grid gap-6">
      <PageHeader icon={CalendarClock} title={t('Perpanjangan & tunggakan', 'Renewals & overdue')} description={t('Lihat siapa yang akan jatuh tempo, akun yang ditangguhkan karena tagihan, dan jalankan otomatisasi.', 'See who is coming due, accounts suspended for billing, and run the automation.')} />
      <Tabs defaultValue="renewals">
        <TabsList>
          <TabsTrigger value="renewals">{t('Perpanjangan', 'Renewals')}</TabsTrigger>
          <TabsTrigger value="suspensions">{t('Ditangguhkan', 'Suspended')}</TabsTrigger>
          {superAdmin && <TabsTrigger value="automation">{t('Otomatisasi', 'Automation')}</TabsTrigger>}
        </TabsList>
        <TabsContent value="renewals"><Renewals /></TabsContent>
        <TabsContent value="suspensions"><Suspensions /></TabsContent>
        {superAdmin && <TabsContent value="automation"><Automation /></TabsContent>}
      </Tabs>
    </div>
  );
}

function Renewals() {
  const [days, setDays] = useState('30');
  const q = useApi<{ items: Renewal[] }>('/api/admin/billing/renewals', { params: { days: Number(days) } });
  const columns: Column<Renewal>[] = [
    { key: 'primary_domain', header: t('Akun', 'Account'), primary: true, render: (r) => (<div><span className="font-medium">{r.primary_domain}</span><span className="block text-xs text-fg-muted">{r.username} · {r.owner_name}</span></div>) },
    { key: 'package', header: t('Paket', 'Package'), render: (r) => <span>{r.package ?? '—'}<span className="block text-xs text-fg-muted">{cycleLabel(r.billing_cycle)}</span></span> },
    { key: 'next_due_date', header: t('Jatuh tempo', 'Due'), render: (r) => <span>{formatDate(r.next_due_date)}<span className="block text-xs text-fg-muted">{r.days_until_due === 0 ? t('Hari ini', 'Today') : r.days_until_due < 0 ? t(`Lewat ${-r.days_until_due} hari`, `${pl(-r.days_until_due, 'day', 'days')} ago`) : t(`${r.days_until_due} hari lagi`, `in ${pl(r.days_until_due, 'day', 'days')}`)}</span></span> },
    { key: 'price', header: t('Biaya', 'Price'), align: 'right', render: (r) => <Money value={r.price} /> },
    {
      key: 'invoice', header: t('Tagihan', 'Invoice'),
      render: (r) => r.invoice ? <Link className="text-primary-text hover:underline" to={adminPath(`billing/${r.invoice.id}`)}>{r.invoice.number}</Link>
        : <Badge tone="neutral">{r.will_invoice_on ? t(`Dibuat ${formatDate(r.will_invoice_on)}`, `Created ${formatDate(r.will_invoice_on)}`) : t('Belum dibuat', 'Not created')}</Badge>,
    },
  ];
  return (
    <div className="grid gap-4">
      <div className="max-w-xs">
        <Select aria-label={t('Rentang waktu', 'Time range')} value={days} onChange={(e) => setDays(e.target.value)}
          options={[7, 14, 30, 60, 90].map((d) => ({ value: String(d), label: t(`Jatuh tempo ${d} hari ke depan`, `Due within ${pl(d, 'day', 'days')}`) }))} />
      </div>
      <DataTable rows={q.data?.items ?? []} columns={columns} loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} rowKey={(r) => r.account_id} searchable searchText={(r) => `${r.primary_domain} ${r.username} ${r.owner_name}`}
        empty={{ icon: CalendarClock, title: t('Tidak ada yang jatuh tempo', 'Nothing is coming due'), description: t(`Tidak ada akun aktif yang jatuh tempo dalam ${days} hari.`, `No active account is due within ${pl(days, 'day', 'days')}.`) }} />
    </div>
  );
}

function Suspensions() {
  const q = useApi<{ items: Suspension[] }>('/api/admin/billing/suspensions');
  const columns: Column<Suspension>[] = [
    { key: 'primary_domain', header: t('Akun', 'Account'), primary: true, render: (r) => (<div><span className="font-medium">{r.primary_domain}</span><span className="block text-xs text-fg-muted">{r.username}</span></div>) },
    { key: 'invoice_number', header: t('Tagihan', 'Invoice'), render: (r) => <Link className="text-primary-text hover:underline" to={adminPath(`billing/${r.invoice_id}`)}>{r.invoice_number}</Link> },
    { key: 'suspended_at', header: t('Ditangguhkan', 'Suspended'), render: (r) => formatDateTime(r.suspended_at) },
    { key: 'account_status', header: t('Status akun', 'Account status'), render: (r) => <Badge tone={r.account_status === 'suspended' ? 'danger' : 'neutral'} dot>{r.account_status === 'suspended' ? t('Ditangguhkan', 'Suspended') : r.account_status}</Badge> },
  ];
  return (
    <div className="grid gap-4">
      <Alert tone="info">{t('Akun di sini ditangguhkan otomatis karena tagihan terlambat. Setelah tagihannya lunas, akun aktif kembali sendiri.', 'Accounts listed here were suspended automatically for a late invoice. They come back by themselves once the invoice is paid.')}</Alert>
      <DataTable rows={q.data?.items ?? []} columns={columns} loading={q.isLoading} error={q.error} onRetry={() => q.refetch()}
        empty={{ icon: ShieldAlert, title: t('Tidak ada akun yang ditangguhkan', 'No suspended accounts'), description: t('Semua pelanggan membayar tepat waktu. Bagus!', 'Everyone is paying on time. Nice!') }} />
    </div>
  );
}

function ReportView({ report }: { report: AutomationReport }) {
  const sections: { title: string; items: string[] }[] = [
    { title: t('Tagihan perpanjangan dibuat', 'Renewal invoices created'), items: report.renewals.map((r) => `${r.username}: ${r.invoice_number || '—'} (${formatDate(r.period_start)} – ${formatDate(r.period_end)})`) },
    { title: t('Pengingat dikirim', 'Reminders sent'), items: report.reminders.map((r) => `${r.number}: ${r.kind === 'before' ? t(`${r.days} hari sebelum jatuh tempo`, `${pl(r.days, 'day', 'days')} before due`) : t(`${r.days} hari setelah jatuh tempo`, `${pl(r.days, 'day', 'days')} after due`)}`) },
    { title: t('Akun ditangguhkan', 'Accounts suspended'), items: report.suspended.map((r) => `${r.username}: ${r.invoice_number} (${t(`terlambat ${r.days_overdue} hari`, `${pl(r.days_overdue, 'day', 'days')} late`)})`) },
    { title: t('Akun dihapus', 'Accounts terminated'), items: report.terminated.map((r) => `${r.username}: ${r.invoice_number} (${t(`terlambat ${r.days_overdue} hari`, `${pl(r.days_overdue, 'day', 'days')} late`)})`) },
  ];
  const none = sections.every((s) => s.items.length === 0) && report.warnings.length === 0;
  return (
    <div className="grid gap-3">
      {none && <p className="text-sm text-fg-muted">{t('Tidak ada yang perlu dilakukan saat ini. Semuanya sudah mutakhir.', 'Nothing to do right now. Everything is up to date.')}</p>}
      {sections.filter((s) => s.items.length).map((s) => (
        <div key={s.title}>
          <div className="mb-1 text-sm font-semibold">{s.title} <Badge>{s.items.length}</Badge></div>
          <ul className="grid gap-0.5 text-sm text-fg-muted">{s.items.map((x, i) => <li key={i} className="break-words">• {x}</li>)}</ul>
        </div>
      ))}
      {report.warnings.length > 0 && <Alert tone="warning" title={t('Peringatan', 'Warnings')}>{report.warnings.join(' · ')}</Alert>}
    </div>
  );
}

function Automation() {
  const [preview, setPreview] = useState<AutomationReport | null>(null);
  const [result, setResult] = useState<AutomationReport | null>(null);
  const [jobId, setJobId] = useState<number | null>(null);
  const dry = useApiMutation<{ dry_run: boolean }, AutomationReport>({ url: '/api/admin/billing/automation/run', onSuccess: (r) => { setPreview(r); setResult(null); } });
  const run = useApiMutation<{ dry_run: boolean }, { job: { id: number } }>({ url: '/api/admin/billing/automation/run', onSuccess: (r) => { setJobId(r.job.id); setPreview(null); } });
  const log = useListQuery<LogRow>('/api/admin/billing/automation/log', { perPage: 15 });
  const columns: Column<LogRow>[] = [
    { key: 'created_at', header: t('Waktu', 'Time'), render: (r) => formatDateTime(r.created_at), width: '170px' },
    { key: 'action', header: t('Aksi', 'Action'), render: (r) => { const l = logLabel(r.action); return <Badge tone={l.tone}>{l.label}</Badge>; } },
    {
      key: 'message', header: t('Keterangan', 'Details'), primary: true,
      render: (r) => (
        <span className="block whitespace-normal break-words">
          {logText(r.action, r.message)}
          {r.invoice_id ? <> · <Link className="text-primary-text hover:underline" to={adminPath(`billing/${r.invoice_id}`)}>{t('Lihat tagihan', 'View invoice')}</Link></> : null}
        </span>
      ),
    },
  ];
  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader title={t('Jalankan otomatisasi sekarang', 'Run the automation now')} icon={Zap}
          description={t('Otomatisasi berjalan sendiri setiap jam: membuat tagihan perpanjangan, mengirim pengingat, menangguhkan akun yang terlambat. Di sini Anda bisa menjalankannya manual.', 'It runs by itself every hour: creating renewal invoices, sending reminders and suspending late accounts. You can run it manually here.')} />
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" icon={Eye} loading={dry.isPending} onClick={() => dry.mutate({ dry_run: true })}>{t('Pratinjau (tidak mengubah apa pun)', 'Preview (changes nothing)')}</Button>
            <Button icon={Play} loading={run.isPending} onClick={() => void confirm({
              title: t('Jalankan otomatisasi sekarang?', 'Run the automation now?'),
              description: t('Tagihan dibuat, pengingat dikirim ke pelanggan, dan akun yang terlambat bisa langsung ditangguhkan. Gunakan pratinjau dulu bila ragu.', 'Invoices are created, reminders are sent to customers and late accounts may be suspended right away. Use the preview first if unsure.'),
              confirmLabel: t('Jalankan', 'Run'), onConfirm: () => run.mutateAsync({ dry_run: false }),
            })}>{t('Jalankan sekarang', 'Run now')}</Button>
          </div>
          {preview && (<div className="rounded-lg border border-line p-4"><div className="mb-2 text-sm font-semibold">{t('Pratinjau untuk', 'Preview for')} {formatDate(preview.today)}</div><ReportView report={preview} /></div>)}
          {result && (<div className="rounded-lg border border-success/40 bg-success-soft p-4"><div className="mb-2 text-sm font-semibold">{t('Hasil terakhir', 'Latest result')}</div><ReportView report={result} /></div>)}
        </CardContent>
      </Card>
      <div className="grid gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold"><History className="size-4" aria-hidden />{t('Log otomatisasi', 'Automation log')}</h2>
        <DataTable list={log} columns={columns} empty={<EmptyState compact icon={History} title={t('Belum ada log', 'No log entries yet')} description={t('Aktivitas otomatisasi tercatat di sini.', 'Automation activity is recorded here.')} />} />
      </div>
      <JobProgressDialog jobId={jobId} onClose={() => setJobId(null)} title={t('Menjalankan otomatisasi tagihan', 'Running billing automation')} successMessage={t('Otomatisasi selesai', 'Automation finished')}
        onDone={(job: Job) => { setResult((job.result as AutomationReport) ?? null); invalidate('/api/admin/billing'); }} />
    </div>
  );
}
