import { Archive } from 'lucide-react';
import { useState } from 'react';
import { Checkbox, FormDialog, FormField, RadioGroup, Switch, Textarea, Input } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { t, tm } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { BACKUP_TYPES, hostBase, itemsOf } from '../api';

interface Props {
  accountId: number | string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onStarted: (jobId: number) => void;
}

interface Db { engine: string; name: string }

export function CreateBackupDialog({ accountId, open, onOpenChange, onStarted }: Props) {
  const base = hostBase(accountId);
  const dbQ = useApi<any>(open ? `/api/accounts/${accountId}/databases` : null, { params: { perPage: 100 } });
  const dbs = itemsOf<Db>(dbQ.data);
  const form = useForm({ type: 'full', note: '', allDbs: true, excludes: '' });
  const [picked, setPicked] = useState<string[]>([]);
  const create = useApiMutation<any, { job: { id: number } }>({ url: base, invalidate: [base], errorToast: false });
  const type = form.values.type;
  const withDbs = (type === 'full' || type === 'databases') && dbs.length > 0;
  const withFiles = type === 'full' || type === 'files' || type === 'email';
  const close = (v: boolean) => { onOpenChange(v); if (!v) { form.reset(); setPicked([]); } };

  return (
    <FormDialog
      open={open}
      onOpenChange={close}
      icon={Archive}
      size="lg"
      title={t('Buat cadangan', 'Create a backup')}
      description={t('Cadangan dibuat di latar belakang. Anda bisa menutup jendela ini dan tetap memakai panel.', 'The backup runs in the background. You can close this window and keep using the panel.')}
      submitLabel={t('Mulai cadangan', 'Start backup')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        if (withDbs && !v.allDbs && picked.length === 0) {
          form.applyApiError(new ApiError(400, 'validation', '', { databases: t('Pilih minimal satu database.', 'Pick at least one database.') }));
          return;
        }
        const body: Record<string, unknown> = { type: v.type };
        if (v.note.trim()) body.note = v.note.trim();
        if (withDbs && !v.allDbs) body.databases = picked.map((k) => ({ engine: k.split(':')[0], name: k.slice(k.indexOf(':') + 1) }));
        const ex = v.excludes.split('\n').map((s) => s.trim()).filter(Boolean);
        if (withFiles && ex.length) body.excludes = ex;
        let res;
        try { res = await create.mutateAsync(body); }
        catch (e) {
          // Server field keys such as "excludes.0" or "databases.1.name" belong to the visible field.
          if (e instanceof ApiError && Object.keys(e.fields ?? {}).length) {
            const f: Record<string, string> = {};
            for (const [k, msg] of Object.entries(e.fields)) { const top = k.split('.')[0]; if (!f[top]) f[top] = msg; }
            throw new ApiError(e.status, e.code, e.message, f);
          }
          throw e;
        }
        close(false);
        onStarted(res.job.id);
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Apa yang dicadangkan?', 'What to back up?')} error={form.errors.type}>
          <RadioGroup
            variant="cards"
            columns={2}
            value={form.values.type}
            onValueChange={(v) => form.setValue('type', v)}
            options={BACKUP_TYPES.map((x) => ({ value: x.value, label: tm(x.label), description: tm(x.description), icon: x.icon }))}
            aria-label={t('Jenis cadangan', 'Backup type')}
          />
        </FormField>
        {withDbs && (
          <div className="grid gap-2 rounded-lg border border-line p-3">
            <Switch label={t('Semua database', 'All databases')} description={t(`${dbs.length} database akan ikut dicadangkan.`, `All ${dbs.length} databases are included.`)} {...form.bindCheck('allDbs')} />
            {!form.values.allDbs && (
              <FormField label={t('Pilih database', 'Choose databases')} error={form.errors.databases as any}>
                <div className="grid max-h-40 gap-1 overflow-auto" role="group">
                  {dbs.map((d) => {
                    const k = `${d.engine}:${d.name}`;
                    return (
                      <Checkbox key={k} label={<span className="font-mono text-sm">{d.name}</span>} checked={picked.includes(k)}
                        onCheckedChange={(c) => setPicked((p) => (c ? [...p, k] : p.filter((x) => x !== k)))} />
                    );
                  })}
                </div>
              </FormField>
            )}
          </div>
        )}
        <FormField label={t('Catatan', 'Note')} optional hint={t('Contoh: Sebelum update tema. Maksimal 200 karakter.', 'Example: Before theme update. Max 200 characters.')} error={form.errors.note}>
          <Input maxLength={200} {...form.bind('note')} />
        </FormField>
        {withFiles && (
          <FormField label={t('Lewati folder', 'Skip folders')} optional hint={t('Satu folder per baris, relatif dari folder home. Contoh: public_html/cache', 'One folder per line, relative to your home folder. Example: public_html/cache')} error={form.errors.excludes}>
            <Textarea mono rows={3} placeholder="public_html/cache" {...form.bind('excludes')} />
          </FormField>
        )}
      </div>
    </FormDialog>
  );
}
