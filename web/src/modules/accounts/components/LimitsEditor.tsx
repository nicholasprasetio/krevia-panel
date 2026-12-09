import { RotateCcw, Save } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, ErrorState, IconButton, Input, Skeleton, Switch } from '@/components/ui';
import { api } from '@/lib/api';
import { formatMB } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { invalidate, useApi } from '@/lib/query';
import { showWarnings, useFeaturesMeta, LIMIT_GROUP_LABEL, unitText, type AdminAccount } from '../api';

interface LimitsRes {
  overrides: Record<string, number>;
  package: Record<string, number> | null;
  effective: Record<string, number>;
}

/** Per-account limit overrides (GET/PUT /admin/accounts/:id/limits). Empty field = follow the package. */
export function LimitsEditor({ account, canEdit, superAdmin }: { account: AdminAccount; canEdit: boolean; superAdmin: boolean }) {
  const url = `/api/admin/accounts/${account.id}/limits`;
  const q = useApi<LimitsRes>(url);
  const features = useFeaturesMeta();
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [shell, setShell] = useState<boolean | null>(null);
  const [ignore, setIgnore] = useState(false);
  const [saving, setSaving] = useState(false);

  const groups = useMemo(() => {
    const map = new Map<string, NonNullable<typeof features.data>['limits']>();
    for (const l of features.data?.limits ?? []) map.set(l.group, [...(map.get(l.group) ?? []), l]);
    return [...map.entries()];
  }, [features.data]);

  if (q.isLoading || features.isLoading) return <div className="grid gap-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></div>;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const data = q.data;

  const current = (key: string): string => (draft && key in draft ? draft[key] : data.overrides[key] !== undefined ? String(data.overrides[key]) : '');
  const setField = (key: string, value: string) => setDraft((d) => ({ ...(d ?? {}), [key]: value }));
  const shellOverride = account.overrides.shell_access !== undefined ? Boolean(account.overrides.shell_access) : null;
  const shellValue = shell !== null ? shell : shellOverride;
  const changed = draft !== null || shell !== null;
  const overrideCount = Object.keys(data.overrides).length;

  async function save() {
    const payload: Record<string, number | null> = {};
    // Build the full set: start from existing overrides, apply edits (blank = remove).
    for (const [k, v] of Object.entries(data.overrides)) payload[k] = v;
    for (const [k, v] of Object.entries(draft ?? {})) payload[k] = v.trim() === '' ? null : Math.max(0, Math.floor(Number(v) || 0));
    if (shell !== null) payload.shell_access = shell ? 1 : 0;
    setSaving(true);
    try {
      const res = await api(url, { method: 'PUT', body: { overrides: payload, ignore_reseller_limits: ignore || undefined } });
      showWarnings(res);
      const { toast } = await import('sonner');
      toast.success(t('Berhasil menyimpan batas khusus', 'Custom limits saved'));
      setDraft(null);
      setShell(null);
      await invalidate(url, `/api/admin/accounts/${account.id}`, '/api/accounts');
    } catch (e) {
      const { toast } = await import('sonner');
      const { errorMessage } = await import('@/lib/api');
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-4">
      <Alert tone="info">
        {t(
          'Batas di sini hanya berlaku untuk akun ini dan menimpa paket. Kosongkan kolom untuk kembali memakai batas paket. Angka 0 berarti tak terbatas.',
          'Limits here apply to this account only and override the package. Leave a field empty to follow the package. 0 means unlimited.',
        )}
      </Alert>
      {groups.map(([group, limits]) => (
        <Card key={group}>
          <CardHeader title={tm(LIMIT_GROUP_LABEL[group] ?? { id: group, en: group })} />
          <CardContent className="grid gap-3">
            {limits.map((l) => {
              const val = current(l.key);
              const isOverride = val !== '';
              const pkgVal = data.package?.[l.key];
              const eff = isOverride ? Number(val) : data.effective[l.key];
              return (
                <div key={l.key} className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,220px)_auto]">
                  <div className="min-w-0">
                    <label htmlFor={`lim-${l.key}`} className="text-sm font-medium">{tm(l.label)}</label>
                    <div className="text-xs text-fg-muted">
                      {t('Paket: ', 'Package: ')}{pkgVal === undefined ? '-' : l.unit === 'MB' || l.unit === 'MB/bulan' ? formatMB(pkgVal, { zeroIsUnlimited: true }) : pkgVal === 0 ? t('Tak terbatas', 'Unlimited') : pkgVal}
                      {isOverride && <> · {t('Berlaku: ', 'Effective: ')}{eff === 0 ? t('Tak terbatas', 'Unlimited') : l.unit === 'MB' || l.unit === 'MB/bulan' ? formatMB(eff) : eff}</>}
                    </div>
                  </div>
                  <Input
                    id={`lim-${l.key}`}
                    type="number"
                    min={0}
                    inputSize="sm"
                    disabled={!canEdit}
                    placeholder={t('Ikuti paket', 'Follow package')}
                    suffix={unitText(l.unit)}
                    value={val}
                    onChange={(e) => setField(l.key, e.target.value)}
                  />
                  <div className="flex h-8 items-center gap-2 sm:w-32">
                    {isOverride ? <Badge tone="warning" size="sm">{t('Khusus', 'Custom')}</Badge> : <Badge tone="neutral" size="sm" outline>{t('Paket', 'Package')}</Badge>}
                    {isOverride && canEdit && <IconButton icon={RotateCcw} label={t('Kembali ke paket', 'Back to package')} variant="ghost" size="sm" onClick={() => setField(l.key, '')} />}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      ))}
      <Card>
        <CardHeader title={t('Akses shell (SSH)', 'Shell access (SSH)')} />
        <CardContent className="grid gap-2">
          <Switch
            disabled={!canEdit}
            checked={shellValue ?? account.shell_access}
            onCheckedChange={(v) => setShell(v)}
            label={t('Izinkan shell untuk akun ini', 'Allow shell for this account')}
            description={shellValue === null ? t('Mengikuti paket.', 'Following the package.') : t('Pengaturan khusus akun ini.', 'Custom setting for this account.')}
          />
          {shellValue !== null && canEdit && <Button size="xs" variant="ghost" className="w-fit" onClick={() => setShell(null)}>{t('Gunakan pengaturan paket', 'Use package setting')}</Button>}
        </CardContent>
      </Card>
      {canEdit && (
        <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-3 shadow-lg">
          <div className="text-sm text-fg-muted">
            {changed ? t('Ada perubahan yang belum disimpan.', 'You have unsaved changes.') : t(`${overrideCount} batas khusus aktif.`, `${overrideCount} custom limits active.`)}
            {superAdmin && account.reseller && <span className="ml-3 inline-block"><Switch size="sm" checked={ignore} onCheckedChange={setIgnore} label={t('Abaikan batas reseller', 'Ignore reseller limits')} /></span>}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" disabled={!changed} onClick={() => { setDraft(null); setShell(null); }}>{t('Batalkan', 'Discard')}</Button>
            <Button icon={Save} disabled={!changed} loading={saving} onClick={() => void save()}>{t('Simpan batas', 'Save limits')}</Button>
          </div>
        </div>
      )}
    </div>
  );
}
