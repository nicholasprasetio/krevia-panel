import { Terminal } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, Card, CardContent, CardHeader, ErrorState, FormField, Input, KeyValueList, PageHeader, Select, Skeleton, StatusBadge, Switch } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { withForce, type Msg } from '../api';

interface Res {
  installed: boolean;
  settings: { port: number; permit_root_login: string; password_authentication: boolean; max_auth_tries: number };
  config_file: string; your_ip: string; root_key_present: boolean; firewall_enabled: boolean; warnings: Msg[];
}
const B = '/api/admin/security/ssh-server';

export default function SshServer() {
  const q = useApi<Res>(B);
  const d = q.data;
  if (q.error) return <div className="grid gap-6"><PageHeader icon={Terminal} title={t('Server SSH', 'SSH server')} /><ErrorState error={q.error} onRetry={() => void q.refetch()} /></div>;
  return (
    <div className="grid gap-6">
      <PageHeader icon={Terminal} title={t('Server SSH', 'SSH server')} description={t('Atur cara login SSH ke server ini. Perubahan diuji dengan sshd -t dan dibatalkan otomatis jika gagal.', 'Control how SSH logins to this server work. Changes are tested with sshd -t and rolled back automatically if they fail.')}
        badge={d ? <StatusBadge status={d.installed ? 'active' : 'disabled'} label={d.installed ? t('Terpasang', 'Installed') : t('Belum terpasang', 'Not installed')} /> : undefined} />
      {d && !d.installed && <Alert tone="warning" title={t('openssh-server belum terpasang', 'openssh-server is not installed')}>{t('Pasang dengan perintah: apt install openssh-server', 'Install it with: apt install openssh-server')}</Alert>}
      {d?.warnings.map((w, i) => <Alert key={i} tone="warning">{tm(w)}</Alert>)}
      {!d ? <Skeleton className="h-72 w-full" /> : <SshForm d={d} />}
    </div>
  );
}

function SshForm({ d }: { d: Res }) {
  const s = d.settings;
  const form = useForm({ port: String(s.port), permit_root_login: s.permit_root_login, password_authentication: s.password_authentication, max_auth_tries: String(s.max_auth_tries) });
  const [done, setDone] = useState(0);
  const save = useApiMutation<Record<string, unknown>>({ method: 'PUT', url: B, errorToast: false, invalidate: [B, '/api/admin/security/advisor', '/api/admin/security/firewall', '/api/admin/security/fail2ban'], success: { id: 'Berhasil menyimpan pengaturan SSH', en: 'SSH settings saved successfully' } });
  const portChanged = Number(form.values.port) !== s.port;
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <Card>
        <CardHeader title={t('Pengaturan login', 'Login settings')} />
        <CardContent>
          <form key={done} noValidate className="grid gap-5" onSubmit={form.handleSubmit(async (v) => {
            const port = Number(v.port); const tries = Number(v.max_auth_tries);
            if (!Number.isInteger(port) || !(port === 22 || (port >= 1024 && port <= 65535))) { form.setError('port', t('Gunakan port 22 atau 1024 sampai 65535.', 'Use port 22 or 1024 to 65535.')); return; }
            if (!Number.isInteger(tries) || tries < 1 || tries > 10) { form.setError('max_auth_tries', t('Isi angka 1 sampai 10.', 'Enter a number from 1 to 10.')); return; }
            const r = await withForce((force) => save.mutateAsync({ port, permit_root_login: v.permit_root_login, password_authentication: v.password_authentication, max_auth_tries: tries, ...(force ? { confirm: true } : {}) }), { title: t('Perubahan ini berisiko mengunci Anda', 'This change could lock you out'), confirmLabel: t('Tetap terapkan', 'Apply anyway') });
            if (r !== undefined) setDone((n) => n + 1);
          })}>
            <FormField label="Port SSH" error={form.errors.port} hint={portChanged ? t('Port baru dibuka di firewall lebih dulu dan jail Fail2ban sshd ikut disesuaikan. Sesi yang sedang berjalan tidak terputus.', 'The new port is opened in the firewall first and the Fail2ban sshd jail is updated. Your current session stays up.') : t('Port 22 atau 1024-65535. Memindahkan port mengurangi tebakan otomatis.', 'Port 22 or 1024-65535. Moving the port reduces automated guessing.')}>
              <Input type="number" mono className="max-w-40" {...form.bind('port')} />
            </FormField>
            <FormField label={t('Login sebagai root', 'Root login')} error={form.errors.permit_root_login} hint={t('"Hanya dengan kunci" adalah pilihan yang disarankan.', '"Key only" is the recommended choice.')}>
              <Select className="max-w-72" value={form.values.permit_root_login} onChange={(e) => form.setValue('permit_root_login', e.target.value)}
                options={[{ value: 'prohibit-password', label: t('Hanya dengan kunci SSH', 'Key only') }, { value: 'no', label: t('Dilarang sama sekali', 'Not allowed') }, { value: 'yes', label: t('Boleh (kata sandi juga)', 'Allowed (password too)') }]} />
            </FormField>
            <Switch checked={form.values.password_authentication} onCheckedChange={(v) => form.setValue('password_authentication', v)} label={t('Izinkan login dengan kata sandi', 'Allow password login')} description={t('Matikan setelah kunci SSH terpasang agar tebak kata sandi tidak mungkin.', 'Turn this off once an SSH key is set up so password guessing is impossible.')} />
            <FormField label={t('Batas percobaan per koneksi', 'Max attempts per connection')} error={form.errors.max_auth_tries}>
              <Input type="number" min={1} max={10} className="max-w-32" {...form.bind('max_auth_tries')} />
            </FormField>
            <div><Button type="submit" loading={form.submitting} disabled={!d.installed}>{t('Simpan dan terapkan', 'Save and apply')}</Button></div>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader title={t('Kondisi saat ini', 'Current state')} />
        <CardContent>
          <KeyValueList items={[
            { label: t('IP Anda', 'Your IP'), value: <span className="font-mono">{d.your_ip}</span> },
            { label: t('Kunci root', 'Root key'), value: d.root_key_present ? t('Ada', 'Present') : t('Belum ada', 'None') },
            { label: 'Firewall', value: d.firewall_enabled ? t('Aktif', 'On') : t('Mati', 'Off') },
            { label: t('Berkas konfigurasi', 'Config file'), value: <span className="break-all font-mono text-xs">{d.config_file}</span> },
          ]} />
        </CardContent>
      </Card>
    </div>
  );
}
