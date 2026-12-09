import { CheckCircle2, Info, KeyRound, MailCheck, RefreshCw, RotateCw, ShieldAlert, Trash2, TriangleAlert, Wand2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useParams } from 'react-router';
import {
  Alert, Badge, Button, Card, CardContent, CardHeader, CopyButton, DataTable, ErrorState, FormDialog, FormField, Input, KeyValueList, PageHeader,
  PageLoader, ReadonlyField, Select, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, confirm, type Column,
} from '@/components/ui';
import { formatDate } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { joinList, splitList, type DeliverabilityReport, type DkimKey, type DmarcConfig, type Issue, type RepairResult, type SpfConfig } from '../api';
import { HealthBadge, INLINE_FAILED, RangeField, inlineError, msgText } from '../components/common';

type Errs = Record<string, unknown>;
/** First error for `name` or `name.0`, `name.1`... (the API reports array items by index). */
function errFor(errors: unknown, name: string): string | undefined {
  const e = errors as Errs;
  const key = Object.keys(e).find((k) => k === name || k.startsWith(`${name}.`) || k.startsWith(`${name}[`));
  const v = key ? e[key] : undefined;
  return v ? (typeof v === 'string' ? v : tm(v as { id: string; en: string })) : undefined;
}

function IssueList({ issues }: { issues: Issue[] }) {
  if (!issues.length) return null;
  return (
    <ul className="grid gap-1.5 text-sm">
      {issues.map((i, n) => (
        <li key={n} className="flex items-start gap-2">
          {i.level === 'error' ? <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden /> : i.level === 'warning' ? <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden /> : <Info className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />}
          <span className="text-fg-muted">{msgText(i.message)}</span>
        </li>
      ))}
    </ul>
  );
}

function RecordBox({ title, current, expected }: { title: string; current: string[]; expected?: string }) {
  return (
    <div className="grid gap-2">
      <div className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{title}</div>
      {current.length ? current.map((c, i) => <ReadonlyField key={i} value={c} />) : <p className="text-sm text-fg-subtle">{t('Belum ada record terdeteksi.', 'No record detected yet.')}</p>}
      {expected && expected !== current[0] && (
        <div className="grid gap-1">
          <span className="text-xs text-fg-subtle">{t('Yang seharusnya:', 'What it should be:')}</span>
          <ReadonlyField value={expected} />
        </div>
      )}
    </div>
  );
}

