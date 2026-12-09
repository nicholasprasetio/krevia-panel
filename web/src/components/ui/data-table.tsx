import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown, Inbox, SearchX, X, type LucideIcon } from 'lucide-react';
import { Fragment, isValidElement, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { formatNumber } from '@/lib/format';
import { t, tm, type Text } from '@/lib/i18n';
import type { ListQuery } from '@/lib/query';
import { cn } from '@/lib/utils';
import { Button } from './button';
import { EmptyState, ErrorState, Skeleton, type EmptyStateProps } from './display';
import { Checkbox, SearchInput, Select } from './form';
import { ActionMenu, type ActionItem } from './overlay';
import { rt, type Content } from './text';

// ------------------------------------------------------------------ Pagination
export interface PaginationProps {
  /** 1-based current page. */
  page: number;
  perPage: number;
  total: number;
  onPageChange: (page: number) => void;
  onPerPageChange?: (perPage: number) => void;
  perPageOptions?: number[];
  className?: string;
}

/** "Menampilkan 1–20 dari 134" + page buttons + rows-per-page select. */
export function Pagination({ page, perPage, total, onPageChange, onPerPageChange, perPageOptions = [10, 20, 50, 100], className }: PaginationProps) {
  const pages = Math.max(1, Math.ceil(total / Math.max(1, perPage)));
  const from = total === 0 ? 0 : (page - 1) * perPage + 1;
  const to = Math.min(total, page * perPage);
  const nums = pageNumbers(page, pages);
  return (
    <nav aria-label={t('Navigasi halaman', 'Pagination')} className={cn('flex flex-wrap items-center justify-between gap-3 text-[13px] text-fg-muted', className)}>
      <div className="flex items-center gap-3">
        <span>
          {t('Menampilkan', 'Showing')} <b className="font-semibold text-fg">{formatNumber(from)}–{formatNumber(to)}</b> {t('dari', 'of')}{' '}
          <b className="font-semibold text-fg">{formatNumber(total)}</b>
        </span>
        {onPerPageChange && (
          <label className="hidden items-center gap-2 sm:flex">
            <span className="sr-only">{t('Baris per halaman', 'Rows per page')}</span>
            <Select
              selectSize="sm"
              className="w-32"
              value={perPage}
              onChange={(e) => onPerPageChange(Number(e.target.value))}
              options={[...new Set([...perPageOptions, perPage])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: `${n} / ${t('hal', 'page')}` }))}
            />
          </label>
        )}
      </div>
      {pages > 1 && (
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" icon={ChevronLeft} disabled={page <= 1} onClick={() => onPageChange(page - 1)} aria-label={t('Sebelumnya', 'Previous')}>
            <span className="hidden sm:inline">{t('Sebelumnya', 'Previous')}</span>
          </Button>
          {nums.map((n, i) =>
            n === null ? (
              <span key={`gap-${i}`} className="px-1 text-fg-subtle" aria-hidden>
                …
              </span>
            ) : (
              <button
                key={n}
                type="button"
                onClick={() => onPageChange(n)}
                aria-current={n === page ? 'page' : undefined}
                className={cn(
                  'kp-focus hidden h-8 min-w-8 rounded-md px-2 text-[13px] font-semibold tabular-nums transition-colors sm:inline-block',
                  n === page ? 'bg-primary-soft text-primary-text' : 'text-fg-muted hover:bg-surface-3 hover:text-fg',
                )}
              >
                {n}
              </button>
            ),
          )}
          <span className="px-2 tabular-nums sm:hidden">
            {page} / {pages}
          </span>
          <Button variant="ghost" size="sm" iconRight={ChevronRight} disabled={page >= pages} onClick={() => onPageChange(page + 1)} aria-label={t('Berikutnya', 'Next')}>
            <span className="hidden sm:inline">{t('Berikutnya', 'Next')}</span>
          </Button>
        </div>
      )}
    </nav>
  );
}

function pageNumbers(page: number, pages: number): (number | null)[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out: (number | null)[] = [1];
  const start = Math.max(2, page - 1);
  const end = Math.min(pages - 1, page + 1);
  if (start > 2) out.push(null);
  for (let i = start; i <= end; i++) out.push(i);
  if (end < pages - 1) out.push(null);
  out.push(pages);
  return out;
}

