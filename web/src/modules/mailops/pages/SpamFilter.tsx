import { Ban, FlaskConical, MailCheck, Plus, RotateCcw, ShieldCheck, Trash2, UserRoundCheck } from 'lucide-react';
import { useState } from 'react';
import {
  Alert, Badge, Button, Card, CardContent, CardHeader, DataTable, ErrorState, FormDialog, FormField, Input, PageHeader, PageLoader, RadioGroup,
  Select, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, UsageMeter, confirm, type Column,
} from '@/components/ui';
import { formatDate } from '@/lib/format';
import { t, tm, type Msg } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { splitList } from '../api';
import { DOMAIN_RE, EMAIL_RE, INLINE_FAILED, RangeField, inlineError, msgText } from '../components/common';

interface SpamValues { enabled: boolean; threshold: number; move_to_junk: boolean; auto_delete: boolean; auto_delete_score: number }
interface SpamTarget extends SpamValues { target: string; kind: 'account' | 'domain' | 'mailbox'; label: Msg | string; source: string; custom: boolean }
interface SpamOverview {
  defaults: SpamValues;
  limits: { threshold_min: number; threshold_max: number; list_max: number };
  targets: SpamTarget[];
  lists: { allow: number; deny: number };
}
interface SpamListRow { id: number; kind: 'allow' | 'deny'; pattern: string; note: string | null; created_at: string }

function sourceLabel(s: string): string {
  switch (s) {
    case 'mailbox': case 'domain': case 'account': return s === 'account' ? t('Mengikuti seluruh akun', 'Follows whole account') : s === 'domain' ? t('Mengikuti domain', 'Follows domain') : t('Pengaturan khusus', 'Custom');
    default: return t('Pengaturan bawaan', 'Default');
  }
}

