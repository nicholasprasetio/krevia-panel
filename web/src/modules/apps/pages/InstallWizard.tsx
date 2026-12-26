import { ArrowLeft, ArrowRight, CheckCircle2, ExternalLink, Globe, LogIn, Rocket } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Alert, Badge, Button, Card, CardContent, CardFooter, EmptyState, ErrorState, FormField, Input, JobProgressDialog, KeyValueList, PageHeader, PageLoader, PasswordInput, Select, Steps } from '@/components/ui';
import { errorMessage, isApiError } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { t, tm } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { appsBase, categoryLabel, languageName, type CatalogEntry, type Install, type JobRes } from '../api';
import { useInstallActions } from '../components/useInstallActions';

interface DetailRes extends CatalogEntry {
  domains: { id: number; name: string; php_version: string; compatible: boolean; php_message: import('@/lib/i18n').Text | null }[];
}
interface TargetsRes {
  items: { id: number; name: string; installs: { id: number; app: string; path: string }[] }[];
}

const PATH_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+){0,2}$/;
const USER_RE = /^[A-Za-z0-9._@-]{3,60}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Same rule as the server (`zPassword`): at least 8 characters and 3 of: lower, upper, digit, symbol. */
const strongEnough = (p: string) => p.length >= 8 && [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(p)).length >= 3;
const STEP_FIELDS: Record<string, number> = { domain_id: 0, path: 0, title: 1, language: 1, admin_user: 1, admin_email: 1, admin_password: 1, db_engine: 1 };

export default function InstallWizard() {
  const accountId = useAccountId();
  const { key = '' } = useParams();
  const base = appsBase(accountId);
  const detail = useApi<DetailRes>(`${base}/catalog/${key}`);
  const targets = useApi<TargetsRes>(`${base}/targets`);
  if (detail.isLoading || targets.isLoading) return <PageLoader />;
  if (detail.error || !detail.data) return <ErrorState error={detail.error} onRetry={() => detail.refetch()} backTo={hostingPath(accountId, 'apps')} />;
  return <Wizard app={detail.data} targets={targets.data?.items ?? []} accountId={accountId} />;
}

