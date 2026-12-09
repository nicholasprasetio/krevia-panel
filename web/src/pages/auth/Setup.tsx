import { ArrowLeft, ArrowRight, Building2, Check, Server, UserRound } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Alert, Button, Card, CardContent, FormField, Input, PasswordInput, Steps } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { ME_KEY, META_KEY, useMeta } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { queryClient } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { AuthLayout } from './AuthLayout';
import { FullScreenLoader } from '@/app/guards';

const FIELD_STEP: Record<string, number> = { company_name: 0, name: 1, username: 1, email: 1, password: 1, hostname: 2, ns1: 2, ns2: 2, ip_address: 2 };

/** First-run wizard: company → super admin → server. */
export default function Setup() {
  const meta = useMeta();
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const form = useForm({ company_name: '', name: '', username: 'admin', email: '', password: '', hostname: '', ns1: '', ns2: '', ip_address: '' });
  const v = form.values;

  if (meta.isLoading) return <FullScreenLoader />;
  if (meta.data && !meta.data.setupRequired) return <Navigate to="/login" replace />;

  const steps = [
    { title: { id: 'Perusahaan', en: 'Company' } },
    { title: { id: 'Akun admin', en: 'Admin account' } },
    { title: { id: 'Server', en: 'Server' } },
  ];

  const canNext = step === 0 ? v.company_name.trim().length >= 2 : step === 1 ? v.name.trim().length >= 2 && v.username.trim() && v.email.includes('@') && v.password.length >= 10 : true;

  const submit = form.handleSubmit(async (vals) => {
    setError(null);
    const body = Object.fromEntries(Object.entries(vals).filter(([, x]) => String(x).trim() !== '').map(([k, x]) => [k, String(x).trim()]));
    try {
      const res = await api.post<{ redirect?: string }>('/api/auth/setup', body, { noRedirect: true });
      await queryClient.invalidateQueries({ queryKey: META_KEY });
      queryClient.removeQueries({ queryKey: ME_KEY });
      navigate(res.redirect ?? '/admin', { replace: true });
    } catch (e) {
      if (e instanceof ApiError && Object.keys(e.fields).length) {
        const first = Math.min(...Object.keys(e.fields).map((k) => FIELD_STEP[k] ?? 2));
        setStep(first);
      }
      setError(errorMessage(e));
      throw e;
    }
  });

  return (
    <AuthLayout wide>
      <div className="mb-6">
        <p className="text-sm font-semibold text-primary-text">{t('Penyiapan awal', 'First-time setup')}</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-fg">{t('Siapkan Krevia Panel', 'Set up Krevia Panel')}</h1>
        <p className="mt-1 text-[15px] text-fg-muted">{t('Tiga langkah singkat, lalu panel siap digunakan.', 'Three quick steps and the panel is ready.')}</p>
      </div>
      <Steps steps={steps} current={step} onStepClick={(i) => i < step && setStep(i)} className="mb-6" />
      {error && (
        <Alert tone="danger" className="mb-4">
          {error}
        </Alert>
      )}
      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (step < 2) {
              if (canNext) setStep(step + 1);
            } else void submit();
          }}
        >
          <CardContent className="grid gap-4 p-6">
            {step === 0 && (
              <>
                <StepTitle icon={Building2} title={t('Tentang perusahaan Anda', 'About your company')} desc={t('Nama ini tampil di panel, email dan tagihan.', 'Shown in the panel, emails and invoices.')} />
                <FormField label={t('Nama perusahaan', 'Company name')} required error={form.errors.company_name}>
                  <Input autoFocus {...form.bind('company_name')} placeholder="PT Hosting Nusantara" />
                </FormField>
              </>
            )}
            {step === 1 && (
              <>
                <StepTitle icon={UserRound} title={t('Akun super admin', 'Super admin account')} desc={t('Akun dengan akses penuh ke seluruh server. Simpan kata sandinya baik-baik.', 'Full access to the whole server. Keep the password safe.')} />
                <FormField label={t('Nama lengkap', 'Full name')} required error={form.errors.name}>
                  <Input autoFocus autoComplete="name" {...form.bind('name')} />
                </FormField>
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label={t('Nama pengguna', 'Username')} required error={form.errors.username}>
                    <Input autoComplete="username" {...form.bind('username')} />
                  </FormField>
                  <FormField label={t('Email', 'Email')} required error={form.errors.email}>
                    <Input type="email" autoComplete="email" {...form.bind('email')} />
                  </FormField>
                </div>
                <FormField label={t('Kata sandi', 'Password')} required hint={t('Minimal 10 karakter.', 'At least 10 characters.')} error={form.errors.password}>
                  <PasswordInput autoComplete="new-password" generate showStrength {...form.bind('password')} onValueChange={(x) => form.setValue('password', x)} />
                </FormField>
              </>
            )}
            {step === 2 && (
              <>
                <StepTitle icon={Server} title={t('Identitas server', 'Server identity')} desc={t('Opsional — bisa diubah nanti di Pengaturan.', 'Optional — you can change this later in Settings.')} />
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label={t('Hostname server', 'Server hostname')} optional error={form.errors.hostname} hint="server1.domain.com">
                    <Input mono {...form.bind('hostname')} />
                  </FormField>
                  <FormField label={t('Alamat IP utama', 'Main IP address')} optional error={form.errors.ip_address}>
                    <Input mono {...form.bind('ip_address')} placeholder="103.150.10.20" />
                  </FormField>
                  <FormField label="Nameserver 1" optional error={form.errors.ns1}>
                    <Input mono {...form.bind('ns1')} placeholder="ns1.domain.com" />
                  </FormField>
                  <FormField label="Nameserver 2" optional error={form.errors.ns2}>
                    <Input mono {...form.bind('ns2')} placeholder="ns2.domain.com" />
                  </FormField>
                </div>
              </>
            )}
          </CardContent>
          <div className="flex items-center justify-between gap-2 border-t border-line px-6 py-4">
            <Button variant="ghost" icon={ArrowLeft} disabled={step === 0} onClick={() => setStep(step - 1)}>
              {t('Kembali', 'Back')}
            </Button>
            {step < 2 ? (
              <Button type="submit" iconRight={ArrowRight} disabled={!canNext}>
                {t('Lanjut', 'Next')}
              </Button>
            ) : (
              <Button type="submit" icon={Check} loading={form.submitting}>
                {t('Selesaikan penyiapan', 'Finish setup')}
              </Button>
            )}
          </div>
        </form>
      </Card>
    </AuthLayout>
  );
}

function StepTitle({ icon: Icon, title, desc }: { icon: typeof Server; title: string; desc: string }) {
  return (
    <div className="mb-1 flex items-start gap-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary-text">
        <Icon className="size-5" aria-hidden />
      </span>
      <div>
        <h2 className="font-semibold text-fg">{title}</h2>
        <p className="text-sm text-fg-muted">{desc}</p>
      </div>
    </div>
  );
}
