import { Inbox, Mail, RotateCw, Send, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Alert, Button, Card, CardContent, CodeBlock, confirm, DataTable, ErrorState, FormDialog, FormField, Input, KeyValueList, PageHeader, PageLoader, PasswordInput, RadioGroup, SaveBar, Section, SectionStack, Select, Sheet, StatusBadge, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Toolbar, ToolbarSpacer, type Column } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime, formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { fe, API, qs, range, st, type MailSettings as MailData, type OutboxItem } from '../api';

const URL_ = `${API}/settings/mail`;

export default function MailSettings() {
  const q = useApi<MailData>(URL_);
  const [sp] = useSearchParams();
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <PageLoader />;
  return (
    <div className="grid gap-6">
      <PageHeader icon={Mail} title={t('Email sistem', 'System email')} description={t('Cara panel mengirim email ke pengguna: pengingat, reset kata sandi, dan notifikasi.', 'How the panel sends email to users: reminders, password resets and notices.')} />
      <Tabs defaultValue={sp.get('tab') === 'outbox' ? 'outbox' : 'transport'}>
        <TabsList>
          <TabsTrigger value="transport" icon={Send}>{t('Pengiriman', 'Delivery')}</TabsTrigger>
          <TabsTrigger value="outbox" icon={Inbox} count={(q.data.outbox.queued ?? 0) + (q.data.outbox.failed ?? 0) || undefined}>{t('Kotak keluar', 'Outbox')}</TabsTrigger>
        </TabsList>
        <TabsContent value="transport"><TransportForm data={q.data} /></TabsContent>
        <TabsContent value="outbox"><Outbox stats={q.data.outbox} initialStatus={sp.get('status') ?? ''} /></TabsContent>
      </Tabs>
    </div>
  );
}

interface Values { transport: MailData['transport']; smtp_host: string; smtp_port: number; smtp_secure: boolean; smtp_user: string; smtp_pass: string; from_address: string; from_name: string }
const PASS_NEEDED = { id: 'Isi kata sandi karena nama pengguna diisi', en: 'Enter a password because a username is set' };
const pick = (m: MailData): Values => ({ transport: m.transport, smtp_host: m.smtp_host ?? '', smtp_port: m.smtp_port, smtp_secure: m.smtp_secure, smtp_user: m.smtp_user ?? '', smtp_pass: '', from_address: m.from_address ?? '', from_name: m.from_name ?? '' });

