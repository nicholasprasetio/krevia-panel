import { Alert } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useSessionOnly } from '../api';

/** Shown on pages whose API calls are refused for API tokens and while impersonating. */
export function SessionOnlyNotice() {
  const { apiToken, impersonating } = useSessionOnly();
  if (!apiToken && !impersonating) return null;
  return (
    <Alert tone="warning" title={t('Hanya bisa diubah dari login biasa', 'Can only be changed from a normal login')}>
      {impersonating
        ? t('Anda sedang masuk sebagai pengguna lain. Pengaturan keamanan tidak bisa diubah dalam mode ini demi keamanan pemilik akun.', 'You are signed in as another user. Security settings cannot be changed in this mode, to protect the account owner.')
        : t('Sesi ini memakai token API. Buka panel lewat browser dengan kata sandi Anda untuk mengubah pengaturan ini.', 'This session uses an API token. Sign in through the browser with your password to change these settings.')}
    </Alert>
  );
}
