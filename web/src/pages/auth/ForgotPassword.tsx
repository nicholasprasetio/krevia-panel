import { ArrowLeft, Mail, MailCheck } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Alert, Button, FormField, Input } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useMeta } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { AuthLayout } from './AuthLayout';

export default function ForgotPassword() {
  const meta = useMeta().data;
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/auth/forgot', { email: email.trim() }, { noRedirect: true });
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      {sent ? (
        <div>
          <span className="mb-5 grid size-12 place-items-center rounded-xl bg-success-soft text-success">
            <MailCheck className="size-6" aria-hidden />
          </span>
          <h1 className="text-2xl font-bold tracking-tight text-fg">{t('Periksa email Anda', 'Check your email')}</h1>
          <p className="mt-2 text-[15px] text-fg-muted">
            {t(
              `Jika ${email} terdaftar, kami sudah mengirim tautan untuk membuat kata sandi baru. Tautan berlaku selama 1 jam. Jangan lupa cek folder spam.`,
              `If ${email} is registered, we have sent a link to set a new password. The link is valid for 1 hour. Remember to check your spam folder.`,
            )}
          </p>
          <Button to="/login" variant="outline" block size="lg" icon={ArrowLeft} className="mt-6">
            {t('Kembali ke halaman masuk', 'Back to sign in')}
          </Button>
        </div>
      ) : (
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">{t('Lupa kata sandi?', 'Forgot your password?')}</h1>
          <p className="mt-1 text-[15px] text-fg-muted">{t('Masukkan email akun Anda. Kami akan mengirim tautan untuk membuat kata sandi baru.', 'Enter your account email and we will send you a link to set a new password.')}</p>
          {meta && !meta.allowPasswordReset && (
            <Alert tone="info" className="mt-5">
              {t('Reset kata sandi mandiri dinonaktifkan di panel ini. Hubungi administrator atau penyedia hosting Anda.', 'Self-service password reset is disabled on this panel. Please contact your administrator or hosting provider.')}
            </Alert>
          )}
          {error && (
            <Alert tone="danger" className="mt-5">
              {error}
            </Alert>
          )}
          <form onSubmit={submit} className="mt-6 grid gap-4">
            <FormField label={t('Email', 'Email')} required>
              <Input type="email" icon={Mail} inputSize="lg" autoFocus autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="nama@domain.com" />
            </FormField>
            <Button type="submit" size="lg" block loading={busy} disabled={!email.includes('@') || meta?.allowPasswordReset === false}>
              {t('Kirim tautan reset', 'Send reset link')}
            </Button>
          </form>
          <Link to="/login" className="kp-focus mt-5 inline-flex items-center gap-1 rounded text-[13px] font-semibold text-fg-muted hover:text-fg">
            <ArrowLeft className="size-3.5" /> {t('Kembali ke halaman masuk', 'Back to sign in')}
          </Link>
        </div>
      )}
    </AuthLayout>
  );
}
