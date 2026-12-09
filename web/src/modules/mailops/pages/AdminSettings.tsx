import { Plus, RotateCcw, SlidersHorizontal, Trash2 } from 'lucide-react';
import {
  Alert, Button, ErrorState, FormField, IconButton, Input, PageHeader, PageLoader, PasswordInput, SaveBar, Section, SectionStack, Select, Switch, confirm,
} from '@/components/ui';
import { t, tm, type Msg } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { DOMAIN_RE, RangeField, outOfRange } from '../components/common';

interface Rbl { name: string; host: string; enabled: boolean; weight: number }
interface MailSettings {
  greylisting: boolean; greylist_score: number; add_header_score: number; reject_score: number;
  rbls: Rbl[];
  max_message_size_mb: number; queue_lifetime_days: number;
  relay: { enabled: boolean; host: string; port: number; username: string; tls: 'encrypt' | 'may' | 'none'; has_password: boolean };
  auto_dkim: boolean; dkim_bits: number; dkim_grace_days: number; log_retention_days: number;
  defaults: Record<string, unknown>;
}
interface SettingsResponse { settings: MailSettings; applied: { error?: string | null } | null }

interface FormValues {
  greylisting: boolean; greylist_score: number; add_header_score: number; reject_score: number;
  rbls: Rbl[];
  max_message_size_mb: number; queue_lifetime_days: number;
  relay_enabled: boolean; relay_host: string; relay_port: number; relay_username: string; relay_tls: 'encrypt' | 'may' | 'none';
  relay_password: string; relay_remove_password: boolean;
  auto_dkim: boolean; dkim_bits: number; dkim_grace_days: number; log_retention_days: number;
}

function toForm(s: MailSettings): FormValues {
  return {
    greylisting: s.greylisting, greylist_score: s.greylist_score, add_header_score: s.add_header_score, reject_score: s.reject_score,
    rbls: s.rbls.map((r) => ({ ...r })),
    max_message_size_mb: s.max_message_size_mb, queue_lifetime_days: s.queue_lifetime_days,
    relay_enabled: s.relay.enabled, relay_host: s.relay.host, relay_port: s.relay.port, relay_username: s.relay.username, relay_tls: s.relay.tls,
    relay_password: '', relay_remove_password: false,
    auto_dkim: s.auto_dkim, dkim_bits: s.dkim_bits, dkim_grace_days: s.dkim_grace_days, log_retention_days: s.log_retention_days,
  };
}

/** Map API field names (relay.host, rbls.0.name) onto the flat form keys. */
function fieldError(errors: unknown, ...names: string[]): string | undefined {
  const e = errors as Record<string, unknown>;
  for (const n of names) {
    const key = Object.keys(e).find((k) => k === n || k.startsWith(`${n}.`) || k.startsWith(`${n}[`));
    if (key && e[key]) { const v = e[key]; return typeof v === 'string' ? v : tm(v as { id: string; en: string}); }
  }
  return undefined;
}

export default function AdminSettings() {
  const q = useApi<SettingsResponse>('/api/admin/mail/settings', { staleTime: 0 });
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <SettingsForm key={JSON.stringify(q.data.settings)} initial={q.data.settings} applied={q.data.applied} />;
}

const RBL_NAME_RE = /^[a-z0-9_]{2,30}$/;

