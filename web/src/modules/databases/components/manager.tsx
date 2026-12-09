import { ArrowDown, ArrowUp, Download, Eye, KeyRound, Play, Table2, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Button, CodeBlock, CodeEditor, confirm, EmptyState, ErrorState, Pagination, SearchInput, Skeleton, Card, CardContent, CardHeader } from '@/components/ui';
import { formatBytes, formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation, invalidate } from '@/lib/query';
import { cn } from '@/lib/utils';

export interface MgrTable { name: string; type: 'table' | 'view'; engine: string | null; rows: number | null; size_bytes: number | null; collation: string | null; comment: string | null; updated_at: string | null }
export interface MgrColumn { name: string; type?: string; pk?: boolean; nullable?: boolean }
interface RowsResponse { table: string; type: string; columns: MgrColumn[]; rows: unknown[][]; total: number; page: number; perPage: number; pages: number; sort: string | null; order: 'asc' | 'desc' | null }
interface TableInfo {
  table: string; type: string; engine: string | null; rows: number | null; size_bytes: number | null; collation: string | null; comment: string | null;
  columns: { name: string; type: string; nullable: boolean; key: string; default: string | null; extra: string; comment: string; pk: number | boolean }[];
  indexes: { name: string; unique: boolean; primary: boolean; columns: string[]; type: string }[];
  foreign_keys: { name: string; columns: string[]; ref_table: string; ref_columns: string[] }[];
  create_sql: string;
}
interface QueryResult { statement: string; columns?: string[]; rows?: unknown[][]; affected?: number; insert_id?: number | string; truncated?: boolean; duration_ms?: number; error?: string; error_code?: string | number }
interface QueryResponse { ok: boolean; results: QueryResult[] }

export const mgrBase = (accountId: number, dbId: number | string) => `/api/accounts/${accountId}/databases/${dbId}/manager`;

function Cell({ v }: { v: unknown }) {
  if (v === null || v === undefined) return <span className="italic text-fg-subtle">NULL</span>;
  const s = typeof v === 'string' ? v : String(v);
  const long = s.length > 120;
  return <span title={long ? s : undefined} className={cn('block max-w-[28rem] truncate', typeof v === 'number' && 'tabular-nums')}>{long ? `${s.slice(0, 120)}…` : s}</span>;
}