export default function DeliverabilityDomain() {
  const accountId = useAccountId();
  const { domainId } = useParams();
  const base = `/api/accounts/${accountId}/deliverability`;
  const url = `${base}/${domainId}`;
  const [live, setLive] = useState(false);
  const q = useApi<DeliverabilityReport>(url, { params: { live: live ? 1 : 0 }, staleTime: 0 });
  const [tab, setTab] = useState('overview');

  const repair = useApiMutation<void, RepairResult>({
    url: `${url}/repair`,
    body: () => ({}),
    invalidate: [url],
    success: (r) => (r.fixed.length
      ? { id: `Berhasil memperbaiki ${r.fixed.map((f) => f.item.toUpperCase()).join(', ')}`, en: `Fixed ${r.fixed.map((f) => f.item.toUpperCase()).join(', ')} successfully` }
      : { id: 'Semuanya sudah benar, tidak ada yang perlu diperbaiki', en: 'Everything is already correct, nothing to fix' }),
  });

  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} backTo={hostingPath(accountId, 'deliverability')} />;
  const r = q.data;
  const external = r.zone?.local === false || r.overall === 'external';

  return (
    <div className="grid gap-6">
      <PageHeader
        back={{ to: hostingPath(accountId, 'deliverability'), label: t('Semua domain', 'All domains') }}
        icon={MailCheck}
        title={r.domain}
        badge={<HealthBadge status={r.overall} />}
        description={t('Tiga pengaman yang membuat email Anda dipercaya server penerima.', 'Three safeguards that make receiving servers trust your mail.')}
        actions={
          <>
            <Button variant="outline" icon={RefreshCw} loading={q.isFetching} onClick={() => void q.refetch()}>{t('Periksa ulang', 'Check again')}</Button>
            <Button icon={Wand2} loading={repair.isPending} onClick={() => repair.mutate()}>{t('Perbaiki otomatis', 'Fix automatically')}</Button>
          </>
        }
      />

      {external && (
        <Alert tone="info" title={t('DNS domain ini dikelola di luar panel', 'This domain’s DNS is managed outside the panel')}>
          {t('Kami tidak bisa mengubahnya otomatis. Salin record di tab “Record DNS” ke penyedia DNS Anda.', 'We cannot change it automatically. Copy the records from the “DNS records” tab to your DNS provider.')}
          {repair.data?.note ? <span className="mt-1 block">{tm(repair.data.note)}</span> : null}
        </Alert>
      )}

      <Switch
        checked={live}
        onCheckedChange={setLive}
        label={t('Cek lewat DNS publik', 'Check through public DNS')}
        description={t('Membaca record yang benar-benar terlihat di internet, bukan hanya di panel.', 'Reads the records that are really visible on the internet, not only in the panel.')}
      />

      <Tabs value={tab} onValueChange={setTab} className="min-w-0">
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="overview">{t('Ringkasan', 'Overview')}</TabsTrigger>
          <TabsTrigger value="dkim">DKIM</TabsTrigger>
          <TabsTrigger value="spf">SPF</TabsTrigger>
          <TabsTrigger value="dmarc">DMARC</TabsTrigger>
          <TabsTrigger value="records" count={r.records.length}>{t('Record DNS', 'DNS records')}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="pt-6">
          <div className="grid gap-4 lg:grid-cols-3">
            {([
              ['dkim', 'DKIM', t('Menandatangani email keluar agar penerima tahu itu benar-benar dari Anda.', 'Signs outgoing mail so receivers know it truly came from you.'), r.dkim],
              ['spf', 'SPF', t('Daftar server yang boleh mengirim email atas nama domain Anda.', 'The list of servers allowed to send mail for your domain.'), r.spf],
              ['dmarc', 'DMARC', t('Memberi tahu penerima apa yang dilakukan jika DKIM/SPF gagal.', 'Tells receivers what to do when DKIM/SPF fail.'), r.dmarc],
            ] as const).map(([key, name, help, part]) => (
              <Card key={key}>
                <CardHeader title={name} description={help} actions={<HealthBadge status={part.status} size="sm" />} />
                <CardContent className="grid gap-3">
                  {part.issues.length ? <IssueList issues={part.issues} /> : <p className="flex items-center gap-2 text-sm text-success"><CheckCircle2 className="size-4" aria-hidden />{t('Tidak ada masalah.', 'No problems found.')}</p>}
                  <Button size="sm" variant="outline" className="justify-self-start" onClick={() => setTab(key)}>{t('Atur', 'Configure')}</Button>
                </CardContent>
              </Card>
            ))}
          </div>
          <div className="mt-4">
            <KeyValueList
              columns={2}
              dense
              items={[
                { label: t('Server email', 'Mail server'), value: r.mail_server.hostname, mono: true },
                { label: t('Alamat IP server', 'Server IP'), value: r.mail_server.ip, mono: true },
                { label: t('Sumber pengecekan', 'Check source'), value: r.live ? t('DNS publik', 'Public DNS') : t('Zona DNS panel', 'Panel DNS zone') },
              ]}
            />
          </div>
        </TabsContent>

        <TabsContent value="dkim" className="pt-6"><DkimTab base={url} report={r} /></TabsContent>
        <TabsContent value="spf" className="pt-6"><SpfTab key={JSON.stringify(r.spf.config)} base={url} report={r} /></TabsContent>
        <TabsContent value="dmarc" className="pt-6"><DmarcTab key={JSON.stringify(r.dmarc.config)} base={url} report={r} /></TabsContent>
        <TabsContent value="records" className="pt-6"><RecordsTab report={r} external={external} /></TabsContent>
      </Tabs>
    </div>
  );
}

