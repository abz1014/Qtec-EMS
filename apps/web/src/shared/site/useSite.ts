import { useCallback, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/shared/api/client';

const KEY = 'qtech-site';
const listeners = new Set<() => void>();
let chosen: string | null = null;
try {
  chosen = localStorage.getItem(KEY);
} catch {
  /* storage blocked: the choice lasts for this page only */
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

function choose(id: string) {
  chosen = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

export const sitesKey = ['sites'] as const;

/**
 * GET /sites, cached for the session.
 * `shared/api/shiftEnergy.ts` repeats the key, read and staleTime below: change them there as well.
 */
export function useSites(enabled = true) {
  return useQuery({
    queryKey: sitesKey,
    queryFn: ({ signal }) => api.sites(signal),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/**
 * The site the user is working on. Falls back to the first listed site when the remembered one is
 * gone. `siteId` is undefined until the list has loaded.
 */
export function useActiveSite(enabled = true) {
  const sites = useSites(enabled);
  const stored = useSyncExternalStore(
    subscribe,
    () => chosen,
    () => null,
  );
  const list = Array.isArray(sites.data) ? sites.data : [];
  const site = list.find((s) => s.id === stored) ?? list[0];
  const setSiteId = useCallback((id: string) => choose(id), []);
  return { sites: list, site, siteId: site?.id, setSiteId, isLoading: sites.isLoading };
}
