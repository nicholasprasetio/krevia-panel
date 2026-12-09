import { KeyRound } from 'lucide-react';
import { Button, FormField, PasswordInput, Section, Switch } from '@/components/ui';
import { formatDate } from '@/lib/format';
import { t } from '@/lib/i18n';
import { invalidate, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { useSessionOnly } from '../api';

export function PasswordCard({ changedAt }: { changedAt?: string | null }) {
  const { blocked } = useSessionOnly();
  const form = useForm(
    { current_password: '', new_password: '', confirm: '', sign_out_others: true },
    {
      validate: (v) => ({
        current_password: !v.current_password ? { id: 'Masukkan kata sandi saat ini.', en: 'Enter your current password.' } : undefined,
        new_password: !v.new_password ? { id: 'Masukkan kata sandi baru.', en: 'Enter a new password.' } : undefined,
        confirm: v.new_password && v.confirm !== v.new_password ? { id: 'Kata sandi baru tidak sama.', en: 'The new passwords do not match.' } : undefined,
      }),
    },
  );
  const change = useApiMutation<{ current_password: string; new_password: string; sign_out_others: boolean }, { signed_out_sessions: number; message?: string }>({
    url: '/api/me/password',
    errorToast: false,
    success: (res) => (res.signed_out_sessions
      ? { id: `Berhasil mengganti kata sandi. ${res.signed_out_sessions} perangkat lain dikeluarkan.`, en: `Password changed successfully. ${res.signed_out_sessions} other devices were signed out.` }
      : { id: 'Berhasil mengganti kata sandi', en: 'Password changed successfully' }),
  });
  const v = form.values;
  return (
    <Section
      title={t('Kata sandi', 'Password')}
      description={changedAt ? t(`Terakhir diganti ${formatDate(changedAt)}. Pakai kata sandi unik yang tidak dipakai di situs lain.`, `Last changed ${formatDate(changedAt)}. Use a unique password you do not use elsewhere.`) : t('Pakai kata sandi unik yang tidak dipakai di situs lain.', 'Use a unique password you do not use elsewhere.')}
    >
      <form
        className="grid max-w-md gap-4"
        onSubmit={form.handleSubmit(async (x) => {
          await change.mutateAsync({ current_password: x.current_password, new_password: x.new_password, sign_out_others: x.sign_out_others });
          form.reset();
          void invalidate('/api/me/sessions', '/api/me/security');
        })}
      >
        <FormField label={t('Kata sandi saat ini', 'Current password')} error={form.errors.current_password} required>
          <PasswordInput autoComplete="current-password" disabled={blocked} {...form.bind('current_password')} />
        </FormField>
        <FormField label={t('Kata sandi baru', 'New password')} error={form.errors.new_password} hint={t('Minimal 8 karakter. Campur huruf besar, kecil, angka, dan simbol.', 'At least 8 characters. Mix upper and lower case, numbers and symbols.')} required>
          <PasswordInput generate showStrength autoComplete="new-password" disabled={blocked} value={v.new_password} onValueChange={(x) => form.setValue('new_password', x)} />
        </FormField>
        <FormField label={t('Ulangi kata sandi baru', 'Repeat new password')} error={form.errors.confirm} required>
          <PasswordInput autoComplete="new-password" disabled={blocked} {...form.bind('confirm')} />
        </FormField>
        <Switch
          {...form.bindCheck('sign_out_others')}
          disabled={blocked}
          label={t('Keluarkan perangkat lain', 'Sign out other devices')}
          description={t('Disarankan. Semua sesi lain harus login ulang dengan kata sandi baru.', 'Recommended. All other sessions must sign in again with the new password.')}
        />
        <div>
          <Button type="submit" icon={KeyRound} loading={form.submitting} disabled={blocked}>{t('Ganti kata sandi', 'Change password')}</Button>
        </div>
      </form>
    </Section>
  );
}
