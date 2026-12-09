import { Check, CheckCircle2, Circle, Globe, Loader2, UserPlus, Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  Alert, Button, Card, CardContent, CardFooter, Dialog, ErrorState, FormField, Input, KeyValueList, PageHeader, PageLoader, PasswordInput,
  RadioGroup, ReadonlyField, Select, Steps, Switch, Textarea, UsageMeter,
} from '@/components/ui';
import { api, isApiError } from '@/lib/api';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatMB } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { invalidate } from '@/lib/query';
import { cn } from '@/lib/utils';
import { useForm } from '@/lib/useForm';
import { passwordProblem, personName, showWarnings, useAccountsMeta, type AdminAccount, type Capacity } from '../api';
import { OwnerPicker } from '../components/OwnerPicker';

interface CreateResult {
  account: AdminAccount;
  password: string | null;
  owner_created: { id: number; username: string; password: string | null } | null;
  warnings?: unknown[];
}

const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

const PROGRESS_STEPS = [
  { id: 'Membuat pengguna sistem dan folder', en: 'Creating the system user and folders' },
  { id: 'Menerapkan batas paket (kuota & performa)', en: 'Applying package limits (quota & performance)' },
  { id: 'Menyiapkan DNS dan konfigurasi web', en: 'Preparing DNS and web configuration' },
  { id: 'Menyelesaikan dan mengirim email selamat datang', en: 'Finishing up and sending the welcome email' },
];

