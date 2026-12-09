import { Activity, ExternalLink, KeyRound, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, ErrorState, FormDialog, FormField, KeyValueList, PageHeader, PageLoader, PasswordInput, StatCard } from '@/components/ui';
import { formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { INLINE_FAILED, inlineError } from '../components/common';

interface Rspamd {
  running: boolean; version: string | null; web_url: string | null; controller_password_set: boolean;
  stats: { scanned: number; ham: number; spam: number; greylisted: number; rejected: number; learned: number };
}

export default function AdminRspamd() {
  const q = useApi<Rspamd>('/api/admin/mail/rspamd', { refetchInterval: 30_000, staleTime: 0 });
  const [open, setOpen] = useState(false);
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  const s = r.stats;
  const spamPct = s.scanned ? Math.round((s.spam / s.scanned) * 100) : 0;

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={ShieldCheck}
        title={t('Mesin anti-spam', 'Spam engine')}
        description={t('Rspamd menilai setiap email yang masuk dan keluar. Lihat statistiknya dan atur akses ke dasbor webnya.', 'Rspamd scores every incoming and outgoing message. See its statistics and manage access to its web dashboard.')}
        badge={<Badge tone={r.running ? 'success' : 'danger'} dot>{r.running ? t('Berjalan', 'Running') : t('Mati', 'Stopped')}</Badge>}
        actions={r.web_url ? <Button variant="outline" icon={ExternalLink} href={r.web_url}>{t('Buka dasbor Rspamd', 'Open Rspamd dashboard')}</Button> : undefined}
      />
      {!r.running && <Alert tone="danger" title={t('Rspamd tidak berjalan', 'Rspamd is not running')}>{t('Email masuk tidak disaring sampai layanan ini aktif kembali. Cek halaman Server email.', 'Incoming mail is not filtered until this service is back. Check the Mail server page.')}</Alert>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Email diperiksa', 'Messages scanned')} value={formatNumber(s.scanned)} icon={Activity} />
        <StatCard label={t('Email baik (ham)', 'Good mail (ham)')} value={formatNumber(s.ham)} tone="success" />
        <StatCard label="Spam" value={formatNumber(s.spam)} tone="warning" hint={t(`${spamPct}% dari semua email`, `${spamPct}% of all mail`)} />
        <StatCard label={t('Ditolak', 'Rejected')} value={formatNumber(s.rejected)} tone="danger" hint={t(`${formatNumber(s.greylisted)} ditunda (greylist)`, `${formatNumber(s.greylisted)} greylisted`)} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('Informasi', 'Information')} />
          <CardContent>
            <KeyValueList
              items={[
                { label: t('Versi', 'Version'), value: r.version ?? '—', mono: true },
                { label: t('Dipelajari (learned)', 'Learned messages'), value: formatNumber(s.learned) },
                { label: t('Alamat dasbor', 'Dashboard URL'), value: r.web_url ?? t('Belum diatur', 'Not set'), mono: !!r.web_url, copy: r.web_url ?? undefined },
              ]}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader
            icon={KeyRound}
            title={t('Kata sandi dasbor', 'Dashboard password')}
            description={r.controller_password_set ? t('Kata sandi sudah diatur. Anda bisa menggantinya kapan saja.', 'A password is set. You can change it any time.') : t('Dasbor web Rspamd belum aktif. Atur kata sandi untuk membukanya.', 'The Rspamd web dashboard is not enabled yet. Set a password to open it.')}
          />
          <CardContent className="grid gap-3">
            <p className="text-sm text-fg-muted">{t('Kata sandi disimpan sebagai hash dan tidak bisa dilihat kembali.', 'The password is stored as a hash and cannot be viewed again.')}</p>
            <div><Button variant={r.controller_password_set ? 'outline' : 'primary'} icon={KeyRound} onClick={() => setOpen(true)}>{r.controller_password_set ? t('Ganti kata sandi', 'Change password') : t('Atur kata sandi', 'Set password')}</Button></div>
          </CardContent>
        </Card>
      </div>
      <PasswordDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}

function PasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const form = useForm({ password: '' }, {
    validate: (v) => ({
      password: v.password.length < 10 || v.password.length > 128
        ? { id: 'Kata sandi harus 10 sampai 128 karakter', en: 'The password must be 10 to 128 characters' }
        : /["\\\r\n]/.test(v.password) && { id: 'Kata sandi tidak boleh memuat tanda kutip, garis miring terbalik atau baris baru', en: 'The password cannot contain quotes, backslashes or line breaks' },
    }),
  });
  const save = useApiMutation<{ password: string }, { ok: boolean }>({
    url: '/api/admin/mail/rspamd/password', invalidate: ['/api/admin/mail/rspamd'], errorToast: false,
    success: { id: 'Berhasil mengatur kata sandi Rspamd', en: 'Rspamd password set successfully' },
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
      icon={KeyRound}
      title={t('Kata sandi dasbor Rspamd', 'Rspamd dashboard password')}
      description={t('Dipakai untuk masuk ke dasbor web Rspamd (hanya dari alamat IP admin yang diizinkan).', 'Used to sign in to the Rspamd web dashboard (only from allowed admin IP addresses).')}
      submitLabel={t('Simpan kata sandi', 'Save password')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const res = await inlineError(form, 'password', () => save.mutateAsync({ password: v.password }));
        if (res === INLINE_FAILED) return;
        onOpenChange(false);
        form.reset();
      })}
    >
      <FormField label={t('Kata sandi baru', 'New password')} hint={t('10 sampai 128 karakter, tanpa tanda kutip atau garis miring terbalik.', '10 to 128 characters, no quotes or backslashes.')} error={form.errors.password} required>
        <PasswordInput generate showStrength autoComplete="new-password" value={form.values.password} onValueChange={(x) => form.setValue('password', x)} />
      </FormField>
    </FormDialog>
  );
}
