import { Database as DbIcon, KeyRound, Sparkles, Wand2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Dialog, FormDialog, FormField, KeyValueList, PasswordInput, RadioGroup, Select, Steps, Switch, CopyButton } from '@/components/ui';
import { t, tm, type Msg } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { isApiError } from '@/lib/api';
import { generatePassword } from '@/lib/utils';
import { useForm } from '@/lib/useForm';
import { dbBase, ENGINE_LABEL, validateSuffix, type Connection, type Database, type DbMeta, type DbUser, type Engine } from '../api';
import { inlineApiError, PrefixedInput, PrivilegeEditor } from './common';

const DB_WORD: Msg = { id: 'database', en: 'database' };
const USER_WORD: Msg = { id: 'pengguna', en: 'user' };

function CharsetFields({ meta, engine, charset, collation, onChange }: { meta?: DbMeta; engine: Engine; charset: string; collation: string; onChange: (cs: string, co: string) => void }) {
  const charsets = meta?.engines.find((e) => e.engine === engine)?.charsets;
  if (engine !== 'mysql' || !charsets) {
    return <p className="text-xs text-fg-muted">{t('PostgreSQL selalu memakai UTF8, cocok untuk semua bahasa.', 'PostgreSQL always uses UTF8, which supports every language.')}</p>;
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <FormField label={t('Set karakter', 'Character set')} hint={t('utf8mb4 mendukung emoji dan semua bahasa.', 'utf8mb4 supports emoji and every language.')}>
        <Select value={charset} onChange={(e) => onChange(e.target.value, charsets[e.target.value]?.[0] ?? '')} options={Object.keys(charsets).map((c) => ({ value: c, label: c }))} />
      </FormField>
      <FormField label={t('Urutan (kolasi)', 'Collation')}>
        <Select value={collation} onChange={(e) => onChange(charset, e.target.value)} options={(charsets[charset] ?? []).map((c) => ({ value: c, label: c }))} />
      </FormField>
    </div>
  );
}

/** Simple "create database" dialog. */
export function CreateDatabaseDialog({ accountId, meta, engines, engine, open, onOpenChange, onCreated }: { accountId: number; meta?: DbMeta; engines: Engine[]; engine: Engine; open: boolean; onOpenChange: (v: boolean) => void; onCreated?: (db: Database) => void }) {
  const base = dbBase(accountId);
  const form = useForm({ engine, name: '', charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci' }, {
    validate: (v) => ({ name: validateSuffix(v.name, meta, DB_WORD) ?? false }),
  });
  useEffect(() => { if (open) form.setValue('engine', engine); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open, engine]);
  const create = useApiMutation<any, Database>({
    url: base,
    invalidate: [base, `/api/accounts/${accountId}`],
    errorToast: false,
    success: { id: 'Berhasil membuat database', en: 'Database created' },
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
      icon={DbIcon}
      title={t('Buat database', 'Create database')}
      description={t('Database kosong untuk website atau aplikasi Anda. Buat pengguna dan beri akses setelahnya.', 'An empty database for your site or app. Create a user and grant access afterwards.')}
      submitLabel={t('Buat database', 'Create database')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: any = { engine: v.engine, name: v.name };
        if (v.engine === 'mysql') { body.charset = v.charset; body.collation = v.collation; }
        let db: Database;
        try { db = await create.mutateAsync(body); } catch (e) { return inlineApiError(e, [409], (m) => form.setError('name', m)); }
        onOpenChange(false);
        form.reset();
        onCreated?.(db);
      })}
    >
      <div className="grid gap-4">
        {engines.length > 1 && (
          <FormField label={t('Jenis database', 'Database engine')}>
            <RadioGroup
              variant="cards"
              columns={2}
              value={form.values.engine}
              onValueChange={(v) => form.setValue('engine', v as Engine)}
              options={engines.map((e) => ({ value: e, label: ENGINE_LABEL[e], description: e === 'mysql' ? t('WordPress, Laravel, kebanyakan aplikasi PHP', 'WordPress, Laravel, most PHP apps') : t('Aplikasi modern, Django, data analitik', 'Modern apps, Django, analytics') }))}
            />
          </FormField>
        )}
        <FormField label={t('Nama database', 'Database name')} hint={t('Huruf kecil, angka, dan garis bawah. Awalan akun ditambahkan otomatis.', 'Lowercase letters, digits and underscores. Your account prefix is added automatically.')} error={form.errors.name} required>
          <PrefixedInput meta={meta} autoFocus {...form.bind('name')} />
        </FormField>
        <CharsetFields meta={meta} engine={form.values.engine} charset={form.values.charset} collation={form.values.collation} onChange={(cs, co) => form.setValues({ charset: cs, collation: co })} />
      </div>
    </FormDialog>
  );
}

