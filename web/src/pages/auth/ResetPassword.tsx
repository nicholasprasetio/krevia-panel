import { ArrowLeft, CircleCheck } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Alert, Button, FormField, PasswordInput } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n';
import { AuthLayout } from './AuthLayout';

export default function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const mismatch = confirm.length > 0 && confirm !== password;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mismatch) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ message?: string }>('/api/auth/reset', { token, password }, { noRedirect: true });
      setDone(res.message ?? t('Kata sandi berhasil diubah. Silakan masuk.', 'Password changed. Please sign in.'));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      {done ? (
        <div>
          <span className="mb-5 grid size-12 place-items-center rounded-xl bg-success-soft text-success">
            <CircleCheck className="size-6" aria-hidden />
          </span>
          <h1 className="text-2xl font-bold tracking-tight text-fg">{t('Kata sandi diperbarui', 'Password updated')}</h1>
          <p className="mt-2 text-[15px] text-fg-muted">{done}</p>
          <Button to="/login" block size="lg" className="mt-6">
            {t('Masuk sekarang', 'Sign in now')}
          </Button>
        </div>
      ) : (
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">{t('Buat kata sandi baru', 'Set a new password')}</h1>
          <p className="mt-1 text-[15px] text-fg-muted">{t('Gunakan minimal 10 karakter dengan kombinasi huruf, angka dan simbol.', 'Use at least 10 characters mixing letters, numbers and symbols.')}</p>
          {!token && (
            <Alert tone="warning" className="mt-5">
              {t('Tautan reset tidak lengkap. Buka kembali tautan dari email Anda, atau minta tautan baru.', 'The reset link is incomplete. Open the link from your email again, or request a new one.')}
            </Alert>
          )}
          {error && (
            <Alert tone="danger" className="mt-5">
              {error}
            </Alert>
          )}
          <form onSubmit={submit} className="mt-6 grid gap-4">
            <FormField label={t('Kata sandi baru', 'New password')} required>
              <PasswordInput inputSize="lg" autoFocus autoComplete="new-password" value={password} onValueChange={setPassword} onChange={(e) => setPassword(e.target.value)} generate showStrength />
            </FormField>
            <FormField label={t('Ulangi kata sandi', 'Repeat password')} required error={mismatch ? t('Kata sandi tidak sama.', 'Passwords do not match.') : undefined}>
              <PasswordInput inputSize="lg" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </FormField>
            <Button type="submit" size="lg" block loading={busy} disabled={!token || !password || mismatch || !confirm}>
              {t('Simpan kata sandi', 'Save password')}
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
