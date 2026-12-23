import { useEffect, useState } from 'react';
import { adminApi } from '../api';

export interface Stage { id: number; name: string; kind: 'open' | 'won' | 'lost'; color: string; probability: number }
export interface CrmOptions {
  users: { id: number; name: string; team_id: number | null }[];
  stages: Stage[];
  sources: { id: number; name: string }[];
  projects: { id: number; name: string; status: string }[];
  teams: { id: number; name: string }[];
  roles?: { id: number; slug: string; name: string }[];
}

const EMPTY: CrmOptions = { users: [], stages: [], sources: [], projects: [], teams: [] };
let cache: CrmOptions | null = null;
let pending: Promise<CrmOptions> | null = null;
const listeners = new Set<(o: CrmOptions) => void>();

function load(force = false): Promise<CrmOptions> {
  if (!force && cache) return Promise.resolve(cache);
  if (!force && pending) return pending;
  pending = adminApi
    .get<CrmOptions>('/options')
    .then((o) => {
      cache = o;
      listeners.forEach((l) => l(o));
      return o;
    })
    .finally(() => (pending = null));
  return pending;
}

/** Call after changing users, teams, projects, stages or sources so every dropdown picks up the change. */
export const refreshOptions = () => load(true).catch(() => undefined);

/** Shared dropdown lists (users, stages, sources, projects, teams, roles), loaded once per session. */
export function useOptions(): CrmOptions {
  const [o, setO] = useState<CrmOptions>(cache ?? EMPTY);
  useEffect(() => {
    listeners.add(setO);
    load().then(setO).catch(() => undefined);
    return () => {
      listeners.delete(setO);
    };
  }, []);
  return o;
}

export const idOptions = (list: { id: number; name: string }[]) => list.map((x) => ({ value: String(x.id), label: x.name }));