function TransportForm({ data }: { data: MailData }) {
  const form = useForm<Values>(pick(data), {
    validate: (v) => (v.transport === 'smtp' ? {
      smtp_host: !v.smtp_host.trim() && { id: 'Isi host SMTP', en: 'Enter the SMTP host' },
      smtp_port: range(v.smtp_port, 1, 65535),
      smtp_pass: !!v.smtp_user.trim() && !v.smtp_pass && !data.smtp_pass_set && PASS_NEEDED,
    } : {}),
  });
  const save = useApiMutation<any, MailData>({ method: 'PUT', url: URL_, errorToast: false, invalidate: [URL_], success: { id: 'Berhasil menyimpan pengaturan email', en: 'Email settings saved' } });
  const [testOpen, setTestOpen] = useState(false);
  const v = form.values;
  const smtp = v.transport === 'smtp';
  const submit = form.handleSubmit(async (vals) => {
    const body: Record<string, unknown> = { ...vals };
    if (!vals.smtp_pass) delete body.smtp_pass;
    if (vals.transport !== 'smtp') { delete body.smtp_host; delete body.smtp_port; delete body.smtp_secure; delete body.smtp_user; delete body.smtp_pass; }
    const res = await save.mutateAsync(body);
    form.reset(pick(res));
  });
  return (
    <div className="grid gap-6 pb-24">
      {data.simulated && <Alert tone="info">{t('Mode simulasi: email uji tidak benar-benar dikirim, hanya disimpan di kotak keluar dengan status "simulasi".', 'Simulation mode: test emails are not really sent, they are stored in the outbox as "simulated".')}</Alert>}
      <SectionStack>
        <Section title={t('Metode pengiriman', 'Delivery method')} description={t('Pilih bagaimana email keluar dari panel.', 'Choose how email leaves the panel.')}>
          <RadioGroup variant="cards" columns={3} value={v.transport} onValueChange={(x) => form.setValue('transport', x as Values['transport'])}
            options={[
              { value: 'outbox', label: t('Hanya simpan', 'Store only'), description: t('Email ditahan di kotak keluar, tidak dikirim. Cocok untuk uji coba.', 'Mail is kept in the outbox and not sent. Good for testing.') },
              { value: 'smtp', label: 'SMTP', description: t('Kirim lewat server SMTP (Gmail, Mailgun, server sendiri).', 'Send through an SMTP server (Gmail, Mailgun, your own).') },
              { value: 'sendmail', label: 'Sendmail', description: t('Pakai Postfix lokal di server ini.', 'Use the local Postfix on this server.') },
            ]} />
        </Section>

        {smtp && (
          <Section title={t('Server SMTP', 'SMTP server')} description={t('Data dari penyedia email Anda. Kata sandi tersimpan terenkripsi dan tidak pernah ditampilkan lagi.', 'Details from your email provider. The password is stored safely and never shown again.')}>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Host" error={fe(form.errors.smtp_host)} required><Input mono placeholder="smtp.perusahaan.id" {...form.bind('smtp_host')} /></FormField>
              <FormField label="Port" hint={t('Umumnya 587 (STARTTLS) atau 465 (SSL).', 'Usually 587 (STARTTLS) or 465 (SSL).')} error={fe(form.errors.smtp_port)}><Input type="number" min={1} max={65535} {...form.bind('smtp_port')} /></FormField>
              <FormField label={t('Nama pengguna', 'Username')} error={fe(form.errors.smtp_user)} optional><Input autoComplete="off" {...form.bind('smtp_user')} /></FormField>
              <FormField label={t('Kata sandi', 'Password')} error={form.errors.smtp_pass === 'required' ? t(PASS_NEEDED.id, PASS_NEEDED.en) : fe(form.errors.smtp_pass)}
                hint={data.smtp_pass_set ? t('Sudah tersimpan. Kosongkan jika tidak ingin mengubah.', 'Already saved. Leave empty to keep it.') : undefined}
                labelAside={data.smtp_pass_set ? <Button size="xs" variant="link" onClick={async () => { if (await confirm({ title: t('Hapus kata sandi SMTP?', 'Remove the SMTP password?'), danger: true, confirmLabel: t('Hapus', 'Remove'), onConfirm: async () => { await save.mutateAsync({ clear_smtp_pass: true }); } })) { /* ok */ } }}>{t('Hapus tersimpan', 'Remove saved')}</Button> : undefined}>
                <PasswordInput autoComplete="new-password" value={v.smtp_pass} onValueChange={(x) => form.setValue('smtp_pass', x)} />
              </FormField>
              <div className="sm:col-span-2"><Switch {...form.bindCheck('smtp_secure')} label={t('Sambungan SSL langsung (port 465)', 'Direct SSL connection (port 465)')} description={t('Matikan untuk STARTTLS (port 587).', 'Turn off for STARTTLS (port 587).')} /></div>
            </div>
          </Section>
        )}

        <Section title={t('Pengirim', 'Sender')} description={t('Nama dan alamat yang dilihat penerima.', 'The name and address recipients see.')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('Alamat pengirim', 'From address')} error={fe(form.errors.from_address)}><Input type="email" placeholder="noreply@perusahaan.id" {...form.bind('from_address')} /></FormField>
            <FormField label={t('Nama pengirim', 'From name')} hint={t('Tanpa tanda kutip atau < >.', 'No quotes or < >.')} error={fe(form.errors.from_name)}><Input {...form.bind('from_name')} /></FormField>
          </div>
        </Section>

        <Section title={t('Uji pengiriman', 'Test delivery')} description={t('Simpan perubahan dulu, lalu kirim email contoh untuk memastikan semuanya benar.', 'Save your changes first, then send a sample email to make sure it all works.')}>
          <Button variant="outline" icon={Send} disabled={form.dirty} onClick={() => setTestOpen(true)}>{t('Kirim email uji', 'Send test email')}</Button>
          {form.dirty && <p className="mt-2 text-xs text-fg-muted">{t('Simpan perubahan terlebih dulu.', 'Save your changes first.')}</p>}
        </Section>
      </SectionStack>
      <SaveBar dirty={form.dirty} saving={form.submitting} onReset={() => form.reset()} onSave={submit} />
      <TestDialog open={testOpen} onOpenChange={setTestOpen} />
    </div>
  );
}