export default function SpamFilter() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/spam`;
  const ov = useApi<SpamOverview>(base);
  const [tab, setTab] = useState('settings');
  if (ov.isLoading) return <PageLoader />;
  if (ov.error || !ov.data) return <ErrorState error={ov.error} onRetry={() => void ov.refetch()} />;
  const o = ov.data;
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={ShieldCheck}
        title={t('Filter spam', 'Spam filter')}
        description={t('Tentukan seberapa ketat email sampah disaring, lalu atur pengirim yang selalu diizinkan atau selalu diblokir.', 'Choose how strictly junk mail is filtered, then set senders that are always allowed or always blocked.')}
      />
      <Tabs value={tab} onValueChange={setTab} className="min-w-0">
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="settings" icon={ShieldCheck}>{t('Penyaringan', 'Filtering')}</TabsTrigger>
          <TabsTrigger value="lists" icon={UserRoundCheck} count={o.lists.allow + o.lists.deny}>{t('Izinkan & blokir', 'Allow & block')}</TabsTrigger>
          <TabsTrigger value="test" icon={FlaskConical}>{t('Uji pengirim', 'Test a sender')}</TabsTrigger>
        </TabsList>
        <TabsContent value="settings" className="pt-6"><SettingsTab base={base} overview={o} /></TabsContent>
        <TabsContent value="lists" className="pt-6"><ListsTab base={base} overview={o} /></TabsContent>
        <TabsContent value="test" className="pt-6"><TestTab base={base} /></TabsContent>
      </Tabs>
    </div>
  );
}

// ------------------------------------------------------------------ settings
function SettingsTab({ base, overview }: { base: string; overview: SpamOverview }) {
  const [target, setTarget] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const list = overview.targets;
  const found = list.find((x) => x.target === target);
  const current: SpamTarget = found ?? {
    ...overview.defaults, target, kind: target ? (target.startsWith('@') ? 'domain' : 'mailbox') : 'account', label: target || t('Seluruh akun', 'Whole account'), source: 'default', custom: false,
  };
  const options = list.map((x) => ({ value: x.target, label: x.target === '' ? t('Seluruh akun (semua alamat)', 'Whole account (all addresses)') : msgText(x.label) }));
  if (!found) options.push({ value: target, label: target || t('Seluruh akun', 'Whole account') });

  const reset = useApiMutation<string>({
    method: 'DELETE',
    url: (tg) => `${base}?target=${encodeURIComponent(tg)}`,
    invalidate: [base],
    success: { id: 'Berhasil mengembalikan ke pengaturan awal', en: 'Settings reset successfully' },
  });

  const columns: Column<SpamTarget>[] = [
    { key: 'label', header: t('Berlaku untuk', 'Applies to'), primary: true, render: (x) => <span className="break-all font-medium">{x.target === '' ? t('Seluruh akun', 'Whole account') : msgText(x.label)}</span> },
    { key: 'enabled', header: t('Filter', 'Filter'), render: (x) => <Badge tone={x.enabled ? 'success' : 'neutral'} dot>{x.enabled ? t('Aktif', 'On') : t('Mati', 'Off')}</Badge> },
    { key: 'threshold', header: t('Batas skor', 'Score limit'), align: 'right', mono: true },
    { key: 'move_to_junk', header: t('Ke folder Junk', 'To Junk'), hideBelowLg: true, render: (x) => (x.move_to_junk ? t('Ya', 'Yes') : t('Tidak', 'No')) },
    { key: 'source', header: t('Sumber', 'Source'), hideBelowLg: true, render: (x) => <span className="text-fg-muted">{sourceLabel(x.source)}</span> },
  ];

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader
          title={t('Atur penyaringan', 'Configure filtering')}
          description={t('Pengaturan alamat email mengalahkan domain, dan domain mengalahkan pengaturan seluruh akun.', 'A mailbox setting beats the domain setting, and a domain setting beats the whole-account setting.')}
          actions={<Button variant="outline" size="sm" icon={Plus} onClick={() => setAddOpen(true)}>{t('Alamat khusus', 'Specific address')}</Button>}
        />
        <CardContent className="grid gap-5">
          <FormField label={t('Berlaku untuk', 'Applies to')}>
            <Select value={target} onChange={(e) => setTarget(e.target.value)} options={options} />
          </FormField>
          <TargetEditor
            key={`${target}|${current.enabled}|${current.threshold}|${current.move_to_junk}|${current.auto_delete}|${current.auto_delete_score}`}
            base={base}
            target={current}
            limits={overview.limits}
            onReset={() => void confirm({
              title: t('Kembalikan ke pengaturan awal?', 'Reset to default settings?'),
              description: t('Pengaturan khusus untuk ini dihapus dan akan mengikuti pengaturan di tingkat yang lebih luas.', 'The custom setting for this is removed and it will follow the broader setting instead.'),
              confirmLabel: t('Kembalikan', 'Reset'),
              onConfirm: () => reset.mutateAsync(target),
            })}
          />
        </CardContent>
      </Card>

      {list.length > 0 && (
        <DataTable
          rows={list}
          columns={columns}
          rowKey={(x) => x.target || '__account'}
          pageSize={0}
          onRowClick={(x) => { setTarget(x.target); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
          caption={t('Ringkasan pengaturan spam per alamat', 'Spam settings summary by address')}
        />
      )}
      <AddTargetDialog open={addOpen} onOpenChange={setAddOpen} known={list.map((x) => x.target)} onPick={(v) => setTarget(v)} />
    </div>
  );
}

function TargetEditor({ base, target, limits, onReset }: { base: string; target: SpamTarget; limits: SpamOverview['limits']; onReset: () => void }) {
  const form = useForm<SpamValues>({
    enabled: target.enabled, threshold: target.threshold, move_to_junk: target.move_to_junk, auto_delete: target.auto_delete, auto_delete_score: target.auto_delete_score,
  });
  const save = useApiMutation<SpamValues & { target: string }>({
    method: 'PUT', url: base, invalidate: [base], errorToast: false,
    success: { id: 'Berhasil menyimpan pengaturan spam', en: 'Spam settings saved' },
  });
  const v = form.values;
  const presets = [
    { value: 3, label: t('Ketat', 'Strict') },
    { value: 6, label: t('Seimbang', 'Balanced') },
    { value: 10, label: t('Longgar', 'Relaxed') },
  ];
  return (
    <form noValidate
      className="grid gap-5"
      onSubmit={form.handleSubmit(async (vals) => {
        if (vals.auto_delete && vals.auto_delete_score <= vals.threshold) {
          form.setError('auto_delete_score', { id: 'Harus lebih tinggi dari batas skor di atas', en: 'Must be higher than the score limit above' });
          return;
        }
        await save.mutateAsync({ target: target.target, ...vals });
      })}
    >
      <Switch {...form.bindCheck('enabled')} label={t('Aktifkan filter spam', 'Turn on the spam filter')} description={t('Email yang terdeteksi spam akan ditandai atau dipindahkan.', 'Mail detected as spam is flagged or moved.')} />
      <div className={v.enabled ? 'grid gap-5' : 'grid gap-5 opacity-50'} inert={!v.enabled}>
        <FormField
          label={t('Seberapa ketat?', 'How strict?')}
          hint={t('Email diberi skor spam. Skor di atas batas dianggap spam, jadi angka kecil = lebih ketat (lebih banyak email tersaring, risiko email asli ikut tersaring).', 'Each email gets a spam score. Anything above the limit counts as spam, so a lower number = stricter (more mail caught, with a higher risk of catching real mail).')}
          error={form.errors.threshold}
        >
          <div className="grid gap-3">
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('Pengaturan cepat', 'Quick presets')}>
              {presets.map((p) => (
                <Button key={p.value} type="button" size="sm" variant={v.threshold === p.value ? 'primary' : 'outline'} onClick={() => form.setValue('threshold', p.value)}>
                  {p.label} ({p.value})
                </Button>
              ))}
            </div>
            <RangeField
              ariaLabel={t('Batas skor spam', 'Spam score limit')}
              value={v.threshold}
              min={limits.threshold_min}
              max={limits.threshold_max}
              onChange={(n) => form.setValue('threshold', n)}
              leftLabel={t('Sangat ketat', 'Very strict')}
              rightLabel={t('Sangat longgar', 'Very relaxed')}
            />
          </div>
        </FormField>
        <Switch {...form.bindCheck('move_to_junk')} label={t('Pindahkan spam ke folder Junk', 'Move spam to the Junk folder')} description={t('Spam tetap bisa Anda periksa dan tidak mengotori kotak masuk.', 'You can still review it, and your inbox stays clean.')} />
        <div className="grid gap-3">
          <Switch {...form.bindCheck('auto_delete')} label={t('Hapus otomatis spam yang sangat jelas', 'Automatically delete obvious spam')} description={t('Email dengan skor sangat tinggi langsung dibuang dan tidak bisa dikembalikan.', 'Mail with a very high score is dropped immediately and cannot be recovered.')} />
          {v.auto_delete && (
            <FormField label={t('Hapus jika skor di atas', 'Delete when score is above')} error={form.errors.auto_delete_score} hint={t('Harus lebih tinggi dari batas skor spam.', 'Must be higher than the spam score limit.')}>
              <RangeField ariaLabel={t('Skor hapus otomatis', 'Auto-delete score')} value={v.auto_delete_score} min={Math.min(100, v.threshold + 1)} max={100} onChange={(n) => form.setValue('auto_delete_score', n)} />
            </FormField>
          )}
        </div>
      </div>
      {target.source !== 'default' || target.custom ? (
        <p className="text-sm text-fg-muted">{t('Saat ini: ', 'Currently: ')}<strong className="font-semibold text-fg">{sourceLabel(target.source)}</strong></p>
      ) : (
        <p className="text-sm text-fg-muted">{t('Belum ada pengaturan khusus, memakai pengaturan bawaan sistem.', 'No custom setting yet, using the system default.')}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={form.submitting} disabled={!form.dirty}>{t('Simpan', 'Save')}</Button>
        {target.custom && <Button type="button" variant="outline" icon={RotateCcw} onClick={onReset}>{t('Kembalikan ke awal', 'Reset')}</Button>}
      </div>
    </form>
  );
}

function AddTargetDialog({ open, onOpenChange, onPick, known }: { open: boolean; onOpenChange: (v: boolean) => void; onPick: (v: string) => void; known: string[] }) {
  const form = useForm({ address: '' });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
      icon={MailCheck}
      title={t('Pengaturan untuk satu alamat', 'Settings for one address')}
      description={t('Pilih alamat email atau domain yang ingin diatur terpisah dari akun lainnya.', 'Pick an email address or domain that should have its own settings.')}
      submitLabel={t('Lanjut', 'Continue')}
      onSubmit={form.handleSubmit(async (v) => {
        const a = v.address.trim().toLowerCase();
        if (!/^(@[a-z0-9.-]+\.[a-z]{2,}|[^@\s]+@[a-z0-9.-]+\.[a-z]{2,})$/.test(a)) {
          form.setError('address', { id: 'Isi alamat lengkap (info@domain.id) atau domain dengan awalan @ (@domain.id)', en: 'Enter a full address (info@domain.id) or a domain starting with @ (@domain.id)' });
          return;
        }
        if (known.length && !known.includes(a)) {
          form.setError('address', { id: 'Alamat atau domain ini bukan milik akun hosting ini. Pilih domain atau kotak surat yang ada di akun Anda.', en: 'This address or domain does not belong to this hosting account. Pick a domain or mailbox of your account.' });
          return;
        }
        onPick(a);
        onOpenChange(false);
        form.reset();
      })}
    >
      <FormField label={t('Alamat atau domain', 'Address or domain')} error={form.errors.address} hint={t('Contoh: info@domain.id atau @domain.id', 'Example: info@domain.id or @domain.id')} required>
        <Input autoFocus mono {...form.bind('address')} />
      </FormField>
    </FormDialog>
  );
}

// ------------------------------------------------------------------ allow / block lists
function ListsTab({ base, overview }: { base: string; overview: SpamOverview }) {
  const [kind, setKind] = useState('all');
  const list = useListQuery<SpamListRow>(`${base}/lists`, { perPage: 20, kind: 'all' });
  const [open, setOpen] = useState<'allow' | 'deny' | null>(null);
  const del = useApiMutation<SpamListRow>({
    method: 'DELETE', url: (r) => `${base}/lists/${r.id}`, invalidate: [base],
    success: { id: 'Berhasil menghapus dari daftar', en: 'Removed from the list' },
  });
  const total = overview.lists.allow + overview.lists.deny;
  const columns: Column<SpamListRow>[] = [
    { key: 'pattern', header: t('Pengirim', 'Sender'), primary: true, render: (r) => <span className="break-all font-mono text-[13px] font-medium">{r.pattern}</span> },
    {
      key: 'kind', header: t('Tindakan', 'Action'),
      render: (r) => <Badge tone={r.kind === 'allow' ? 'success' : 'danger'} icon={r.kind === 'allow' ? UserRoundCheck : Ban}>{r.kind === 'allow' ? t('Selalu izinkan', 'Always allow') : t('Selalu blokir', 'Always block')}</Badge>,
    },
    { key: 'note', header: t('Catatan', 'Note'), hideBelowLg: true, render: (r) => r.note || <span className="text-fg-subtle">—</span> },
    { key: 'created_at', header: t('Ditambahkan', 'Added'), hideBelowLg: true, render: (r) => formatDate(r.created_at) },
  ];
  return (
    <div className="grid gap-4">
      <Alert tone="info" title={t('Cara kerjanya', 'How it works')}>
        {t('Alamat di daftar izin selalu lolos, walaupun terlihat seperti spam, dan menang atas daftar blokir. Daftar blokir menolak pengirim itu. Anda bisa memakai alamat lengkap (budi@example.com) atau seluruh domain (@example.com).', 'Senders on the allow list always get through, even if they look like spam, and beat the block list. The block list rejects that sender. Use a full address (budi@example.com) or a whole domain (@example.com).')}
      </Alert>
      <UsageMeter compact label={t('Entri daftar', 'List entries')} value={total} limit={overview.limits.list_max} unit="count" />
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari alamat atau domain…', 'Search address or domain…')}
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-40">
              <Select
                aria-label={t('Jenis daftar', 'List type')}
                value={kind}
                onChange={(e) => { setKind(e.target.value); list.setParams({ kind: e.target.value }); }}
                options={[
                  { value: 'all', label: t('Semua daftar', 'All lists') },
                  { value: 'allow', label: t(`Izinkan (${overview.lists.allow})`, `Allow (${overview.lists.allow})`) },
                  { value: 'deny', label: t(`Blokir (${overview.lists.deny})`, `Block (${overview.lists.deny})`) },
                ]}
              />
            </div>
            <Button variant="outline" size="sm" icon={Ban} onClick={() => setOpen('deny')}>{t('Blokir pengirim', 'Block sender')}</Button>
            <Button size="sm" icon={Plus} onClick={() => setOpen('allow')}>{t('Izinkan pengirim', 'Allow sender')}</Button>
          </div>
        }
        rowActions={(r) => [{
          label: t('Hapus dari daftar', 'Remove from list'), icon: Trash2, danger: true,
          onSelect: () => void confirm({
            title: t(`Hapus ${r.pattern} dari daftar?`, `Remove ${r.pattern} from the list?`),
            description: r.kind === 'allow' ? t('Email dari pengirim ini akan disaring seperti biasa lagi.', 'Mail from this sender will be filtered normally again.') : t('Pengirim ini tidak lagi diblokir otomatis.', 'This sender is no longer blocked automatically.'),
            danger: true, confirmLabel: t('Hapus', 'Remove'), onConfirm: () => del.mutateAsync(r),
          }),
        }]}
        empty={{
          icon: UserRoundCheck,
          title: t('Belum ada pengirim di daftar', 'No senders on the lists yet'),
          description: t('Tambahkan teman, rekan, atau pelanggan ke daftar izin agar emailnya tidak pernah masuk spam. Tambahkan pengirim pengganggu ke daftar blokir.', 'Add friends, colleagues or customers to the allow list so their mail never lands in spam. Add annoying senders to the block list.'),
          action: <Button icon={Plus} onClick={() => setOpen('allow')}>{t('Izinkan pengirim', 'Allow sender')}</Button>,
        }}
      />
      <AddListDialog base={base} initialKind={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function AddListDialog({ base, initialKind, onClose }: { base: string; initialKind: 'allow' | 'deny' | null; onClose: () => void }) {
  return <AddListForm key={initialKind ?? 'closed'} base={base} initialKind={initialKind} onClose={onClose} />;
}

function AddListForm({ base, initialKind, onClose }: { base: string; initialKind: 'allow' | 'deny' | null; onClose: () => void }) {
  const form = useForm({ kind: initialKind ?? 'allow', patterns: '', note: '' });
  const add = useApiMutation<Record<string, unknown>, { skipped?: string[]; existing?: boolean; items?: unknown[] }>({
    url: `${base}/lists`, invalidate: [base], errorToast: false,
    success: (res) => {
      if (res.existing) return { id: 'Pengirim ini sudah ada di daftar', en: 'This sender is already on the list' };
      if (res.skipped?.length) return { id: `Berhasil menambahkan (${res.skipped.length} dilewati karena sudah ada)`, en: `Added successfully (${res.skipped.length} skipped as duplicates)` };
      return { id: 'Berhasil menambahkan ke daftar', en: 'Added to the list' };
    },
  });
  const allow = form.values.kind === 'allow';
  return (
    <FormDialog
      open={!!initialKind}
      onOpenChange={(v) => !v && onClose()}
      icon={allow ? UserRoundCheck : Ban}
      title={allow ? t('Izinkan pengirim', 'Allow sender') : t('Blokir pengirim', 'Block sender')}
      submitLabel={t('Tambahkan', 'Add')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const patterns = splitList(v.patterns);
        if (!patterns.length) { form.setError('patterns', { id: 'Isi minimal satu alamat atau domain', en: 'Enter at least one address or domain' }); return; }
        if (patterns.length > 50) { form.setError('patterns', { id: `Maksimal 50 sekaligus (Anda mengisi ${patterns.length})`, en: `At most 50 at once (you entered ${patterns.length})` }); return; }
        const bad = patterns.filter((p) => { const x = p.replace(/^\*?@/, ''); return !(EMAIL_RE.test(p) || DOMAIN_RE.test(x)); });
        if (bad.length) { form.setError('patterns', { id: `Format tidak valid: ${bad.slice(0, 3).join(', ')}. Pakai budi@example.com atau @example.com`, en: `Invalid format: ${bad.slice(0, 3).join(', ')}. Use budi@example.com or @example.com` }); return; }
        const note = v.note.trim() || undefined;
        const res = await inlineError(form, 'patterns', () => add.mutateAsync(patterns.length === 1 ? { kind: v.kind, pattern: patterns[0], note } : { kind: v.kind, patterns, note }));
        if (res === INLINE_FAILED) return;
        onClose();
      })}
    >
      <div className="grid gap-4">
        <RadioGroup
          value={form.values.kind}
          onValueChange={(k) => form.setValue('kind', k as 'allow' | 'deny')}
          variant="cards"
          columns={2}
          aria-label={t('Jenis daftar', 'List type')}
          options={[
            { value: 'allow', label: t('Izinkan', 'Allow'), description: t('Selalu lolos', 'Always gets through'), icon: UserRoundCheck },
            { value: 'deny', label: t('Blokir', 'Block'), description: t('Selalu ditolak', 'Always rejected'), icon: Ban },
          ]}
        />
        <FormField
          label={t('Alamat atau domain', 'Addresses or domains')}
          hint={t('Satu per baris (maks. 50). Contoh: budi@example.com atau @example.com', 'One per line (max. 50). Example: budi@example.com or @example.com')}
          error={form.errors.patterns || form.errors.pattern}
          required
        >
          <Textarea rows={4} mono autoFocus {...form.bind('patterns')} />
        </FormField>
        <FormField label={t('Catatan', 'Note')} optional error={form.errors.note}>
          <Input {...form.bind('note')} placeholder={t('Mis. pelanggan tetap', 'e.g. regular customer')} />
        </FormField>
      </div>
    </FormDialog>
  );
}

// ------------------------------------------------------------------ test
interface TestResult { outcome: 'disabled' | 'allowed' | 'blocked' | 'filtered'; message: Msg; list_match: { kind: string; pattern: string } | null; settings: SpamValues }
function TestTab({ base }: { base: string }) {
  const form = useForm({ sender: '', recipient: '' });
  const [result, setResult] = useState<TestResult | null>(null);
  const run = useApiMutation<{ sender: string; recipient?: string }, TestResult>({ url: `${base}/test`, errorToast: false });
  const tone = result ? ({ disabled: 'info', allowed: 'success', blocked: 'danger', filtered: 'warning' } as const)[result.outcome] : 'info';
  return (
    <div className="grid max-w-2xl gap-4">
      <Card>
        <CardHeader title={t('Uji pengirim', 'Test a sender')} description={t('Lihat apa yang terjadi pada email dari alamat tertentu tanpa mengirim apa pun.', 'See what happens to mail from an address without sending anything.')} />
        <CardContent>
          <form noValidate
            className="grid gap-4"
            onSubmit={form.handleSubmit(async (v) => {
              const sender = v.sender.trim().toLowerCase();
              const recipient = v.recipient.trim().toLowerCase();
              if (!EMAIL_RE.test(sender) && !DOMAIN_RE.test(sender.replace(/^@/, ''))) {
                form.setError('sender', { id: 'Isi alamat email pengirim, contoh budi@example.com', en: 'Enter the sender address, e.g. budi@example.com' });
                return;
              }
              if (recipient && !EMAIL_RE.test(recipient)) {
                form.setError('recipient', { id: 'Isi alamat email lengkap, contoh info@domain.id', en: 'Enter a full email address, e.g. info@domain.id' });
                return;
              }
              const res = await inlineError(form, 'sender', () => run.mutateAsync({ sender, recipient: recipient || undefined }));
              if (res !== INLINE_FAILED) setResult(res);
            })}
          >
            <FormField label={t('Alamat pengirim', 'Sender address')} error={form.errors.sender} required>
              <Input mono placeholder="budi@example.com" {...form.bind('sender')} />
            </FormField>
            <FormField label={t('Dikirim ke', 'Sent to')} optional hint={t('Kosongkan untuk memakai pengaturan seluruh akun.', 'Leave empty to use the whole-account settings.')} error={form.errors.recipient}>
              <Input mono placeholder="info@domain.id" {...form.bind('recipient')} />
            </FormField>
            <div><Button type="submit" icon={FlaskConical} loading={form.submitting}>{t('Uji sekarang', 'Run test')}</Button></div>
          </form>
        </CardContent>
      </Card>
      {result && (
        <Alert tone={tone} title={tm(result.message)}>
          {result.list_match && <p>{t(`Cocok dengan daftar ${result.list_match.kind === 'allow' ? 'izin' : 'blokir'}: `, `Matches the ${result.list_match.kind === 'allow' ? 'allow' : 'block'} list entry: `)}<code className="font-mono">{result.list_match.pattern}</code></p>}
          {result.outcome === 'filtered' && <p>{t(`Email diberi skor dan disaring pada batas ${result.settings.threshold}.`, `Mail is scored and filtered at a limit of ${result.settings.threshold}.`)}</p>}
        </Alert>
      )}
    </div>
  );
}
