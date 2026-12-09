/**
 * Data fetching on top of TanStack Query.
 *
 *   const { data, isLoading } = useApi<Mailbox[]>(`/api/accounts/${id}/email`);
 *   const create = useApiMutation({ url: `/api/accounts/${id}/email`, invalidate: [`/api/accounts/${id}/email`],
 *                                   success: { id: 'Akun email dibuat.', en: 'Email account created.' } });
 *   await create.mutateAsync({ local: 'info', domain: 'krevia.id' });
 *   const list = useListQuery<Row>(`/api/admin/accounts`, { perPage: 20, sort: 'username' });
 *   // after deleting a record: refetch the list (prefix) but not the deleted record's own detail query
 *   useApiMutation({ method: 'DELETE', url: (r) => `/api/x/${r.id}`, invalidate: [{ url: '/api/x', exact: true }] });
 */
import { QueryClient, keepPreviousData, useMutation, useQuery, type Query } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, errorMessage, isPermanentClientError, type QueryParams } from './api';
import { t, tm, type Msg } from './i18n';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      // never retry a permanent 4xx (403/404/422…); 408/429, 5xx and network errors: 2 retries
      retry: (count, error) => !isPermanentClientError(error) && count < 2,
    },
    mutations: { retry: false },
  },
});

/** Query key convention: [url, params?]. Invalidate by URL prefix (or exact URL) with invalidate(). */
export function apiKey(url: string, params?: QueryParams) {
  return params && Object.keys(params).length ? [url, params] : [url];
}

/**
 * What to refetch: a URL prefix string (default; '/api/x' also matches '/api/x/5' and '/api/x?…'),
 * or `{ url, exact: true }` to match only queries whose URL equals `url` (any params) — use it for
 * a list after deleting a record so the deleted record's detail query is not refetched (404).
 */
export type InvalidateTarget = string | { url: string; exact?: boolean };

function matchesTarget(key: string, target: InvalidateTarget) {
  if (typeof target === 'string') return key.startsWith(target);
  return target.exact ? key === target.url : key.startsWith(target.url);
}

/** Invalidate every cached query matching one of the targets (URL prefix by default, see InvalidateTarget). */
export function invalidate(...targets: InvalidateTarget[]) {
  return queryClient.invalidateQueries({
    predicate: (q) => typeof q.queryKey[0] === 'string' && targets.some((tg) => matchesTarget(q.queryKey[0] as string, tg)),
  });
}

export interface UseApiOptions<T> {
  params?: QueryParams;
  enabled?: boolean;
  /** ms, or a function returning ms/false (e.g. stop polling when done). */
  refetchInterval?: number | false | ((query: Query<T, Error>) => number | false | undefined);
  /** Default 15 s (QueryClient default) when omitted. */
  staleTime?: number;
  /** Keep the previous data while new params load (lists, pagination). */
  keepPrevious?: boolean;
  /** Default: no retry on permanent 4xx, 2 retries otherwise (QueryClient default) when omitted. */
  retry?: boolean | number;
}

/** GET a URL (null = disabled). The result is cached under [url, params]. */
export function useApi<T = any>(url: string | null | undefined, opts: UseApiOptions<T> = {}) {
  // Only pass options that are set: an explicit `undefined` would override the QueryClient defaults
  // (staleTime 15 s, no retry on 4xx).
  return useQuery<T, Error>({
    queryKey: url ? apiKey(url, opts.params) : ['__disabled__'],
    queryFn: ({ signal }) => api<T>(url!, { query: opts.params, signal }),
    enabled: !!url && opts.enabled !== false,
    ...(opts.refetchInterval !== undefined && { refetchInterval: opts.refetchInterval as any }),
    ...(opts.staleTime !== undefined && { staleTime: opts.staleTime }),
    ...(opts.keepPrevious && { placeholderData: keepPreviousData }),
    ...(opts.retry !== undefined && { retry: opts.retry }),
  });
}

type Resolvable<V, R> = R | ((vars: V) => R);
function resolveV<V, R>(v: Resolvable<V, R>, vars: V): R {
  return typeof v === 'function' ? (v as (x: V) => R)(vars) : v;
}

export interface UseApiMutationOptions<TVars, TRes> {
  method?: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** URL or a function of the variables: `(row) => \`/api/x/${row.id}\`` */
  url?: Resolvable<TVars, string>;
  /** Custom mutation function instead of method/url. */
  fn?: (vars: TVars) => Promise<TRes>;
  /** Request body (default: the variables themselves; for DELETE: none). */
  body?: (vars: TVars) => unknown;
  /** Queries to refetch on success: URL prefixes, or `{ url, exact: true }` for one URL only (see InvalidateTarget). */
  invalidate?: Resolvable<TVars, InvalidateTarget[]>;
  /** Success toast. Return null to skip. */
  success?: Msg | string | ((res: TRes, vars: TVars) => Msg | string | null | undefined);
  /** false = do not toast errors (e.g. the form shows them inline). */
  errorToast?: boolean;
  onSuccess?: (res: TRes, vars: TVars) => void | Promise<void>;
  onError?: (err: Error, vars: TVars) => void;
}