interface TestResult { ok: boolean; to: string; status: string; error: string | null; message: string }
function TestDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const form = useForm({ to: '' });
  const [res, setRes] = useState<TestResult | null>(null);
  const test = useApiMutation<{ to?: string }, TestResult>({ url: `${URL_}/test`, errorToast: false, invalidate: [`${URL_}/outbox`, URL_] });
  return (
    <FormDialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) { form.reset(); setRes(null); } }} icon={Send} title={t('Kirim email uji', 'Send test email')}
      submitLabel={t('Kirim', 'Send')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => { setRes(await test.mutateAsync(v.to.trim() ? { to: v.to.trim() } : {})); })}>
      <div className="grid gap-4">
        <FormField label={t('Kirim ke', 'Send to')} hint={t('Kosongkan untuk mengirim ke email Anda sendiri.', 'Leave empty to send to your own email.')} error={fe(form.errors.to)}>
          <Input type="email" autoFocus {...form.bind('to')} />
        </FormField>
        {res && <Alert tone={res.status === 'failed' ? 'danger' : res.status === 'simulated' ? 'info' : 'success'} title={res.status === 'failed' ? t('Gagal terkirim', 'Delivery failed') : res.status === 'simulated' ? t('Disimulasikan', 'Simulated') : t('Terkirim', 'Sent')}>{res.error || res.message}</Alert>}
      </div>
    </FormDialog>
  );
}

