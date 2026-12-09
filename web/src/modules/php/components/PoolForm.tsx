import { RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Badge, Button, confirm, FormField, Input, SaveBar, Select } from '@/components/ui';
import { errorMessage, isApiError } from '@/lib/api';
import { t, tm } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import type { PoolField, PoolView } from '../api';

interface Props {
  view: PoolView;
  putUrl: string;
  /** DELETE — reset all account overrides (account scope) */
  resetUrl?: string;
  invalidatePrefix: string[];
  scope?: 'account' | 'server';
  readOnly?: boolean;
  /** called with the PUT response (admin: carries a job for pool rebuilds) */
  onSaved?: (res: any) => void;
  successMessage?: { id: string; en: string };
}

const OPTION_LABELS: Record<string, () => string> = {
  static: () => t('static — jumlah proses tetap', 'static — fixed number of workers'),
  dynamic: () => t('dynamic — menyesuaikan beban', 'dynamic — adapts to load'),
  ondemand: () => t('ondemand — hemat memori', 'ondemand — saves memory'),
};

export function PoolForm({ view, putUrl, resetUrl, invalidatePrefix, scope = 'account', readOnly, onSaved, successMessage }: Props) {
  const explicit = (scope === 'account' ? view.overrides : view.defaults) ?? {};
  const base = useMemo(() => Object.fromEntries(view.fields.map((f) => [f.key, String(view.effective[f.key] ?? '')])) as Record<string, string>, [view]);
  const [values, setValues] = useState(base);
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => { setValues(base); setErrors({}); }, [base]);

  const changed = view.fields.filter((f) => values[f.key] !== base[f.key]).map((f) => f.key);
  const pm = values.pm;

  const save = useApiMutation<{ values: Record<string, unknown> }, any>({
    method: 'PUT', url: putUrl, invalidate: invalidatePrefix, errorToast: false,
    success: successMessage ?? { id: 'Berhasil menyimpan pengaturan proses PHP', en: 'PHP process settings saved' },
  });
  const resetAll = useApiMutation<void>({
    method: 'DELETE', url: resetUrl, invalidate: invalidatePrefix,
    success: { id: 'Berhasil mengembalikan pengaturan proses ke bawaan', en: 'Process settings restored to defaults' },
  });

  const submit = async (only?: Record<string, unknown>) => {
    const payload: Record<string, unknown> = only ?? {};
    if (!only) for (const k of changed) payload[k] = k === 'pm' ? values[k] : values[k].trim() === '' ? null : Number(values[k]);
    setErrors({});
    try {
      const res = await save.mutateAsync({ values: payload });
      onSaved?.(res);
    } catch (e) {
      if (isApiError(e) && Object.keys(e.fields).length) setErrors(e.fields);
      else toast.error(errorMessage(e));
    }
  };

  const disabledFor = (f: PoolField) => {
    if (readOnly || save.isPending) return true;
    if (['start_servers', 'min_spare_servers', 'max_spare_servers'].includes(f.key)) return pm !== 'dynamic';
    if (f.key === 'process_idle_timeout') return pm !== 'ondemand';
    return false;
  };

  return (
    <div className="grid gap-4">
      {resetUrl && !readOnly && Object.keys(explicit).length > 0 && (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" icon={RotateCcw} loading={resetAll.isPending} onClick={async () => {
            await confirm({
              title: t('Kembalikan ke pengaturan bawaan?', 'Restore default settings?'),
              description: t('Semua pengaturan proses khusus akun ini dihapus dan memakai bawaan server. PHP-FPM dimuat ulang sebentar.', 'All account-specific process settings are removed and the server defaults apply. PHP-FPM reloads briefly.'),
              danger: true, confirmLabel: t('Kembalikan', 'Restore'),
              onConfirm: () => resetAll.mutateAsync(),
            });
          }}>{t('Kembalikan semua ke bawaan', 'Restore all defaults')}</Button>
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        {view.fields.map((f) => {
          const isSet = f.key in explicit;
          const range = f.min != null && f.max != null ? t(`Rentang ${f.min} sampai ${f.max}${f.unit ? ' ' + f.unit : ''}`, `Range ${f.min} to ${f.max}${f.unit ? ' ' + f.unit : ''}`) : '';
          return (
            <div key={f.key} className="rounded-lg border border-line bg-surface p-4">
              <FormField
                label={tm(f.label)}
                hint={[tm(f.description), range].filter(Boolean).join(' ')}
                error={errors[f.key]}
                labelAside={
                  <span className="flex shrink-0 items-center gap-1.5">
                    {isSet && <Badge tone="primary" size="sm">{scope === 'account' ? t('Diubah', 'Changed') : t('Diatur', 'Set')}</Badge>}
                    {isSet && !readOnly && (
                      <button type="button" disabled={save.isPending} onClick={() => void submit({ [f.key]: null })} className="kp-focus whitespace-nowrap rounded text-xs font-medium text-primary-text hover:underline disabled:opacity-50" aria-label={t(`Kembalikan ${f.key} ke nilai bawaan`, `Reset ${f.key} to the default`)}>{t('Pakai bawaan', 'Use default')}</button>
                    )}
                  </span>
                }
              >
                {f.key === 'pm' ? (
                  <Select value={values.pm} disabled={readOnly || save.isPending} onChange={(e) => setValues((p) => ({ ...p, pm: e.target.value }))}
                    options={(f.options ?? ['static', 'dynamic', 'ondemand']).map((o) => ({ value: o, label: OPTION_LABELS[o]?.() ?? o }))} />
                ) : (
                  <Input type="number" mono min={f.min} max={f.max} suffix={f.unit} value={values[f.key]} disabled={disabledFor(f)}
                    onChange={(e) => setValues((p) => ({ ...p, [f.key]: e.target.value }))} />
                )}
              </FormField>
            </div>
          );
        })}
      </div>
      {!readOnly && (
        <SaveBar dirty={changed.length > 0} saving={save.isPending} onSave={() => void submit()} onReset={() => { setValues(base); setErrors({}); }}
          message={t(`${changed.length} pengaturan diubah`, `${changed.length} setting(s) changed`)} />
      )}
    </div>
  );
}
