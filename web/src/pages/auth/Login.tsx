import { ArrowLeft, ArrowRight, AtSign, KeyRound, LogIn, ShieldCheck, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { Alert, Button, Checkbox, FormField, Input, PasswordInput } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { landingPath, ME_KEY, roleLabel, useMeQuery, useMeta } from '@/lib/auth';
import { t, tm } from '@/lib/i18n';
import { queryClient } from '@/lib/query';
import { cn } from '@/lib/utils';
import { AuthLayout } from './AuthLayout';

type LoginResponse = { mfaRequired?: boolean; redirect?: string };

function safeNext(next: string | null) {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/login') ? next : null;
}

export default function Login() {
  const meta = useMeta();
  const me = useMeQuery();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const [step, setStep] = useState<'password' | 'mfa'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (meta.data?.setupRequired) return <Navigate to="/setup" replace />;
  if (me.data) return <Navigate to={next ?? landingPath(me.data)} replace />;

  const finish = async (res: LoginResponse) => {
    queryClient.removeQueries({ queryKey: ME_KEY });
    await queryClient.fetchQuery({ queryKey: ME_KEY, queryFn: () => api('/api/auth/me', { noRedirect: true }) }).catch(() => {});
    navigate(next ?? res.redirect ?? '/', { replace: true });
  };

  const submit = async (e?: React.FormEvent, creds?: { username: string; password: string }) => {
    e?.preventDefault();
    const u = creds?.username ?? username;
    const p = creds?.password ?? password;
    if (!u || !p) {
      setError(t('Isi nama pengguna dan kata sandi.', 'Enter your username and password.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<LoginResponse>('/api/auth/login', { username: u.trim(), password: p, remember }, { noRedirect: true });
      if (res.mfaRequired) setStep('mfa');
      else await finish(res);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const demo = meta.data?.demoCredentials ?? [];

  return (
    <AuthLayout>
      {step === 'mfa' ? (
        <TwoFactorStep
          onBack={() => {
            setStep('password');
            setPassword('');
          }}
          onDone={finish}
        />
      ) : (
        <>
          <div className="mb-7">
            <h1 className="text-2xl font-bold tracking-tight text-fg">{t('Selamat datang kembali', 'Welcome back')}</h1>
            <p className="mt-1 text-[15px] text-fg-muted">{t('Masuk untuk mengelola hosting Anda.', 'Sign in to manage your hosting.')}</p>
          </div>
          {error && (
            <Alert tone="danger" className="mb-5">
              {error}
            </Alert>
          )}
          <form onSubmit={submit} className="grid gap-4" noValidate>
            <FormField label={t('Nama pengguna atau email', 'Username or email')} required>
              <Input icon={AtSign} inputSize="lg" autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} placeholder={t('mis. andi atau andi@domain.com', 'e.g. andi or andi@domain.com')} />
            </FormField>
            <FormField
              label={t('Kata sandi', 'Password')}
              required
              labelAside={
                meta.data?.allowPasswordReset !== false ? (
                  <Link to="/forgot-password" className="kp-focus rounded text-[13px] font-semibold text-primary-text hover:underline">
                    {t('Lupa kata sandi?', 'Forgot password?')}
                  </Link>
                ) : undefined
              }
            >
              <PasswordInput inputSize="lg" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </FormField>
            <Checkbox checked={remember} onCheckedChange={setRemember} label={t('Ingat saya di perangkat ini', 'Remember me on this device')} />
            <Button type="submit" size="lg" block loading={busy} icon={LogIn} className="mt-1">
              {t('Masuk', 'Sign in')}
            </Button>
          </form>

          {demo.length > 0 && (
            <div className="mt-8">
              <div className="mb-3 flex items-center gap-3 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
                <span className="h-px flex-1 bg-line" />
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="size-3.5" aria-hidden /> {t('Akun demo', 'Demo accounts')}
                </span>
                <span className="h-px flex-1 bg-line" />
              </div>
              <div className="grid gap-2">
                {demo.map((d) => (
                  <button
                    key={d.username}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setUsername(d.username);
                      setPassword(d.password);
                      void submit(undefined, d);
                    }}
                    className="kp-focus group flex items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-3 text-left shadow-xs transition-all hover:-translate-y-px hover:border-primary/40 hover:shadow-md disabled:opacity-60"
                  >
                    <span
                      className={cn(
                        'grid size-9 shrink-0 place-items-center rounded-lg text-sm font-bold',
                        d.role === 'super_admin' ? 'bg-primary-soft text-primary-text' : d.role === 'admin' ? 'bg-info-soft text-info' : 'bg-success-soft text-success',
                      )}
                    >
                      {d.username.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-fg">{tm(d.label) || tm(roleLabel(d.role))}</span>
                      <span className="block truncate font-mono text-xs text-fg-subtle">
                        {d.username} · {d.password}
                      </span>
                    </span>
                    <ArrowRight className="size-4 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-primary-text" aria-hidden />
                  </button>
                ))}
              </div>
              <p className="mt-3 text-center text-xs text-fg-subtle">{t('Klik salah satu untuk langsung masuk.', 'Click one to sign in instantly.')}</p>
            </div>
          )}
        </>
      )}
    </AuthLayout>
  );
}

function TwoFactorStep({ onBack, onDone }: { onBack: () => void; onDone: (res: LoginResponse) => Promise<void> }) {
  const [recovery, setRecovery] = useState(false);
  const [digits, setDigits] = useState<string[]>(Array(6).fill(''));
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    if (!recovery) refs.current[0]?.focus();
  }, [recovery]);

  const verify = async (value: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<LoginResponse>('/api/auth/2fa', { code: value }, { noRedirect: true });
      await onDone(res);
    } catch (e) {
      setError(errorMessage(e));
      setDigits(Array(6).fill(''));
      refs.current[0]?.focus();
    } finally {
      setBusy(false);
    }
  };

  const setDigit = (i: number, v: string) => {
    const d = v.replace(/\D/g, '').slice(-1);
    const next = [...digits];
    next[i] = d;
    setDigits(next);
    if (d && i < 5) refs.current[i + 1]?.focus();
    if (next.every(Boolean)) void verify(next.join(''));
  };
  const onKey = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[i] && i > 0) refs.current[i - 1]?.focus();
    if (e.key === 'ArrowLeft' && i > 0) refs.current[i - 1]?.focus();
    if (e.key === 'ArrowRight' && i < 5) refs.current[i + 1]?.focus();
  };
  const onPaste = (e: ClipboardEvent) => {
    const text = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!text) return;
    e.preventDefault();
    const next = Array.from({ length: 6 }, (_, i) => text[i] ?? '');
    setDigits(next);
    if (text.length === 6) void verify(text);
    else refs.current[text.length]?.focus();
  };

  return (
    <div>
      <span className="mb-5 grid size-12 place-items-center rounded-xl bg-primary-soft text-primary-text">
        <ShieldCheck className="size-6" aria-hidden />
      </span>
      <h1 className="text-2xl font-bold tracking-tight text-fg">{t('Verifikasi dua langkah', 'Two-step verification')}</h1>
      <p className="mt-1 text-[15px] text-fg-muted">
        {recovery
          ? t('Masukkan salah satu kode pemulihan yang Anda simpan saat mengaktifkan 2FA.', 'Enter one of the recovery codes you saved when enabling 2FA.')
          : t('Masukkan 6 digit kode dari aplikasi autentikator Anda.', 'Enter the 6-digit code from your authenticator app.')}
      </p>
      {error && (
        <Alert tone="danger" className="mt-5">
          {error}
        </Alert>
      )}
      {recovery ? (
        <form
          className="mt-6 grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (code.trim()) void verify(code.trim());
          }}
        >
          <FormField label={t('Kode pemulihan', 'Recovery code')} required>
            <Input icon={KeyRound} mono inputSize="lg" autoFocus autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="xxxx-xxxx-xxxx" />
          </FormField>
          <Button type="submit" size="lg" block loading={busy}>
            {t('Verifikasi', 'Verify')}
          </Button>
        </form>
      ) : (
        <div className="mt-6">
          <div className="flex justify-between gap-2" onPaste={onPaste} role="group" aria-label={t('Kode 6 digit', '6-digit code')}>
            {digits.map((d, i) => (
              <input
                key={i}
                ref={(el) => {
                  refs.current[i] = el;
                }}
                value={d}
                inputMode="numeric"
                autoComplete={i === 0 ? 'one-time-code' : 'off'}
                maxLength={1}
                disabled={busy}
                aria-label={t(`Digit ${i + 1}`, `Digit ${i + 1}`)}
                onChange={(e) => setDigit(i, e.target.value)}
                onKeyDown={(e) => onKey(i, e)}
                className="kp-field h-14 w-full max-w-[52px] text-center font-mono text-2xl font-semibold"
              />
            ))}
          </div>
          <Button size="lg" block loading={busy} disabled={!digits.every(Boolean)} className="mt-5" onClick={() => verify(digits.join(''))}>
            {t('Verifikasi', 'Verify')}
          </Button>
        </div>
      )}
      <div className="mt-5 flex items-center justify-between text-[13px]">
        <button type="button" onClick={onBack} className="kp-focus inline-flex items-center gap-1 rounded font-semibold text-fg-muted hover:text-fg">
          <ArrowLeft className="size-3.5" /> {t('Kembali', 'Back')}
        </button>
        <button type="button" onClick={() => setRecovery((r) => !r)} className="kp-focus rounded font-semibold text-primary-text hover:underline">
          {recovery ? t('Pakai kode autentikator', 'Use authenticator code') : t('Pakai kode pemulihan', 'Use a recovery code')}
        </button>
      </div>
    </div>
  );
}