function validate(v: FormValues): Partial<Record<keyof FormValues, Msg | string | false | undefined>> {
  const add = Number(v.add_header_score);
  const rblError = (() => {
    const names = new Set<string>();
    for (const [i, r] of v.rbls.entries()) {
      const n = i + 1;
      if (!RBL_NAME_RE.test(r.name.trim())) return { id: `Daftar ${n}: nama 2–30 karakter, hanya huruf kecil, angka dan garis bawah`, en: `List ${n}: name must be 2–30 lowercase letters, digits or underscores` };
      if (names.has(r.name.trim())) return { id: `Daftar ${n}: nama “${r.name.trim()}” sudah dipakai`, en: `List ${n}: the name “${r.name.trim()}” is already used` };
      names.add(r.name.trim());
      if (!DOMAIN_RE.test(r.host.trim())) return { id: `Daftar ${n}: host tidak valid, contoh zen.spamhaus.org`, en: `List ${n}: invalid host, e.g. zen.spamhaus.org` };
      if (outOfRange(r.weight, 0.1, 10, false)) return { id: `Daftar ${n}: bobot harus antara 0,1 dan 10`, en: `List ${n}: weight must be between 0.1 and 10` };
    }
    return undefined;
  })();
  return {
    add_header_score: outOfRange(v.add_header_score, 1, 100),
    reject_score: outOfRange(v.reject_score, 1, 100) || (Number(v.reject_score) <= add && { id: 'Harus lebih tinggi dari skor tanda spam', en: 'Must be higher than the spam flag score' }),
    greylist_score: v.greylisting && (outOfRange(v.greylist_score, 1, 100) || (Number(v.greylist_score) > add && { id: 'Tidak boleh lebih tinggi dari skor tanda spam', en: 'Cannot be higher than the spam flag score' })),
    rbls: rblError,
    max_message_size_mb: outOfRange(v.max_message_size_mb, 1, 512),
    queue_lifetime_days: outOfRange(v.queue_lifetime_days, 1, 30),
    dkim_grace_days: outOfRange(v.dkim_grace_days, 1, 90),
    log_retention_days: outOfRange(v.log_retention_days, 7, 365),
    relay_host: v.relay_enabled && !v.relay_host.trim() && { id: 'Isi host relay, contoh smtp.contoh.com', en: 'Enter the relay host, e.g. smtp.example.com' },
    relay_port: v.relay_enabled && outOfRange(v.relay_port, 1, 65535),
  };
}

