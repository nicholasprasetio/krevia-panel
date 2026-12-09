import { Info, KeyRound } from 'lucide-react';
import { useState } from 'react';
import {
  Alert, Card, CardContent, CardHeader, ErrorState, FormField, KeyValueList, PageHeader, PageLoader, PasswordInput, RadioGroup, ReadonlyField, Button,
  StatusBadge, UsageMeter,
} from '@/components/ui';
import { isCustomer, useMe } from '@/lib/auth';
import { formatDate } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccount, useAccountId } from '@/lib/modules';
import { useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { passwordProblem, showWarnings, usageKeyOf } from '../api';

const METERS: { key: string; label: [string, string]; unit?: 'mb' | 'count' }[] = [
  { key: 'disk_mb', label: ['Ruang disk', 'Disk space'], unit: 'mb' },
  { key: 'bandwidth_mb', label: ['Trafik bulan ini', 'Traffic this month'], unit: 'mb' },
  { key: 'inodes', label: ['Jumlah file (inode)', 'Number of files (inodes)'] },
  { key: 'max_domains', label: ['Domain tambahan', 'Addon domains'] },
  { key: 'max_subdomains', label: ['Subdomain', 'Subdomains'] },
  { key: 'max_email_accounts', label: ['Akun email', 'Email accounts'] },
  { key: 'max_databases', label: ['Database', 'Databases'] },
  { key: 'max_ftp_accounts', label: ['Akun FTP', 'FTP accounts'] },
  { key: 'max_cron_jobs', label: ['Cron job', 'Cron jobs'] },
  { key: 'max_backups', label: ['Cadangan', 'Backups'] },
];

export default function HostingAccount() {
  const accountId = useAccountId();
  const { account, isLoading, error, refetch } = useAccount();
  if (isLoading) return <PageLoader />;
  if (!account) return <ErrorState error={error} onRetry={() => void refetch()} />;
  const limits = account.limits;
  const usage = account.usage;

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Info}
        title={t('Info Akun', 'Account Info')}
        description={t('Ringkasan paket, server dan pemakaian akun hosting Anda, serta pengaturan kata sandi hosting.', 'A summary of your package, server and usage, plus the hosting password.')}
        badge={<StatusBadge status={account.status} />}
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('Informasi akun', 'Account information')} />
          <CardContent>
            <KeyValueList
              dense
              items={[
                { label: 'Domain', value: account.primary_domain, copy: account.primary_domain },
                { label: t('Nama pengguna', 'Username'), value: account.username, mono: true, copy: account.username },
                { label: t('Paket', 'Package'), value: account.package?.name ?? '-' },
                { label: 'PHP', value: account.php_version ?? '-' },
                { label: t('Alamat IP', 'IP address'), value: account.ip_address ?? '-', mono: true, copy: account.ip_address },
                { label: t('Folder rumah', 'Home directory'), value: account.home_dir ?? '-', mono: true },
                { label: t('Server', 'Server'), value: account.server?.hostname ?? '-', mono: true, copy: account.server?.hostname },
                { label: 'Nameserver', value: [account.server?.ns1, account.server?.ns2].filter(Boolean).join(', ') || '-', mono: true },
                { label: t('Jatuh tempo berikutnya', 'Next due date'), value: account.next_due_date ? formatDate(account.next_due_date) : '-' },
              ]}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader title={t('Pemakaian', 'Usage')} description={t('Dibandingkan dengan batas paket Anda.', 'Compared with your package limits.')} />
          <CardContent className="grid gap-4">
            {limits && usage ? (
              METERS.map((m) => (
                <UsageMeter key={m.key} label={t(m.label[0], m.label[1])} value={usage[usageKeyOf(m.key)] ?? 0} limit={limits[m.key] ?? 0} unit={m.unit ?? 'count'} />
              ))
            ) : (
              <p className="text-sm text-fg-muted">{t('Data pemakaian belum tersedia.', 'Usage data is not available yet.')}</p>
            )}
          </CardContent>
        </Card>
      </div>
      <PasswordCard accountId={accountId} suspended={account.status === 'suspended'} />
    </div>
  );
}

