import { ServerCog } from 'lucide-react';
import { useEffect } from 'react';
import { Alert, ErrorState, FormField, Input, PageHeader, PageLoader, PasswordInput, SaveBar, Section, SectionStack, Select, Switch } from '@/components/ui';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';

interface Settings {
  provider: string;
  account_email: string;
  key_type: string;
  renew_days_before: number;
  expiring_days: number;
  notify_days: number[];
  autossl_enabled: boolean;
  include_www: boolean;
  include_mail: boolean;
  issue_new_domains: boolean;
  max_issue_per_run: number;
  zerossl_eab_kid: string;
  has_zerossl_eab_hmac: boolean;
  panel_hostname: string;
  mail_hostname: string;
  providers: { key: string; label: string; server: string; trusted: boolean }[];
  key_types: string[];
  state: { last_run_at: string | null; last_run_summary: any; registered: string[] };
}

const BASE64_RE = /^[A-Za-z0-9_+/=][A-Za-z0-9_\-+/=]*$/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;

function toForm(s: Settings) {
  return {
    provider: s.provider,
    account_email: s.account_email ?? '',
    key_type: s.key_type,
    renew_days_before: s.renew_days_before,
    expiring_days: s.expiring_days,
    notify_days: (s.notify_days ?? []).join(', '),
    autossl_enabled: s.autossl_enabled,
    include_www: s.include_www,
    include_mail: s.include_mail,
    issue_new_domains: s.issue_new_domains,
    max_issue_per_run: s.max_issue_per_run,
    zerossl_eab_kid: s.zerossl_eab_kid ?? '',
    zerossl_eab_hmac: '',
    panel_hostname: s.panel_hostname ?? '',
    mail_hostname: s.mail_hostname ?? '',
  };
}

const keyTypeLabel = (k: string) => ({ 'ec-256': 'ECDSA P-256 (' + t('disarankan', 'recommended') + ')', 'ec-384': 'ECDSA P-384', 'rsa-2048': 'RSA 2048', 'rsa-4096': 'RSA 4096' })[k] ?? k;