// ------------------------------------------------------------------ DKIM
function DkimTab({ base, report }: { base: string; report: DeliverabilityReport }) {
  const d = report.dkim;
  const [rotateOpen, setRotateOpen] = useState(false);
  const hasKey = d.keys.some((k) => k.status !== 'retired') || d.status === 'ok';
  const create = useApiMutation<{ bits: number; selector: string }, unknown>({
    url: `${base}/dkim`, invalidate: [base], errorToast: false,
    success: { id: 'Berhasil membuat kunci DKIM', en: 'DKIM key created successfully' },
  });
  const remove = useApiMutation<void>({
    method: 'DELETE', url: `${base}/dkim`, invalidate: [base],
    success: { id: 'Berhasil menghapus DKIM', en: 'DKIM removed successfully' },
  });
  const form = useForm({ bits: 2048, selector: 'default' });

  const columns: Column<DkimKey>[] = [
    { key: 'selector', header: 'Selector', mono: true, primary: true },
    { key: 'status', header: t('Status', 'Status'), render: (k) => <Badge tone={k.status === 'active' ? 'success' : k.status === 'pending' ? 'warning' : 'neutral'} dot>{k.status === 'active' ? t('Aktif', 'Active') : k.status === 'pending' ? t('Menunggu', 'Pending') : t('Kunci lama', 'Retired')}</Badge> },
    { key: 'bits', header: t('Panjang kunci', 'Key length'), render: (k) => `${k.bits} bit` },
    { key: 'created_at', header: t('Dibuat', 'Created'), hideOnMobile: true, render: (k) => formatDate(k.created_at) },
    { key: 'retire_after', header: t('Dihapus otomatis', 'Auto-removed'), hideOnMobile: true, render: (k) => (k.retire_after ? formatDate(k.retire_after) : '—') },
  ];

  return (
    <div className="grid gap-4">
      {!hasKey ? (
        <Card>
          <CardHeader
            icon={KeyRound}
            title={t('Aktifkan tanda tangan DKIM', 'Turn on DKIM signing')}
            description={t('Kami membuat sepasang kunci. Kunci publik dipasang di DNS, kunci privat tetap aman di server.', 'We create a key pair. The public key goes into DNS, the private key stays safe on the server.')}
          />
          <CardContent>
            <form noValidate
              className="grid max-w-xl gap-4 sm:grid-cols-2"
              onSubmit={form.handleSubmit(async (v) => { await inlineError(form, 'selector', () => create.mutateAsync({ bits: Number(v.bits), selector: v.selector.trim() })); })}
            >
              <FormField label={t('Panjang kunci', 'Key length')} hint={t('2048 bit direkomendasikan.', '2048 bit is recommended.')} error={form.errors.bits}>
                <Select options={[{ value: '1024', label: '1024 bit' }, { value: '2048', label: t('2048 bit (disarankan)', '2048 bit (recommended)') }, { value: '4096', label: '4096 bit' }]} value={String(form.values.bits)} onChange={(e) => form.setValue('bits', Number(e.target.value))} />
              </FormField>
              <FormField label="Selector" hint={t('Huruf kecil, angka dan tanda minus. Biarkan “default” jika ragu.', 'Lowercase letters, digits and dashes. Keep “default” if unsure.')} error={form.errors.selector}>
                <Input mono {...form.bind('selector')} />
              </FormField>
              <div className="sm:col-span-2"><Button type="submit" icon={KeyRound} loading={form.submitting}>{t('Buat kunci DKIM', 'Create DKIM key')}</Button></div>
            </form>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader
              title={t('Kunci DKIM', 'DKIM keys')}
              description={t('Memutar kunci secara berkala menjaga keamanan. Kunci lama tetap berlaku sebentar agar email yang sedang dalam perjalanan tidak ditolak.', 'Rotating keys now and then keeps things safe. The old key stays valid for a while so mail in transit is not rejected.')}
              actions={<Button variant="outline" icon={RotateCw} onClick={() => setRotateOpen(true)}>{t('Putar kunci', 'Rotate key')}</Button>}
            />
            <CardContent className="grid gap-4">
              <DataTable rows={d.keys} columns={columns} rowKey={(k) => `${k.selector}-${k.created_at}`} card={false} pageSize={0} />
              {d.host && d.value && (
                <div className="grid gap-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{t('Record yang dipasang di DNS (TXT)', 'Record published in DNS (TXT)')}</div>
                  <ReadonlyField value={d.host} />
                  <ReadonlyField value={d.value} />
                </div>
              )}
              <RecordBox title={t('Terdeteksi sekarang', 'Detected right now')} current={d.current} />
              <IssueList issues={d.issues} />
            </CardContent>
          </Card>
          <div>
            <Button
              variant="danger-outline"
              icon={Trash2}
              loading={remove.isPending}
              onClick={() => void confirm({
                title: t(`Matikan DKIM untuk ${report.domain}?`, `Turn off DKIM for ${report.domain}?`),
                description: t('Kunci dan record DKIM dihapus. Email keluar tidak lagi ditandatangani sehingga lebih mudah masuk folder spam. Anda bisa membuat kunci baru kapan saja.', 'The keys and DKIM record are removed. Outgoing mail is no longer signed and is more likely to land in spam. You can create a new key any time.'),
                danger: true,
                confirmLabel: t('Matikan DKIM', 'Turn off DKIM'),
                typeToConfirm: report.domain,
                onConfirm: () => remove.mutateAsync(),
              })}
            >
              {t('Matikan DKIM', 'Turn off DKIM')}
            </Button>
          </div>
        </>
      )}
      <RotateDialog open={rotateOpen} onOpenChange={setRotateOpen} base={base} current={d} />
    </div>
  );
}