function Outbox({ stats, initialStatus }: { stats: MailData['outbox']; initialStatus: string }) {
  const base = `${URL_}/outbox`;
  const list = useListQuery<OutboxItem>(base, { perPage: 20, status: ['queued', 'sent', 'failed', 'simulated'].includes(initialStatus) ? initialStatus : '' });
  const [openId, setOpenId] = useState<number | null>(null);
  const detail = useApi<OutboxItem>(openId ? `${base}/${openId}` : null);
  const resend = useApiMutation<number, { ok: boolean; outbox_id: number; status: string }>({ url: (id) => `${base}/${id}/resend`, invalidate: [base, URL_], success: { id: 'Berhasil mengirim ulang email', en: 'Email sent again' } });
  const purge = useApiMutation<{ olderThanDays: number; status?: string }, { ok: boolean; deleted: number }>({
    fn: (v) => api(`${base}${qs({ olderThanDays: v.olderThanDays, status: v.status })}`, { method: 'DELETE' }),
    invalidate: [base, URL_], success: (r) => ({ id: `Berhasil menghapus ${r.deleted} email`, en: `Deleted ${r.deleted} emails` }),
  });
  const columns: Column<OutboxItem>[] = [
    { key: 'subject', header: t('Subjek', 'Subject'), primary: true, render: (r) => <span className="font-medium">{r.subject}</span> },
    { key: 'to_address', header: t('Tujuan', 'To'), render: (r) => <span className="font-mono text-xs">{r.to_address}</span> },
    { key: 'status', header: 'Status', render: (r) => <StatusBadge {...st(r.status)} /> },
    { key: 'created_at', header: t('Waktu', 'Time'), hideBelowLg: true, render: (r) => formatDateTime(r.created_at) },
  ];
  const d = detail.data;
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {([['queued', t('Antre', 'Queued')], ['sent', t('Terkirim', 'Sent')], ['failed', t('Gagal', 'Failed')], ['simulated', t('Simulasi', 'Simulated')]] as const).map(([k, label]) => (
          <button key={k} type="button" onClick={() => list.setParams({ status: list.params.status === k ? '' : k })} aria-pressed={list.params.status === k}
            className={`rounded-xl border bg-surface p-3 text-left transition hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${list.params.status === k ? 'border-primary' : 'border-line'}`}>
            <div className={`text-xl font-semibold tabular-nums ${k === 'failed' && stats.failed > 0 ? 'text-danger' : ''}`}>{formatNumber(stats[k] ?? 0)}</div>
            <div className="text-xs text-fg-muted">{label}</div>
          </button>
        ))}
      </div>
      <DataTable list={list} columns={columns} searchable searchPlaceholder={t('Cari subjek atau tujuan…', 'Search subject or recipient…')}
        onRowClick={(r) => setOpenId(r.id)}
        toolbar={
          <Toolbar>
            <Select aria-label="Status" selectSize="sm" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })}
              options={[{ value: '', label: t('Semua status', 'All statuses') }, { value: 'queued', label: t('Antre', 'Queued') }, { value: 'sent', label: t('Terkirim', 'Sent') }, { value: 'failed', label: t('Gagal', 'Failed') }, { value: 'simulated', label: t('Simulasi', 'Simulated') }]} />
            <ToolbarSpacer />
            <Button size="sm" variant="outline" icon={Trash2} onClick={() => void confirm({
              title: t('Bersihkan kotak keluar?', 'Clean up the outbox?'),
              description: t('Menghapus email terkirim, gagal, dan simulasi yang lebih lama dari 30 hari. Email yang masih antre tidak dihapus.', 'Deletes sent, failed and simulated mail older than 30 days. Queued mail is kept.'),
              danger: true, confirmLabel: t('Bersihkan', 'Clean up'), onConfirm: async () => { await purge.mutateAsync({ olderThanDays: 30 }); },
            })}>{t('Bersihkan > 30 hari', 'Clean up > 30 days')}</Button>
          </Toolbar>
        }
        rowActions={(r) => [
          { label: t('Lihat isi', 'View'), icon: Inbox, onSelect: () => setOpenId(r.id) },
          { label: t('Kirim ulang', 'Send again'), icon: RotateCw, onSelect: () => resend.mutate(r.id) },
        ]}
        empty={{ icon: Inbox, title: t('Kotak keluar kosong', 'The outbox is empty'), description: t('Setiap email yang dikirim panel tercatat di sini, termasuk email uji.', 'Every email the panel sends is recorded here, including test emails.') }} />
      <Sheet open={openId !== null} onOpenChange={(o) => !o && setOpenId(null)} size="lg" title={d?.subject ?? t('Email', 'Email')}
        footer={d ? <Button icon={RotateCw} loading={resend.isPending} onClick={() => resend.mutate(d.id)}>{t('Kirim ulang', 'Send again')}</Button> : undefined}>
        {!d ? <PageLoader /> : (
          <div className="grid gap-4">
            <Card><CardContent><KeyValueList dense items={[
              { label: t('Tujuan', 'To'), value: d.to_address, mono: true },
              { label: 'Status', value: <StatusBadge {...st(d.status)} /> },
              { label: t('Dibuat', 'Created'), value: formatDateTime(d.created_at) },
              { label: t('Terkirim', 'Sent'), value: d.sent_at ? formatDateTime(d.sent_at) : null },
            ]} /></CardContent></Card>
            {d.error && <Alert tone="danger" title={t('Penyebab gagal', 'Failure reason')}>{d.error}</Alert>}
            <CodeBlock title={t('Isi email', 'Message body')} code={String(d.body_text ?? d.body ?? d.body_html ?? '')} wrap maxHeight="360px" />
          </div>
        )}
      </Sheet>
    </div>
  );
}