export default function AdminSettings() {
  const q = useApi<Settings>('/api/admin/ssl/settings');
  const form = useForm(
    q.data ? toForm(q.data) : toForm({ provider: 'letsencrypt', account_email: '', key_type: 'ec-256', renew_days_before: 30, expiring_days: 14, notify_days: [14, 7, 3, 1], autossl_enabled: true, include_www: true, include_mail: false, issue_new_domains: true, max_issue_per_run: 25, zerossl_eab_kid: '', has_zerossl_eab_hmac: false, panel_hostname: '', mail_hostname: '', providers: [], key_types: [], state: { last_run_at: null, last_run_summary: null, registered: [] } }),
    {
      validate: (v) => {
        const days = parseDays(v.notify_days);
        return {
          account_email: v.account_email && !/^\S+@\S+\.\S+$/.test(v.account_email) && { id: 'Alamat email tidak valid', en: 'Invalid email address' },
          renew_days_before: (v.renew_days_before < 7 || v.renew_days_before > 60) && { id: 'Isi 7 sampai 60 hari', en: 'Enter 7 to 60 days' },
          expiring_days: (v.expiring_days < 1 || v.expiring_days > 60) && { id: 'Isi 1 sampai 60 hari', en: 'Enter 1 to 60 days' },
          max_issue_per_run: (v.max_issue_per_run < 1 || v.max_issue_per_run > 500) && { id: 'Isi 1 sampai 500', en: 'Enter 1 to 500' },
          notify_days: days === null && { id: 'Isi angka 0-90 dipisah koma, contoh 14, 7, 3, 1', en: 'Enter numbers 0-90 separated by commas, e.g. 14, 7, 3, 1' },
          zerossl_eab_hmac: v.zerossl_eab_hmac && !BASE64_RE.test(v.zerossl_eab_hmac) && { id: 'Karakter tidak valid atau diawali "-"', en: 'Invalid characters or starts with "-"' },
          panel_hostname: v.panel_hostname && !HOST_RE.test(v.panel_hostname) && { id: 'Isi nama host biasa, tanpa https:// atau *.', en: 'Enter a plain host name, no https:// or *.' },
          mail_hostname: v.mail_hostname && !HOST_RE.test(v.mail_hostname) && { id: 'Isi nama host biasa, tanpa https:// atau *.', en: 'Enter a plain host name, no https:// or *.' },
        };
      },
    },
  );
  useEffect(() => {
    if (q.data) form.reset(toForm(q.data));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data]);

  const save = useApiMutation<Record<string, unknown>, Settings>({
    method: 'PUT',
    url: '/api/admin/ssl/settings',
    invalidate: ['/api/admin/ssl'],
    errorToast: false,
    success: { id: 'Berhasil menyimpan pengaturan SSL', en: 'SSL settings saved' },
  });

  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const s = q.data;
  const v = form.values;
  const provider = s.providers.find((p) => p.key === v.provider);
  const registrationChanged = v.provider !== s.provider || v.account_email !== (s.account_email ?? '') || v.zerossl_eab_kid !== (s.zerossl_eab_kid ?? '') || v.zerossl_eab_hmac !== '';

  const submit = form.handleSubmit(async (val) => {
    const body: Record<string, unknown> = {
      provider: val.provider,
      account_email: val.account_email.trim(),
      key_type: val.key_type,
      renew_days_before: Number(val.renew_days_before),
      expiring_days: Number(val.expiring_days),
      notify_days: parseDays(val.notify_days) ?? [],
      autossl_enabled: val.autossl_enabled,
      include_www: val.include_www,
      include_mail: val.include_mail,
      issue_new_domains: val.issue_new_domains,
      max_issue_per_run: Number(val.max_issue_per_run),
      panel_hostname: val.panel_hostname.trim(),
      mail_hostname: val.mail_hostname.trim(),
    };
    if (val.provider === 'zerossl') {
      body.zerossl_eab_kid = val.zerossl_eab_kid.trim();
      if (val.zerossl_eab_hmac.trim()) body.zerossl_eab_hmac = val.zerossl_eab_hmac.trim();
    }
    await save.mutateAsync(body);
  });

  return (
    <div className="grid gap-6 pb-20">
      <PageHeader
        icon={ServerCog}
        title={t('Pengaturan AutoSSL', 'AutoSSL Settings')}
        description={t('Atur penyedia sertifikat, jadwal perpanjangan dan pengingat kedaluwarsa untuk seluruh server.', 'Choose the certificate provider, renewal schedule and expiry reminders for the whole server.')}
        back={{ to: adminPath('ssl'), label: 'SSL/TLS' }}
      />
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="grid gap-6">
        <SectionStack>
          <Section title={t('Penyedia sertifikat', 'Certificate provider')} description={t('Dari mana sertifikat gratis diterbitkan. Ganti penyedia atau email akan mendaftarkan ulang akun ACME otomatis.', 'Where free certificates come from. Changing provider or email re-registers the ACME account automatically.')}>
            <div className="grid gap-4">
              <Switch label={t('AutoSSL aktif', 'AutoSSL enabled')} description={t('Mati = tidak ada sertifikat baru yang diterbitkan atau diperpanjang otomatis.', 'Off = no certificates are issued or renewed automatically.')} {...form.bindCheck('autossl_enabled')} />
              <FormField label={t('Penyedia', 'Provider')} error={form.errors.provider}>
                <Select value={v.provider} onChange={(e) => form.setValue('provider', e.target.value)} options={s.providers.map((p) => ({ value: p.key, label: p.label }))} />
              </FormField>
              {provider && !provider.trusted && (
                <Alert tone="warning" title={t('Sertifikat tidak dipercaya browser', 'Certificates are not trusted by browsers')}>
                  {t('Penyedia staging dipakai untuk uji coba: pengunjung akan melihat peringatan keamanan. Kembali ke Let\'s Encrypt untuk produksi.', "The staging provider is for testing: visitors will see a security warning. Switch back to Let's Encrypt for production.")}
                </Alert>
              )}
              <FormField label={t('Email akun ACME', 'ACME account email')} hint={t('Penyedia mengirim peringatan kedaluwarsa ke alamat ini.', 'The provider sends expiry warnings to this address.')} error={form.errors.account_email} optional>
                <Input type="email" placeholder="ssl@perusahaan.id" {...form.bind('account_email')} />
              </FormField>
              <FormField label={t('Jenis kunci', 'Key type')} hint={t('ECDSA lebih cepat dan ringan; RSA untuk perangkat lama.', 'ECDSA is faster and lighter; RSA for old devices.')} error={form.errors.key_type}>
                <Select value={v.key_type} onChange={(e) => form.setValue('key_type', e.target.value)} options={(s.key_types.length ? s.key_types : ['ec-256', 'ec-384', 'rsa-2048', 'rsa-4096']).map((k) => ({ value: k, label: keyTypeLabel(k) }))} />
              </FormField>
              {v.provider === 'zerossl' && (
                <div className="grid gap-4 rounded-lg border border-line p-4">
                  <p className="text-sm text-fg-muted">{t('ZeroSSL membutuhkan kredensial EAB dari dashboard ZeroSSL Anda.', 'ZeroSSL needs EAB credentials from your ZeroSSL dashboard.')}</p>
                  <FormField label="EAB KID" error={form.errors.zerossl_eab_kid}><Input mono {...form.bind('zerossl_eab_kid')} /></FormField>
                  <FormField label="EAB HMAC key" hint={s.has_zerossl_eab_hmac ? t('Sudah tersimpan. Isi hanya untuk menggantinya.', 'Already saved. Fill in only to replace it.') : t('Isi bersama KID.', 'Fill in together with the KID.')} error={form.errors.zerossl_eab_hmac}>
                    <PasswordInput autoComplete="off" placeholder={s.has_zerossl_eab_hmac ? '••••••••••••' : ''} {...form.bind('zerossl_eab_hmac')} />
                  </FormField>
                </div>
              )}
              {registrationChanged && (
                <Alert tone="info">{t('Perubahan ini membuat acme.sh mendaftarkan akun ACME lagi pada penerbitan berikutnya.', 'This change makes acme.sh register the ACME account again on the next issue.')}</Alert>
              )}
            </div>
          </Section>

          <Section title={t('Jadwal & cakupan', 'Schedule & coverage')} description={t('Siklus berjalan otomatis setiap hari. Atur kapan perpanjangan dimulai dan nama apa saja yang ikut dicakup.', 'The cycle runs daily. Set when renewal starts and which names are covered.')}>
            <div className="grid gap-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label={t('Perpanjang sebelum', 'Renew before')} hint={t('Perpanjang saat sisa masa berlaku sebanyak ini.', 'Renew when this many days remain.')} error={form.errors.renew_days_before}>
                  <Input type="number" min={7} max={60} suffix={t('hari', 'days')} {...form.bind('renew_days_before')} />
                </FormField>
                <FormField label={t('Tandai "segera berakhir"', 'Mark as "expiring soon"')} hint={t('Status kuning di daftar sertifikat.', 'Yellow status in certificate lists.')} error={form.errors.expiring_days}>
                  <Input type="number" min={1} max={60} suffix={t('hari', 'days')} {...form.bind('expiring_days')} />
                </FormField>
                <FormField label={t('Maksimal penerbitan per siklus', 'Max issues per cycle')} hint={t('Menjaga batas rate limit penyedia.', "Keeps within the provider's rate limits.")} error={form.errors.max_issue_per_run}>
                  <Input type="number" min={1} max={500} {...form.bind('max_issue_per_run')} />
                </FormField>
                <FormField label={t('Kirim pengingat pada', 'Send reminders at')} hint={t('Sisa hari, dipisah koma.', 'Days left, comma separated.')} error={form.errors.notify_days}>
                  <Input suffix={t('hari', 'days')} placeholder="14, 7, 3, 1" {...form.bind('notify_days')} />
                </FormField>
              </div>
              <Switch label={t('Terbitkan otomatis untuk domain baru', 'Issue automatically for new domains')} description={t('Dijalankan 3 menit setelah domain dibuat, setelah DNS dicek.', 'Runs 3 minutes after the domain is created, once DNS is checked.')} {...form.bindCheck('issue_new_domains')} />
              <Switch label={t('Sertakan www.', 'Include www.')} description={t('Tambahkan www.domain (tidak untuk subdomain).', 'Add www.domain (not for subdomains).')} {...form.bindCheck('include_www')} />
              <Switch label={t('Sertakan mail.', 'Include mail.')} description={t('Tambahkan mail.domain agar email aman lewat nama domain pelanggan.', "Add mail.domain so mail is secured under the customer's domain.")} {...form.bindCheck('include_mail')} />
            </div>
          </Section>

          <Section title={t('Nama host layanan', 'Service host names')} description={t('Dipakai untuk sertifikat panel dan email. Kosong = nama host server.', 'Used for panel and mail certificates. Empty = the server host name.')}>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={t('Host panel', 'Panel host')} error={form.errors.panel_hostname} optional><Input mono placeholder="panel.perusahaan.id" {...form.bind('panel_hostname')} /></FormField>
              <FormField label={t('Host email', 'Mail host')} error={form.errors.mail_hostname} optional><Input mono placeholder="mail.perusahaan.id" {...form.bind('mail_hostname')} /></FormField>
            </div>
          </Section>
        </SectionStack>
        <SaveBar dirty={form.dirty} saving={form.submitting} onSave={() => void submit()} onReset={() => form.reset(toForm(s))} />
      </form>
    </div>
  );
}

/** "14, 7, 3" -> [14,7,3]; null when invalid. */
function parseDays(text: string): number[] | null {
  const parts = text.split(/[,\s]+/).filter(Boolean);
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 90)) return null;
  return [...new Set(nums)].sort((a, b) => b - a);
}
