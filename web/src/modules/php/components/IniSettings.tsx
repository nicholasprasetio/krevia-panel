import type * as React from 'react';
import { CircleAlert, RotateCcw, Save } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Alert, Badge, Button, CodeEditor, confirm, FormField, Input, InfoTip, SaveBar, Select, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Card, CardContent } from '@/components/ui';
import { isApiError, errorMessage } from '@/lib/api';
import { t, tm } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import type { IniItem, IniView } from '../api';

type Val = string | boolean;

const isOn = (s: unknown) => /^(1|on|true|yes)$/i.test(String(s ?? '').trim());
const norm = (v: Val) => (typeof v === 'boolean' ? String(v) : v.trim().toLowerCase());

function baseline(i: IniItem): Val {
  const v = i.value ?? i.effective;
  return i.kind === 'bool' ? isOn(v) : String(v ?? '');
}

function rangeHint(i: IniItem): string | null {
  if (i.kind === 'size' && i.min_text && i.max_text) return t(`Rentang ${i.min_text} sampai ${i.max_text}`, `Range ${i.min_text} to ${i.max_text}`);
  if (i.kind === 'int' && i.min != null && i.max != null) return t(`Rentang ${i.min} sampai ${i.max}${i.unit ? ' ' + i.unit : ''}`, `Range ${i.min} to ${i.max}${i.unit ? ' ' + i.unit : ''}`);
  return null;
}

let tzCache: string[] | null = null;
function timezones(): string[] {
  if (tzCache) return tzCache;
  const base = ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'UTC'];
  let all: string[] = [];
  try {
    all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  } catch { /* old browser */ }
  tzCache = [...new Set([...base, ...all])];
  return tzCache;
}

interface Props {
  view: IniView;
  /** PUT { values } */
  putUrl: string;
  /** PUT { content } — raw editor tab (account scope only) */
  rawUrl?: string;
  /** DELETE — reset every override (account scope only) */
  resetAllUrl?: string;
  invalidatePrefix: string[];
  scope: 'account' | 'server';
  readOnly?: boolean;
  successMessage?: { id: string; en: string };
}

