import { useState } from 'react';
import { adminApi } from './api';
import { useAsync } from '@/hooks/useAsync';
import { useToast } from '@/context/ToastContext';
import type { ApiError } from '@/lib/api';

/** GET an admin endpoint; refetches whenever the path changes. */
export function useAdminQuery<T>(path: string | null) {
  return useAsync<T>(() => (path ? adminApi.get<T>(path) : Promise.resolve(undefined as T)), [path]);
}

/** Wraps a mutation with busy state and success/error toasts. */
export function useMutation() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async <T,>(fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(true);
    try {
      const r = await fn();
      if (success) toast(success);
      return r;
    } catch (e) {
      toast((e as ApiError).message, 'error');
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  perPage: number;
}