function SettingsForm({ initial, applied }: { initial: MailSettings; applied: SettingsResponse['applied'] }) {
  const form = useForm<FormValues>(toForm(initial), { validate });
  const v = form.values;
  const save = useApiMutation<Record<string, unknown>, SettingsResponse>({
    method: 'PUT', url: '/api/admin/mail/settings', invalidate: ['/api/admin/mail'], errorToast: false,
    success: { id: 'Berhasil menyimpan pengaturan server email', en: 'Mail server settings saved successfully' },
  });

  const submit = form.handleSubmit(async (x) => {
    const relay: Record<string, unknown> = { enabled: x.relay_enabled, host: x.relay_host.trim(), port: Number(x.relay_port), username: x.relay_username.trim(), tls: x.relay_tls };
    if (x.relay_remove_password) relay.password = null;
    else if (x.relay_password) relay.password = x.relay_password;
    // The server always requires greylist_score <= add_header_score; keep it valid while greylisting is off.
    const greylistScore = x.greylisting ? Number(x.greylist_score) : Math.min(Number(x.greylist_score), Number(x.add_header_score));
    const res = await save.mutateAsync({
      greylisting: x.greylisting, greylist_score: greylistScore, add_header_score: Number(x.add_header_score), reject_score: Number(x.reject_score),
      rbls: x.rbls.map((r) => ({ name: r.name.trim(), host: r.host.trim(), enabled: r.enabled, weight: Number(r.weight) })),
      max_message_size_mb: Number(x.max_message_size_mb), queue_lifetime_days: Number(x.queue_lifetime_days),
      relay,
      auto_dkim: x.auto_dkim, dkim_bits: Number(x.dkim_bits), dkim_grace_days: Number(x.dkim_grace_days), log_retention_days: Number(x.log_retention_days),
    });
    form.reset(toForm(res.settings));
  });

  const setRbl = (i: number, patch: Partial<Rbl>) => form.setValue('rbls', v.rbls.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const resetDefaults = async () => {
    const d = initial.defaults as unknown as Partial<MailSettings> | undefined;
    if (!d) return;
    const ok = await confirm({
      title: t('Kembalikan ke pengaturan bawaan?', 'Restore the factory settings?'),
      description: t('Isian di halaman ini diganti nilai bawaan. Belum disimpan sampai Anda menekan “Simpan”.', 'The fields on this page are replaced by the factory values. Nothing is saved until you press “Save”.'),
      confirmLabel: t('Kembalikan', 'Restore'),
    });
    if (ok) form.setValues(toForm({ ...initial, ...d, relay: { ...initial.relay, ...(d.relay ?? {}) } } as MailSettings));
  };

  return (
    <div className="grid gap-6 pb-24">
      <PageHeader
        icon={SlidersHorizontal}
        title={t('Pengaturan server email', 'Mail server settings')}
        description={t('Atur seberapa ketat spam disaring, ukuran email, lama antrean dan relay pengiriman. Perubahan langsung diterapkan; jika gagal, pengaturan lama dipulihkan otomatis.', 'Set how strict the spam filter is, message size, queue lifetime and the sending relay. Changes apply right away; if they fail the old settings are restored automatically.')}
        actions={<Button variant="outline" icon={RotateCcw} onClick={() => void resetDefaults()}>{t('Pengaturan bawaan', 'Factory defaults')}</Button>}
      />
      {applied?.error && <Alert tone="warning" title={t('Penerapan terakhir gagal', 'The last apply failed')}>{applied.error}</Alert>}

      <SectionStack>
        <Section title={t('Skor spam', 'Spam scores')} description={t('Setiap email diberi skor. Semakin tinggi skornya, semakin mirip spam. Angka ini berlaku untuk seluruh server.', 'Every message gets a score. The higher the score, the more it looks like spam. These numbers apply server-wide.')}>
          <div className="grid gap-5">
            <FormField label={t('Tandai sebagai spam mulai skor', 'Mark as spam from score')} hint={t('Email di atas skor ini diberi tanda spam dan dipindah ke folder Junk.', 'Messages above this score are flagged as spam and moved to Junk.')} error={form.errors.add_header_score}>
              <RangeField value={Number(v.add_header_score)} min={1} max={100} onChange={(n) => form.setValue('add_header_score', n)} ariaLabel={t('Skor tanda spam', 'Spam flag score')} />
            </FormField>
            <FormField label={t('Tolak langsung mulai skor', 'Reject outright from score')} hint={t('Harus lebih besar dari skor tanda spam. Email ini ditolak dan tidak sampai ke kotak surat.', 'Must be higher than the flag score. These messages are rejected and never reach the mailbox.')} error={form.errors.reject_score}>
              <RangeField value={Number(v.reject_score)} min={1} max={100} onChange={(n) => form.setValue('reject_score', n)} ariaLabel={t('Skor tolak', 'Reject score')} />
            </FormField>
            <Switch {...form.bindCheck('greylisting')} label="Greylisting" description={t('Menunda email dari pengirim yang belum dikenal beberapa menit. Efektif melawan spam, tetapi email pertama bisa terlambat.', 'Delays mail from unknown senders for a few minutes. Effective against spam, but a first message may arrive late.')} />
            {v.greylisting && (
              <FormField label={t('Mulai tunda dari skor', 'Start delaying from score')} hint={t('Tidak boleh melebihi skor tanda spam.', 'Cannot exceed the flag score.')} error={form.errors.greylist_score}>
                <RangeField value={Number(v.greylist_score)} min={1} max={100} onChange={(n) => form.setValue('greylist_score', n)} ariaLabel={t('Skor greylisting', 'Greylist score')} />
              </FormField>
            )}
          </div>
        </Section>

        <Section
          title={t('Daftar blokir (RBL)', 'Blocklists (RBL)')}
          description={t('Layanan publik yang mencatat server pengirim spam. Bobot menentukan seberapa besar pengaruhnya pada skor.', 'Public services that list spam-sending servers. The weight sets how much each one adds to the score.')}
          actions={<Button size="sm" variant="outline" icon={Plus} disabled={v.rbls.length >= 20} onClick={() => form.setValue('rbls', [...v.rbls, { name: '', host: '', enabled: true, weight: 1 }])}>{t('Tambah daftar', 'Add list')}</Button>}
        >
          <div className="grid gap-3">
            {v.rbls.length === 0 && <p className="text-sm text-fg-subtle">{t('Belum ada daftar blokir. Tambahkan satu untuk memperkuat penyaringan.', 'No blocklists yet. Add one to strengthen filtering.')}</p>}
            {v.rbls.map((r, i) => (
              <div key={i} className="grid items-end gap-3 rounded-lg border border-line bg-surface-2 p-3 sm:grid-cols-[1fr_1.4fr_6rem_auto_auto]">
                <FormField label={t('Nama', 'Name')} htmlFor={`rbl-name-${i}`}><Input id={`rbl-name-${i}`} mono value={r.name} placeholder="spamhaus_zen" onChange={(e) => setRbl(i, { name: e.target.value })} /></FormField>
                <FormField label="Host" htmlFor={`rbl-host-${i}`}><Input id={`rbl-host-${i}`} mono value={r.host} placeholder="zen.spamhaus.org" onChange={(e) => setRbl(i, { host: e.target.value })} /></FormField>
                <FormField label={t('Bobot', 'Weight')} htmlFor={`rbl-w-${i}`}><Input id={`rbl-w-${i}`} type="number" step="0.1" min={0.1} max={10} value={r.weight} onChange={(e) => setRbl(i, { weight: Number(e.target.value) })} /></FormField>
                <Switch checked={r.enabled} onCheckedChange={(c) => setRbl(i, { enabled: c })} label={t('Aktif', 'On')} />
                <IconButton icon={Trash2} label={t('Hapus daftar ini', 'Remove this list')} variant="ghost" onClick={() => form.setValue('rbls', v.rbls.filter((_, n) => n !== i))} />
              </div>
            ))}
            {fieldError(form.errors, 'rbls') && <p role="alert" className="text-sm font-medium text-danger">{fieldError(form.errors, 'rbls')}</p>}
          </div>
        </Section>

        <Section title={t('Batas email', 'Message limits')} description={t('Ukuran maksimum email dan berapa lama email yang gagal terkirim dicoba ulang sebelum dikembalikan ke pengirim.', 'The maximum message size and how long undeliverable mail is retried before it bounces back to the sender.')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('Ukuran email maksimum', 'Maximum message size')} hint={t('1 sampai 512 MB. Lampiran ikut dihitung.', '1 to 512 MB. Attachments count.')} error={form.errors.max_message_size_mb}>
              <Input type="number" min={1} max={512} suffix="MB" {...form.bind('max_message_size_mb')} />
            </FormField>
            <FormField label={t('Coba kirim ulang selama', 'Keep retrying for')} hint={t('1 sampai 30 hari.', '1 to 30 days.')} error={form.errors.queue_lifetime_days}>
              <Input type="number" min={1} max={30} suffix={t('hari', 'days')} {...form.bind('queue_lifetime_days')} />
            </FormField>
          </div>
        </Section>

        <Section title="DKIM" description={t('Domain baru otomatis mendapat DKIM, SPF dan DMARC agar emailnya tidak masuk spam.', 'New domains automatically get DKIM, SPF and DMARC so their mail does not land in spam.')}>
          <div className="grid gap-4">
            <Switch {...form.bindCheck('auto_dkim')} label={t('Siapkan DKIM otomatis untuk domain baru', 'Set up DKIM automatically for new domains')} />
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={t('Panjang kunci bawaan', 'Default key length')} error={form.errors.dkim_bits}>
                <Select value={String(v.dkim_bits)} onChange={(e) => form.setValue('dkim_bits', Number(e.target.value))} options={[{ value: '1024', label: '1024 bit' }, { value: '2048', label: t('2048 bit (disarankan)', '2048 bit (recommended)') }, { value: '4096', label: '4096 bit' }]} />
              </FormField>
              <FormField label={t('Kunci lama dipertahankan', 'Keep old keys for')} hint={t('1 sampai 90 hari. Setelah kunci diputar, kunci lama dihapus setelah masa ini.', '1 to 90 days. After a key rotation the old key is removed after this period.')} error={form.errors.dkim_grace_days}>
                <Input type="number" min={1} max={90} suffix={t('hari', 'days')} {...form.bind('dkim_grace_days')} />
              </FormField>
            </div>
          </div>
        </Section>

        <Section title={t('Relay pengiriman (smarthost)', 'Sending relay (smarthost)')} description={t('Kirim semua email keluar lewat layanan lain, misalnya jika IP server diblokir atau port 25 ditutup penyedia.', 'Send all outgoing mail through another service, for example when the server IP is blocked or port 25 is closed.')}>
          <div className="grid gap-4">
            <Switch {...form.bindCheck('relay_enabled')} label={t('Pakai relay', 'Use a relay')} />
            {v.relay_enabled && (
              <>
                <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
                  <FormField label="Host" required error={fieldError(form.errors, 'relay.host', 'relay_host')}><Input mono placeholder="smtp.contoh.com" {...form.bind('relay_host')} /></FormField>
                  <FormField label="Port" error={fieldError(form.errors, 'relay.port', 'relay_port')}><Input type="number" min={1} max={65535} {...form.bind('relay_port')} /></FormField>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label={t('Nama pengguna', 'Username')} optional error={fieldError(form.errors, 'relay.username', 'relay_username')}><Input autoComplete="off" {...form.bind('relay_username')} /></FormField>
                  <FormField
                    label={t('Kata sandi', 'Password')}
                    optional
                    hint={initial.relay.has_password ? t('Sudah tersimpan. Isi hanya jika ingin menggantinya.', 'Already saved. Fill in only to replace it.') : undefined}
                    error={fieldError(form.errors, 'relay.password', 'relay_password')}
                  >
                    <PasswordInput autoComplete="new-password" value={v.relay_password} onValueChange={(x) => form.setValue('relay_password', x)} disabled={v.relay_remove_password} />
                  </FormField>
                </div>
                {initial.relay.has_password && (
                  <Switch checked={v.relay_remove_password} onCheckedChange={(c) => form.setValue('relay_remove_password', c)} label={t('Hapus kata sandi tersimpan', 'Remove the saved password')} />
                )}
                <FormField label={t('Enkripsi', 'Encryption')} error={fieldError(form.errors, 'relay.tls', 'relay_tls')}>
                  <Select
                    value={v.relay_tls}
                    onChange={(e) => form.setValue('relay_tls', e.target.value as FormValues['relay_tls'])}
                    options={[
                      { value: 'encrypt', label: t('Wajib terenkripsi (disarankan)', 'Always encrypted (recommended)') },
                      { value: 'may', label: t('Terenkripsi jika tersedia', 'Encrypted when available') },
                      { value: 'none', label: t('Tanpa enkripsi', 'No encryption') },
                    ]}
                  />
                </FormField>
              </>
            )}
          </div>
        </Section>

        <Section title={t('Riwayat pengiriman', 'Delivery history')} description={t('Berapa lama catatan pengiriman disimpan agar pelanggan bisa melacak emailnya.', 'How long delivery records are kept so customers can track their mail.')}>
          <div className="max-w-xs">
            <FormField label={t('Simpan selama', 'Keep for')} hint={t('7 sampai 365 hari.', '7 to 365 days.')} error={form.errors.log_retention_days}>
              <Input type="number" min={7} max={365} suffix={t('hari', 'days')} {...form.bind('log_retention_days')} />
            </FormField>
          </div>
        </Section>
      </SectionStack>

      <SaveBar dirty={form.dirty} saving={form.submitting} onReset={() => form.reset()} onSave={submit} />
    </div>
  );
}