/** Result grid: sticky header, optional sortable headers, horizontal scroll. */
export function Grid({ columns, rows, sort, order, onSort, maxHeight = '60vh' }: { columns: MgrColumn[]; rows: unknown[][]; sort?: string | null; order?: 'asc' | 'desc' | null; onSort?: (col: string) => void; maxHeight?: string }) {
  return (
    <div className="overflow-auto rounded-lg border border-line" style={{ maxHeight }} tabIndex={0} role="region" aria-label={t('Hasil data', 'Data result')}>
      <table className="w-max min-w-full border-collapse text-sm">
        <thead className="sticky top-0 z-10 bg-surface-2 text-left">
          <tr>
            <th className="w-10 border-b border-line px-3 py-2 text-right text-xs font-medium text-fg-subtle">#</th>
            {columns.map((c) => (
              <th key={c.name} className="whitespace-nowrap border-b border-line px-3 py-2 text-xs font-semibold text-fg" aria-sort={sort === c.name ? (order === 'desc' ? 'descending' : 'ascending') : undefined}>
                {onSort ? (
                  <button type="button" onClick={() => onSort(c.name)} className="inline-flex items-center gap-1 rounded hover:text-primary-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                    {!!c.pk && <KeyRound className="size-3 text-warning" aria-label={t('Kunci utama', 'Primary key')} />}
                    {c.name}
                    {sort === c.name && (order === 'desc' ? <ArrowDown className="size-3" aria-hidden /> : <ArrowUp className="size-3" aria-hidden />)}
                  </button>
                ) : <span className="inline-flex items-center gap-1">{!!c.pk && <KeyRound className="size-3 text-warning" aria-label={t('Kunci utama', 'Primary key')} />}{c.name}</span>}
                {c.type && <div className="font-mono text-[10px] font-normal text-fg-subtle">{c.type}</div>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-line last:border-0 odd:bg-surface even:bg-surface-2/40 hover:bg-primary-soft/40">
              <td className="px-3 py-1.5 text-right text-xs text-fg-subtle tabular-nums">{i + 1}</td>
              {columns.map((_c, j) => <td key={j} className="whitespace-nowrap px-3 py-1.5 font-mono text-xs"><Cell v={r[j]} /></td>)}
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={columns.length + 1} className="px-3 py-8 text-center text-fg-muted">{t('Tidak ada baris.', 'No rows.')}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** Left column: table list with filter. */
export function TableList({ tables, loading, error, onRetry, selected, onSelect }: { tables: MgrTable[]; loading: boolean; error: unknown; onRetry: () => void; selected: string | null; onSelect: (name: string) => void }) {
  const [q, setQ] = useState('');
  const shown = tables.filter((x) => x.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <Card className="self-start">
      <CardHeader title={t('Tabel', 'Tables')} description={loading ? undefined : t(`${tables.length} tabel dan view`, `${tables.length} tables and views`)} />
      <CardContent className="grid gap-3">
        <SearchInput value={q} onValueChange={setQ} placeholder={t('Cari tabel…', 'Filter tables…')} />
        <div className="max-h-64 overflow-auto lg:max-h-[60vh]">
          {loading && <div className="grid gap-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-9 w-full" />)}</div>}
          {!!error && <ErrorState error={error} onRetry={onRetry} />}
          {!loading && !error && (
            <ul className="grid gap-1" aria-label={t('Daftar tabel', 'Table list')}>
              {shown.map((x) => (
                <li key={x.name}>
                  <button
                    type="button"
                    onClick={() => onSelect(x.name)}
                    aria-current={selected === x.name ? 'true' : undefined}
                    className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary', selected === x.name ? 'bg-primary-soft text-primary-text' : 'hover:bg-surface-2')}
                  >
                    {x.type === 'view' ? <Eye className="size-4 shrink-0 text-fg-muted" aria-hidden /> : <Table2 className="size-4 shrink-0 text-fg-muted" aria-hidden />}
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{x.name}</span>
                    {x.rows !== null && <span className="text-xs text-fg-subtle tabular-nums">{formatNumber(x.rows)}</span>}
                  </button>
                </li>
              ))}
              {!shown.length && <li className="px-2 py-4 text-center text-sm text-fg-muted">{tables.length ? t('Tidak ada yang cocok.', 'Nothing matches.') : t('Database ini belum punya tabel.', 'This database has no tables yet.')}</li>}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** Row browser with pagination, sorting, search and CSV export. */
export function DataView({ base, table }: { base: string; table: string }) {
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(50);
  const [sort, setSort] = useState<string | null>(null);
  const [order, setOrder] = useState<'asc' | 'desc'>('asc');
  const [search, setSearch] = useState('');
  useEffect(() => { setPage(1); setSort(null); setOrder('asc'); setSearch(''); }, [table]);
  const params = useMemo(() => ({ page, perPage, ...(sort ? { sort, order } : {}), ...(search ? { search } : {}) }), [page, perPage, sort, order, search]);
  const q = useApi<RowsResponse>(`${base}/tables/${encodeURIComponent(table)}/rows`, { params, keepPrevious: true });
  const d = q.data;
  const onSort = (c: string) => {
    if (sort === c) setOrder(order === 'asc' ? 'desc' : 'asc'); else { setSort(c); setOrder('asc'); }
    setPage(1);
  };
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 sm:max-w-xs"><SearchInput value={search} onValueChange={(v) => { setSearch(v); setPage(1); }} placeholder={t('Cari di semua kolom…', 'Search all columns…')} /></div>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" icon={Download} onClick={() => { window.location.href = `${base}/tables/${encodeURIComponent(table)}/export.csv`; }}>{t('Ekspor CSV', 'Export CSV')}</Button>
        </div>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <Skeleton className="h-64 w-full" /> : (
        <>
          <Grid columns={d.columns} rows={d.rows} sort={d.sort} order={d.order} onSort={onSort} />
          <Pagination page={d.page} perPage={d.perPage} total={d.total} onPageChange={setPage} onPerPageChange={(n) => { setPerPage(n); setPage(1); }} perPageOptions={[25, 50, 100, 200]} />
        </>
      )}
    </div>
  );
}

/** Columns / indexes / foreign keys / CREATE statement. */
export function StructureView({ base, table }: { base: string; table: string }) {
  const q = useApi<TableInfo>(`${base}/tables/${encodeURIComponent(table)}`);
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const d = q.data;
  if (!d) return <Skeleton className="h-64 w-full" />;
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
        <Badge tone="info" size="sm">{d.type === 'view' ? 'View' : t('Tabel', 'Table')}</Badge>
        {d.rows !== null && <span>{t(`${formatNumber(d.rows)} baris`, `${formatNumber(d.rows)} rows`)}</span>}
        {d.size_bytes !== null && <span>· {formatBytes(d.size_bytes)}</span>}
        {d.engine && <span>· {d.engine}</span>}
        {d.collation && <span className="font-mono text-xs">· {d.collation}</span>}
      </div>
      <section aria-label={t('Kolom', 'Columns')}>
        <h3 className="mb-2 text-sm font-semibold text-fg">{t('Kolom', 'Columns')}</h3>
        <div className="overflow-auto rounded-lg border border-line">
          <table className="w-full min-w-[32rem] text-sm">
            <thead className="bg-surface-2 text-left text-xs text-fg-muted"><tr>
              <th className="px-3 py-2">{t('Nama', 'Name')}</th><th className="px-3 py-2">{t('Tipe', 'Type')}</th><th className="px-3 py-2">{t('Boleh kosong', 'Nullable')}</th><th className="px-3 py-2">{t('Kunci', 'Key')}</th><th className="px-3 py-2">{t('Bawaan', 'Default')}</th><th className="px-3 py-2">{t('Lainnya', 'Extra')}</th>
            </tr></thead>
            <tbody>
              {d.columns.map((c) => (
                <tr key={c.name} className="border-t border-line">
                  <td className="px-3 py-2 font-mono text-xs font-medium">{Number(c.pk) > 0 && <KeyRound className="mr-1 inline size-3 text-warning" aria-label={t('Kunci utama', 'Primary key')} />}{c.name}</td>
                  <td className="px-3 py-2 font-mono text-xs text-fg-muted">{c.type}</td>
                  <td className="px-3 py-2 text-xs">{c.nullable ? t('Ya', 'Yes') : t('Tidak', 'No')}</td>
                  <td className="px-3 py-2">{c.key ? <Badge size="sm" tone={c.key === 'PRI' ? 'warning' : 'neutral'}>{c.key}</Badge> : ''}</td>
                  <td className="px-3 py-2 font-mono text-xs">{c.default ?? <span className="text-fg-subtle">NULL</span>}</td>
                  <td className="px-3 py-2 text-xs text-fg-muted">{c.extra}{c.comment ? ` ${c.comment}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {d.indexes.length > 0 && (
        <section aria-label={t('Indeks', 'Indexes')}>
          <h3 className="mb-2 text-sm font-semibold text-fg">{t('Indeks', 'Indexes')}</h3>
          <div className="grid gap-2">
            {d.indexes.map((i) => (
              <div key={i.name} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
                <span className="font-mono text-xs font-medium">{i.name}</span>
                {i.primary && <Badge size="sm" tone="warning">PRIMARY</Badge>}
                {i.unique && !i.primary && <Badge size="sm" tone="info">UNIQUE</Badge>}
                <span className="font-mono text-xs text-fg-muted">({i.columns.join(', ')})</span>
                {i.type && <span className="text-xs text-fg-subtle">{i.type}</span>}
              </div>
            ))}
          </div>
        </section>
      )}
      {d.foreign_keys.length > 0 && (
        <section aria-label={t('Relasi', 'Foreign keys')}>
          <h3 className="mb-2 text-sm font-semibold text-fg">{t('Relasi antar tabel', 'Foreign keys')}</h3>
          <div className="grid gap-2">
            {d.foreign_keys.map((f, i) => (
              <div key={f.name || i} className="rounded-lg border border-line bg-surface px-3 py-2 font-mono text-xs">
                ({f.columns.join(', ')}) → <span className="text-primary-text">{f.ref_table}</span>({f.ref_columns.join(', ')})
              </div>
            ))}
          </div>
        </section>
      )}
      {d.create_sql && <CodeBlock title={t('Perintah CREATE', 'CREATE statement')} code={d.create_sql} maxHeight="20rem" wrap />}
    </div>
  );
}

const RISKY = /\b(drop|truncate|delete|update|alter|replace)\b/i;

/** SQL console: CodeEditor + results per statement. */
export function SqlConsole({ base, accountId, initialSql, maxRows }: { base: string; accountId: number; initialSql: string; maxRows?: number }) {
  const [sql, setSql] = useState(initialSql);
  const [res, setRes] = useState<QueryResponse | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  useEffect(() => { setSql(initialSql); }, [initialSql]);
  const run = useApiMutation<{ sql: string }, QueryResponse>({
    url: `${base}/query`,
    onSuccess: async () => { await invalidate(`${base}/tables`); await invalidate(`/api/accounts/${accountId}/databases`); },
  });

  const exec = async () => {
    const text = sql.trim();
    if (!text) return;
    if (RISKY.test(text) && !(await confirm({
      title: t('Jalankan perintah yang mengubah data?', 'Run a statement that changes data?'),
      description: t('Perintah ini bisa mengubah atau menghapus data secara permanen. Pertimbangkan membuat cadangan dulu.', 'This statement can change or delete data permanently. Consider creating a backup first.'),
      danger: true, confirmLabel: t('Jalankan', 'Run'),
    }))) return;
    try {
      const r = await run.mutateAsync({ sql: text });
      setRes(r);
      setHistory((h) => [text, ...h.filter((x) => x !== text)].slice(0, 8));
    } catch { /* toasted */ }
  };

  return (
    <div className="grid gap-3">
      <div className="overflow-hidden rounded-lg border border-line">
        <CodeEditor value={sql} onChange={setSql} language="sql" height="12rem" onSave={() => void exec()} placeholder="SELECT * FROM tabel LIMIT 50;" wrap />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button icon={Play} loading={run.isPending} onClick={() => void exec()} disabled={!sql.trim()}>{t('Jalankan', 'Run')}</Button>
        <span className="text-xs text-fg-muted">{t('Ctrl/Cmd + S juga menjalankan. Beberapa perintah dipisah titik koma; berhenti di perintah pertama yang gagal.', 'Ctrl/Cmd + S also runs. Separate multiple statements with semicolons; stops at the first failure.')}{maxRows ? t(` Hasil dibatasi ${formatNumber(maxRows)} baris.`, ` Results are capped at ${formatNumber(maxRows)} rows.`) : ''}</span>
      </div>
      {history.length > 1 && (
        <details className="text-xs text-fg-muted">
          <summary className="cursor-pointer select-none">{t('Riwayat sesi ini', 'History of this session')}</summary>
          <ul className="mt-2 grid gap-1">
            {history.map((h, i) => (
              <li key={i}><button type="button" className="w-full truncate rounded px-2 py-1 text-left font-mono hover:bg-surface-2" onClick={() => setSql(h)}>{h.replace(/\s+/g, ' ')}</button></li>
            ))}
          </ul>
        </details>
      )}
      {res && (
        <div className="grid gap-3" aria-live="polite">
          {res.results.map((r, i) => (
            <div key={i} className="grid gap-2 rounded-lg border border-line bg-surface p-3">
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 truncate font-mono text-xs text-fg-muted" title={r.statement}>{r.statement}</code>
                {r.duration_ms !== undefined && <Badge size="sm" tone="neutral">{r.duration_ms} ms</Badge>}
              </div>
              {r.error ? (
                <Alert tone="danger" icon={TriangleAlert} title={t('Perintah gagal', 'Statement failed')}><span className="font-mono text-xs">{r.error}</span></Alert>
              ) : r.columns ? (
                <>
                  <Grid columns={r.columns.map((n) => ({ name: n }))} rows={r.rows ?? []} maxHeight="22rem" />
                  <p className="text-xs text-fg-muted">{t(`${formatNumber(r.rows?.length ?? 0)} baris`, `${formatNumber(r.rows?.length ?? 0)} rows`)}{r.truncated ? t(' (dipotong; hasil terlalu banyak)', ' (truncated; too many results)') : ''}</p>
                </>
              ) : (
                <Alert tone="success">{t(`Berhasil. ${formatNumber(r.affected ?? 0)} baris terpengaruh.`, `Done. ${formatNumber(r.affected ?? 0)} rows affected.`)}{r.insert_id ? ` ID: ${r.insert_id}` : ''}</Alert>
              )}
            </div>
          ))}
          {!res.ok && <p className="text-xs text-fg-muted">{t('Eksekusi dihentikan di perintah yang gagal.', 'Execution stopped at the failed statement.')}</p>}
        </div>
      )}
      {!res && <EmptyState compact icon={Play} title={t('Belum ada hasil', 'No results yet')} description={t('Tulis perintah SQL di atas lalu klik Jalankan.', 'Write SQL above, then click Run.')} />}
    </div>
  );
}
