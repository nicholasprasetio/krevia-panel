import { Monitor, Moon, Sun, UserRound } from 'lucide-react';
import { useState } from 'react';
import { Avatar, Badge, Card, CardContent, ErrorState, FormField, Input, KeyValueList, PageHeader, PageLoader, PasswordInput, RadioGroup, SaveBar, Section, SectionStack, Textarea } from '@/components/ui';
import { refreshMe, type User } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { getLocale, setLocale, t, type Locale } from '@/lib/i18n';
import { getTheme, setTheme, type ThemePref } from '@/lib/theme';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { useSessionOnly } from '../api';

const ROLE_LABEL: Record<string, string> = { super_admin: 'Super admin', admin: 'Reseller / Admin', customer: 'Pelanggan' };

export default function Profile() {
  const { data, error, refetch } = useApi<{ user: User }>('/api/me');
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <PageLoader />;
  return <ProfileForm user={data.user} />;
}

function ProfileForm({ user }: { user: User }) {
  const { blocked } = useSessionOnly();
  const initial = { name: user.name ?? '', email: user.email ?? '', phone: user.phone ?? '', company: user.company ?? '', address: user.address ?? '', current_password: '' };
  const form = useForm(initial);
  const save = useApiMutation<Record<string, string>, { user: User }>({
    method: 'PATCH', url: '/api/me/profile', invalidate: ['/api/me', '/api/auth/me'], errorToast: false,
    success: { id: 'Berhasil menyimpan profil', en: 'Profile saved successfully' },
  });
  const v = form.values;
  const emailChanged = v.email.trim().toLowerCase() !== (user.email ?? '').toLowerCase();

  const submit = form.handleSubmit(async (x) => {
    const body: Record<string, string> = {};
    (['name', 'phone', 'company', 'address'] as const).forEach((k) => { if (x[k] !== initial[k]) body[k] = x[k]; });
    if (emailChanged) { body.email = x.email.trim(); body.current_password = x.current_password; }
    const res = await save.mutateAsync(body);
    form.reset({ name: res.user.name ?? '', email: res.user.email ?? '', phone: res.user.phone ?? '', company: res.user.company ?? '', address: res.user.address ?? '', current_password: '' });
    void refreshMe();
  });

  return (
    <div className="grid gap-6 pb-24">
      <PageHeader
        icon={UserRound}
        title={t('Profil saya', 'My profile')}
        description={t('Data diri dan preferensi tampilan akun Anda.', 'Your personal details and display preferences.')}
        badge={<Badge tone="primary">{ROLE_LABEL[user.role] ?? user.role}</Badge>}
      />
      <Card>
        <CardContent className="grid gap-4">
          <div className="flex items-center gap-3">
            <Avatar name={user.name || user.username} size="lg" />
            <div className="min-w-0">
              <p className="truncate font-semibold">{user.name || user.username}</p>
              <p className="truncate text-sm text-fg-muted">{user.email}</p>
            </div>
          </div>
          <KeyValueList
            columns={2}
            dense
            items={[
              { label: t('Nama pengguna', 'Username'), value: user.username, mono: true, copy: user.username },
              { label: t('Terdaftar sejak', 'Member since'), value: formatDateTime(user.created_at) },
              { label: t('Login terakhir', 'Last sign-in'), value: user.last_login_at ? formatDateTime(user.last_login_at) : '-' },
              { label: t('Dari alamat IP', 'From IP address'), value: user.last_login_ip ?? '-', mono: true },
            ]}
          />
        </CardContent>
      </Card>
      <SectionStack>
        <Section title={t('Data diri', 'Personal details')} description={t('Nama dan kontak Anda dipakai di invoice, tiket bantuan, dan email dari panel.', 'Your name and contact are used on invoices, support tickets and panel emails.')}>
          <form className="grid max-w-2xl gap-4" onSubmit={submit}>
            <div className="grid items-start gap-4 sm:grid-cols-2">
              <FormField label={t('Nama lengkap', 'Full name')} error={form.errors.name} required><Input autoComplete="name" {...form.bind('name')} /></FormField>
              <FormField label={t('Alamat email', 'Email address')} error={form.errors.email} required hint={t('Untuk login dan pemberitahuan.', 'For sign-in and notifications.')}>
                <Input type="email" autoComplete="email" {...form.bind('email')} />
              </FormField>
              <FormField label={t('Nomor telepon', 'Phone number')} error={form.errors.phone} optional><Input type="tel" autoComplete="tel" placeholder="+62 812 0000 0000" {...form.bind('phone')} /></FormField>
              <FormField label={t('Perusahaan', 'Company')} error={form.errors.company} optional><Input autoComplete="organization" {...form.bind('company')} /></FormField>
            </div>
            <FormField label={t('Alamat', 'Address')} error={form.errors.address} optional><Textarea rows={3} autoComplete="street-address" {...form.bind('address')} /></FormField>
            {emailChanged && (
              <FormField
                label={t('Kata sandi saat ini', 'Current password')}
                error={form.errors.current_password}
                hint={blocked ? t('Email hanya bisa diganti dari login browser biasa.', 'Email can only be changed from a normal browser login.') : t('Diperlukan untuk mengganti email. Kami juga memberi tahu alamat lama Anda.', 'Required to change your email. We also notify your old address.')}
                required
              >
                <PasswordInput autoComplete="current-password" disabled={blocked} {...form.bind('current_password')} />
              </FormField>
            )}
          </form>
        </Section>
        <Section title={t('Tampilan', 'Appearance')} description={t('Bahasa dan tema tersimpan di akun Anda dan dipakai di semua perangkat.', 'Language and theme are saved to your account and used on every device.')}>
          <Preferences />
        </Section>
      </SectionStack>
      <SaveBar dirty={form.dirty} saving={form.submitting} onSave={submit} onReset={() => form.reset()} saveLabel={t('Simpan profil', 'Save profile')} />
    </div>
  );
}

function Preferences() {
  const [locale, setLoc] = useState<Locale>(getLocale());
  const [theme, setThm] = useState<ThemePref>(getTheme());
  return (
    <div className="grid max-w-2xl gap-6">
      <FormField label={t('Bahasa', 'Language')}>
        <RadioGroup
          variant="cards"
          columns={2}
          value={locale}
          onValueChange={(x) => { setLoc(x as Locale); setLocale(x as Locale); void refreshMe(); }}
          options={[{ value: 'id', label: 'Bahasa Indonesia' }, { value: 'en', label: 'English' }]}
          aria-label={t('Bahasa', 'Language')}
        />
      </FormField>
      <FormField label={t('Tema', 'Theme')}>
        <RadioGroup
          variant="cards"
          columns={3}
          value={theme}
          onValueChange={(x) => { setThm(x as ThemePref); setTheme(x as ThemePref); }}
          options={[
            { value: 'light', label: t('Terang', 'Light'), icon: Sun },
            { value: 'dark', label: t('Gelap', 'Dark'), icon: Moon },
            { value: 'system', label: t('Ikuti perangkat', 'Match device'), icon: Monitor },
          ]}
          aria-label={t('Tema', 'Theme')}
        />
      </FormField>
    </div>
  );
}
