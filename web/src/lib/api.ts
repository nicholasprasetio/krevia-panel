/**
 * Fetch wrapper for the Krevia API.
 *
 *   const data = await api<Thing>('/api/accounts/1/email');
 *   await api('/api/accounts/1/email', { method: 'POST', body: { local: 'info' } });
 *   await api.post('/api/x', body); api.patch(...); api.del(...)
 *
 * Errors throw ApiError { status, code, message (already localised by the server), fields }.
 * A 401 on a protected page sends the browser to /login.
 */
import { getLocale, t, tm, type Msg } from './i18n';

export class ApiError extends Error {
  status: number;
  code: string;
  fields: Record<string, string>;
  constructor(status: number, code: string, message: string, fields: Record<string, string> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
  get isNotFound() {
    return this.status === 404;
  }
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}

/** Localised, human message for any thrown value. */
/**
 * A 4xx that will not go away by trying again (403, 404, 400, 409, 422…). 408 and 429 are
 * transient. Queries never retry these and ErrorState offers "back / home" instead of "try again".
 */
export function isPermanentClientError(e: unknown): e is ApiError {
  return e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error && e.message) return e.message;
  return t('Terjadi kesalahan. Silakan coba lagi.', 'Something went wrong. Please try again.');
}

export type QueryParams = Record<string, string | number | boolean | null | undefined | (string | number)[]>;

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: QueryParams;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Do not redirect to /login on 401 (the caller handles it). */
  noRedirect?: boolean;
}

const PUBLIC_PATHS = ['/login', '/setup', '/forgot-password', '/reset-password'];

export function isPublicPath(path = window.location.pathname) {
  return PUBLIC_PATHS.some((p) => path === p || path.startsWith(p + '/'));
}

export function redirectToLogin() {
  if (isPublicPath()) return;
  const next = window.location.pathname + window.location.search;
  window.location.assign('/login' + (next && next !== '/' ? '?next=' + encodeURIComponent(next) : ''));
}

/** Account > Security, where users turn on two-factor authentication. */
export const TWO_FACTOR_SETUP_PATH = '/account/security';

/**
 * A 403 `two_factor_required` (the panel security policy demands 2FA and this user has not enrolled yet)
 * sends the browser to the enrolment page once; requests made from that page just fail normally.
 */
export function redirectToTwoFactorSetup() {
  if (isPublicPath() || window.location.pathname.startsWith(TWO_FACTOR_SETUP_PATH)) return;
  window.location.assign(TWO_FACTOR_SETUP_PATH + '?required=1');
}

/** Append query params (skips null/undefined/''; arrays become comma lists). */
export function withQuery(url: string, params?: QueryParams): string {
  if (!params) return url;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    qs.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = qs.toString();
  return s ? url + (url.includes('?') ? '&' : '?') + s : url;
}

function baseHeaders(): Record<string, string> {
  return { 'x-kp-client': 'web', 'accept-language': getLocale(), accept: 'application/json' };
}

function normalizeFields(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    // { id, en } objects are localized here; strings stay as sent (useForm/FormField map codes via fieldErrorText).
    out[k] = Array.isArray(v)
      ? v.map((x) => (x && typeof x === 'object' ? tm(x as Msg) || String((x as any).message ?? '') : String(x))).join(' ')
      : typeof v === 'object' && v
        ? typeof (v as any).id === 'string' && typeof (v as any).en === 'string'
          ? tm(v as Msg)
          : String((v as any).message ?? '')
        : String(v);
  }
  return out;
}

function toApiError(status: number, payload: any): ApiError {
  const err = payload?.error ?? payload ?? {};
  const message =
    (typeof err.message === 'string' && err.message) ||
    (status === 403
      ? t('Anda tidak memiliki akses ke fitur ini.', 'You do not have access to this feature.')
      : status === 404
        ? t('Data tidak ditemukan.', 'Not found.')
        : status === 429
          ? t('Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.', 'Too many requests. Please wait a moment.')
          : status >= 500
            ? t('Server sedang bermasalah. Silakan coba lagi sebentar lagi.', 'The server ran into a problem. Please try again shortly.')
            : t('Permintaan tidak dapat diproses.', 'The request could not be processed.'));
  return new ApiError(status, String(err.code ?? status), message, normalizeFields(err.fields));
}

export async function api<T = any>(url: string, opts: ApiOptions = {}): Promise<T> {
  const { method = 'GET', body, query, signal, headers, noRedirect } = opts;
  const h: Record<string, string> = { ...baseHeaders(), ...headers };
  let payload: BodyInit | undefined;
  if (body instanceof FormData || body instanceof Blob) payload = body;
  else if (body !== undefined) {
    h['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(withQuery(url, query), { method, headers: h, body: payload, credentials: 'same-origin', signal });
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    throw new ApiError(0, 'network', t('Tidak dapat terhubung ke server. Periksa koneksi Anda.', 'Cannot reach the server. Check your connection.'));
  }
  const text = await res.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    if (res.status === 401 && !noRedirect) redirectToLogin();
    if (res.status === 403 && !noRedirect && (data?.error?.code ?? data?.code) === 'two_factor_required') redirectToTwoFactorSetup();
    throw toApiError(res.status, data);
  }
  return data as T;
}

api.get = <T = any>(url: string, query?: QueryParams, opts?: ApiOptions) => api<T>(url, { ...opts, query });
api.post = <T = any>(url: string, body?: unknown, opts?: ApiOptions) => api<T>(url, { ...opts, method: 'POST', body: body ?? {} });
api.put = <T = any>(url: string, body?: unknown, opts?: ApiOptions) => api<T>(url, { ...opts, method: 'PUT', body: body ?? {} });
api.patch = <T = any>(url: string, body?: unknown, opts?: ApiOptions) => api<T>(url, { ...opts, method: 'PATCH', body: body ?? {} });
api.del = <T = any>(url: string, body?: unknown, opts?: ApiOptions) => api<T>(url, { ...opts, method: 'DELETE', body });

export interface UploadHandle<T> extends Promise<T> {
  abort: () => void;
}

/**
 * Upload with progress (XHR). `onProgress` receives 0..100.
 *   const fd = new FormData(); fd.append('file', file);
 *   await upload('/api/accounts/1/files/upload?path=public_html', fd, (p) => setPct(p));
 */
export function upload<T = any>(url: string, form: FormData, onProgress?: (percent: number) => void, opts: { method?: 'POST' | 'PUT' } = {}): UploadHandle<T> {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<T>((resolve, reject) => {
    xhr.open(opts.method ?? 'POST', url);
    xhr.withCredentials = true;
    for (const [k, v] of Object.entries(baseHeaders())) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      let data: any = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = xhr.responseText;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve(data as T);
      } else {
        if (xhr.status === 401) redirectToLogin();
        reject(toApiError(xhr.status, data));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, 'network', t('Unggahan gagal: koneksi terputus.', 'Upload failed: connection lost.')));
    xhr.onabort = () => reject(new ApiError(0, 'aborted', t('Unggahan dibatalkan.', 'Upload cancelled.')));
    xhr.send(form);
  }) as UploadHandle<T>;
  promise.abort = () => xhr.abort();
  return promise;
}