/** Toast id shared by field-error toasts (useApiMutation + useForm.applyApiError). */
export const FIELD_ERROR_TOAST_ID = 'kp-form-field-errors';

/** A mutation that calls the API, toasts success/errors and invalidates cached lists. */
export function useApiMutation<TVars = any, TRes = any>(o: UseApiMutationOptions<TVars, TRes>) {
  return useMutation<TRes, Error, TVars>({
    mutationFn: async (vars: TVars) => {
      if (o.fn) return o.fn(vars);
      if (!o.url) throw new Error('useApiMutation: url or fn is required');
      const method = o.method ?? 'POST';
      const body = o.body ? o.body(vars) : method === 'DELETE' ? undefined : (vars ?? {});
      return api<TRes>(resolveV(o.url, vars), { method, body });
    },
    onSuccess: async (res, vars) => {
      if (o.invalidate) await invalidate(...resolveV(o.invalidate, vars));
      const s = typeof o.success === 'function' ? o.success(res, vars) : o.success;
      if (s) toast.success(tm(s));
      await o.onSuccess?.(res, vars);
    },
    onError: (err, vars) => {
      if (o.errorToast !== false) {
        const fields = err instanceof ApiError ? Object.keys(err.fields) : [];
        // Field errors share one toast id with useForm.applyApiError, which replaces this toast with the
        // messages of fields the form does not render (instead of stacking a second toast).
        if (fields.length) toast.error(err.message || t('Periksa kembali isian yang ditandai.', 'Please check the highlighted fields.'), { id: FIELD_ERROR_TOAST_ID });
        else toast.error(errorMessage(err));
        (err as Error & { __toasted?: boolean }).__toasted = true;
      }
      o.onError?.(err, vars);
    },
  });
}

/** Standard paginated list response from the API. */
export interface ListResponse<T> {
  items: T[];
  total?: number;
  page?: number;
  perPage?: number;
  pages?: number;
}

export interface ListParams {
  page: number;
  perPage: number;
  search: string;
  sort?: string;
  order?: 'asc' | 'desc';
  [filter: string]: string | number | boolean | undefined | null;
}

/** Debounce any value. */
export function useDebouncedValue<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/**
 * Server-side list state (page, perPage, search, sort, order, filters) + the query.
 * Changing anything except `page` jumps back to page 1. Search is debounced (250 ms).
 *   const list = useListQuery<Row>('/api/admin/accounts', { perPage: 20, status: 'active' });
 *   <DataTable list={list} columns={…} searchable />
 */
export function useListQuery<T = any>(url: string | null, initialParams: Partial<ListParams> = {}) {
  const [params, setParamsState] = useState<ListParams>({ page: 1, perPage: 20, search: '', ...initialParams } as ListParams);
  const search = useDebouncedValue(params.search, 250);
  const queryParams = useMemo(() => ({ ...params, search }) as QueryParams, [params, search]);
  const query = useApi<ListResponse<T> | T[]>(url, { params: queryParams, keepPrevious: true });
  const setParams = (patch: Partial<ListParams>) =>
    setParamsState((p) => ({ ...p, ...patch, page: 'page' in patch && patch.page ? patch.page : 1 }) as ListParams);
  const raw = query.data;
  const data: ListResponse<T> | undefined = raw === undefined ? undefined : Array.isArray(raw) ? { items: raw, total: raw.length } : raw;
  return {
    ...query,
    data,
    items: data?.items ?? [],
    total: data?.total ?? data?.items?.length ?? 0,
    params,
    setParams,
    reset: () => setParamsState({ page: 1, perPage: 20, search: '', ...initialParams } as ListParams),
  };
}
export type ListQuery<T = any> = ReturnType<typeof useListQuery<T>>;

/** Background job (GET /api/jobs/:id) as returned by the server. */
export interface Job {
  id: number;
  type: string;
  title: string | null;
  status: 'queued' | 'running' | 'done' | 'failed' | string;
  progress: number;
  message: string | null;
  log: string | null;
  result: any;
  error: string | null;
  account_id: number | null;
  user_id: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export function isJobFinished(job: Pick<Job, 'status'> | undefined | null) {
  return !!job && (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled');
}

/** Poll a background job every second until it is done/failed. */
export function useJob(jobId: number | string | null | undefined) {
  return useApi<Job>(jobId ? `/api/jobs/${jobId}` : null, {
    refetchInterval: (q) => (isJobFinished(q.state.data) ? false : 1000),
    staleTime: 0,
  });
}