/** Create a database user. */
export function CreateUserDialog({ accountId, meta, engines, engine, open, onOpenChange }: { accountId: number; meta?: DbMeta; engines: Engine[]; engine: Engine; open: boolean; onOpenChange: (v: boolean) => void }) {
  const base = dbBase(accountId);
  const form = useForm({ engine, username: '', password: '' }, {
    validate: (v) => ({
      username: validateSuffix(v.username, meta, USER_WORD) ?? false,
      password: !v.password && { id: 'Wajib diisi', en: 'Required' },
    }),
  });
  useEffect(() => { if (open) form.setValue('engine', engine); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open, engine]);
  const create = useApiMutation<any, DbUser>({ url: `${base}/users`, invalidate: [base], errorToast: false, success: { id: 'Berhasil membuat pengguna database', en: 'Database user created' } });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
      icon={KeyRound}
      title={t('Buat pengguna database', 'Create database user')}
      description={t('Pengguna dipakai aplikasi Anda untuk masuk ke database. Beri akses ke database setelah dibuat.', 'Your app uses this user to sign in to a database. Grant it access after creating it.')}
      submitLabel={t('Buat pengguna', 'Create user')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        try { await create.mutateAsync(v); } catch (e) { return inlineApiError(e, [409], (m) => form.setError('username', m)); }
        onOpenChange(false);
        form.reset();
      })}
    >
      <div className="grid gap-4">
        {engines.length > 1 && (
          <FormField label={t('Jenis database', 'Database engine')}>
            <Select value={form.values.engine} onChange={(e) => form.setValue('engine', e.target.value as Engine)} options={engines.map((e) => ({ value: e, label: ENGINE_LABEL[e] }))} />
          </FormField>
        )}
        <FormField label={t('Nama pengguna', 'Username')} error={form.errors.username} required hint={t('Awalan akun ditambahkan otomatis.', 'Your account prefix is added automatically.')}>
          <PrefixedInput meta={meta} autoFocus {...form.bind('username')} />
        </FormField>
        <FormField label={t('Kata sandi', 'Password')} error={form.errors.password} required>
          <PasswordInput generate showStrength value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
        </FormField>
      </div>
    </FormDialog>
  );
}

/** Change a user's password. */
export function PasswordDialog({ accountId, user, onClose }: { accountId: number; user: DbUser | null; onClose: () => void }) {
  const base = dbBase(accountId);
  const form = useForm({ password: '' }, { validate: (v) => ({ password: !v.password && { id: 'Wajib diisi', en: 'Required' } }) });
  const change = useApiMutation<{ password: string }>({
    url: `${base}/users/${user?.id}/password`,
    invalidate: [`${base}/users`],
    errorToast: false,
    success: { id: 'Berhasil mengganti kata sandi', en: 'Password changed' },
  });
  return (
    <FormDialog
      open={!!user}
      onOpenChange={(v) => { if (!v) { onClose(); form.reset(); } }}
      icon={KeyRound}
      title={user ? t(`Ganti kata sandi ${user.username}`, `Change password for ${user.username}`) : ''}
      description={t('Perbarui juga kata sandi ini di file konfigurasi website Anda (misalnya wp-config.php), jika tidak website akan gagal terhubung.', 'Also update this password in your site configuration (for example wp-config.php), otherwise the site will fail to connect.')}
      submitLabel={t('Simpan kata sandi', 'Save password')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await change.mutateAsync(v);
        onClose();
        form.reset();
      })}
    >
      <FormField label={t('Kata sandi baru', 'New password')} error={form.errors.password} required>
        <PasswordInput generate showStrength autoFocus value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
      </FormField>
    </FormDialog>
  );
}

interface WizardForm { engine: Engine; database: string; username: string; password: string; privileges: string[]; charset: string; collation: string }

