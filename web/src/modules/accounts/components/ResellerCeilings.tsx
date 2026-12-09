import { ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Card, CardContent, CardHeader, FormField, Input } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';

const URL_ = '/api/admin/settings/reseller-ceilings';

type Ceilings = Record<string, number>;
const FIELDS: { key: string; label: [string, string]; hint: [string, string] }[] = [
  { key: 'cpu_percent', label: ['CPU (%)', 'CPU (%)'], hint: ['100 = satu inti penuh.', '100 = one full core.'] },
  { key: 'memory_mb', label: ['Memori (MB)', 'Memory (MB)'], hint: ['Per akun.', 'Per account.'] },
  { key: 'max_processes', label: ['Proses maksimum', 'Max processes'], hint: ['Per akun.', 'Per account.'] },
  { key: 'inodes', label: ['Inode maksimum', 'Max inodes'], hint: ['Per akun.', 'Per account.'] },
  { key: 'max_emails_per_hour', label: ['Email per jam', 'Emails per hour'], hint: ['Per akun.', 'Per account.'] },
  { key: 'io_weight', label: ['Bobot I/O', 'I/O weight'], hint: ['1-1000.', '1-1000.'] },
];

/** Super-admin card: the upper limits a reseller may give a customer account (never unlimited, never above these). */
export function ResellerCeilingsCard() {
  const q = useApi<{ ceilings: Ceilings }>(URL_);
  const [vals, setVals] = useState<Record<string, string>>({});
  useEffect(() => {
    if (q.data) setVals(Object.fromEntries(Object.entries(q.data.ceilings).map(([k, v]) => [k, String(v)])));
  }, [q.data]);
  const save = useApiMutation<Ceilings, { ceilings: Ceilings }>({
    method: 'PUT', url: URL_, invalidate: [URL_],
    success: { id: 'Batas reseller disimpan', en: 'Reseller ceilings saved' },
  });
  if (!q.data) return null;
  const invalid = FIELDS.some((f) => !/^\d{1,10}$/.test(vals[f.key] ?? ''));
  const dirty = FIELDS.some((f) => vals[f.key] !== String(q.data!.ceilings[f.key]));
  return (
    <Card>
      <CardHeader
        icon={ShieldCheck}
        title={t('Batas atas reseller', 'Reseller ceilings')}
        description={t('Batas tertinggi yang boleh diberikan reseller ke akun pelanggannya (CPU, memori, proses, inode, email, I/O). Reseller tidak bisa membuat paket atau akun tanpa batas atau di atas nilai ini.', 'The highest limits a reseller may give a customer account (CPU, memory, processes, inodes, email, I/O). Resellers cannot create unlimited packages or accounts above these values.')}
      />
      <CardContent>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FIELDS.map((f) => (
            <FormField key={f.key} label={t(...f.label)} hint={t(...f.hint)}>
              <Input type="number" min={0} inputMode="numeric" value={vals[f.key] ?? ''} onChange={(e) => setVals((v) => ({ ...v, [f.key]: e.target.value }))} />
            </FormField>
          ))}
        </div>
        <div className="mt-4 flex justify-end">
          <Button disabled={invalid || !dirty} loading={save.isPending} onClick={() => save.mutate(Object.fromEntries(FIELDS.map((f) => [f.key, Number(vals[f.key])])))}>
            {t('Simpan', 'Save')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
