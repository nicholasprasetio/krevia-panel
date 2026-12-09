import { CheckCircle2, FileArchive, KeyRound, Trash2, Upload, UserRound } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, Button, Card, CardContent, CardFooter, DataTable, FileDropzone, FormField, Input, JobProgressDialog, KeyValueList, PageHeader, PasswordInput, Select, Steps, Switch, confirm, type Column } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { api, ApiError } from '@/lib/api';
import { formatBytes, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath, hasPage } from '@/lib/modules';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ADMIN, itemsOf, type Destination } from '../api';
import { useOwners } from '../components/RestoreAccountDialog';
import { RestoreDetailDialog } from '../components/RestoreDetailDialog';

interface InboxItem { name: string; size: number; modified: string }
interface Analysis {
  cpanel_user?: string; suggested_username?: string; main_domain?: string; plan?: string; ip?: string;
  addon_domains?: { domain: string }[]; sub_domains?: unknown[]; parked_domains?: unknown[]; databases?: { name: string }[]; db_users?: unknown[];
  mailboxes?: { address: string }[]; forwarders?: unknown[]; dns_zones?: unknown[]; uncompressed_bytes?: number; warnings?: string[];
}
interface Done { account_id: number; username: string; restore_id: number; warnings?: string[] }

export default function AdminImport() {
  const me = useMe();
  const sa = isSuperAdmin(me);
  const inbox = useApi<{ items: InboxItem[]; directory: string }>(`${ADMIN}/import/inbox`);
  const dests = useApi<{ items: Destination[] }>(sa ? `${ADMIN}/destinations` : null);
  const meta = useApi<{ packages: { id: number; name: string }[] }>('/api/admin/accounts/meta');
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analyzeJob, setAnalyzeJob] = useState<number | null>(null);
  const [importJob, setImportJob] = useState<number | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [credsFor, setCredsFor] = useState<number | null>(null);
  const [destId, setDestId] = useState('');
  const [ownerSearch, setOwnerSearch] = useState('');
  const owners = useOwners(ownerSearch);
  const form = useForm({ owner_id: '', package_id: '', username: '', domain: '', password: '', keep_source: false });
  const remoteFiles = useApi<{ items: { key: string; size: number; modified: string }[] }>(destId ? `${ADMIN}/destinations/${destId}/files` : null, { retry: false });
  const analyze = useApiMutation<{ file: string }, { job: { id: number } }>({ url: `${ADMIN}/import/analyze`, errorToast: true });
  const start = useApiMutation<any, { job: { id: number } }>({ url: `${ADMIN}/import`, errorToast: false });
  const del = useApiMutation<InboxItem>({ method: 'DELETE', url: (f) => `${ADMIN}/import/inbox/${encodeURIComponent(f.name)}`, invalidate: [`${ADMIN}/import/inbox`], success: { id: 'Berhasil menghapus file', en: 'File deleted' } });
  const steps = [{ title: t('Pilih file', 'Choose file') }, { title: t('Periksa isi', 'Inspect') }, { title: t('Akun baru', 'New account') }, { title: t('Tinjau', 'Review') }];

  const pickFile = (name: string) => { setFile(name); setAnalysis(null); };
  const goAnalyze = async () => {
    if (!file) return;
    setStep(1);
    if (!analysis) {
      try { const r = await analyze.mutateAsync({ file }); setAnalyzeJob(r.job.id); }
      catch { setStep(0); /* the error toast is shown by the mutation */ }
    }
  };
  /** Step 2 → 3: show inline errors for missing fields instead of a silently disabled button. */
  const goReview = () => {
    const need = t('Wajib diisi.', 'Required.');
    const v = form.values;
    let ok = true;
    for (const k of ['owner_id', 'package_id', 'username', 'domain'] as const) {
      if (!String(v[k]).trim()) { form.setError(k, need); ok = false; }
    }
    if (ok) setStep(3);
  };
  const reset = () => { setStep(0); setFile(null); setAnalysis(null); setDone(null); form.reset(); };

  const cols: Column<InboxItem>[] = [
    { key: 'name', header: t('File', 'File'), primary: true, render: (f) => <span className="font-mono text-sm">{f.name}</span> },
    { key: 'size', header: t('Ukuran', 'Size'), align: 'right', render: (f) => formatBytes(f.size) },
    { key: 'modified', header: t('Diunggah', 'Uploaded'), hideBelowLg: true, render: (f) => formatDateTime(f.modified) },
    { key: 'pick', header: '', label: t('Pilih', 'Select'), align: 'right', render: (f) => <Button size="xs" variant={file === f.name ? 'primary' : 'outline'} icon={file === f.name ? CheckCircle2 : undefined} onClick={() => pickFile(f.name)}>{file === f.name ? t('Dipilih', 'Selected') : t('Pilih', 'Select')}</Button> },
  ];

  const A = analysis;
  const counts = A ? [
    { label: t('Domain', 'Domains'), value: 1 + (A.addon_domains?.length ?? 0) + (A.parked_domains?.length ?? 0) },
    { label: t('Subdomain', 'Subdomains'), value: A.sub_domains?.length ?? 0 },
    { label: t('Database', 'Databases'), value: A.databases?.length ?? 0 },
    { label: t('Kotak surat', 'Mailboxes'), value: A.mailboxes?.length ?? 0 },
    { label: t('Penerusan', 'Forwarders'), value: A.forwarders?.length ?? 0 },
    { label: t('Zona DNS', 'DNS zones'), value: A.dns_zones?.length ?? 0 },
  ] : [];

  const submit = async () => {
    if (!file) return;
    const v = form.values;
    const body: any = { file, owner_id: Number(v.owner_id), package_id: Number(v.package_id), username: v.username.trim(), domain: v.domain.trim(), keep_source: v.keep_source };
    if (v.password) body.password = v.password;
    form.setSubmitting(true);
    try {
      const r = await start.mutateAsync(body);
      setImportJob(r.job.id);
    } catch (e) {
      // Field errors belong to the "New account" step: go back there so they show next to the inputs.
      if (e instanceof ApiError && Object.keys(e.fields ?? {}).length) { form.applyApiError(e); setStep(2); }
      else toast.error(e instanceof Error ? e.message : String(e));
    } finally { form.setSubmitting(false); }
  };

  if (done) {
    return (
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
        <PageHeader icon={FileArchive} title={t('Impor cPanel', 'cPanel import')} />
        <Card><CardContent className="grid grid-cols-[minmax(0,1fr)] gap-4">
          <Alert tone="success" title={t('Impor selesai', 'Import finished')}>{t(`Akun ${done.username} berhasil dibuat dari file cPanel.`, `Account ${done.username} was created from the cPanel file.`)}</Alert>
          <Alert tone="warning" title={t('Perbarui konfigurasi aplikasi', 'Update your app configuration')}>{t('Pengguna database dibuat ulang dengan kata sandi baru. Perbarui file seperti wp-config.php dengan kata sandi baru tersebut.', 'Database users were recreated with new passwords. Update files such as wp-config.php with them.')}</Alert>
          {done.warnings && done.warnings.length > 0 && <Alert tone="warning" title={t('Peringatan', 'Warnings')}><ul className="list-disc pl-5">{done.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></Alert>}
          <div className="flex flex-wrap gap-2">
            <Button icon={KeyRound} onClick={() => setCredsFor(done.restore_id)}>{t('Lihat kata sandi baru', 'View new passwords')}</Button>
            {hasPage('admin', 'accounts') && <Button variant="outline" icon={UserRound} to={adminPath(`accounts/${done.account_id}`)}>{t('Buka akun', 'Open account')}</Button>}
            <Button variant="ghost" onClick={reset}>{t('Impor file lain', 'Import another file')}</Button>
          </div>
        </CardContent></Card>
        <RestoreDetailDialog url={credsFor ? `${ADMIN}/restores/${credsFor}` : null} credentialsUrl={credsFor ? `${ADMIN}/restores/${credsFor}/credentials` : undefined} onClose={() => setCredsFor(null)} />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader icon={FileArchive} title={t('Impor cPanel', 'cPanel import')} description={t('Pindahkan akun dari cPanel: file website, database, email, dan DNS dibuat ulang sebagai akun baru di sini.', 'Move an account from cPanel: website files, databases, email and DNS are recreated as a new account here.')} />
      <Card>
        <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-6">
          <Steps steps={steps} current={step} onStepClick={(i) => i < step && setStep(i)} />

          {step === 0 && (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
              <DataTable<InboxItem> rows={inbox.data?.items ?? []} loading={inbox.isLoading} error={inbox.error} onRetry={() => inbox.refetch()} columns={cols} pageSize={8} dense
                rowActions={(f) => [{ label: t('Hapus file', 'Delete file'), icon: Trash2, danger: true, onSelect: () => void confirm({ title: t(`Hapus ${f.name}?`, `Delete ${f.name}?`), description: t('File arsip ini dihapus dari server.', 'This archive file is removed from the server.'), danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: async () => { await del.mutateAsync(f); if (file === f.name) setFile(null); } }) }]}
                empty={{ icon: FileArchive, title: t('Belum ada file cPanel', 'No cPanel files yet'), description: t('Unggah file cpmove-namauser.tar.gz atau backup-*.tar.gz di bawah ini.', 'Upload a cpmove-username.tar.gz or backup-*.tar.gz file below.') }} />
              <FileDropzone url={`${ADMIN}/import/upload`} accept=".tar.gz,.tgz,application/gzip" maxSize={1024 ** 3}
                hint={t('Format .tar.gz atau .tgz dari cPanel (cpmove atau backup lengkap).', 'A .tar.gz or .tgz file from cPanel (cpmove or full backup).')}
                onComplete={(rs) => { if (rs.some((r) => r.ok)) { invalidate(`${ADMIN}/import/inbox`); const last = rs.filter((r) => r.ok).pop(); const n = (last?.response as any)?.name; if (n) pickFile(n); } }} />
              {inbox.data?.directory && <p className="break-all text-xs text-fg-muted">{t('File lebih dari 1 GB? Salin lewat scp ke folder ini di server:', 'File over 1 GB? Copy it with scp to this folder on the server:')} <code className="font-mono">{inbox.data.directory}</code></p>}
              {sa && (dests.data?.items?.length ?? 0) > 0 && (
                <div className="grid gap-3 rounded-lg border border-line p-3">
                  <p className="text-sm font-medium">{t('Atau ambil dari tujuan cadangan', 'Or fetch from a backup destination')}</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Select aria-label={t('Tujuan cadangan', 'Backup destination')} value={destId} onChange={(e) => setDestId(e.target.value)} placeholder={t('Pilih tujuan', 'Choose a destination')} options={(dests.data?.items ?? []).map((d) => ({ value: String(d.id), label: `${d.name} (${d.type.toUpperCase()})` }))} />
                    <Select aria-label={t('File di tujuan', 'File at destination')} disabled={!destId || remoteFiles.isLoading} value="" onChange={async (e) => {
                      const key = e.target.value; if (!key) return;
                      try { const r = await api<{ name: string }>(`${ADMIN}/import/inbox/from-destination`, { method: 'POST', body: { destination_id: Number(destId), key } }); toast.success(t('Berhasil mengambil file', 'File fetched successfully')); invalidate(`${ADMIN}/import/inbox`); pickFile(r.name); } catch (err: any) { toast.error(err?.message ?? String(err)); }
                    }} placeholder={remoteFiles.isLoading ? t('Memuat…', 'Loading…') : remoteFiles.error ? t('Tidak bisa membaca tujuan', 'Cannot read destination') : t('Pilih file', 'Choose a file')} options={itemsOf<{ key: string; size: number }>(remoteFiles.data).map((f) => ({ value: f.key, label: `${f.key} (${formatBytes(f.size)})` }))} />
                  </div>
                </div>
              )}
            </div>
          )}

          {step === 1 && (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
              {!A ? <Alert tone="info">{t('Memeriksa isi file. Ini bisa memakan waktu beberapa menit untuk file besar.', 'Inspecting the file. This can take a few minutes for large files.')}</Alert> : (
                <>
                  <KeyValueList columns={2} items={[
                    { label: t('File', 'File'), value: <span className="font-mono text-sm">{file}</span> },
                    { label: t('Pengguna cPanel', 'cPanel user'), value: A.cpanel_user, mono: true },
                    { label: t('Domain utama', 'Main domain'), value: A.main_domain, mono: true },
                    { label: t('Paket lama', 'Old plan'), value: A.plan },
                    { label: t('Ukuran tanpa kompres', 'Uncompressed size'), value: A.uncompressed_bytes != null ? formatBytes(A.uncompressed_bytes) : null },
                  ]} />
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                    {counts.map((c) => <div key={c.label} className="rounded-lg border border-line bg-surface-2 p-3"><div className="text-xl font-semibold">{c.value}</div><div className="text-xs text-fg-muted">{c.label}</div></div>)}
                  </div>
                  <KeyValueList items={[
                    { label: t('Domain', 'Domains'), value: [A.main_domain, ...(A.addon_domains ?? []).map((d) => d.domain)].filter(Boolean).join(', ') || null, mono: true },
                    { label: t('Database', 'Databases'), value: (A.databases ?? []).map((d) => d.name).join(', ') || null, mono: true },
                    { label: t('Kotak surat', 'Mailboxes'), value: (A.mailboxes ?? []).length ? (A.mailboxes ?? []).slice(0, 10).map((m) => m.address).join(', ') + ((A.mailboxes ?? []).length > 10 ? ` +${(A.mailboxes ?? []).length - 10}` : '') : null, mono: true },
                  ]} />
                  {A.warnings && A.warnings.length > 0 && <Alert tone="warning" title={t('Perlu diperhatikan', 'Worth knowing')}><ul className="list-disc pl-5">{A.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></Alert>}
                </>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="grid max-w-2xl gap-4">
              <FormField label={t('Pemilik akun', 'Account owner')} error={form.errors.owner_id} required hint={t('Pelanggan yang akan memiliki akun hasil impor.', 'The customer who will own the imported account.')}>
                <div className="grid gap-2">
                  <Input placeholder={t('Cari pelanggan…', 'Search customers…')} aria-label={t('Cari pelanggan', 'Search customers')} value={ownerSearch} onChange={(e) => setOwnerSearch(e.target.value)} />
                  <Select aria-label={t('Pemilik akun', 'Account owner')} value={form.values.owner_id} onChange={(e) => form.setValue('owner_id', e.target.value)} placeholder={t('Pilih pelanggan', 'Choose a customer')} options={owners.map((o) => ({ value: String(o.id), label: `${o.name || o.username} (${o.email})` }))} />
                </div>
              </FormField>
              <FormField label={t('Paket', 'Package')} error={form.errors.package_id} required><Select value={form.values.package_id} onChange={(e) => form.setValue('package_id', e.target.value)} placeholder={t('Pilih paket', 'Choose a package')} options={(meta.data?.packages ?? []).map((p) => ({ value: String(p.id), label: p.name }))} /></FormField>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label={t('Nama pengguna baru', 'New username')} error={form.errors.username} required hint={t('3–16 huruf kecil dan angka.', '3–16 lowercase letters and digits.')}><Input mono {...form.bind('username')} /></FormField>
                <FormField label={t('Domain utama', 'Main domain')} error={form.errors.domain} required><Input mono {...form.bind('domain')} /></FormField>
              </div>
              <FormField label={t('Kata sandi akun', 'Account password')} optional error={form.errors.password} hint={t('Kosongkan agar dibuat acak dan ditampilkan setelah impor.', 'Leave empty for a random one shown after the import.')}><PasswordInput generate value={form.values.password} onValueChange={(x) => form.setValue('password', x)} /></FormField>
              <Switch label={t('Simpan file sumber', 'Keep the source file')} description={t('Jika mati, file cPanel dihapus dari server setelah impor berhasil.', 'When off, the cPanel file is deleted from the server after a successful import.')} {...form.bindCheck('keep_source')} />
            </div>
          )}

          {step === 3 && (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
              <KeyValueList columns={2} items={[
                { label: t('File', 'File'), value: <span className="font-mono text-sm">{file}</span> },
                { label: t('Pengguna baru', 'New username'), value: form.values.username, mono: true },
                { label: t('Domain', 'Domain'), value: form.values.domain, mono: true },
                { label: t('Pemilik', 'Owner'), value: owners.find((o) => String(o.id) === form.values.owner_id)?.username },
                { label: t('Paket', 'Package'), value: meta.data?.packages.find((p) => String(p.id) === form.values.package_id)?.name },
              ]} />
              <Alert tone="info">{t('Pengguna database dibuat ulang dengan kata sandi baru yang acak. Kata sandi email tetap berlaku. Anda bisa melihat kata sandi baru setelah impor selesai.', 'Database users are recreated with new random passwords. Email passwords keep working. You can view the new passwords once the import is done.')}</Alert>
            </div>
          )}
        </CardContent>
        <CardFooter className="justify-between">
          <Button variant="outline" disabled={step === 0} onClick={() => setStep(step - 1)}>{t('Kembali', 'Back')}</Button>
          {step === 0 && <Button icon={Upload} disabled={!file} loading={analyze.isPending} onClick={goAnalyze}>{t('Periksa isi file', 'Inspect file')}</Button>}
          {step === 1 && <Button disabled={!A} onClick={() => { if (!form.values.username) form.setValues({ ...form.values, username: A?.suggested_username ?? '', domain: A?.main_domain ?? '' }); setStep(2); }}>{t('Lanjut', 'Next')}</Button>}
          {step === 2 && <Button onClick={goReview}>{t('Lanjut', 'Next')}</Button>}
          {step === 3 && <Button loading={form.submitting} onClick={() => void submit()}>{t('Mulai impor', 'Start import')}</Button>}
        </CardFooter>
      </Card>
      <JobProgressDialog jobId={analyzeJob} onClose={() => setAnalyzeJob(null)} title={t('Memeriksa file cPanel', 'Inspecting cPanel file')} onDone={(j) => setAnalysis(j.result)} onFailed={() => setStep(0)} />
      <JobProgressDialog jobId={importJob} onClose={() => setImportJob(null)} title={t('Mengimpor akun cPanel', 'Importing cPanel account')} successMessage={t('Berhasil mengimpor akun', 'Account imported successfully')}
        onDone={(j) => { setImportJob(null); setDone(j.result); toast.success(t('Berhasil mengimpor akun', 'Account imported successfully')); invalidate(ADMIN); invalidate(`/api/admin/accounts`); }} onFailed={() => setStep(2)} />
    </div>
  );
}