function PasswordCard({ accountId, suspended }: { accountId: number; suspended: boolean }) {
  const me = useMe();
  // Only a customer confirms with their own panel password; staff (and staff logged in as the customer) do not.
  const needsCurrent = isCustomer(me) && !me.impersonator;
  const locked = suspended && isCustomer(me);
  const form = useForm({ mode: 'generate', password: '', current_password: '' }, {
    validate: (v) => ({
      current_password: needsCurrent && !v.current_password && { id: 'Masukkan kata sandi login panel Anda', en: 'Enter your panel login password' },
      password: v.mode === 'manual' && (!v.password ? { id: 'Wajib diisi', en: 'Required' } : passwordProblem(v.password)),
    }),
  });
  const [generated, setGenerated] = useState<string | null>(null);
  const save = useApiMutation<Record<string, unknown>, { ok: boolean; password?: string }>({
    url: `/api/accounts/${accountId}/password`,
    errorToast: false,
    success: { id: 'Berhasil mengganti kata sandi hosting', en: 'Hosting password changed' },
    onSuccess: (res) => showWarnings(res),
  });

  return (
    <Card>
      <CardHeader
        icon={KeyRound}
        title={t('Kata sandi hosting', 'Hosting password')}
        description={t('Dipakai untuk FTP dan SSH. Kata sandi login panel Anda tidak berubah.', 'Used for FTP and SSH. Your panel login password does not change.')}
      />
      <CardContent>
        {locked && <Alert tone="warning" className="mb-4">{t('Akun sedang ditangguhkan, jadi kata sandi belum bisa diganti.', 'The account is suspended, so the password cannot be changed right now.')}</Alert>}
        {generated ? (
          <div className="grid max-w-xl gap-3">
            <Alert tone="success">{t('Kata sandi baru siap. Salin sekarang; demi keamanan tidak ditampilkan lagi.', 'Your new password is ready. Copy it now; it is not shown again.')}</Alert>
            <ReadonlyField value={generated} />
            <div><Button variant="outline" onClick={() => setGenerated(null)}>{t('Selesai', 'Done')}</Button></div>
          </div>
        ) : (
          <form
            className="grid max-w-xl gap-4"
            onSubmit={form.handleSubmit(async (v) => {
              const body: Record<string, unknown> = v.mode === 'generate' ? { generate: true } : { password: v.password };
              if (needsCurrent) body.current_password = v.current_password;
              const res = await save.mutateAsync(body);
              form.reset();
              if (res.password) setGenerated(res.password);
            })}
          >
            <RadioGroup
              value={form.values.mode}
              onValueChange={(m) => form.setValue('mode', m)}
              options={[
                { value: 'generate', label: t('Buatkan kata sandi acak yang kuat', 'Generate a strong random password'), description: t('Direkomendasikan.', 'Recommended.') },
                { value: 'manual', label: t('Saya ketik sendiri', 'I will type one') },
              ]}
            />
            {form.values.mode === 'manual' && (
              <FormField label={t('Kata sandi baru', 'New password')} error={form.errors.password} required>
                <PasswordInput generate showStrength autoComplete="new-password" value={form.values.password} onValueChange={(x) => form.setValue('password', x)} />
              </FormField>
            )}
            {needsCurrent && (
              <FormField label={t('Kata sandi login panel Anda', 'Your panel login password')} hint={t('Untuk memastikan ini benar-benar Anda.', 'To confirm it is really you.')} error={form.errors.current_password} required>
                <PasswordInput autoComplete="current-password" value={form.values.current_password} onValueChange={(x) => form.setValue('current_password', x)} />
              </FormField>
            )}
            <div><Button type="submit" icon={KeyRound} loading={form.submitting} disabled={locked}>{t('Ganti kata sandi hosting', 'Change hosting password')}</Button></div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
