import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';

export interface AsyncState<T> {
  data: T | undefined;
  error: ApiError | null;
  loading: boolean;
  reload: () => void;
  setData: (updater: T | ((prev: T | undefined) => T)) => void;
}

/**
 * Loads data with cancellation, a retry handle and optional initial (server-embedded) data.
 * `key` changes trigger a reload; stale responses are ignored.
 */
export function useAsync<T>(fetcher: () => Promise<T>, key: unknown[], initial?: T): AsyncState<T> {
  const [data, setDataState] = useState<T | undefined>(initial);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(initial === undefined);
  const [nonce, setNonce] = useState(0);
  // Key the embedded data belongs to; effects for that key skip the fetch (also safe under StrictMode re-runs).
  const initialKey = useRef(initial !== undefined ? JSON.stringify(key) : null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    if (nonce === 0 && initialKey.current === JSON.stringify(key)) return;
    initialKey.current = null;
    let live = true;
    setLoading(true);
    setError(null);
    fetcherRef
      .current()
      .then((d) => live && setDataState(d))
      .catch((e: unknown) => live && setError(e instanceof ApiError ? e : new ApiError('Something Unexpected Happened While Loading. Try Again.', 0)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...key, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const setData = useCallback((u: T | ((prev: T | undefined) => T)) => {
    setDataState((prev) => (typeof u === 'function' ? (u as (p: T | undefined) => T)(prev) : u));
  }, []);
  return { data, error, loading, reload, setData };
}