// ------------------------------------------------------------------ DataTable
export interface Column<T> {
  /** Field name (default cell value = row[key]) and React key. */
  key: string;
  header: Content;
  /** Custom cell renderer. */
  render?: (row: T, index: number) => ReactNode;
  /** true = sort by `key`; a string = sort by that server field. */
  sortable?: boolean | string;
  align?: 'left' | 'center' | 'right';
  /** CSS width, e.g. '120px' or '30%'. */
  width?: string;
  className?: string;
  /** Monospace cell (paths, IPs, hashes). */
  mono?: boolean;
  /** Title of the mobile card (default: the first column). */
  primary?: boolean;
  /** Hide in the mobile card layout. */
  hideOnMobile?: boolean;
  /** Hide below the lg breakpoint in the table layout (secondary info). */
  hideBelowLg?: boolean;
  /** Value used for client-side sorting (default: row[key]). */
  sortValue?: (row: T) => string | number | null | undefined;
  /**
   * Mobile card: render this cell in the card header (top-right, next to the ⋯ menu) instead of as a
   * labelled row. Default: true for columns with an empty header (icon / button-only action columns).
   */
  cardActions?: boolean;
  /**
   * Accessible name for a column whose header is empty or an icon: screen-reader header text in the
   * table and the label of the cell's controls group in the mobile card.
   */
  label?: Text;
}

export interface BulkAction<T> {
  label: Text;
  icon?: LucideIcon;
  danger?: boolean;
  onSelect: (rows: T[], clear: () => void) => unknown;
}

export interface DataTableProps<T> {
  columns: Column<T>[];
  /** Server-side list from useListQuery() (pagination, search, sort handled for you). */
  list?: ListQuery<T>;
  /** Client-side rows (search/sort/paginate locally). Ignored when `list` is given. */
  rows?: T[];
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  /** Row identity (default row.id). */
  rowKey?: (row: T) => string | number;
  onRowClick?: (row: T) => void;
  /** Make the whole row a link. */
  rowHref?: (row: T) => string | undefined;
  /** "⋯" menu per row. */
  rowActions?: (row: T) => ActionItem[];
  /** Checkbox column + bulk toolbar. */
  selectable?: boolean;
  bulkActions?: BulkAction<T>[];
  /** Show the search box (server: params.search; client: matches all string fields or `searchText`). */
  searchable?: boolean;
  searchPlaceholder?: Text;
  searchText?: (row: T) => string;
  /** Filters / buttons next to the search box. */
  toolbar?: ReactNode;
  /** Empty state (EmptyState props or a node). Shown when there are no rows and no search. */
  empty?: EmptyStateProps | ReactNode;
  /** Client mode page size (0 = no pagination). Default 25. */
  pageSize?: number;
  /** Hide pagination even when available. */
  hidePagination?: boolean;
  dense?: boolean;
  /** Accessible table caption (visually hidden). */
  caption?: Text;
  /** Wrap in a card (default true). */
  card?: boolean;
  className?: string;
}

const alignCls = { left: 'text-left', center: 'text-center', right: 'text-right' };

function cellValue<T>(row: T, col: Column<T>, i: number): ReactNode {
  if (col.render) return col.render(row, i);
  const v = (row as any)?.[col.key];
  if (v === null || v === undefined || v === '') return <span className="text-fg-subtle">—</span>;
  if (typeof v === 'boolean') return v ? t('Ya', 'Yes') : t('Tidak', 'No');
  return String(v);
}

function blankHeader(h: Content): boolean {
  return h === null || h === undefined || h === false || (typeof h === 'string' && !h.trim());
}
/** Column rendered in the mobile card header instead of as a labelled row. */
function isCardAction<T>(col: Column<T>): boolean {
  return col.cardActions ?? blankHeader(col.header);
}

function defaultKey(row: any, i: number) {
  return row?.id ?? row?.key ?? row?.name ?? i;
}

/**
 * The standard table. Becomes a card list on phones.
 *   const list = useListQuery<Mailbox>(`/api/accounts/${id}/email`);
 *   <DataTable list={list} searchable columns={[{ key: 'address', header: 'Alamat', sortable: true }]} rowActions={(r) => [...]} />
 */