export function IniSettings({ view, putUrl, rawUrl, resetAllUrl, invalidatePrefix, scope, readOnly, successMessage }: Props) {
  const items = view.items;
  const base = useMemo(() => Object.fromEntries(items.map((i) => [i.key, baseline(i)])) as Record<string, Val>, [items]);
  const [values, setValues] = useState<Record<string, Val>>(base);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [tab, setTab] = useState('basic');
  const [raw, setRaw] = useState(view.raw ?? '');
  const [rawErrors, setRawErrors] = useState<string[]>([]);

  useEffect(() => { setValues(base); setErrors({}); }, [base]);
  useEffect(() => { setRaw(view.raw ?? ''); setRawErrors([]); }, [view.raw]);

  const changedKeys = items.filter((i) => norm(values[i.key] ?? '') !== norm(base[i.key] ?? '')).map((i) => i.key);
  const dirty = changedKeys.length > 0;

  const save = useApiMutation<{ values: Record<string, unknown> }, IniView>({
    method: 'PUT', url: putUrl, invalidate: invalidatePrefix, errorToast: false,
    success: successMessage ?? { id: 'Berhasil menyimpan pengaturan PHP', en: 'PHP settings saved' },
  });
  const saveRaw = useApiMutation<{ content: string }, IniView>({
    method: 'PUT', url: rawUrl, invalidate: invalidatePrefix, errorToast: false,
    success: { id: 'Berhasil menyimpan file pengaturan PHP', en: 'PHP settings file saved' },
  });
  const resetAll = useApiMutation<void>({
    method: 'DELETE', url: resetAllUrl, invalidate: invalidatePrefix,
    success: { id: 'Berhasil mengembalikan semua pengaturan ke bawaan', en: 'All settings restored to defaults' },
  });

  const submit = async (only?: Record<string, unknown>) => {
    const payload: Record<string, unknown> = only ?? {};
    if (!only) {
      for (const k of changedKeys) {
        const item = items.find((i) => i.key === k)!;
        const v = values[k];
        if (item.kind === 'bool') payload[k] = v;
        else if (String(v).trim() === '') payload[k] = null;
        else if (item.kind === 'int' && /^-?\d+$/.test(String(v).trim())) payload[k] = Number(String(v).trim());
        else payload[k] = String(v).trim();
      }
    }
    setErrors({});
    try {
      await save.mutateAsync({ values: payload });
    } catch (e) {
      if (isApiError(e) && Object.keys(e.fields).length) {
        setErrors(e.fields);
        const first = items.find((i) => e.fields[i.key]);
        if (first && first.group !== tab && (tab === 'basic' || tab === 'advanced')) setTab(first.group);
      } else {
        toast.error(errorMessage(e));
      }
    }
  };

  const submitRaw = async () => {
    setRawErrors([]);
    try {
      await saveRaw.mutateAsync({ content: raw });
    } catch (e) {
      if (isApiError(e)) {
        const msgs = Object.entries(e.fields).map(([, m]) => m);
        setRawErrors(msgs.length ? [...new Set(msgs)] : [e.message]);
      } else setRawErrors([errorMessage(e)]);
    }
  };

  const basicItems = items.filter((i) => i.group === 'basic');
  const advItems = items.filter((i) => i.group === 'advanced');
  const overridden = items.filter((i) => i.modified).length;

  const renderItem = (i: IniItem) => (
    <IniRow
      key={i.key}
      item={i}
      value={values[i.key] ?? ''}
      error={errors[i.key]}
      disabled={readOnly || save.isPending}
      scope={scope}
      onChange={(v) => { setValues((p) => ({ ...p, [i.key]: v })); if (errors[i.key]) setErrors((p) => { const n = { ...p }; delete n[i.key]; return n; }); }}
      onReset={() => submit({ [i.key]: null })}
    />
  );

  return (
    <div className="grid gap-4">
      {view.warnings?.length > 0 && (
        <div className="grid gap-2">
          {view.warnings.map((w, idx) => <Alert key={idx} tone="warning">{tm(w)}</Alert>)}
        </div>
      )}
      <Tabs value={tab} onValueChange={setTab}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            <TabsTrigger value="basic">{t('Dasar', 'Basic')}</TabsTrigger>
            <TabsTrigger value="advanced">{t('Lanjutan', 'Advanced')}</TabsTrigger>
            {rawUrl && <TabsTrigger value="editor">{t('Editor teks', 'Text editor')}</TabsTrigger>}
          </TabsList>
          {resetAllUrl && overridden > 0 && !readOnly && (
            <Button
              variant="ghost" size="sm" icon={RotateCcw} loading={resetAll.isPending}
              onClick={async () => {
                await confirm({
                  title: t('Kembalikan semua ke bawaan?', 'Restore everything to defaults?'),
                  description: t(`${overridden} pengaturan yang Anda ubah akan dihapus dan memakai nilai bawaan server. Situs Anda akan memakai pengaturan baru dalam beberapa detik.`, `${overridden} settings you changed will be removed and the server defaults apply. Your site picks up the new values within seconds.`),
                  danger: true, confirmLabel: t('Kembalikan', 'Restore'),
                  onConfirm: () => resetAll.mutateAsync(),
                });
              }}
            >
              {t('Kembalikan semua ke bawaan', 'Restore all defaults')}
            </Button>
          )}
        </div>
        <TabsContent value="basic" className="pt-4"><div className="grid gap-3 lg:grid-cols-2">{basicItems.map(renderItem)}</div></TabsContent>
        <TabsContent value="advanced" className="pt-4">
          <Alert tone="info" className="mb-4">
            {t('Pengaturan lanjutan cocok untuk kebutuhan khusus. Jika ragu, biarkan nilai bawaan.', 'Advanced settings are for special needs. When in doubt, keep the defaults.')}
          </Alert>
          <div className="grid gap-3 lg:grid-cols-2">{advItems.map(renderItem)}</div>
        </TabsContent>
        {rawUrl && (
          <TabsContent value="editor" className="pt-4">
            <Card>
              <CardContent className="grid gap-4">
                <p className="text-sm text-fg-muted">
                  {t('Tulis satu pengaturan per baris, misalnya memory_limit = 256M. Baris berawalan ; adalah komentar. Isi editor menggantikan semua pengaturan Anda.', 'Write one setting per line, for example memory_limit = 256M. Lines starting with ; are comments. The editor content replaces all your overrides.')}
                </p>
                <CodeEditor value={raw} onChange={setRaw} filename="php.ini" height="360px" readOnly={readOnly} onSave={() => { if (!readOnly) void submitRaw(); }} />
                {rawErrors.length > 0 && (
                  <Alert tone="danger" icon={CircleAlert} title={t('Isi file belum bisa disimpan', 'The file cannot be saved yet')}>
                    <ul className="list-disc pl-5">{rawErrors.map((m, idx) => <li key={idx}>{m}</li>)}</ul>
                  </Alert>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                  <Button variant="outline" disabled={raw === (view.raw ?? '')} onClick={() => { setRaw(view.raw ?? ''); setRawErrors([]); }}>{t('Batalkan perubahan', 'Discard changes')}</Button>
                  <Button icon={Save} loading={saveRaw.isPending} disabled={readOnly || raw === (view.raw ?? '')} onClick={() => void submitRaw()}>{t('Simpan', 'Save')}</Button>
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        )}
      </Tabs>
      {tab !== 'editor' && !readOnly && (
        <SaveBar
          dirty={dirty}
          saving={save.isPending}
          onSave={() => void submit()}
          onReset={() => { setValues(base); setErrors({}); }}
          message={t(`${changedKeys.length} pengaturan diubah`, `${changedKeys.length} setting(s) changed`)}
        />
      )}
    </div>
  );
}

function IniRow({ item, value, error, disabled, scope, onChange, onReset }: {
  item: IniItem; value: Val; error?: string; disabled?: boolean; scope: 'account' | 'server'; onChange: (v: Val) => void; onReset: () => void;
}) {
  const hint = [tm(item.description), rangeHint(item)].filter(Boolean).join(' ');
  const aside = (
    <span className="flex shrink-0 items-center gap-1.5">
      {item.staff_only && <Badge tone="info" size="sm">{t('Hanya admin', 'Admin only')}</Badge>}
      {item.modified && <Badge tone="primary" size="sm">{scope === 'account' ? t('Diubah', 'Changed') : t('Diatur', 'Set')}</Badge>}
      {item.lock === 'admin' && <InfoTip content={t('Skrip PHP tidak bisa mengubah nilai ini sendiri dengan ini_set().', 'PHP scripts cannot override this value with ini_set().')} />}
      {item.modified && (
        <button type="button" disabled={disabled} onClick={onReset} className="kp-focus whitespace-nowrap rounded text-xs font-medium text-primary-text hover:underline disabled:opacity-50" aria-label={t(`Kembalikan ${item.key} ke nilai bawaan`, `Reset ${item.key} to the default`)} title={t('Kembali ke nilai bawaan', 'Back to default')}>
          {t('Pakai bawaan', 'Use default')}
        </button>
      )}
    </span>
  );

  let control;
  let extra: React.ReactNode = null;
  if (item.kind === 'bool') {
    control = (
      <Switch checked={value === true} onCheckedChange={(c) => onChange(c)} disabled={disabled} label={tm(item.label)} />
    );
  } else if (item.kind === 'enum' && item.options) {
    const opts = item.options.some((o) => o.value === String(value)) ? item.options : [{ value: String(value), label: String(value) }, ...item.options];
    control = <Select value={String(value)} onChange={(e) => onChange(e.target.value)} options={opts.map((o) => ({ value: o.value, label: o.label }))} disabled={disabled} />;
  } else if (item.kind === 'timezone') {
    const id = `tz-${scope}`;
    control = <Input list={id} value={String(value)} onChange={(e) => onChange(e.target.value)} placeholder="Asia/Jakarta" mono disabled={disabled} autoComplete="off" />;
    extra = <datalist id={id}>{timezones().map((z) => <option key={z} value={z} />)}</datalist>;
  } else {
    control = (
      <Input
        value={String(value)}
        onChange={(e) => onChange(e.target.value)}
        mono
        suffix={item.unit ?? undefined}
        inputMode={item.kind === 'int' ? 'numeric' : undefined}
        disabled={disabled}
        placeholder={item.default_value}
        autoComplete="off"
        spellCheck={false}
      />
    );
  }

  if (item.kind === 'bool') {
    return (
      <div className="grid content-start gap-2 rounded-lg border border-line bg-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">{control}</div>
          {aside}
        </div>
        <p className="text-sm text-fg-muted">{hint}</p>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <FormField label={tm(item.label)} hint={hint} error={error} labelAside={aside}>
        {control}
      </FormField>
      {extra}
    </div>
  );
}