/** Database wizard: database + user + privileges in one flow. */
export function WizardDialog({ accountId, meta, engines, engine, open, onOpenChange, onDone }: { accountId: number; meta?: DbMeta; engines: Engine[]; engine: Engine; open: boolean; onOpenChange: (v: boolean) => void; onDone?: (engine: Engine) => void }) {
  const base = dbBase(accountId);
  const [step, setStep] = useState(0);
  const [errs, setErrs] = useState<Partial<Record<keyof WizardForm | 'submit', Msg>>>({});
  const [result, setResult] = useState<{ database: Database; user: DbUser; connection: Connection; password: string } | null>(null);
  const [linkName, setLinkName] = useState(true);
  const form = useForm<WizardForm>({ engine, database: '', username: '', password: '', privileges: ['ALL'], charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci' });
  const run = useApiMutation<any, { database: Database; user: DbUser; connection: Connection }>({ url: `${base}/wizard`, invalidate: [base, `/api/accounts/${accountId}`], errorToast: false });
  const allPrivs = useMemo(() => meta?.engines.find((e) => e.engine === form.values.engine)?.privileges ?? [], [meta, form.values.engine]);

  useEffect(() => { if (open) form.setValue('engine', engine); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open, engine]);

  const reset = () => { setStep(0); setErrs({}); setResult(null); setLinkName(true); form.reset(); };
  const close = (v: boolean) => { onOpenChange(v); if (!v) setTimeout(reset, 200); };

  const steps = [
    { title: t('Database', 'Database') },
    { title: t('Pengguna', 'User') },
    { title: t('Hak akses', 'Access') },
    { title: t('Tinjau', 'Review') },
  ];

  const v = form.values;
  const validateStep = (s: number) => {
    const e: Partial<Record<keyof WizardForm, Msg>> = {};
    if (s === 0) { const m = validateSuffix(v.database, meta, DB_WORD); if (m) e.database = m; }
    if (s === 1) {
      const m = validateSuffix(v.username, meta, USER_WORD); if (m) e.username = m;
      if (!v.password) e.password = { id: 'Wajib diisi', en: 'Required' };
    }
    if (s === 2 && !v.privileges.length) e.privileges = { id: 'Pilih minimal satu hak akses.', en: 'Pick at least one privilege.' };
    setErrs(e);
    return Object.keys(e).length === 0;
  };
  const next = () => {
    if (!validateStep(step)) return;
    if (step === 0 && linkName && !v.username) form.setValue('username', v.database.slice(0, Math.max(1, (meta ? meta.max_name_length - meta.prefix.length : 16))));
    // Pre-fill a strong password when the user step opens (validation of step 1 would block a later fill).
    if (step === 0 && !v.password) form.setValue('password', generatePassword(18));
    setStep(step + 1);
  };

  const submit = async () => {
    try {
      const body: any = { engine: v.engine, database: v.database, username: v.username, password: v.password, privileges: v.privileges };
      if (v.engine === 'mysql') { body.charset = v.charset; body.collation = v.collation; }
      const res = await run.mutateAsync(body);
      setResult({ ...res, password: v.password });
      onDone?.(v.engine);
    } catch (e) {
      if (isApiError(e) && Object.keys(e.fields).length) {
        const f = e.fields;
        setErrs(Object.fromEntries(Object.entries(f).map(([k, m]) => [k === 'name' ? 'database' : k, { id: m, en: m }])) as any);
        setStep(f.database || f.name || f.charset || f.collation ? 0 : f.username || f.password ? 1 : 2);
      } else {
        const msg = isApiError(e) ? e.message : t('Terjadi kesalahan. Coba lagi.', 'Something went wrong. Please try again.');
        // A 409 names either the user ("Pengguna database …" / "Database user …") or the database: show it on that step.
        const userConflict = isApiError(e) && e.status === 409 && /^(Pengguna|Database user)/i.test(msg);
        const dbConflict = isApiError(e) && e.status === 409 && !userConflict;
        if (userConflict) { setErrs({ username: { id: msg, en: msg } }); setStep(1); }
        else if (dbConflict) { setErrs({ database: { id: msg, en: msg } }); setStep(0); }
        else setErrs({ submit: { id: msg, en: msg } });
      }
    }
  };

  if (result) {
    return (
      <Dialog open={open} onOpenChange={close} icon={Sparkles} size="lg" title={t('Database siap dipakai', 'Your database is ready')}
        description={t('Simpan data di bawah ini. Kata sandi hanya ditampilkan sekali di sini.', 'Save the details below. The password is only shown here once.')}
        footer={<Button onClick={() => close(false)}>{t('Selesai', 'Done')}</Button>}>
        <div className="grid gap-4">
          <KeyValueList
            columns={1}
            items={[
              { label: t('Database', 'Database'), value: result.database.name, copy: result.database.name, mono: true },
              { label: t('Pengguna', 'Username'), value: result.user.username, copy: result.user.username, mono: true },
              { label: t('Kata sandi', 'Password'), value: result.password, copy: result.password, mono: true },
              { label: t('Host', 'Host'), value: `${result.connection.host}:${result.connection.port}`, copy: `${result.connection.host}:${result.connection.port}`, mono: true },
            ]}
          />
          <div className="flex justify-end">
            <CopyButton label={t('Salin semuanya', 'Copy everything')} value={`${t('Database', 'Database')}: ${result.database.name}\n${t('Pengguna', 'Username')}: ${result.user.username}\n${t('Kata sandi', 'Password')}: ${result.password}\nHost: ${result.connection.host}:${result.connection.port}`} />
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      icon={Wand2}
      size="xl"
      title={t('Wizard database', 'Database wizard')}
      description={t('Buat database, pengguna, dan hak akses sekaligus dalam empat langkah.', 'Create a database, a user and access in four quick steps.')}
      dismissable={!run.isPending}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button variant="outline" disabled={step === 0 || run.isPending} onClick={() => setStep(step - 1)}>{t('Kembali', 'Back')}</Button>
          {step < 3 ? <Button onClick={next}>{t('Lanjut', 'Next')}</Button> : <Button loading={run.isPending} onClick={submit}>{t('Buat sekarang', 'Create now')}</Button>}
        </div>
      }
    >
      <div className="grid gap-6">
        <Steps steps={steps} current={step} onStepClick={(i) => i < step && setStep(i)} />
        {step === 0 && (
          <div className="grid gap-4">
            {engines.length > 1 && (
              <FormField label={t('Jenis database', 'Database engine')}>
                <RadioGroup variant="cards" columns={2} value={v.engine} onValueChange={(x) => form.setValue('engine', x as Engine)}
                  options={engines.map((e) => ({ value: e, label: ENGINE_LABEL[e], description: e === 'mysql' ? t('Paling umum, cocok untuk WordPress', 'Most common, ideal for WordPress') : t('Fitur lanjutan untuk aplikasi modern', 'Advanced features for modern apps') }))} />
              </FormField>
            )}
            <FormField label={t('Nama database', 'Database name')} hint={t('Contoh: toko, blog, wp. Awalan akun ditambahkan otomatis.', 'Example: shop, blog, wp. Your account prefix is added automatically.')} error={errs.database ?? form.errors.database} required>
              <PrefixedInput meta={meta} autoFocus {...form.bind('database')} />
            </FormField>
            <CharsetFields meta={meta} engine={v.engine} charset={v.charset} collation={v.collation} onChange={(cs, co) => form.setValues({ charset: cs, collation: co })} />
          </div>
        )}
        {step === 1 && (
          <div className="grid gap-4">
            <FormField label={t('Nama pengguna', 'Username')} hint={t('Awalan akun ditambahkan otomatis. Boleh sama dengan nama database.', 'Your account prefix is added automatically. May match the database name.')} error={errs.username ?? form.errors.username} required>
              <PrefixedInput meta={meta} autoFocus {...form.bind('username')} />
            </FormField>
            <FormField label={t('Kata sandi', 'Password')} error={errs.password ?? form.errors.password} required>
              <PasswordInput generate showStrength value={v.password} onValueChange={(x) => form.setValue('password', x)} />
            </FormField>
            <Switch size="sm" checked={linkName} onCheckedChange={setLinkName} label={t('Samakan nama pengguna dengan nama database', 'Default the username to the database name')} />
          </div>
        )}
        {step === 2 && (
          <div className="grid gap-3">
            <p className="text-sm text-fg-muted">{t('Pilih apa yang boleh dilakukan pengguna ini. Untuk kebanyakan website, pilih semua hak akses.', 'Choose what this user may do. For most websites, pick full access.')}</p>
            <PrivilegeEditor engine={v.engine} all={allPrivs} value={v.privileges} onChange={(p) => form.setValue('privileges', p)} />
            {errs.privileges && <p className="text-xs text-danger" role="alert">{tm(errs.privileges)}</p>}
          </div>
        )}
        {step === 3 && (
          <div className="grid gap-4">
            <KeyValueList
              columns={2}
              items={[
                { label: t('Jenis', 'Engine'), value: ENGINE_LABEL[v.engine] },
                { label: t('Database', 'Database'), value: `${meta?.prefix ?? ''}${v.database}`, mono: true },
                { label: t('Pengguna', 'Username'), value: `${meta?.prefix ?? ''}${v.username}`, mono: true },
                { label: t('Hak akses', 'Access'), value: v.privileges.includes('ALL') ? t('Semua hak akses', 'Full access') : v.privileges.join(', ') },
              ]}
            />
            {errs.submit ? <Alert tone="danger">{tm(errs.submit)}</Alert> : <Alert tone="info">{t('Setelah dibuat, kata sandi ditampilkan sekali. Simpan di tempat aman.', 'After creation the password is shown once. Keep it somewhere safe.')}</Alert>}
          </div>
        )}
      </div>
    </Dialog>
  );
}