export function DataTable<T>(props: DataTableProps<T>) {
  const {
    columns,
    list,
    rows: clientRows,
    rowKey = defaultKey as (row: T) => string | number,
    onRowClick,
    rowHref,
    rowActions,
    selectable,
    bulkActions = [],
    searchable,
    searchPlaceholder,
    searchText,
    toolbar,
    empty,
    pageSize = 25,
    hidePagination,
    dense,
    caption,
    card = true,
    className,
  } = props;
  const navigate = useNavigate();
  const server = !!list;
  const loading = props.loading ?? (list ? list.isLoading : false);
  const error = props.error ?? (list ? list.error : null);

  // client-side state
  const [cSearch, setCSearch] = useState('');
  const [cSort, setCSort] = useState<{ key: string; order: 'asc' | 'desc' } | null>(null);
  const [cPage, setCPage] = useState(1);
  const [cPerPage, setCPerPage] = useState(pageSize);
  const [selected, setSelected] = useState<Set<string | number>>(new Set());

  const search = server ? (list!.params.search ?? '') : cSearch;
  const sort = server ? (list!.params.sort ? { key: String(list!.params.sort), order: (list!.params.order ?? 'asc') as 'asc' | 'desc' } : null) : cSort;

  const clientView = useMemo(() => {
    if (server) return { rows: [] as T[], total: 0 };
    let r = clientRows ?? [];
    const q = cSearch.trim().toLowerCase();
    if (q) {
      r = r.filter((row) => {
        const hay = searchText ? searchText(row) : Object.values(row as object).filter((v) => typeof v === 'string' || typeof v === 'number').join(' ');
        return hay.toLowerCase().includes(q);
      });
    }
    if (cSort) {
      const col = columns.find((c) => c.key === cSort.key || c.sortable === cSort.key);
      const get = (row: T) => (col?.sortValue ? col.sortValue(row) : (row as any)?.[typeof col?.sortable === 'string' ? col.sortable : cSort.key]);
      r = [...r].sort((a, b) => {
        const av = get(a);
        const bv = get(b);
        const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av ?? '').localeCompare(String(bv ?? ''), undefined, { numeric: true });
        return cSort.order === 'asc' ? cmp : -cmp;
      });
    }
    return { rows: r, total: r.length };
  }, [server, clientRows, cSearch, cSort, columns, searchText]);

  const page = server ? list!.params.page : cPage;
  const perPage = server ? list!.params.perPage : cPerPage;
  const total = server ? list!.total : clientView.total;
  const rows: T[] = server ? list!.items : pageSize > 0 ? clientView.rows.slice((cPage - 1) * cPerPage, cPage * cPerPage) : clientView.rows;

  useEffect(() => {
    if (!server && cPage > 1 && (cPage - 1) * cPerPage >= clientView.total) setCPage(1);
  }, [server, cPage, cPerPage, clientView.total]);

  // drop selections that are no longer visible
  const visibleKeys = useMemo(() => new Set(rows.map((r, i) => rowKey(r) ?? i)), [rows, rowKey]);
  const selectedRows = rows.filter((r, i) => selected.has(rowKey(r) ?? i));
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;
  const someSelected = selectedRows.length > 0 && !allSelected;
  const clear = () => setSelected(new Set());
  useEffect(() => {
    setSelected((s) => {
      const next = new Set([...s].filter((k) => visibleKeys.has(k)));
      return next.size === s.size ? s : next;
    });
  }, [visibleKeys]);

  const setSearch = (v: string) => (server ? list!.setParams({ search: v }) : (setCSearch(v), setCPage(1)));
  const toggleSort = (col: Column<T>) => {
    const key = typeof col.sortable === 'string' ? col.sortable : col.key;
    const next: { key: string; order: 'asc' | 'desc' } | null =
      sort?.key !== key ? { key, order: 'asc' } : sort.order === 'asc' ? { key, order: 'desc' } : null;
    if (server) list!.setParams({ sort: next?.key ?? undefined, order: next?.order ?? undefined });
    else setCSort(next);
  };
  const setPage = (p: number) => (server ? list!.setParams({ page: p }) : setCPage(p));
  const setPerPage = (n: number) => (server ? list!.setParams({ perPage: n }) : (setCPerPage(n), setCPage(1)));

  const clickable = !!(onRowClick || rowHref);
  const activate = (row: T) => {
    if (onRowClick) onRowClick(row);
    else if (rowHref) {
      const href = rowHref(row);
      if (href) navigate(href);
    }
  };
  const primaryCol = columns.find((c) => c.primary) ?? columns[0];
  const hasActions = !!rowActions;
  const showToolbar = searchable || toolbar;
  const showPagination = !hidePagination && (server || pageSize > 0) && total > Math.min(perPage, 10);

  let body: ReactNode;
  if (error && !rows.length) {
    body = <ErrorState error={error} onRetry={props.onRetry ?? (list ? () => list.refetch() : undefined)} className="py-12" />;
  } else if (loading && !rows.length) {
    body = <LoadingRows columns={columns.length + (selectable ? 1 : 0) + (hasActions ? 1 : 0)} />;
  } else if (!rows.length) {
    body = search ? (
      <EmptyState
        compact
        icon={SearchX}
        title={{ id: 'Tidak ada yang cocok', en: 'No matches' }}
        description={t(`Tidak ada hasil untuk “${search}”. Coba kata kunci lain.`, `Nothing matches “${search}”. Try another keyword.`)}
        action={
          <Button variant="outline" size="sm" icon={X} onClick={() => setSearch('')}>
            {t('Hapus pencarian', 'Clear search')}
          </Button>
        }
        className="py-12"
      />
    ) : isValidElement(empty) ? (
      empty
    ) : (
      <EmptyState compact icon={Inbox} className="py-12" {...((empty as EmptyStateProps | undefined) ?? { title: { id: 'Belum ada data', en: 'Nothing here yet' } })} />
    );
  }

  return (
    <div className={cn('grid grid-cols-[minmax(0,1fr)] gap-3', className)}>
      {showToolbar && (
        <div className="flex flex-wrap items-center gap-2">
          {searchable && (
            <SearchInput
              value={search}
              onValueChange={setSearch}
              placeholder={tm(searchPlaceholder ?? { id: 'Cari…', en: 'Search…' })}
              className="w-full flex-none sm:w-72"
              slashFocus
            />
          )}
          {toolbar && <div className="flex flex-1 flex-wrap items-center justify-end gap-2">{toolbar}</div>}
        </div>
      )}

      <div className={cn(card && 'overflow-hidden rounded-xl border border-line bg-surface shadow-xs', 'relative')}>
        {selectable && selectedRows.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-primary/20 bg-primary-soft px-4 py-2 text-sm animate-fade-in">
            <span className="font-semibold text-primary-text">
              {t(`${selectedRows.length} dipilih`, `${selectedRows.length} selected`)}
            </span>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {bulkActions.map((a, i) => (
                <Button key={i} size="sm" variant={a.danger ? 'danger-outline' : 'outline'} icon={a.icon} onClick={() => a.onSelect(selectedRows, clear)}>
                  {tm(a.label)}
                </Button>
              ))}
              <Button size="sm" variant="ghost" onClick={clear}>
                {t('Batal pilih', 'Clear')}
              </Button>
            </div>
          </div>
        )}
        {loading && rows.length > 0 && (
          <div className="absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden bg-primary/10" aria-hidden>
            <div className="h-full w-1/3 animate-indeterminate bg-primary" />
          </div>
        )}

        {body ?? (
          <>
            {/* table layout (md and up) */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-sm">
                {caption && <caption className="sr-only">{tm(caption)}</caption>}
                <thead>
                  <tr className="border-b border-line bg-surface-3/60 text-left">
                    {selectable && (
                      <th className="w-10 px-4 py-2.5">
                        <Checkbox
                          aria-label={t('Pilih semua', 'Select all')}
                          checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                          onCheckedChange={(v) => setSelected(v ? new Set(rows.map((r, i) => rowKey(r) ?? i)) : new Set())}
                        />
                      </th>
                    )}
                    {columns.map((col) => {
                      const key = typeof col.sortable === 'string' ? col.sortable : col.key;
                      const active = sort?.key === key;
                      return (
                        <th
                          key={col.key}
                          scope="col"
                          style={col.width ? { width: col.width } : undefined}
                          aria-sort={active ? (sort!.order === 'asc' ? 'ascending' : 'descending') : undefined}
                          className={cn(
                            'whitespace-nowrap px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-fg-muted',
                            alignCls[col.align ?? 'left'],
                            col.hideBelowLg && 'hidden lg:table-cell',
                          )}
                        >
                          {col.sortable ? (
                            <button
                              type="button"
                              onClick={() => toggleSort(col)}
                              className={cn('kp-focus -mx-1 inline-flex items-center gap-1 rounded px-1 uppercase hover:text-fg', active && 'text-fg')}
                            >
                              {rt(col.header)}
                              {active ? (
                                sort!.order === 'asc' ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />
                              ) : (
                                <ChevronsUpDown className="size-3.5 opacity-50" />
                              )}
                            </button>
                          ) : blankHeader(col.header) ? (
                            <span className="sr-only">{tm(col.label ?? { id: 'Tindakan', en: 'Actions' })}</span>
                          ) : (
                            <>
                              {rt(col.header)}
                              {col.label && typeof col.header !== 'string' && <span className="sr-only">{tm(col.label)}</span>}
                            </>
                          )}
                        </th>
                      );
                    })}
                    {hasActions && (
                      <th className="w-12 px-2 py-2.5">
                        <span className="sr-only">{t('Tindakan', 'Actions')}</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, i) => {
                    const k = rowKey(row) ?? i;
                    const isSel = selected.has(k);
                    return (
                      <tr
                        key={k}
                        onClick={clickable ? () => activate(row) : undefined}
                        onKeyDown={clickable ? (e) => (e.key === 'Enter' && e.target === e.currentTarget ? activate(row) : undefined) : undefined}
                        tabIndex={clickable ? 0 : undefined}
                        data-selected={isSel || undefined}
                        className={cn(
                          'border-b border-line transition-colors last:border-0 data-[selected]:bg-primary-soft/50',
                          clickable && 'kp-focus cursor-pointer hover:bg-surface-2',
                        )}
                      >
                        {selectable && (
                          <td className="px-4" onClick={(e) => e.stopPropagation()}>
                            <Checkbox
                              aria-label={t('Pilih baris', 'Select row')}
                              checked={isSel}
                              onCheckedChange={(v) =>
                                setSelected((s) => {
                                  const n = new Set(s);
                                  if (v) n.add(k);
                                  else n.delete(k);
                                  return n;
                                })
                              }
                            />
                          </td>
                        )}
                        {columns.map((col) => (
                          <td
                            key={col.key}
                            className={cn(
                              'px-4 align-middle text-fg',
                              dense ? 'py-2' : 'py-3',
                              alignCls[col.align ?? 'left'],
                              col.mono && 'font-mono text-[13px]',
                              col.hideBelowLg && 'hidden lg:table-cell',
                              col.className,
                            )}
                          >
                            {cellValue(row, col, i)}
                          </td>
                        ))}
                        {hasActions && (
                          <td className="px-2 text-right" onClick={(e) => e.stopPropagation()}>
                            <ActionMenu items={rowActions!(row)} />
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* card layout (phones) */}
            <ul className="divide-y divide-line md:hidden">
              {rows.map((row, i) => {
                const k = rowKey(row) ?? i;
                const isSel = selected.has(k);
                const visible = columns.filter((c) => c !== primaryCol && !c.hideOnMobile);
                const rest = visible.filter((c) => !isCardAction(c));
                const acts = visible.filter(isCardAction);
                return (
                  <li
                    key={k}
                    className={cn('flex gap-3 px-4 py-3', isSel && 'bg-primary-soft/50', clickable && 'cursor-pointer active:bg-surface-2')}
                    onClick={clickable ? () => activate(row) : undefined}
                  >
                    {selectable && (
                      <div className="pt-0.5" onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          aria-label={t('Pilih baris', 'Select row')}
                          checked={isSel}
                          onCheckedChange={(v) =>
                            setSelected((s) => {
                              const n = new Set(s);
                              if (v) n.add(k);
                              else n.delete(k);
                              return n;
                            })
                          }
                        />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-start gap-2">
                        <div className={cn('min-w-0 flex-1 truncate font-semibold text-fg', primaryCol?.mono && 'font-mono text-[13px]', (acts.length > 0 || hasActions) && 'pt-1')}>
                          {primaryCol && cellValue(row, primaryCol, i)}
                        </div>
                        {(acts.length > 0 || hasActions) && (
                          <div role="group" aria-label={t('Tindakan baris', 'Row actions')} className="-my-0.5 -mr-1.5 flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                            {acts.map((col) =>
                              col.label ? (
                                <div key={col.key} role="group" aria-label={tm(col.label)} className="flex items-center gap-1">
                                  {cellValue(row, col, i)}
                                </div>
                              ) : (
                                <Fragment key={col.key}>{cellValue(row, col, i)}</Fragment>
                              ),
                            )}
                            {hasActions && <ActionMenu items={rowActions!(row)} />}
                          </div>
                        )}
                      </div>
                      {rest.length > 0 && (
                        <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
                          {rest.map((col) => (
                            <div key={col.key} className="contents">
                              <dt className="text-fg-subtle">{rt(col.header)}</dt>
                              <dd className={cn('min-w-0 truncate text-fg-muted', col.mono && 'font-mono text-xs')}>{cellValue(row, col, i)}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        {showPagination && rows.length > 0 && (
          <div className="border-t border-line px-4 py-2.5">
            <Pagination page={page} perPage={perPage} total={total} onPageChange={setPage} onPerPageChange={setPerPage} />
          </div>
        )}
      </div>
    </div>
  );
}

function LoadingRows({ columns }: { columns: number }) {
  return (
    <div className="divide-y divide-line" aria-busy="true" aria-label={t('Memuat…', 'Loading…')}>
      {Array.from({ length: 5 }, (_, r) => (
        <div key={r} className="flex items-center gap-4 px-4 py-3.5">
          {Array.from({ length: Math.min(columns, 5) }, (_, c) => (
            <Skeleton key={c} className={cn('h-4', c === 0 ? 'w-1/4' : 'flex-1', c > 2 && 'hidden md:block')} />
          ))}
        </div>
      ))}
    </div>
  );
}