function RotateDialog({ open, onOpenChange, base, current }: { open: boolean; onOpenChange: (v: boolean) => void; base: string; current: DeliverabilityReport['dkim'] }) {
  const form = useForm({ bits: current.bits ?? 2048, selector: '' });
  const rotate = useApiMutation<{ bits: number; selector?: string }, { previous: { retire_after: string } | null }>({
    url: `${base}/dkim/rotate`, invalidate: [base], errorToast: false,
    success: { id: 'Berhasil memutar kunci DKIM', en: 'DKIM key rotated successfully' },
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
      icon={RotateCw}
      title={t('Putar kunci DKIM', 'Rotate DKIM key')}
      description={t('Kunci baru langsung dipakai. Kunci lama tetap dipasang di DNS beberapa hari lalu dihapus otomatis.', 'The new key is used right away. The old key stays in DNS for a few days and is then removed automatically.')}
      submitLabel={t('Putar kunci', 'Rotate key')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const res = await inlineError(form, 'selector', () => rotate.mutateAsync({ bits: Number(v.bits), selector: v.selector.trim() || undefined }));
        if (res === INLINE_FAILED) return;
        onOpenChange(false);
        form.reset();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Panjang kunci', 'Key length')} error={form.errors.bits}>
          <Select options={[{ value: '1024', label: '1024 bit' }, { value: '2048', label: '2048 bit' }, { value: '4096', label: '4096 bit' }]} value={String(form.values.bits)} onChange={(e) => form.setValue('bits', Number(e.target.value))} />
        </FormField>
        <FormField label="Selector" optional hint={t('Kosongkan agar dibuatkan otomatis.', 'Leave empty to generate one automatically.')} error={form.errors.selector}>
          <Input mono {...form.bind('selector')} />
        </FormField>
      </div>
    </FormDialog>
  );
}

// ------------------------------------------------------------------ SPF
function SpfTab({ base, report }: { base: string; report: DeliverabilityReport }) {
  const c: SpfConfig = report.spf.config;
  const form = useForm({
    a: c.a, mx: c.mx, include_server_ip: c.include_server_ip,
    includes: joinList(c.includes), ip4: joinList(c.ip4), ip6: joinList(c.ip6), policy: c.policy,
  });
  const save = useApiMutation<Record<string, unknown>, { value: string; published: boolean; note: unknown }>({
    method: 'PUT', url: `${base}/spf`, invalidate: [base], errorToast: false,
    success: (r) => (r.published ? { id: 'Berhasil menyimpan SPF', en: 'SPF saved successfully' } : { id: 'SPF disimpan. Salin record-nya ke DNS Anda', en: 'SPF saved. Copy the record to your DNS' }),
  });
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <Card>
        <CardHeader title="SPF" description={t('Pilih server mana saja yang boleh mengirim email untuk domain ini.', 'Choose which servers may send mail for this domain.')} />
        <CardContent>
          <form noValidate
            className="grid gap-4"
            onSubmit={form.handleSubmit(async (v) => {
              await inlineError(form, 'includes', () => save.mutateAsync({
                a: v.a, mx: v.mx, include_server_ip: v.include_server_ip,
                includes: splitList(v.includes), ip4: splitList(v.ip4), ip6: splitList(v.ip6), policy: v.policy,
              }));
            })}
          >
            <Switch {...form.bindCheck('include_server_ip')} label={t('Server hosting ini', 'This hosting server')} description={t('Disarankan. Mengizinkan IP server email Krevia.', 'Recommended. Allows the Krevia mail server IP.')} />
            <Switch {...form.bindCheck('mx')} label={t('Server MX domain', 'Domain’s MX servers')} description={t('Server yang menerima email domain ini juga boleh mengirim.', 'Servers that receive this domain’s mail may also send.')} />
            <Switch {...form.bindCheck('a')} label={t('Server website (record A)', 'Website server (A record)')} description={t('Berguna jika website Anda mengirim email langsung.', 'Useful when your website sends mail directly.')} />
            <FormField label={t('Layanan lain', 'Other services')} optional hint={t('Satu per baris, contoh: _spf.google.com atau spf.mailgun.org.', 'One per line, e.g. _spf.google.com or spf.mailgun.org.')} error={errFor(form.errors, 'includes')}>
              <Textarea mono rows={3} {...form.bind('includes')} />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={t('Alamat IPv4 tambahan', 'Extra IPv4 addresses')} optional hint={t('Boleh berupa rentang, contoh 203.0.113.0/24.', 'Ranges allowed, e.g. 203.0.113.0/24.')} error={errFor(form.errors, 'ip4')}>
                <Textarea mono rows={2} {...form.bind('ip4')} />
              </FormField>
              <FormField label={t('Alamat IPv6 tambahan', 'Extra IPv6 addresses')} optional error={errFor(form.errors, 'ip6')}>
                <Textarea mono rows={2} {...form.bind('ip6')} />
              </FormField>
            </div>
            <FormField label={t('Jika pengirim tidak terdaftar', 'If the sender is not listed')} error={form.errors.policy}>
              <Select
                value={form.values.policy}
                onChange={(e) => form.setValue('policy', e.target.value as SpfConfig['policy'])}
                options={[
                  { value: 'softfail', label: t('Tandai mencurigakan (disarankan)', 'Mark as suspicious (recommended)') },
                  { value: 'fail', label: t('Tolak (paling ketat)', 'Reject (strictest)') },
                  { value: 'neutral', label: t('Biarkan saja', 'Do nothing') },
                ]}
              />
            </FormField>
            <div><Button type="submit" loading={form.submitting}>{t('Simpan SPF', 'Save SPF')}</Button></div>
          </form>
        </CardContent>
      </Card>
      <div className="grid content-start gap-4">
        <Card>
          <CardContent className="grid gap-3">
            <div className="flex items-center justify-between"><span className="text-sm font-semibold text-fg">{t('Status', 'Status')}</span><HealthBadge status={report.spf.status} size="sm" /></div>
            <IssueList issues={report.spf.issues} />
            <RecordBox title={t('Terdeteksi sekarang', 'Detected right now')} current={report.spf.current} expected={report.spf.expected} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ DMARC
function DmarcTab({ base, report }: { base: string; report: DeliverabilityReport }) {
  const c: DmarcConfig = report.dmarc.config;
  const form = useForm({
    policy: c.policy, subdomain_policy: c.subdomain_policy ?? '', pct: c.pct, rua: joinList(c.rua), ruf: joinList(c.ruf), adkim: c.adkim, aspf: c.aspf,
  });
  const save = useApiMutation<Record<string, unknown>, { published: boolean }>({
    method: 'PUT', url: `${base}/dmarc`, invalidate: [base], errorToast: false,
    success: (r) => (r.published ? { id: 'Berhasil menyimpan DMARC', en: 'DMARC saved successfully' } : { id: 'DMARC disimpan. Salin record-nya ke DNS Anda', en: 'DMARC saved. Copy the record to your DNS' }),
  });
  const policyOptions = [
    { value: 'none', label: t('Pantau saja (disarankan untuk mulai)', 'Monitor only (recommended to start)') },
    { value: 'quarantine', label: t('Karantina ke folder spam', 'Quarantine to spam folder') },
    { value: 'reject', label: t('Tolak email palsu', 'Reject forged mail') },
  ];
  const strictOptions = [{ value: 'r', label: t('Longgar (disarankan)', 'Relaxed (recommended)') }, { value: 's', label: t('Ketat', 'Strict') }];
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <Card>
        <CardHeader title="DMARC" description={t('Tentukan apa yang dilakukan penerima terhadap email yang mengaku dari domain Anda tetapi gagal diverifikasi.', 'Decide what receivers do with mail that claims to come from your domain but fails verification.')} />
        <CardContent>
          <form noValidate
            className="grid gap-4"
            onSubmit={form.handleSubmit(async (v) => {
              await inlineError(form, 'policy', () => save.mutateAsync({
                policy: v.policy, subdomain_policy: v.subdomain_policy || null, pct: Number(v.pct),
                rua: splitList(v.rua), ruf: splitList(v.ruf), adkim: v.adkim, aspf: v.aspf,
              }));
            })}
          >
            <FormField label={t('Tindakan untuk email gagal verifikasi', 'Action for mail that fails verification')} hint={t('Mulailah dengan “Pantau saja”, lalu perketat setelah laporan terlihat aman.', 'Start with “Monitor only”, then tighten once the reports look fine.')} error={form.errors.policy}>
              <Select value={form.values.policy} onChange={(e) => form.setValue('policy', e.target.value as DmarcConfig['policy'])} options={policyOptions} />
            </FormField>
            <FormField label={t('Berlaku untuk berapa persen email', 'Percentage of mail affected')} error={form.errors.pct}>
              <RangeField value={Number(form.values.pct)} min={1} max={100} onChange={(v) => form.setValue('pct', v)} leftLabel="1%" rightLabel="100%" ariaLabel={t('Persentase email', 'Mail percentage')} />
            </FormField>
            <FormField label={t('Kirim laporan ringkas ke', 'Send summary reports to')} optional hint={t('Alamat email, satu per baris (maksimal 5).', 'Email addresses, one per line (max 5).')} error={errFor(form.errors, 'rua')}>
              <Textarea mono rows={2} {...form.bind('rua')} />
            </FormField>
            <FormField label={t('Kirim laporan kegagalan ke', 'Send failure reports to')} optional error={errFor(form.errors, 'ruf')}>
              <Textarea mono rows={2} {...form.bind('ruf')} />
            </FormField>
            <details className="rounded-lg border border-line bg-surface-2 px-4 py-3">
              <summary className="cursor-pointer text-sm font-semibold text-fg">{t('Pengaturan lanjutan', 'Advanced settings')}</summary>
              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                <FormField label={t('Subdomain', 'Subdomains')} error={form.errors.subdomain_policy}>
                  <Select value={form.values.subdomain_policy} onChange={(e) => form.setValue('subdomain_policy', e.target.value)} options={[{ value: '', label: t('Sama dengan domain', 'Same as domain') }, ...policyOptions.map((o) => ({ ...o, label: o.value === 'none' ? t('Pantau saja', 'Monitor only') : o.value === 'quarantine' ? t('Karantina', 'Quarantine') : t('Tolak', 'Reject') }))]} />
                </FormField>
                <FormField label={t('Kecocokan DKIM', 'DKIM alignment')} error={form.errors.adkim}>
                  <Select value={form.values.adkim} onChange={(e) => form.setValue('adkim', e.target.value as 'r' | 's')} options={strictOptions} />
                </FormField>
                <FormField label={t('Kecocokan SPF', 'SPF alignment')} error={form.errors.aspf}>
                  <Select value={form.values.aspf} onChange={(e) => form.setValue('aspf', e.target.value as 'r' | 's')} options={strictOptions} />
                </FormField>
              </div>
            </details>
            <div><Button type="submit" loading={form.submitting}>{t('Simpan DMARC', 'Save DMARC')}</Button></div>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="grid content-start gap-3">
          <div className="flex items-center justify-between"><span className="text-sm font-semibold text-fg">{t('Status', 'Status')}</span><HealthBadge status={report.dmarc.status} size="sm" /></div>
          <IssueList issues={report.dmarc.issues} />
          <RecordBox title={t('Terdeteksi sekarang', 'Detected right now')} current={report.dmarc.current} expected={report.dmarc.expected} />
        </CardContent>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ records
function RecordsTab({ report, external }: { report: DeliverabilityReport; external: boolean }) {
  const items: ReactNode[] = report.records.map((rec, i) => (
    <Card key={i}>
      <CardContent className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold uppercase text-fg">{rec.purpose}</span>
          <Badge tone="neutral">{rec.type}</Badge>
        </div>
        <div className="text-xs text-fg-subtle">{t('Nama / host', 'Name / host')}</div>
        <ReadonlyField value={rec.host} />
        <div className="text-xs text-fg-subtle">{t('Nilai', 'Value')}</div>
        <ReadonlyField value={rec.value} />
        <div><CopyButton value={rec.value} label={t('Salin nilai', 'Copy value')} /></div>
      </CardContent>
    </Card>
  ));
  return (
    <div className="grid gap-4">
      <p className="text-sm text-fg-muted">
        {external
          ? t('Tambahkan record TXT berikut di panel DNS tempat domain Anda dikelola.', 'Add the TXT records below in the DNS panel where your domain is managed.')
          : t('Record ini sudah dipasang otomatis di DNS panel. Salin hanya jika Anda memindahkan DNS ke tempat lain.', 'These records are already published automatically in the panel DNS. Copy them only if you move your DNS elsewhere.')}
      </p>
      {items.length ? <div className="grid gap-4 lg:grid-cols-2">{items}</div> : <p className="text-sm text-fg-subtle">{t('Belum ada record yang perlu dipasang.', 'No records to publish yet.')}</p>}
    </div>
  );
}
