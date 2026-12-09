import { Checkbox, FormField, Input, Switch, Button } from '@/components/ui';
import { formatMB } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { groupLabel, type ResellerLimits, type ResellerMeta } from '../api';

// ------------------------------------------------------------------ limits
export function LimitsFields({ value, onChange, errors, packages }: {
  value: ResellerLimits;
  onChange: (patch: Partial<ResellerLimits>) => void;
  errors: Record<string, string | undefined>;
  packages?: { id: number; name: string }[];
}) {
  const err = (k: string) => errors[`limits.${k}`] ?? errors[k];
  const num = (k: 'max_accounts' | 'disk_mb' | 'bandwidth_mb') => ({
    type: 'number' as const,
    min: 0,
    value: value[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => onChange({ [k]: Math.max(0, Number(e.target.value) || 0) }),
  });
  const sel = new Set(value.allowed_packages);
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <FormField label={t('Maksimum akun hosting', 'Max hosting accounts')} hint={t('0 = tak terbatas', '0 = unlimited')} error={err('max_accounts')}>
          <Input {...num('max_accounts')} />
        </FormField>
        <FormField label={t('Total disk', 'Total disk')} hint={value.disk_mb ? `= ${formatMB(value.disk_mb)}` : t('0 = tak terbatas', '0 = unlimited')} error={err('disk_mb')}>
          <Input suffix="MB" {...num('disk_mb')} />
        </FormField>
        <FormField label={t('Total bandwidth / bulan', 'Total bandwidth / month')} hint={value.bandwidth_mb ? `= ${formatMB(value.bandwidth_mb)}` : t('0 = tak terbatas', '0 = unlimited')} error={err('bandwidth_mb')}>
          <Input suffix="MB" {...num('bandwidth_mb')} />
        </FormField>
      </div>
      <Switch
        checked={value.overselling}
        onCheckedChange={(v) => onChange({ overselling: v })}
        label={t('Izinkan overselling', 'Allow overselling')}
        description={t('Jumlah kuota akun boleh melebihi total disk dan bandwidth reseller, karena umumnya tidak semua terpakai penuh.', 'Account quotas may add up to more than the reseller\'s total disk and bandwidth, since not everything is used in full.')}
      />
      {packages && (
        <FormField
          label={t('Paket yang boleh dipakai', 'Allowed packages')}
          hint={sel.size === 0 ? t('Tidak ada yang dipilih: semua paket global boleh dipakai.', 'None selected: every global package is allowed.') : t(`${sel.size} paket dipilih.`, `${sel.size} package(s) selected.`)}
        >
          {packages.length === 0 ? (
            <p className="text-sm text-fg-muted">{t('Belum ada paket global.', 'There are no global packages yet.')}</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {packages.map((p) => (
                <Checkbox
                  key={p.id}
                  checked={sel.has(p.id)}
                  onCheckedChange={(v) => onChange({ allowed_packages: v ? [...sel, p.id] : [...sel].filter((x) => x !== p.id) })}
                  label={p.name}
                />
              ))}
            </div>
          )}
        </FormField>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ ACL permission checklist
export function PermissionEditor({ value, onChange, meta }: { value: string[]; onChange: (v: string[]) => void; meta: ResellerMeta }) {
  const selected = new Set(value);
  const all = meta.permissions.map((p) => p.key);
  const toggle = (keys: string[], on: boolean) => {
    const next = new Set(selected);
    for (const k of keys) on ? next.add(k) : next.delete(k);
    onChange(all.filter((k) => next.has(k)));
  };
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-sm text-fg-muted">{t(`${selected.size} dari ${all.length} hak akses dipilih`, `${selected.size} of ${all.length} permissions selected`)}</span>
        <Button size="xs" variant="outline" onClick={() => onChange([...meta.default_permissions])}>{t('Pilih bawaan', 'Select defaults')}</Button>
        <Button size="xs" variant="outline" onClick={() => onChange(all)}>{t('Pilih semua', 'Select all')}</Button>
        <Button size="xs" variant="ghost" onClick={() => onChange([])}>{t('Kosongkan', 'Clear')}</Button>
      </div>
      <div className="grid items-start gap-4 md:grid-cols-2">
        {meta.permission_groups.map((g) => {
          const keys = g.items.map((i) => i.key);
          const n = keys.filter((k) => selected.has(k)).length;
          return (
            <fieldset key={g.group} className="rounded-lg border border-line bg-surface p-4">
              <legend className="sr-only">{tm(groupLabel(g.group))}</legend>
              <Checkbox
                checked={n === 0 ? false : n === keys.length ? true : 'indeterminate'}
                onCheckedChange={(v) => toggle(keys, v)}
                label={<span className="font-semibold text-fg">{tm(groupLabel(g.group))} <span className="font-normal text-fg-subtle">({n}/{keys.length})</span></span>}
              />
              <div className="mt-3 grid gap-2.5 border-t border-line pt-3 pl-1">
                {g.items.map((p) => (
                  <Checkbox key={p.key} checked={selected.has(p.key)} onCheckedChange={(v) => toggle([p.key], v)} label={tm(p.label)} description={<span className="font-mono text-[11px]">{p.key}</span>} />
                ))}
              </div>
            </fieldset>
          );
        })}
      </div>
    </div>
  );
}
