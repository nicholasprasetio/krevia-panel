import { CheckCircle2, KeyRound, RefreshCw, ShieldCheck, ShieldOff, Smartphone } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Dialog, FormDialog, FormField, Input, PasswordInput, ReadonlyField, Section, Skeleton, Steps } from '@/components/ui';
import { refreshMe } from '@/lib/auth';
import { formatDate } from '@/lib/format';
import { t } from '@/lib/i18n';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import type { TwoFactorState } from '../api';
import { useSessionOnly } from '../api';
import { RecoveryCodes } from './RecoveryCodes';

interface SetupInfo { secret: string; otpauth_uri: string; qr_data_url: string; issuer: string; account_label: string }

function refreshAll() {
  void invalidate('/api/me/2fa', '/api/me/security');
  void refreshMe();
}

/** Two-factor section: status, setup wizard (QR -> confirm -> recovery codes), regenerate, disable. */
export function TwoFactorCard() {
  const { blocked } = useSessionOnly();
  const q = useApi<TwoFactorState>('/api/me/2fa');
  const [setupOpen, setSetupOpen] = useState(false);
  const [reauth, setReauth] = useState<null | 'regenerate' | 'disable'>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const s = q.data;

  return (
    <Section
      title={t('Verifikasi dua langkah (2FA)', 'Two-factor authentication (2FA)')}
      description={t('Selain kata sandi, login meminta kode 6 digit dari aplikasi di ponsel Anda. Akun tetap aman walau kata sandi bocor.', 'Besides your password, sign-in asks for a 6-digit code from an app on your phone. Your account stays safe even if the password leaks.')}
    >
      {q.isLoading || !s ? (
        <Skeleton className="h-16 w-full" />
      ) : (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center gap-3">
            {s.enabled ? <Badge tone="success" dot>{t('Aktif', 'On')}</Badge> : <Badge tone="warning" dot>{t('Belum aktif', 'Off')}</Badge>}
            {s.enabled && s.enabled_at && <span className="text-sm text-fg-muted">{t(`Aktif sejak ${formatDate(s.enabled_at)}`, `On since ${formatDate(s.enabled_at)}`)}</span>}
            {s.required_by_policy && <Badge tone="info">{t('Wajib untuk staf', 'Required for staff')}</Badge>}
          </div>

          {!s.enabled && s.required_by_policy && (
            <Alert tone="danger" title={t('2FA wajib untuk akun staf', '2FA is required for staff accounts')}>
              {t('Aktifkan sekarang untuk melindungi panel dan semua akun hosting di dalamnya.', 'Turn it on now to protect the panel and every hosting account in it.')}
            </Alert>
          )}

          {s.enabled && (
            <div className="rounded-lg border border-line bg-surface-2 p-3 text-sm">
              <p className="font-medium">{t(`Sisa kode pemulihan: ${s.recovery_codes_remaining} dari 10`, `Recovery codes left: ${s.recovery_codes_remaining} of 10`)}</p>
              <p className="text-fg-muted">{t('Kode pemulihan dipakai kalau ponsel hilang. Simpan di tempat aman, misalnya pengelola kata sandi.', 'Recovery codes are used if you lose your phone. Keep them somewhere safe, like a password manager.')}</p>
              {s.recovery_codes_remaining <= 3 && (
                <p className="mt-1 text-warning">{t('Kode hampir habis. Buat kode baru sekarang.', 'Running low. Generate new codes now.')}</p>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {!s.enabled && (
              <Button icon={ShieldCheck} disabled={blocked} onClick={() => setSetupOpen(true)}>
                {s.pending_setup ? t('Lanjutkan penyiapan 2FA', 'Continue 2FA setup') : t('Aktifkan 2FA', 'Turn on 2FA')}
              </Button>
            )}
            {s.enabled && (
              <>
                <Button variant="outline" icon={RefreshCw} disabled={blocked} onClick={() => setReauth('regenerate')}>{t('Buat kode pemulihan baru', 'New recovery codes')}</Button>
                <Button variant="danger-outline" icon={ShieldOff} disabled={blocked || s.required_by_policy} onClick={() => setReauth('disable')}>{t('Matikan 2FA', 'Turn off 2FA')}</Button>
              </>
            )}
          </div>
          {s.enabled && s.required_by_policy && <p className="text-xs text-fg-subtle">{t('2FA tidak bisa dimatikan karena wajib untuk akun staf.', '2FA cannot be turned off because it is required for staff.')}</p>}
        </div>
      )}

      <SetupDialog open={setupOpen} onOpenChange={setSetupOpen} />
      <ReauthDialog kind={reauth} onClose={() => setReauth(null)} onCodes={setCodes} />
      <Dialog
        open={!!codes}
        onOpenChange={(v) => !v && setCodes(null)}
        icon={KeyRound}
        title={t('Kode pemulihan baru', 'New recovery codes')}
        description={t('Kode lama sudah tidak berlaku. Kode ini hanya ditampilkan sekali.', 'The old codes no longer work. These codes are shown only once.')}
        footer={<Button onClick={() => setCodes(null)}>{t('Sudah saya simpan', 'I have saved them')}</Button>}
        dismissable={false}
      >
        {codes && <RecoveryCodes codes={codes} />}
      </Dialog>
    </Section>
  );
}

function SetupDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [info, setInfo] = useState<SetupInfo | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [step, setStep] = useState(0);
  const [saved, setSaved] = useState(false);
  const started = useRef(false);
  const form = useForm({ password: '', code: '' });
  const setup = useApiMutation<Record<string, never>, SetupInfo>({ url: '/api/me/2fa/setup', errorToast: true });
  const enable = useApiMutation<{ password: string; code: string }, { enabled: boolean; recovery_codes: string[] }>({ url: '/api/me/2fa/enable', errorToast: false });

  useEffect(() => {
    if (open && !started.current) {
      started.current = true;
      setup.mutateAsync({}).then(setInfo).catch(() => onOpenChange(false));
    }
    if (!open) {
      started.current = false;
      setInfo(null);
      setCodes(null);
      setStep(0);
      setSaved(false);
      form.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const steps = [{ title: t('Pindai', 'Scan') }, { title: t('Konfirmasi', 'Confirm') }, { title: t('Simpan kode', 'Save codes') }];

  if (codes) {
    return (
      <Dialog
        open={open}
        onOpenChange={() => {}}
        dismissable={false}
        icon={CheckCircle2}
        size="lg"
        title={t('2FA aktif. Simpan kode pemulihan Anda', '2FA is on. Save your recovery codes')}
        description={t('Setiap kode bisa dipakai sekali kalau Anda kehilangan ponsel. Kode ini hanya ditampilkan sekali dan tidak bisa dilihat lagi.', 'Each code works once if you lose your phone. They are shown only once and cannot be viewed again.')}
        footer={<Button disabled={!saved} onClick={() => { onOpenChange(false); refreshAll(); }}>{t('Selesai', 'Done')}</Button>}
      >
        <div className="grid gap-4">
          <Steps steps={steps} current={2} />
          <RecoveryCodes codes={codes} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 size-4 accent-[var(--color-primary)]" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
            <span>{t('Saya sudah menyimpan kode ini di tempat yang aman.', 'I have stored these codes somewhere safe.')}</span>
          </label>
        </div>
      </Dialog>
    );
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) refreshAll(); }}
      icon={Smartphone}
      size="lg"
      title={t('Aktifkan verifikasi dua langkah', 'Turn on two-factor authentication')}
      submitLabel={step === 0 ? t('Lanjut', 'Next') : t('Aktifkan', 'Turn on')}
      footerStart={step === 1 ? <Button type="button" variant="ghost" onClick={() => setStep(0)}>{t('Kembali', 'Back')}</Button> : undefined}
      submitting={form.submitting || enable.isPending}
      submitDisabled={!info}
      onSubmit={(e) => {
        e.preventDefault();
        if (step === 0) { setStep(1); return; }
        void form.handleSubmit(async (v) => {
          const res = await enable.mutateAsync({ password: v.password, code: v.code.replace(/\s+/g, '') });
          setCodes(res.recovery_codes);
        })(e);
      }}
    >
      <div className="grid gap-4">
        <Steps steps={steps} current={step} />
        {!info ? (
          <div className="grid place-items-center py-10"><Skeleton className="size-48" /></div>
        ) : step === 0 ? (
          <div className="grid gap-4 sm:grid-cols-[auto_1fr] sm:items-center">
            <img src={info.qr_data_url} alt={t('Kode QR untuk aplikasi autentikator', 'QR code for your authenticator app')} width={200} height={200} className="mx-auto size-48 rounded-lg border border-line bg-white p-2" />
            <div className="grid gap-3 text-sm">
              <ol className="list-decimal space-y-1 pl-5 text-fg-muted">
                <li>{t('Pasang aplikasi autentikator (Google Authenticator, Authy, Microsoft Authenticator, dll.).', 'Install an authenticator app (Google Authenticator, Authy, Microsoft Authenticator, etc.).')}</li>
                <li>{t('Pindai kode QR di samping.', 'Scan the QR code.')}</li>
                <li>{t('Klik Lanjut dan masukkan kode 6 digit yang muncul.', 'Click Next and enter the 6-digit code it shows.')}</li>
              </ol>
              <FormField label={t('Tidak bisa memindai? Ketik kunci ini', 'Cannot scan? Type this key')}>
                <ReadonlyField value={info.secret} />
              </FormField>
            </div>
          </div>
        ) : (
          <div className="grid gap-4">
            <FormField label={t('Kata sandi Anda', 'Your password')} error={form.errors.password} hint={t('Untuk memastikan ini benar-benar Anda.', 'To make sure it is really you.')} required>
              <PasswordInput autoComplete="current-password" autoFocus {...form.bind('password')} />
            </FormField>
            <FormField label={t('Kode 6 digit dari aplikasi', '6-digit code from the app')} error={form.errors.code} required>
              <Input inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" mono {...form.bind('code')} />
            </FormField>
          </div>
        )}
      </div>
    </FormDialog>
  );
}

function ReauthDialog({ kind, onClose, onCodes }: { kind: null | 'regenerate' | 'disable'; onClose: () => void; onCodes: (c: string[]) => void }) {
  const form = useForm({ password: '', code: '' });
  const regen = useApiMutation<{ password: string; code: string }, { recovery_codes: string[] }>({ url: '/api/me/2fa/recovery-codes', errorToast: false });
  const disable = useApiMutation<{ password: string; code: string }, { enabled: boolean }>({
    url: '/api/me/2fa/disable', errorToast: false, success: { id: 'Berhasil mematikan 2FA', en: '2FA turned off successfully' },
  });
  const isDisable = kind === 'disable';
  return (
    <FormDialog
      open={!!kind}
      onOpenChange={(v) => { if (!v) { onClose(); form.reset(); } }}
      icon={isDisable ? ShieldOff : RefreshCw}
      tone={isDisable ? 'danger' : 'default'}
      title={isDisable ? t('Matikan verifikasi dua langkah?', 'Turn off two-factor authentication?') : t('Buat kode pemulihan baru?', 'Generate new recovery codes?')}
      description={isDisable
        ? t('Akun Anda hanya dilindungi kata sandi. Kunci rahasia dan semua kode pemulihan akan dihapus.', 'Your account will only be protected by your password. The secret key and all recovery codes will be deleted.')
        : t('Semua kode pemulihan lama langsung tidak berlaku.', 'All old recovery codes stop working immediately.')}
      submitLabel={isDisable ? t('Matikan 2FA', 'Turn off 2FA') : t('Buat kode baru', 'Generate codes')}
      danger={isDisable}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body = { password: v.password, code: v.code.trim() };
        if (isDisable) await disable.mutateAsync(body);
        else onCodes((await regen.mutateAsync(body)).recovery_codes);
        form.reset();
        onClose();
        refreshAll();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Kata sandi Anda', 'Your password')} error={form.errors.password} required>
          <PasswordInput autoComplete="current-password" autoFocus {...form.bind('password')} />
        </FormField>
        <FormField label={t('Kode dari aplikasi atau kode pemulihan', 'App code or recovery code')} error={form.errors.code} required>
          <Input autoComplete="one-time-code" placeholder="123456" mono {...form.bind('code')} />
        </FormField>
      </div>
    </FormDialog>
  );
}
