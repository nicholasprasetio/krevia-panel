import { Database, FileSearch, History, Layers, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Checkbox, Dialog, FormField, Input, KeyValueList, RadioGroup, Select, Steps, Switch } from '@/components/ui';
import { formatBytes, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { hostBase, typeLabel, type Backup } from '../api';
import { BackupBrowser } from './BackupBrowser';

type Mode = 'all' | 'parts' | 'files' | 'database';
const PART_LABEL: Record<string, { id: string; en: string }> = {
  files: { id: 'File website', en: 'Website files' },
  databases: { id: 'Database', en: 'Databases' },
  email: { id: 'Email', en: 'Email' },
  dns: { id: 'Pengaturan DNS', en: 'DNS settings' },
};

interface Props {
  accountId: number | string;
  backup: Backup;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onStarted: (jobId: number) => void;
  initialMode?: Mode;
  initialPaths?: string[];
}

export function RestoreWizard({ accountId, backup, open, onOpenChange, onStarted, initialMode, initialPaths }: Props) {
  const inc = backup.includes ?? {};
  const dbs = inc.databases ?? [];
  const parts = useMemo(() => {
    const p: string[] = [];
    if (inc.files) p.push('files');
    if (dbs.length) p.push('databases');
    if (inc.mail) p.push('email');
    if (inc.dns) p.push('dns');
    return p;
  }, [inc.files, inc.mail, inc.dns, dbs.length]);

  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<Mode>('all');
  const [pickedParts, setPickedParts] = useState<string[]>(parts);
  const [pickedDbs, setPickedDbs] = useState<string[]>(dbs.map((d) => `${d.engine}:${d.name}`));
  const [paths, setPaths] = useState<string[]>([]);
  const [into, setInto] = useState('');
  const [dbKey, setDbKey] = useState('');
  const [asName, setAsName] = useState('');
  const [overwrite, setOverwrite] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setStep(initialMode ? 1 : 0);
    setMode(initialMode ?? 'all');
    setPaths(initialPaths ?? []);
    setPickedParts(parts);
    setPickedDbs(dbs.map((d) => `${d.engine}:${d.name}`));
    setDbKey(dbs[0] ? `${dbs[0].engine}:${dbs[0].name}` : '');
    setAsName(''); setInto(''); setOverwrite(true); setErr(null); setFieldErr({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, backup.id]);

  const base = `${hostBase(accountId)}/${backup.id}`;
  const run = useApiMutation<any, { job: { id: number } }>({
    url: (v) => `${base}/${v.path}`,
    body: ({ path: _p, ...rest }) => rest,
    invalidate: [hostBase(accountId)],
    errorToast: false,
  });

  const modes = [
    { value: 'all', label: t('Pulihkan semuanya', 'Restore everything'), description: t('Kembalikan semua isi cadangan ini. File yang tidak ada di cadangan tidak dihapus.', 'Bring back everything in this backup. Files that are not in the backup are not deleted.'), icon: History },
    { value: 'parts', label: t('Pilih bagian', 'Choose parts'), description: t('Hanya file, database, email, atau DNS.', 'Only files, databases, email or DNS.'), icon: Layers, disabled: parts.length < 2 },
    { value: 'files', label: t('File atau folder tertentu', 'Specific files or folders'), description: t('Jelajahi isi cadangan lalu pilih yang dibutuhkan.', 'Browse the backup and pick what you need.'), icon: FileSearch, disabled: !inc.files },
    { value: 'database', label: t('Satu database', 'One database'), description: t('Kembalikan satu database, bisa sebagai salinan baru.', 'Restore a single database, optionally as a new copy.'), icon: Database, disabled: dbs.length === 0 },
  ];
  const steps = [{ title: t('Apa yang dipulihkan', 'What to restore') }, { title: t('Pilih detail', 'Details') }, { title: t('Tinjau', 'Review') }];

  const touchesFiles = mode === 'files' || mode === 'all' || (mode === 'parts' && pickedParts.includes('files'));
  const dbSel = dbs.find((d) => `${d.engine}:${d.name}` === dbKey);

  const detailOk = mode === 'all' ? true
    : mode === 'parts' ? pickedParts.length > 0 && (!pickedParts.includes('databases') || pickedDbs.length > 0)
    : mode === 'files' ? paths.length > 0
    : !!dbSel;

  const submit = async () => {
    setErr(null); setFieldErr({});
    try {
      let res;
      if (mode === 'all') res = await run.mutateAsync({ path: 'restore', overwrite });
      else if (mode === 'parts') {
        const body: any = { parts: pickedParts, overwrite };
        if (pickedParts.includes('databases') && pickedDbs.length !== dbs.length) body.databases = pickedDbs.map((k) => ({ engine: k.split(':')[0], name: k.slice(k.indexOf(':') + 1) }));
        res = await run.mutateAsync({ path: 'restore', ...body });
      } else if (mode === 'files') {
        const body: any = { paths, overwrite };
        if (into.trim()) body.into = into.trim();
        res = await run.mutateAsync({ path: 'restore/files', ...body });
      } else {
        const body: any = { engine: dbSel!.engine, name: dbSel!.name };
        if (asName.trim()) body.as = asName.trim();
        res = await run.mutateAsync({ path: 'restore/database', ...body });
      }
      onOpenChange(false);
      onStarted(res.job.id);
    } catch (e: any) {
      const fields: Record<string, string> = {};
      for (const [k, v] of Object.entries((e?.fields ?? {}) as Record<string, string>)) { const top = k.split('.')[0]; if (!fields[top]) fields[top] = v; }
      // Errors about an input on the details step: go back there and show them next to the field.
      if ((mode === 'database' && (fields.as || fields.name)) || (mode === 'files' && fields.into)) { setFieldErr(fields); setStep(1); return; }
      setErr(Object.keys(fields).length ? Object.values(fields).join(' ') : e?.message ?? String(e));
    }
  };

  const summary = (() => {
    if (mode === 'all') return t('Semua isi cadangan', 'Everything in the backup');
    if (mode === 'parts') return pickedParts.map((p) => t(PART_LABEL[p].id, PART_LABEL[p].en)).join(', ');
    if (mode === 'files') return t(`${paths.length} file/folder pilihan`, `${paths.length} selected file(s)/folder(s)`);
    return dbSel ? `${dbSel.name}${asName.trim() ? ` → ${asName.trim()}` : ''}` : '—';
  })();

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => !run.isPending && onOpenChange(v)}
      icon={RotateCcw}
      size="xl"
      title={t('Pulihkan dari cadangan', 'Restore from backup')}
      description={`${typeLabel(backup.type)} · ${formatDateTime(backup.created_at)}`}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button variant="outline" disabled={step === 0 || run.isPending} onClick={() => setStep(step - 1)}>{t('Kembali', 'Back')}</Button>
          <div className="flex gap-2">
            <Button variant="ghost" disabled={run.isPending} onClick={() => onOpenChange(false)}>{t('Batal', 'Cancel')}</Button>
            {step < 2 ? (
              <Button disabled={step === 1 && !detailOk} onClick={() => setStep(step + 1)}>{t('Lanjut', 'Next')}</Button>
            ) : (
              <Button loading={run.isPending} icon={RotateCcw} onClick={submit}>{t('Mulai pemulihan', 'Start restore')}</Button>
            )}
          </div>
        </div>
      }
    >
      <div className="grid gap-5">
        <Steps steps={steps} current={step} onStepClick={(i) => i < step && setStep(i)} />
        {step === 0 && (
          <RadioGroup variant="cards" columns={2} value={mode} onValueChange={(v) => setMode(v as Mode)} options={modes} aria-label={t('Cara pemulihan', 'Restore method')} />
        )}
        {step === 1 && mode === 'all' && (
          <Alert tone="info">{t('Seluruh isi cadangan akan dikembalikan. Anda bisa meninjau ringkasannya di langkah berikut.', 'Everything in the backup will be restored. You can review the summary on the next step.')}</Alert>
        )}
        {step === 1 && mode === 'parts' && (
          <div className="grid gap-4">
            <FormField label={t('Bagian yang dipulihkan', 'Parts to restore')}>
              <div className="grid gap-2" role="group">
                {parts.map((p) => (
                  <Checkbox key={p} label={t(PART_LABEL[p].id, PART_LABEL[p].en)} checked={pickedParts.includes(p)}
                    onCheckedChange={(c) => setPickedParts((x) => (c ? [...x, p] : x.filter((y) => y !== p)))} />
                ))}
              </div>
            </FormField>
            {pickedParts.includes('databases') && dbs.length > 1 && (
              <FormField label={t('Database yang dipulihkan', 'Databases to restore')}>
                <div className="grid gap-2" role="group">
                  {dbs.map((d) => {
                    const k = `${d.engine}:${d.name}`;
                    return <Checkbox key={k} label={<span className="font-mono text-sm">{d.name}</span>} checked={pickedDbs.includes(k)} onCheckedChange={(c) => setPickedDbs((x) => (c ? [...x, k] : x.filter((y) => y !== k)))} />;
                  })}
                </div>
              </FormField>
            )}
          </div>
        )}
        {step === 1 && mode === 'files' && (
          <div className="grid gap-4">
            <BackupBrowser accountId={accountId} backupId={backup.id} selected={paths} onChange={setPaths} />
            <FormField label={t('Pulihkan ke folder', 'Restore into folder')} optional error={fieldErr.into} hint={t('Kosongkan untuk mengembalikan ke lokasi asal. Isi mis. "restored" agar hasilnya ditaruh di folder terpisah.', 'Leave empty to restore to the original location. Enter e.g. "restored" to keep the result in a separate folder.')}>
              <Input mono value={into} onChange={(e) => { setInto(e.target.value); setFieldErr({}); }} placeholder="restored" />
            </FormField>
          </div>
        )}
        {step === 1 && mode === 'database' && (
          <div className="grid gap-4">
            <FormField label={t('Database', 'Database')} error={fieldErr.name}>
              <Select value={dbKey} onChange={(e) => setDbKey(e.target.value)} options={dbs.map((d) => ({ value: `${d.engine}:${d.name}`, label: `${d.name} (${d.engine === 'postgresql' ? 'PostgreSQL' : 'MariaDB'})` }))} />
            </FormField>
            <FormField label={t('Simpan sebagai database baru', 'Save as a new database')} optional error={fieldErr.as} hint={t('Kosongkan untuk menimpa database yang sama. Nama harus diawali nama pengguna akun, mis. akun_salinan.', 'Leave empty to replace the same database. The name must start with the account username, e.g. user_copy.')}>
              <Input mono value={asName} onChange={(e) => { setAsName(e.target.value); setFieldErr({}); }} placeholder={dbSel ? `${dbSel.name}_copy` : ''} />
            </FormField>
          </div>
        )}
        {step === 2 && (
          <div className="grid gap-4">
            <KeyValueList columns={2} items={[
              { label: t('Cadangan', 'Backup'), value: `#${backup.id} · ${typeLabel(backup.type)} · ${formatBytes(backup.size_bytes)}` },
              { label: t('Dibuat', 'Created'), value: formatDateTime(backup.created_at) },
              { label: t('Yang dipulihkan', 'Restoring'), value: summary },
              mode === 'files' && into.trim() ? { label: t('Ke folder', 'Into folder'), value: <span className="font-mono">{into.trim()}</span> } : { label: '', value: null, hidden: true },
            ]} />
            {touchesFiles && (
              <Switch label={t('Timpa file yang sudah ada', 'Overwrite existing files')} description={t('Jika mati, file dengan nama sama dibiarkan seperti sekarang.', 'When off, files with the same name stay as they are now.')} checked={overwrite} onCheckedChange={setOverwrite} />
            )}
            <Alert tone="warning" title={t('Sebelum melanjutkan', 'Before you continue')}>
              {mode === 'database' || (mode === 'parts' && pickedParts.includes('databases')) || mode === 'all'
                ? t('Isi database akan diganti dengan versi dari cadangan ini. Perubahan setelah tanggal cadangan di database tersebut akan hilang.', 'Database contents are replaced with the version in this backup. Changes made after the backup date are lost.')
                : t('File yang tidak ada di cadangan tidak akan dihapus.', 'Files that are not in the backup are not deleted.')}
            </Alert>
            {err && <Alert tone="danger">{err}</Alert>}
          </div>
        )}
      </div>
    </Dialog>
  );
}
