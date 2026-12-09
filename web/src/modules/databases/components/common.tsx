import { Database as DbIcon } from 'lucide-react';
import { useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { Alert, Checkbox, CopyButton, Input, Tabs, TabsList, TabsTrigger, UsageMeter, type InputProps } from '@/components/ui';
import { cn } from '@/lib/utils';
import { isApiError } from '@/lib/api';
import { t, tm } from '@/lib/i18n';
import { ENGINE_LABEL, PRIVILEGE_HELP, privilegePresets, isAll, type Connection, type DbMeta, type Engine } from '../api';

/** Engine selected in the URL (?engine=), falling back to the first enabled engine. */
export function useEngineParam(engines: Engine[]): [Engine, (e: Engine) => void] {
  const [sp, setSp] = useSearchParams();
  const raw = sp.get('engine') as Engine | null;
  const engine: Engine = raw && engines.includes(raw) ? raw : engines[0] ?? 'mysql';
  const set = (e: Engine) =>
    setSp((p) => {
      const n = new URLSearchParams(p);
      n.set('engine', e);
      n.delete('page');
      return n;
    }, { replace: true });
  return [engine, set];
}

/** MariaDB / PostgreSQL switch. Hidden when only one engine is available. */
export function EngineSwitch({ engines, value, onChange, counts }: { engines: Engine[]; value: Engine; onChange: (e: Engine) => void; counts?: Partial<Record<Engine, number | undefined>> }) {
  if (engines.length < 2) return null;
  return (
    <Tabs value={value} onValueChange={(v) => onChange(v as Engine)}>
      <TabsList variant="pills" aria-label={t('Jenis database', 'Database engine')}>
        {engines.map((e) => (
          <TabsTrigger key={e} value={e} icon={DbIcon} count={counts?.[e]}>
            {ENGINE_LABEL[e]}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

/** Input with the account prefix in front (`kreviademo_` + suffix). */
export function PrefixedInput({ meta, ...props }: { meta?: DbMeta } & InputProps) {
  const max = meta ? meta.max_name_length - meta.prefix.length : undefined;
  return (
    <Input
      mono
      prefix={meta ? `${meta.prefix}` : undefined}
      maxLength={max}
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      {...props}
      onChange={(e) => {
        e.target.value = e.target.value.toLowerCase().replace(/\s+/g, '_');
        props.onChange?.(e);
      }}
    />
  );
}

/** Checkbox grid for privileges with quick presets. `value` may contain 'ALL'. */
export function PrivilegeEditor({ engine, all, value, onChange }: { engine: Engine; all: string[]; value: string[]; onChange: (v: string[]) => void }) {
  const full = isAll(value, all);
  const selected = full ? all : value;
  const presets = useMemo(() => privilegePresets(engine, all), [engine, all]);
  const toggle = (p: string, on: boolean) => {
    const next = on ? [...selected, p] : selected.filter((x) => x !== p);
    const ordered = all.filter((x) => next.includes(x));
    onChange(ordered.length === all.length ? ['ALL'] : ordered);
  };
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('Pilihan cepat', 'Quick picks')}>
        {presets.map((p) => {
          const active = p.key === 'all' ? full : !full && p.privileges.length === value.length && p.privileges.every((x) => value.includes(x));
          return (
            <button
              key={p.key}
              type="button"
              onClick={() => onChange(p.privileges)}
              aria-pressed={active}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${active ? 'border-primary bg-primary-soft text-primary-text' : 'border-line bg-surface text-fg-muted hover:bg-surface-2'}`}
            >
              {p.label}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => onChange([])}
          className="rounded-full border border-line bg-surface px-3 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {t('Kosongkan', 'Clear')}
        </button>
      </div>
      <div className="grid gap-x-4 gap-y-2 rounded-lg border border-line bg-surface-2 p-3 sm:grid-cols-2 lg:grid-cols-3">
        {all.map((p) => (
          <Checkbox
            key={p}
            checked={selected.includes(p)}
            onCheckedChange={(v) => toggle(p, v === true)}
            label={<span className="font-mono text-xs">{p}</span>}
            description={PRIVILEGE_HELP[p] ? tm(PRIVILEGE_HELP[p]) : undefined}
          />
        ))}
      </div>
    </div>
  );
}

/** Short summary of a privilege set for tables. */
export function privilegeSummary(privs: string[], all: string[]): string {
  if (!privs.length) return t('Tanpa akses', 'No access');
  if (isAll(privs, all)) return t('Semua hak akses', 'Full access');
  if (privs.length <= 3) return privs.join(', ');
  return `${privs.slice(0, 2).join(', ')} +${privs.length - 2}`;
}

/** Connection facts for developers (host, port, remote host). */
export function ConnectionInfo({ engine, connection, showRemote = true }: { engine: Engine; connection: Connection; showRemote?: boolean }) {
  const remote = connection.remote_host ? `${connection.remote_host}:${connection.remote_port}` : '';
  const rows: { label: string; value: string; copy?: string; mono?: boolean; hint?: string; hidden?: boolean }[] = [
    { label: t('Jenis', 'Engine'), value: ENGINE_LABEL[engine] },
    { label: t('Host (dari website di hosting ini)', 'Host (from sites on this hosting)'), value: connection.host, copy: connection.host, mono: true, hint: t('Pakai ini di wp-config.php atau file .env.', 'Use this in wp-config.php or your .env file.') },
    { label: t('Port', 'Port'), value: String(connection.port), copy: String(connection.port), mono: true },
    { label: t('Host dari luar server', 'Host from outside'), value: remote || '-', copy: remote || undefined, mono: true, hidden: !showRemote, hint: t('Perlu mengizinkan IP Anda di menu Akses jarak jauh.', 'Requires allowing your IP under Remote access.') },
  ];
  return (
    <dl className="grid gap-x-8 sm:grid-cols-2">
      {rows.filter((r) => !r.hidden).map((r, i) => (
        <div key={i} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 border-b border-line py-2.5">
          <dt className="min-w-0 text-sm text-fg-muted">
            {r.label}
            {r.hint && <span className="block text-xs text-fg-subtle">{r.hint}</span>}
          </dt>
          <dd className={cn('ml-auto flex min-w-0 items-center gap-1 text-right text-sm font-medium text-fg', r.mono && 'font-mono text-[13px]')}>
            <span className="min-w-0 break-all">{r.value}</span>
            {r.copy && <CopyButton value={r.copy} size="xs" />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Quota meter for databases (shared by pages). */
export function LimitMeter({ meta }: { meta?: DbMeta }) {
  if (!meta) return null;
  return <UsageMeter compact label={t('Database terpakai', 'Databases used')} value={meta.limits.used} limit={meta.limits.max_databases} unit="count" icon={DbIcon} />;
}

/** Shown when the package has no database engine at all. */
export function NoEngineAlert() {
  return (
    <Alert tone="warning" title={t('Paket Anda belum menyertakan database', 'Your package does not include databases')}>
      {t('Hubungi penyedia hosting atau naikkan paket untuk membuat database MariaDB atau PostgreSQL.', 'Contact your hosting provider or upgrade your package to create MariaDB or PostgreSQL databases.')}
    </Alert>
  );
}

/** Shows an API error that has no `fields` (e.g. 409 "name already exists") under one input instead of a toast; rethrows anything else. */
export function inlineApiError(e: unknown, statuses: number[], set: (message: string) => void): void {
  if (isApiError(e) && !Object.keys(e.fields ?? {}).length && statuses.includes(e.status)) { set(e.message); return; }
  throw e;
}
