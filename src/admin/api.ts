import { ApiError, request } from '@/lib/api';

let csrf = '';
export const setCsrf = (t: string) => {
  csrf = t;
};

let refreshing: Promise<void> | null = null;
let refresher: (() => Promise<void>) | null = null;
export const setCsrfRefresher = (fn: () => Promise<void>) => {
  refresher = fn;
};

/** Admin API client: sends the CSRF token on writes, retries once after a token refresh, and signals expired sessions. */
async function call<T>(method: string, path: string, body?: unknown, retry = true): Promise<T> {
  const isForm = body instanceof FormData;
  try {
    return await request<T>(`/api/admin${path}`, {
      method,
      headers: method === 'GET' ? {} : { 'X-CSRF-Token': csrf },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
  } catch (e) {
    const err = e as ApiError;
    if (err.status === 401 && path !== '/auth/login') window.dispatchEvent(new CustomEvent('aarna:unauthorized'));
    if (err.status === 419 && retry && refresher) {
      refreshing ??= refresher().finally(() => (refreshing = null));
      await refreshing;
      return call<T>(method, path, body, false);
    }
    throw err;
  }
}

export const adminApi = {
  get: <T,>(path: string) => call<T>('GET', path),
  post: <T,>(path: string, body?: unknown) => call<T>('POST', path, body ?? {}),
  patch: <T,>(path: string, body: unknown) => call<T>('PATCH', path, body),
  put: <T,>(path: string, body: unknown) => call<T>('PUT', path, body),
  del: <T,>(path: string) => call<T>('DELETE', path),
  upload: <T,>(path: string, form: FormData) => call<T>('POST', path, form),
};

/**
 * Binary upload with progress (site visit photos): raw bytes, CSRF header, the same error shape as JSON calls.
 * XMLHttpRequest is used because fetch can't report upload progress.
 */
export function uploadBinary<T>(path: string, body: Blob, headers: Record<string, string>, onProgress?: (fraction: number) => void, retry = true): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/admin${path}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.setRequestHeader('X-CSRF-Token', csrf);
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onerror = () => reject(new ApiError('We Could Not Reach The Server. Check Your Internet Connection And Try Again.', 0, {}, 'network'));
    xhr.onload = async () => {
      let data: any = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as T);
      if (xhr.status === 401) window.dispatchEvent(new CustomEvent('aarna:unauthorized'));
      if (xhr.status === 419 && retry && refresher) {
        refreshing ??= refresher().finally(() => (refreshing = null));
        await refreshing;
        return uploadBinary<T>(path, body, headers, onProgress, false).then(resolve, reject);
      }
      reject(new ApiError(data?.error ?? (xhr.status === 413 ? 'This Photo Is Too Large.' : `Upload Failed (${xhr.status}). Try Again.`), xhr.status, data?.fields ?? {}, data?.code));
    };
    xhr.send(body);
  });
}

/** Builds a query string, skipping empty values. */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const p = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => v !== undefined && v !== null && v !== '' && p.set(k, String(v)));
  const s = p.toString();
  return s ? `?${s}` : '';
}