export default function CreateAccount() {
  const me = useMe();
  const superAdmin = isSuperAdmin(me);
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const form = useForm({
    domain: '', username: '', usernameTouched: false,
    reseller_id: '',
    owner_mode: 'existing', owner_id: 0, owner_label: '',
    new_username: '', new_email: '', new_name: '', new_phone: '', new_company: '',
    package_id: '', php_version: '', shell_access: 'default', ip_address: '',
    password_mode: 'generate', password: '',
    billing_cycle: '', next_due_date: '', notes: '',
    send_welcome: true, send_credentials: false, ignore_reseller_limits: false,
  });
  const v = form.values;
  const metaQ = useAccountsMeta(superAdmin ? v.reseller_id || undefined : undefined);
  const meta = metaQ.data;
  const [progress, setProgress] = useState<{ phase: number; result?: CreateResult } | null>(null);
  const [usernameState, setUsernameState] = useState<{ valid?: boolean; available?: boolean; reason?: string; checking?: boolean }>({});

  // Auto-suggest a username from the domain until the admin edits it by hand.
  const suggestSeq = useRef(0);
  useEffect(() => {
    if (v.usernameTouched || !DOMAIN_RE.test(v.domain.trim())) return;
    const seq = ++suggestSeq.current;
    setUsernameState({ checking: true });
    const timer = setTimeout(() => {
      api<{ username: string; valid: boolean; available: boolean; reason?: string }>('/api/admin/accounts/suggest-username', { query: { domain: v.domain.trim().toLowerCase() } })
        .then((r) => {
          if (seq !== suggestSeq.current) return;
          form.setValue('username', r.username);
          setUsernameState({ valid: r.valid, available: r.available, reason: r.reason });
        })
        .catch(() => seq === suggestSeq.current && setUsernameState({}));
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.domain, v.usernameTouched]);

  // Check availability when the admin types a username manually.
  useEffect(() => {
    if (!v.usernameTouched) return;
    if (v.username.length < 3) return void setUsernameState({});
    const seq = ++suggestSeq.current;
    setUsernameState({ checking: true });
    const timer = setTimeout(() => {
      api<{ valid: boolean; available: boolean; reason?: string }>('/api/admin/accounts/suggest-username', { query: { username: v.username } })
        .then((r) => seq === suggestSeq.current && setUsernameState({ valid: r.valid, available: r.available, reason: r.reason }))
        .catch(() => seq === suggestSeq.current && setUsernameState({}));
    }, 350);
    return () => clearTimeout(timer);
  }, [v.username, v.usernameTouched]);

  if (metaQ.isLoading && !meta) return <PageLoader />;
  if (metaQ.error || !meta) return <ErrorState error={metaQ.error} onRetry={() => void metaQ.refetch()} />;
  if (!meta.can.create) {
    return (
      <div className="grid gap-6">
        <PageHeader title={t('Buat akun hosting', 'Create hosting account')} back={{ to: adminPath('accounts'), label: t('Semua akun', 'All accounts') }} />
        <Alert tone="warning">{t('Anda tidak punya izin untuk membuat akun hosting.', 'You do not have permission to create hosting accounts.')}</Alert>
      </div>
    );
  }

  const pkg = meta.packages.find((p) => String(p.id) === v.package_id);
  const phpOptions = (pkg?.allowed_php_versions?.length ? pkg.allowed_php_versions : meta.server.php_versions) ?? [];
  const capacity: Capacity | null | undefined = superAdmin ? meta.resellers?.find((r) => String(r.id) === v.reseller_id)?.capacity : meta.capacity;
  const minLen = meta.password_policy.min_length;
  const passwordLabel = v.password_mode === 'generate' ? t('Dibuat otomatis', 'Generated automatically') : '••••••••';

  const STEPS = [
    { title: t('Domain & pemilik', 'Domain & owner') },
    { title: t('Paket & pengaturan', 'Package & settings') },
    { title: t('Tinjau', 'Review') },
  ];

  function validateStep(s: number): boolean {
    let ok = true;
    const fail = (k: string, id: string, en: string) => { form.setError(k, t(id, en)); ok = false; };
    if (s === 0) {
      const d = v.domain.trim();
      if (!d) fail('domain', 'Domain wajib diisi', 'Domain is required');
      else if (!DOMAIN_RE.test(d)) fail('domain', 'Contoh penulisan yang benar: tokoanda.id', 'Example of a valid domain: yourshop.id');
      if (!v.username) fail('username', 'Nama pengguna wajib diisi', 'Username is required');
      else if (usernameState.valid === false || usernameState.available === false) fail('username', usernameState.reason || t('Nama pengguna tidak tersedia', 'Username is not available'), usernameState.reason || 'Username is not available');
      if (v.owner_mode === 'existing' && !v.owner_id) fail('owner_id', 'Pilih pelanggan pemilik akun ini', 'Choose the customer who owns this account');
      if (v.owner_mode === 'new') {
        if (v.new_username.trim().length < 3) fail('new_username', 'Minimal 3 karakter', 'At least 3 characters');
        if (!/^\S+@\S+\.\S+$/.test(v.new_email)) fail('new_email', 'Alamat email belum benar', 'Enter a valid email address');
        if (!v.new_name.trim()) fail('new_name', 'Nama wajib diisi', 'Name is required');
      }
    }
    if (s === 1) {
      if (!v.package_id) fail('package_id', 'Pilih satu paket', 'Choose a package');
      const problem = v.password_mode === 'manual' ? passwordProblem(v.password, minLen) : null;
      if (problem) fail('password', problem.id, problem.en);
    }
    return ok;
  }

  const next = () => { if (validateStep(step)) setStep(step + 1); };

  async function submit() {
    if (!validateStep(0) || !validateStep(1)) return;
    const body: Record<string, unknown> = {
      domain: v.domain.trim().toLowerCase(),
      username: v.username,
      package_id: Number(v.package_id),
      send_welcome: v.send_welcome,
      send_credentials: v.send_credentials,
    };
    if (v.owner_mode === 'existing') body.owner_id = v.owner_id;
    else body.new_owner = { username: v.new_username.trim(), email: v.new_email.trim(), name: v.new_name.trim(), phone: v.new_phone || undefined, company: v.new_company || undefined };
    if (superAdmin && v.reseller_id) body.reseller_id = Number(v.reseller_id);
    if (v.password_mode === 'manual') body.password = v.password;
    if (v.php_version) body.php_version = v.php_version;
    if (v.shell_access !== 'default') body.shell_access = v.shell_access === 'on';
    if (v.ip_address) body.ip_address = v.ip_address;
    if (v.notes.trim()) body.notes = v.notes.trim();
    if (v.next_due_date) body.next_due_date = v.next_due_date;
    if (v.billing_cycle) body.billing_cycle = v.billing_cycle;
    if (superAdmin && v.ignore_reseller_limits) body.ignore_reseller_limits = true;

    setProgress({ phase: 0 });
    // The API creates the account in one request; the checklist animates while it runs.
    const ticker = setInterval(() => setProgress((p) => (p && !p.result && p.phase < PROGRESS_STEPS.length - 1 ? { phase: p.phase + 1 } : p)), 900);
    try {
      const res = await api<CreateResult>('/api/admin/accounts', { method: 'POST', body });
      clearInterval(ticker);
      void invalidate('/api/admin/accounts', '/api/accounts');
      showWarnings(res);
      setProgress({ phase: PROGRESS_STEPS.length, result: res });
    } catch (e) {
      clearInterval(ticker);
      setProgress(null);
      if (isApiError(e) && Object.keys(e.fields).length) {
        form.applyApiError(e);
        const f = Object.keys(e.fields);
        setStep(f.some((k) => ['domain', 'username', 'owner_id', 'reseller_id'].some((p) => k.startsWith(p)) || k.startsWith('new_owner')) ? 0 : 1);
      } else {
        const { toast } = await import('sonner');
        toast.error(isApiError(e) ? e.message : t('Gagal membuat akun. Coba lagi.', 'Could not create the account. Please try again.'));
        if (isApiError(e) && e.status === 409) setStep(0);
      }
    }
  }

  const done = progress?.result;
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={UserPlus}
        title={t('Buat akun hosting', 'Create hosting account')}
        description={t('Tiga langkah singkat. Pengguna sistem, folder, DNS dan SSL disiapkan otomatis.', 'Three quick steps. The system user, folders, DNS and SSL are prepared automatically.')}
        back={{ to: adminPath('accounts'), label: t('Semua akun', 'All accounts') }}
      />
      <Card>
        <CardContent className="grid gap-6">
          <Steps steps={STEPS} current={step} onStepClick={(i) => i < step && setStep(i)} />

          {step === 0 && (
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="grid content-start gap-4">
                <FormField label={t('Nama domain', 'Domain name')} hint={t('Domain utama akun, contoh: tokoanda.id', 'The main domain of the account, e.g. yourshop.id')} error={form.errors.domain} required>
                  <Input icon={Globe} autoFocus placeholder="tokoanda.id" {...form.bind('domain')} />
                </FormField>
                <FormField
                  label={t('Nama pengguna sistem', 'System username')}
                  hint={usernameState.checking ? t('Memeriksa ketersediaan…', 'Checking availability…') : usernameState.available && usernameState.valid !== false ? t('Tersedia. 3-16 huruf kecil atau angka, diawali huruf.', 'Available. 3-16 lowercase letters or digits, starting with a letter.') : t('Dibuat otomatis dari domain. Boleh diubah.', 'Suggested from the domain. You can change it.')}
                  error={form.errors.username || (usernameState.valid === false || usernameState.available === false ? usernameState.reason || t('Tidak tersedia', 'Not available') : undefined)}
                  required
                >
                  <Input mono value={v.username} maxLength={16} onChange={(e) => { form.setValues({ username: e.target.value.toLowerCase(), usernameTouched: true }); }} />
                </FormField>
                {superAdmin && (
                  <FormField label="Reseller" optional hint={t('Kosongkan bila akun langsung di bawah Anda.', 'Leave empty if the account belongs directly to you.')} error={form.errors.reseller_id}>
                    <Select
                      value={v.reseller_id}
                      onChange={(e) => form.setValues({ reseller_id: e.target.value, package_id: '', owner_id: 0, owner_label: '' })}
                      options={[{ value: '', label: t('Tanpa reseller', 'No reseller') }, ...(meta.resellers ?? []).map((r) => ({ value: String(r.id), label: r.name || r.username }))]}
                    />
                  </FormField>
                )}
              </div>
              <div className="grid content-start gap-4">
                <FormField label={t('Pemilik akun', 'Account owner')} error={form.errors.owner_id} required>
                  <RadioGroup
                    value={v.owner_mode}
                    onValueChange={(m) => form.setValue('owner_mode', m)}
                    orientation="horizontal"
                    options={[
                      { value: 'existing', label: t('Pelanggan yang sudah ada', 'Existing customer'), icon: Users },
                      { value: 'new', label: t('Pelanggan baru', 'New customer'), icon: UserPlus, disabled: !meta.can.manage_customers },
                    ]}
                  />
                </FormField>
                {v.owner_mode === 'existing' ? (
                  <OwnerPicker resellerId={superAdmin ? v.reseller_id : ''} selectedId={v.owner_id} onSelect={(o) => form.setValues({ owner_id: o.id, owner_label: personName(o) })} invalid={!!form.errors.owner_id} />
                ) : (
                  <div className="grid gap-4 rounded-lg border border-line bg-surface-2 p-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <FormField label={t('Nama lengkap', 'Full name')} error={form.errors.new_name || form.errors['new_owner.name']} required><Input autoComplete="off" {...form.bind('new_name')} /></FormField>
                      <FormField label={t('Nama pengguna panel', 'Panel username')} error={form.errors.new_username || form.errors['new_owner.username']} required><Input mono autoComplete="off" {...form.bind('new_username')} /></FormField>
                    </div>
                    <FormField label="Email" hint={t('Kata sandi login panel dikirim ke email ini.', 'The panel login password is sent to this email.')} error={form.errors.new_email || form.errors['new_owner.email']} required><Input type="email" autoComplete="off" {...form.bind('new_email')} /></FormField>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <FormField label={t('Telepon', 'Phone')} optional><Input {...form.bind('new_phone')} /></FormField>
                      <FormField label={t('Perusahaan', 'Company')} optional><Input {...form.bind('new_company')} /></FormField>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="grid gap-6">
              <FormField label={t('Paket hosting', 'Hosting package')} error={form.errors.package_id} required>
                {meta.packages.length === 0 ? (
                  <Alert tone="warning" action={<Button size="sm" variant="outline" to={adminPath('packages/new')}>{t('Buat paket', 'Create package')}</Button>}>
                    {t('Belum ada paket yang bisa dipakai. Buat paket dulu.', 'There is no package available yet. Create one first.')}
                  </Alert>
                ) : (
                  <RadioGroup
                    variant="cards"
                    columns={3}
                    value={v.package_id}
                    onValueChange={(id) => form.setValues({ package_id: id, php_version: '' })}
                    options={meta.packages.map((p) => ({
                      value: String(p.id),
                      label: p.name,
                      description: `${formatMB(p.disk_mb, { zeroIsUnlimited: true })} ${t('disk', 'disk')} · ${p.max_domains ? p.max_domains : t('tak terbatas', 'unlimited')} domain · ${p.max_email_accounts ? p.max_email_accounts : t('tak terbatas', 'unlimited')} email`,
                    }))}
                  />
                )}
              </FormField>
              {capacity && <CapacityNote capacity={capacity} pkgDisk={pkg?.disk_mb} pkgBw={pkg?.bandwidth_mb} />}

              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                <FormField label={t('Versi PHP', 'PHP version')} hint={t('Kosong = bawaan paket', 'Empty = package default')}>
                  <Select value={v.php_version} onChange={(e) => form.setValue('php_version', e.target.value)} options={[{ value: '', label: t('Bawaan', 'Default') + ` (${meta.server.default_php})` }, ...phpOptions.map((x) => ({ value: x, label: `PHP ${x}` }))]} />
                </FormField>
                <FormField label={t('Akses shell (SSH)', 'Shell access (SSH)')}>
                  <Select value={v.shell_access} onChange={(e) => form.setValue('shell_access', e.target.value)} options={[
                    { value: 'default', label: t(`Ikuti paket (${pkg?.shell_access ? 'aktif' : 'nonaktif'})`, `Follow package (${pkg?.shell_access ? 'on' : 'off'})`) },
                    { value: 'on', label: t('Aktifkan', 'Enable') },
                    { value: 'off', label: t('Nonaktifkan', 'Disable') },
                  ]} />
                </FormField>
                <FormField label={t('Alamat IP', 'IP address')} hint={t('IP dedicated hanya untuk satu akun.', 'A dedicated IP belongs to one account only.')} error={form.errors.ip_address}>
                  <Select value={v.ip_address} onChange={(e) => form.setValue('ip_address', e.target.value)} options={[
                    { value: '', label: t(`IP bersama (${meta.server.ip_address})`, `Shared IP (${meta.server.ip_address})`) },
                    ...meta.ips.filter((i) => i.available && i.address !== meta.server.ip_address).map((i) => ({ value: i.address, label: `${i.address}${i.is_shared ? '' : ' (dedicated)'}` })),
                  ]} />
                </FormField>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <FormField label={t('Kata sandi sistem (FTP/SSH)', 'System password (FTP/SSH)')} error={form.errors.password}>
                  <div className="grid gap-3">
                    <RadioGroup value={v.password_mode} onValueChange={(m) => form.setValue('password_mode', m)} options={[
                      { value: 'generate', label: t('Buatkan otomatis (disarankan)', 'Generate for me (recommended)') },
                      { value: 'manual', label: t('Saya ketik sendiri', 'I will type one') },
                    ]} />
                    {v.password_mode === 'manual' && (
                      <PasswordInput generate showStrength autoComplete="new-password" value={v.password} onValueChange={(x) => form.setValue('password', x)} />
                    )}
                  </div>
                </FormField>
                <div className="grid content-start gap-3">
                  <Switch {...form.bindCheck('send_welcome')} label={t('Kirim email selamat datang ke pemilik', 'Send a welcome email to the owner')} />
                  <Switch {...form.bindCheck('send_credentials')} disabled={!v.send_welcome} label={t('Sertakan kata sandi di email', 'Include passwords in the email')} description={t('Kurang aman; pelanggan sebaiknya mengganti kata sandi setelah masuk.', 'Less secure; the customer should change the password after logging in.')} />
                  {superAdmin && v.reseller_id && <Switch {...form.bindCheck('ignore_reseller_limits')} label={t('Abaikan batas reseller', 'Ignore reseller limits')} />}
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-3">
                <FormField label={t('Siklus tagihan', 'Billing cycle')} optional>
                  <Select value={v.billing_cycle} onChange={(e) => form.setValue('billing_cycle', e.target.value)} options={[
                    { value: '', label: t('Tidak diatur', 'Not set') }, { value: 'monthly', label: t('Bulanan', 'Monthly') }, { value: 'yearly', label: t('Tahunan', 'Yearly') },
                  ]} />
                </FormField>
                <FormField label={t('Jatuh tempo berikutnya', 'Next due date')} optional error={form.errors.next_due_date}>
                  <Input type="date" {...form.bind('next_due_date')} />
                </FormField>
                <FormField label={t('Catatan internal', 'Internal note')} optional hint={t('Hanya terlihat oleh staf.', 'Visible to staff only.')}>
                  <Textarea rows={2} {...form.bind('notes')} />
                </FormField>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="grid gap-4">
              <Alert tone="info">{t('Periksa sekali lagi. Anda masih bisa kembali untuk mengubah.', 'Have one more look. You can still go back to change things.')}</Alert>
              <KeyValueList
                columns={2}
                items={[
                  { label: 'Domain', value: v.domain.trim().toLowerCase(), mono: true },
                  { label: t('Nama pengguna', 'Username'), value: v.username, mono: true },
                  { label: t('Pemilik', 'Owner'), value: v.owner_mode === 'existing' ? v.owner_label : `${v.new_name} (${v.new_username}) · ${t('pelanggan baru', 'new customer')}` },
                  { label: 'Reseller', value: superAdmin ? meta.resellers?.find((r) => String(r.id) === v.reseller_id)?.name || t('Tanpa reseller', 'No reseller') : '', hidden: !superAdmin },
                  { label: t('Paket', 'Package'), value: pkg?.name ?? '-' },
                  { label: 'PHP', value: v.php_version || `${meta.server.default_php} (${t('bawaan', 'default')})` },
                  { label: 'Shell', value: v.shell_access === 'default' ? t('Ikuti paket', 'Follow package') : v.shell_access === 'on' ? t('Aktif', 'On') : t('Nonaktif', 'Off') },
                  { label: 'IP', value: v.ip_address || meta.server.ip_address, mono: true },
                  { label: t('Kata sandi', 'Password'), value: passwordLabel },
                  { label: t('Email selamat datang', 'Welcome email'), value: v.send_welcome ? t('Dikirim', 'Sent') : t('Tidak dikirim', 'Not sent') },
                ]}
              />
              {pkg && <p className="text-sm text-fg-muted">{t('Batas paket: ', 'Package limits: ')}{formatMB(pkg.disk_mb, { zeroIsUnlimited: true })} disk, {formatMB(pkg.bandwidth_mb, { zeroIsUnlimited: true })} {t('trafik/bulan', 'traffic/month')}.</p>}
              {capacity && <CapacityNote capacity={capacity} pkgDisk={pkg?.disk_mb} pkgBw={pkg?.bandwidth_mb} />}
            </div>
          )}
        </CardContent>
        <CardFooter className="justify-between">
          <Button variant="outline" disabled={step === 0 || !!progress} onClick={() => setStep(step - 1)}>{t('Kembali', 'Back')}</Button>
          {step < 2 ? <Button onClick={next}>{t('Lanjut', 'Next')}</Button> : <Button icon={Check} loading={!!progress && !done} onClick={() => void submit()}>{t('Buat akun', 'Create account')}</Button>}
        </CardFooter>
      </Card>

      <Dialog
        open={!!progress}
        onOpenChange={(o) => { if (!o && done) { setProgress(null); form.reset(); setStep(0); } }}
        dismissable={!!done}
        icon={done ? CheckCircle2 : Loader2}
        title={done ? t('Akun berhasil dibuat', 'Account created') : t('Sedang membuat akun…', 'Creating the account…')}
        description={done ? t(`${done.account.primary_domain} siap dipakai.`, `${done.account.primary_domain} is ready.`) : t('Mohon tunggu sebentar, jangan tutup halaman ini.', 'Please wait a moment and keep this page open.')}
        footer={done && (
          <>
            <Button variant="outline" onClick={() => { setProgress(null); form.reset(); setStep(0); }}>{t('Buat akun lagi', 'Create another')}</Button>
            <Button onClick={() => navigate(adminPath(`accounts/${done.account.id}`))}>{t('Buka detail akun', 'Open account')}</Button>
          </>
        )}
      >
        {!done ? (
          <ul className="grid gap-3">
            {PROGRESS_STEPS.map((s, i) => (
              <li key={s.en} className={cn('flex items-center gap-2 text-sm', i > (progress?.phase ?? 0) ? 'text-fg-subtle' : 'text-fg')}>
                {i < (progress?.phase ?? 0) ? <CheckCircle2 className="size-4 text-success" aria-hidden /> : i === (progress?.phase ?? 0) ? <Loader2 className="size-4 animate-spin text-primary-text" aria-hidden /> : <Circle className="size-4" aria-hidden />}
                {t(s.id, s.en)}
              </li>
            ))}
          </ul>
        ) : (
          <div className="grid gap-4">
            {done.password && <FormField label={t('Kata sandi sistem (FTP/SSH)', 'System password (FTP/SSH)')} hint={t('Simpan sekarang. Demi keamanan tidak ditampilkan lagi.', 'Save it now. For security it is not shown again.')}><ReadonlyField value={done.password} /></FormField>}
            {done.owner_created?.password && <FormField label={t(`Kata sandi login panel (${done.owner_created.username})`, `Panel login password (${done.owner_created.username})`)}><ReadonlyField value={done.owner_created.password} /></FormField>}
            {!done.password && !done.owner_created?.password && <p className="text-sm text-fg-muted">{t('Kata sandi yang Anda masukkan sudah diterapkan.', 'The password you entered has been applied.')}</p>}
            {done.owner_created && <Alert tone="success">{t(`Pelanggan baru ${done.owner_created.username} ikut dibuat.`, `The new customer ${done.owner_created.username} was created too.`)}</Alert>}
          </div>
        )}
      </Dialog>
    </div>
  );
}

function CapacityNote({ capacity, pkgDisk, pkgBw }: { capacity: Capacity; pkgDisk?: number; pkgBw?: number }) {
  const r = capacity.remaining;
  const over = (rem: number | null, need?: number) => rem !== null && need !== undefined && (need === 0 || need > rem);
  const warn = (r.accounts !== null && r.accounts < 1) || (!capacity.limits.overselling && (over(r.disk_mb, pkgDisk) || over(r.bandwidth_mb, pkgBw)));
  return (
    <div className="grid gap-3 rounded-lg border border-line bg-surface-2 p-4">
      <p className="text-sm font-medium">{t('Kapasitas reseller', 'Reseller capacity')}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <UsageMeter compact label={t('Akun', 'Accounts')} value={capacity.allocated.accounts} limit={capacity.limits.max_accounts} unit="count" />
        <UsageMeter compact label={t('Disk dialokasikan', 'Disk allocated')} value={capacity.allocated.disk_mb} limit={capacity.limits.disk_mb} unit="mb" />
        <UsageMeter compact label={t('Trafik dialokasikan', 'Traffic allocated')} value={capacity.allocated.bandwidth_mb} limit={capacity.limits.bandwidth_mb} unit="mb" />
      </div>
      {warn && <Alert tone="warning">{t('Paket ini akan melewati kapasitas reseller. Pembuatan akun bisa ditolak.', 'This package would exceed the reseller capacity. Creation may be refused.')}</Alert>}
    </div>
  );
}