function Wizard({ app, targets, accountId }: { app: DetailRes; targets: TargetsRes['items']; accountId: number }) {
  const base = appsBase(accountId);
  const me = useMe();
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [started, setStarted] = useState<{ job: number; install: Install } | null>(null);
  const [done, setDone] = useState<Install | null>(null);
  const actions = useInstallActions(accountId);
  const outcome = useRef<'done' | 'failed' | null>(null);

  const firstOk = app.domains.find((d) => d.compatible) ?? app.domains[0];
  const form = useForm({
    domain_id: firstOk?.id ?? 0,
    path: '',
    title: '',
    language: app.languages.find((l) => l.code === 'id_ID')?.code ?? app.languages[0]?.code ?? 'id_ID',
    admin_user: '',
    admin_email: me?.user.email ?? '',
    admin_password: '',
    db_engine: 'mysql',
    sendTips: false,
  });
  const v = form.values;
  const domain = app.domains.find((d) => d.id === Number(v.domain_id));
  const cleanPath = v.path.trim().replace(/^\/+|\/+$/g, '').toLowerCase();
  const location = domain ? (cleanPath ? `${domain.name}/${cleanPath}` : domain.name) : '';

  useEffect(() => {
    if (!v.domain_id && firstOk) form.setValue('domain_id', firstOk.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstOk?.id]);

  const install = useApiMutation<Record<string, unknown>, JobRes>({ url: `${base}/installs`, invalidate: [base, `/api/accounts/${accountId}`], errorToast: false });

  function validate(s: number): boolean {
    const errs: Record<string, string> = {};
    if (s === 0) {
      if (!domain) errs.domain_id = t('Pilih domain tujuan.', 'Choose a target domain.');
      else if (!domain.compatible) errs.domain_id = domain.php_message ? tm(domain.php_message) : t('Versi PHP domain ini tidak cocok.', 'This domain’s PHP version is not compatible.');
      if (cleanPath) {
        if (app.root_only) errs.path = t(`${app.name} hanya bisa dipasang di folder utama domain.`, `${app.name} can only be installed in the domain root.`);
        else if (!PATH_RE.test(cleanPath)) errs.path = t('Maksimal 3 tingkat folder; hanya huruf, angka, titik, minus, garis bawah.', 'Up to 3 folder levels; only letters, numbers, dot, dash and underscore.');
      }
      const tg = targets.find((x) => x.id === Number(v.domain_id));
      if (tg?.installs.some((i) => i.path === cleanPath)) errs.path = t('Sudah ada aplikasi di lokasi ini. Pilih folder lain.', 'An application already exists here. Choose another folder.');
    } else if (s === 1) {
      if (!v.title.trim()) errs.title = t('Isi nama situs.', 'Enter a site name.');
      else if (v.title.length > 100) errs.title = t('Maksimal 100 karakter.', 'At most 100 characters.');
      if (app.has_admin) {
        if (!USER_RE.test(v.admin_user)) errs.admin_user = t('3-60 karakter: huruf, angka, titik, minus, garis bawah, @.', '3-60 characters: letters, numbers, dot, dash, underscore, @.');
        if (!EMAIL_RE.test(v.admin_email)) errs.admin_email = t('Masukkan alamat email yang valid.', 'Enter a valid email address.');
        if (!strongEnough(v.admin_password)) errs.admin_password = t('Minimal 8 karakter dengan 3 dari: huruf kecil, huruf besar, angka, simbol. Tombol buat sandi membuatkan yang kuat.', 'At least 8 characters with 3 of: lowercase, uppercase, digit, symbol. The generate button makes a strong one.');
      }
    }
    for (const k of Object.keys(errs)) form.setError(k, errs[k]);
    return Object.keys(errs).length === 0;
  }

  function next() {
    if (validate(step)) setStep(step + 1);
  }

  async function submit() {
    if (!validate(0)) return setStep(0);
    if (!validate(1)) return setStep(1);
    const body: Record<string, unknown> = { app: app.key, domain_id: Number(v.domain_id), path: cleanPath, title: v.title.trim(), language: v.language };
    if (app.has_admin) Object.assign(body, { admin_user: v.admin_user, admin_email: v.admin_email, admin_password: v.admin_password });
    if (app.needs_database && app.db_engines.length > 1) body.db_engine = v.db_engine;
    form.setSubmitting(true);
    try {
      const res = await install.mutateAsync(body);
      setStarted({ job: res.job.id, install: res.install as Install });
    } catch (e) {
      if (isApiError(e) && form.applyApiError(e)) {
        const steps = Object.keys(e.fields ?? {}).map((f) => STEP_FIELDS[f] ?? 1);
        setStep(steps.length ? Math.min(...steps) : 0);
        toast.error(errorMessage(e));
      } else if (isApiError(e) && e.status === 409) {
        // location conflicts (folder not empty, another app inside): show them on the folder field
        form.setError('path', e.message);
        setStep(0);
      } else toast.error(errorMessage(e));
    } finally {
      form.setSubmitting(false);
    }
  }

  const STEPS = [
    { title: t('Lokasi', 'Location'), description: t('Domain dan folder', 'Domain and folder') },
    { title: t('Situs & admin', 'Site & admin'), description: t('Nama dan akun login', 'Name and login') },
    { title: t('Tinjau', 'Review'), description: t('Cek lalu pasang', 'Check, then install') },
  ];

  const back = { to: hostingPath(accountId, 'apps'), label: t('Semua aplikasi', 'All applications') };

  if (done) {
    return (
      <div className="grid gap-6">
        <PageHeader back={back} title={t(`${app.name} berhasil dipasang`, `${app.name} installed`)} />
        <Card>
          <CardContent>
            <EmptyState
              icon={CheckCircle2}
              title={t('Situs Anda sudah siap!', 'Your site is ready!')}
              description={
                app.web_setup
                  ? t('Selesaikan pengaturan terakhir di browser untuk mulai memakai aplikasi ini.', 'Finish the last setup steps in your browser to start using this application.')
                  : t('Buka situs untuk melihat hasilnya, atau masuk ke dashboard admin untuk mulai menulis dan mengatur tampilan.', 'Open the site to see the result, or sign in to the admin dashboard to start writing and styling.')
              }
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button variant="outline" icon={ExternalLink} href={done.url}>{t('Buka situs', 'Open site')}</Button>
                  {done.admin_url && <Button icon={LogIn} onClick={() => actions.adminLogin(done)}>{done.is_wordpress ? t('Masuk ke admin (1 klik)', 'Sign in to admin (1 click)') : t('Buka halaman admin', 'Open admin page')}</Button>}
                </div>
              }
              secondary={<Button variant="link" to={hostingPath(accountId, `apps/installs/${done.id}`)}>{t('Kelola aplikasi ini', 'Manage this application')}</Button>}
            />
          </CardContent>
        </Card>
        {actions.dialogs}
      </div>
    );
  }

  if (!app.domains.length) {
    return (
      <div className="grid gap-6">
        <PageHeader back={back} title={t(`Pasang ${app.name}`, `Install ${app.name}`)} />
        <EmptyState icon={Globe} title={t('Belum ada domain untuk dipakai', 'No domain to use yet')} description={t('Tambahkan domain atau subdomain dulu, lalu kembali ke sini.', 'Add a domain or subdomain first, then come back here.')} action={<Button to={hostingPath(accountId, 'domains')}>{t('Kelola domain', 'Manage domains')}</Button>} />
      </div>
    );
  }

  return (
    <div className="grid gap-6">
      <PageHeader
        back={back}
        title={t(`Pasang ${app.name}`, `Install ${app.name}`)}
        description={tm(app.description)}
        badge={<Badge outline>v{app.version}</Badge>}
      />
      {app.notes.length > 0 && (
        <Alert tone="info">
          {app.notes.map((n, i) => (
            <p key={i}>{tm(n)}</p>
          ))}
        </Alert>
      )}
      <Card>
        <CardContent className="grid gap-6">
          <Steps steps={STEPS} current={step} onStepClick={(i) => i < step && setStep(i)} />

          {step === 0 && (
            <div className="grid max-w-2xl gap-4">
              <FormField label={t('Pasang di domain', 'Install on domain')} error={form.errors.domain_id} required>
                <Select
                  value={String(v.domain_id)}
                  onChange={(e) => form.setValue('domain_id', Number(e.target.value))}
                  options={app.domains.map((d) => ({ value: String(d.id), label: `${d.name} (PHP ${d.php_version})${d.compatible ? '' : t(' — PHP tidak cocok', ' — PHP not compatible')}`, disabled: !d.compatible }))}
                />
              </FormField>
              <FormField
                label={t('Folder', 'Folder')}
                optional
                hint={app.root_only ? t(`${app.name} selalu dipasang di folder utama domain.`, `${app.name} is always installed in the domain root.`) : t('Kosongkan untuk memasang di alamat utama. Contoh: blog → domain.id/blog', 'Leave empty to install at the main address. Example: blog → domain.id/blog')}
                error={form.errors.path}
              >
                <Input prefix={`${domain?.name ?? ''}/`} mono disabled={app.root_only} placeholder="blog" {...form.bind('path')} />
              </FormField>
              <div className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm">
                <span className="text-fg-muted">{t('Alamat situs: ', 'Site address: ')}</span>
                <span className="font-mono text-fg">{`https://${location}`}</span>
              </div>
              <p className="text-xs text-fg-subtle">{t('Folder tujuan harus kosong. File lama seperti index.html aman, akan diberi cadangan.', 'The target folder must be empty. An old index.html is safe and gets a backup copy.')}</p>
            </div>
          )}

          {step === 1 && (
            <div className="grid max-w-2xl gap-4">
              <FormField label={t('Nama situs', 'Site name')} hint={t('Tampil di judul situs. Bisa diubah nanti.', 'Shown as the site title. You can change it later.')} error={form.errors.title} required>
                <Input autoFocus maxLength={100} placeholder={t('Toko Kopi Nusantara', 'My Awesome Site')} {...form.bind('title')} />
              </FormField>
              {app.languages.length > 1 && (
                <FormField label={t('Bahasa', 'Language')} error={form.errors.language}>
                  <Select value={v.language} onChange={(e) => form.setValue('language', e.target.value)} options={app.languages.map((l) => ({ value: l.code, label: languageName(l.code) === l.code ? l.label : languageName(l.code) }))} />
                </FormField>
              )}
              {app.has_admin && (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <FormField label={t('Username admin', 'Admin username')} hint={t('Hindari “admin” agar sulit ditebak.', 'Avoid “admin” — it is easy to guess.')} error={form.errors.admin_user} required>
                      <Input autoComplete="off" {...form.bind('admin_user')} />
                    </FormField>
                    <FormField label={t('Email admin', 'Admin email')} hint={t('Untuk reset kata sandi dan notifikasi.', 'For password resets and notifications.')} error={form.errors.admin_email} required>
                      <Input type="email" autoComplete="off" {...form.bind('admin_email')} />
                    </FormField>
                  </div>
                  <FormField label={t('Kata sandi admin', 'Admin password')} hint={t('Simpan di tempat aman — kata sandi ini tidak disimpan panel.', 'Keep it somewhere safe — the panel does not store this password.')} error={form.errors.admin_password} required>
                    <PasswordInput generate showStrength autoComplete="new-password" value={v.admin_password} onValueChange={(x) => form.setValue('admin_password', x)} />
                  </FormField>
                </>
              )}
              {app.needs_database && app.db_engines.length > 1 && (
                <FormField label={t('Jenis database', 'Database type')} hint={t('MySQL cocok untuk hampir semua kasus.', 'MySQL fits almost every case.')} error={form.errors.db_engine}>
                  <Select value={v.db_engine} onChange={(e) => form.setValue('db_engine', e.target.value)} options={app.db_engines.map((d) => ({ value: d, label: d === 'postgresql' ? 'PostgreSQL' : 'MySQL / MariaDB' }))} />
                </FormField>
              )}
              {!app.has_admin && (
                <Alert tone="info">{t('Akun admin dibuat di langkah pengaturan awal aplikasi setelah pemasangan.', 'The admin account is created in the application’s own setup step after installing.')}</Alert>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="grid max-w-2xl gap-4">
              <KeyValueList
                columns={1}
                items={[
                  { label: t('Aplikasi', 'Application'), value: `${app.name} ${app.version}` },
                  { label: t('Alamat situs', 'Site address'), value: `https://${location}`, mono: true },
                  { label: t('Nama situs', 'Site name'), value: v.title },
                  { label: t('Bahasa', 'Language'), value: languageName(v.language) },
                  { label: t('Admin', 'Admin'), value: v.admin_user ? `${v.admin_user} (${v.admin_email})` : null, hidden: !app.has_admin },
                  { label: t('Database', 'Database'), value: t('Dibuat otomatis', 'Created automatically'), hidden: !app.needs_database },
                ]}
              />
              <Alert tone="info" icon={Rocket}>
                {t('Pemasangan berjalan di latar belakang dan biasanya selesai dalam 1-3 menit. Jika gagal, semua perubahan dibatalkan otomatis.', 'Installation runs in the background and usually takes 1-3 minutes. If it fails, every change is rolled back automatically.')}
              </Alert>
            </div>
          )}
        </CardContent>
        <CardFooter className="justify-between">
          <Button variant="outline" icon={ArrowLeft} disabled={step === 0 || form.submitting} onClick={() => setStep(step - 1)}>
            {t('Kembali', 'Back')}
          </Button>
          {step < 2 ? (
            <Button iconRight={ArrowRight} onClick={next}>{t('Lanjut', 'Next')}</Button>
          ) : (
            <Button icon={Rocket} loading={form.submitting} onClick={submit}>{t(`Pasang ${app.name}`, `Install ${app.name}`)}</Button>
          )}
        </CardFooter>
      </Card>

      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-subtle">
        <span>{categoryLabel(app.category)}</span>
        <span>{t('Lisensi', 'License')} {app.license}</span>
        {app.php_min && <span>PHP {app.php_min}{app.php_max ? `–${app.php_max}` : '+'}</span>}
        <span>≥ {app.min_disk_mb} MB</span>
        <a className="inline-flex items-center gap-1 text-primary-text hover:underline" href={app.homepage} target="_blank" rel="noreferrer">{t('Situs resmi', 'Official site')} <ExternalLink className="size-3" /></a>
      </p>

      <JobProgressDialog
        jobId={started?.job ?? null}
        title={t(`Memasang ${app.name}`, `Installing ${app.name}`)}
        description={started ? `https://${locationOf2(started.install)}` : undefined}
        successMessage={t(`${app.name} berhasil dipasang`, `${app.name} installed successfully`)}
        onDone={() => {
          outcome.current = 'done';
          invalidate(base);
          if (started) setDone(started.install);
        }}
        onFailed={() => {
          outcome.current = 'failed';
          invalidate(base);
        }}
        onClose={() => {
          const o = outcome.current;
          outcome.current = null;
          setStarted(null);
          if (!o) navigate(hostingPath(accountId, 'apps/installed'));
        }}
      />
      {actions.dialogs}
    </div>
  );
}

function locationOf2(i: Install) {
  return i.path ? `${i.domain}/${i.path}` : i.domain;
}
