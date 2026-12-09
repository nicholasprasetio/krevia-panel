import { LogOut, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, confirm, ErrorState, FormField, Input, PageHeader, PageLoader, SaveBar, Section, SectionStack, Switch, Textarea } from '@/components/ui';
import { useMe } from '@/lib/auth';
import { formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { fe, API, range, type SecuritySettings } from '../api';

const URL_ = `${API}/settings/security`;
interface Values {
  min_password_length: number; login_max_attempts: number; lockout_minutes: number; require_2fa_staff: boolean; require_2fa_customers: boolean;
  session_ttl_hours: number; allow_password_reset: boolean; allowlist: string;
}
const pick = (s: SecuritySettings): Values => ({
  min_password_length: s.min_password_length, login_max_attempts: s.login_max_attempts, lockout_minutes: s.lockout_minutes,
  require_2fa_staff: s.require_2fa_staff, require_2fa_customers: s.require_2fa_customers, session_ttl_hours: s.session_ttl_hours,
  allow_password_reset: s.allow_password_reset, allowlist: s.admin_ip_allowlist.join('\n'),
});

export default function SecurityPolicy() {
  const q = useApi<SecuritySettings>(URL_);
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return q.data ? <SecurityForm data={q.data} /> : <PageLoader />;
}

function SecurityForm({ data }: { data: SecuritySettings }) {
  const me = useMe();
  const form = useForm<Values>(pick(data), {
    validate: (v) => ({
      min_password_length: range(v.min_password_length, 8, 64),
      session_ttl_hours: range(v.session_ttl_hours, 1, 720),
      login_max_attempts: range(v.login_max_attempts, 3, 50),
      lockout_minutes: range(v.lockout_minutes, 1, 1440),
    }),
  });
  const [result, setResult] = useState<SecuritySettings | null>(null);
  const save = useApiMutation<any, SecuritySettings>({ method: 'PUT', url: URL_, errorToast: false, invalidate: [URL_],
    success: { id: 'Berhasil menyimpan kebijakan keamanan', en: 'Security policy saved' } });
  const revoke = useApiMutation<{ include_self?: boolean; user_id?: number }, { ok: boolean; revoked: number }>({
    url: `${URL_}/revoke-sessions`, success: (r) => ({ id: `Berhasil mengeluarkan ${r.revoked} sesi`, en: `Signed out ${r.revoked} sessions` }) });
  const [userId, setUserId] = useState('');
  const v = form.values;
  const list = v.allowlist.split(/[\s,]+/).filter(Boolean);
  const hint = (k: string) => data.enforcement?.[k];
  const lockout = list.length > 0 && !list.includes(data.current_ip);

  const submit = form.handleSubmit(async (vals) => {
    // Turning on staff 2FA while the current user has none: the next request is answered with 403 two_factor_required
    // and the API client sends them straight to /account/security, so say so before saving.
    if (vals.require_2fa_staff && !data.require_2fa_staff && !me.user.totp_enabled) {
      const ok = await confirm({
        title: t('Aktifkan 2FA wajib untuk staf?', 'Require 2FA for staff?'),
        description: t('Akun Anda belum memakai verifikasi 2 langkah. Setelah disimpan, Anda akan langsung dialihkan ke halaman pendaftaran 2FA dan baru bisa memakai panel lagi setelah selesai mendaftar.',
          'Your account does not use two-factor authentication yet. Once saved, you will be sent to 2FA enrolment right away and cannot use the panel again until you finish setting it up.'),
        confirmLabel: t('Simpan dan daftarkan 2FA', 'Save and set up 2FA'),
      });
      if (!ok) return;
    }
    const { allowlist, ...rest } = vals;
    const res = await save.mutateAsync({ ...rest, admin_ip_allowlist: allowlist.split(/[\s,]+/).filter(Boolean) });
    setResult(res);
    form.reset(pick(res));
  });

  const doRevoke = async () => {
    const uid = userId.trim() ? Number(userId) : undefined;
    await confirm({
      title: uid ? t(`Keluarkan semua sesi pengguna #${uid}?`, `Sign out all sessions of user #${uid}?`) : t('Keluarkan semua sesi lain?', 'Sign out all other sessions?'),
      description: uid ? t('Pengguna itu harus login ulang di semua perangkat.', 'That user has to sign in again on every device.') : t('Semua pengguna harus login ulang, kecuali sesi Anda sendiri.', 'Everyone has to sign in again, except your own session.'),
      danger: true, confirmLabel: t('Keluarkan', 'Sign out'),
      onConfirm: () => revoke.mutateAsync(uid ? { user_id: uid } : {}),
    });
  };

  return (
    <div className="grid gap-6 pb-24">
      <PageHeader icon={ShieldCheck} title={t('Kebijakan keamanan', 'Security policy')} description={t('Aturan kata sandi, login, sesi, dan 2FA yang berlaku untuk seluruh panel.', 'Password, login, session and 2FA rules for the whole panel.')} />
      {result?.warnings?.map((w) => <Alert key={w} tone="warning">{w}</Alert>)}
      {result?.impact && (result.impact.staff_without_2fa > 0 || result.impact.customers_without_2fa > 0) && (
        <Alert tone="info" title={t('Dampak pengaturan 2FA', '2FA impact')}>
          {t(`${formatNumber(result.impact.staff_without_2fa)} staf dan ${formatNumber(result.impact.customers_without_2fa)} pelanggan belum mengaktifkan 2FA. Mereka akan diminta mengaktifkannya saat login berikutnya.`,
            `${formatNumber(result.impact.staff_without_2fa)} staff and ${formatNumber(result.impact.customers_without_2fa)} customers have no 2FA yet. They will be asked to set it up at the next sign-in.`)}
        </Alert>
      )}
      <SectionStack>
        <Section title={t('Kata sandi dan login', 'Passwords and sign-in')} description={t('Membatasi tebakan kata sandi dan memastikan kata sandi cukup panjang.', 'Limits password guessing and keeps passwords long enough.')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('Panjang kata sandi minimal', 'Minimum password length')} hint={hint('min_password_length') ?? '8 - 64'} error={fe(form.errors.min_password_length)}>
              <Input type="number" min={8} max={64} suffix={t('karakter', 'characters')} {...form.bind('min_password_length')} />
            </FormField>
            <FormField label={t('Masa berlaku sesi', 'Session lifetime')} hint={hint('session_ttl_hours') ?? t('Sesi diperpanjang selama dipakai.', 'Extended while in use.')} error={fe(form.errors.session_ttl_hours)}>
              <Input type="number" min={1} max={720} suffix={t('jam', 'hours')} {...form.bind('session_ttl_hours')} />
            </FormField>
            <FormField label={t('Batas salah kata sandi', 'Max failed attempts')} hint={hint('login_max_attempts') ?? '3 - 50'} error={fe(form.errors.login_max_attempts)}>
              <Input type="number" min={3} max={50} suffix={t('kali', 'times')} {...form.bind('login_max_attempts')} />
            </FormField>
            <FormField label={t('Lama akun dikunci', 'Lockout time')} hint={hint('lockout_minutes') ?? '1 - 1440'} error={fe(form.errors.lockout_minutes)}>
              <Input type="number" min={1} max={1440} suffix={t('menit', 'minutes')} {...form.bind('lockout_minutes')} />
            </FormField>
          </div>
          <div className="mt-5">
            <Switch {...form.bindCheck('allow_password_reset')} label={t('Izinkan lupa kata sandi', 'Allow forgot-password')} description={t('Pengguna bisa mengatur ulang kata sandi lewat email.', 'Users can reset their password by email.')} />
          </div>
        </Section>

        <Section title={t('Verifikasi 2 langkah (2FA)', 'Two-factor authentication (2FA)')} description={t('Wajibkan kode dari aplikasi autentikator saat login. Pengguna yang belum punya akan diarahkan untuk mendaftar.', 'Require a code from an authenticator app at sign-in. Users without it are sent to set it up.')}>
          <div className="grid gap-4">
            <Switch {...form.bindCheck('require_2fa_staff')} label={t('Wajib untuk staf', 'Required for staff')} description={t('Super admin dan reseller.', 'Super admins and resellers.')} />
            <Switch {...form.bindCheck('require_2fa_customers')} label={t('Wajib untuk pelanggan', 'Required for customers')} description={t('Semua pemilik akun hosting.', 'Every hosting account owner.')} />
          </div>
        </Section>

        <Section title={t('Batasi alamat IP admin', 'Restrict admin IP addresses')} description={t('Staf hanya bisa masuk dari alamat IP atau rentang CIDR di bawah. Kosongkan untuk mengizinkan semua.', 'Staff can only sign in from the IP addresses or CIDR ranges below. Leave empty to allow all.')}>
          <FormField label={t('Daftar IP', 'IP list')} hint={t('Satu per baris, maksimal 100. Contoh: 203.0.113.7 atau 10.0.0.0/24', 'One per line, up to 100. Example: 203.0.113.7 or 10.0.0.0/24')} error={fe(form.errors.admin_ip_allowlist)}>
            <Textarea mono rows={4} value={v.allowlist} onChange={(e) => form.setValue('allowlist', e.target.value)} placeholder="203.0.113.7" />
          </FormField>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
            <span className="text-fg-muted">{t('IP Anda saat ini:', 'Your current IP:')} <span className="font-mono text-fg">{data.current_ip}</span></span>
            {!list.includes(data.current_ip) && <Button size="xs" variant="outline" onClick={() => form.setValue('allowlist', [...list, data.current_ip].join('\n'))}>{t('Tambahkan IP saya', 'Add my IP')}</Button>}
          </div>
          {lockout && <Alert tone="warning" className="mt-3">{t('IP Anda belum ada di daftar. Menyimpan akan ditolak supaya Anda tidak terkunci.', 'Your IP is not in the list. Saving will be refused so you do not lock yourself out.')}</Alert>}
        </Section>

        <Section title={t('Sesi aktif', 'Active sessions')} description={t('Paksa pengguna login ulang, misalnya setelah kata sandi bocor atau perangkat hilang.', 'Force users to sign in again, e.g. after a leaked password or a lost device.')}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <FormField label={t('ID pengguna', 'User ID')} hint={t('Kosongkan untuk semua pengguna.', 'Leave empty for everyone.')} className="sm:w-56">
              <Input type="number" min={1} value={userId} onChange={(e) => setUserId(e.target.value)} placeholder={t('Semua', 'Everyone')} />
            </FormField>
            <Button variant="danger-outline" icon={LogOut} loading={revoke.isPending} onClick={() => void doRevoke()}>{t('Keluarkan sesi', 'Sign out sessions')}</Button>
          </div>
        </Section>
      </SectionStack>
      <SaveBar dirty={form.dirty} saving={form.submitting} onReset={() => form.reset()} onSave={submit} />
    </div>
  );
}
