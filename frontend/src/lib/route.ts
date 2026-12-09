import { useSyncExternalStore } from 'react';
import type { ViewName } from './types';

/**
 * The page's route, in the query string. `view` defaults to Round (`threads` is the Threads tab, `history` the
 * History tab); `commit` is a Whole worktree drill-down; `thread` is the thread in focus; `round` the History round
 * shown; `finish` (`1`) opens the submit dialog in finish mode.
 */
export interface Route { session?: string; view?: ViewName | 'threads' | 'history'; file?: string; commit?: string; thread?: string; round?: string; finish?: string }
// `src/links.js` writes the first of these keys in this order: tests/links.test.js pins the two together.
const KEYS = ['session', 'view', 'file', 'commit', 'thread', 'round', 'finish'] as const;
export const VIEW_NAMES: readonly ViewName[] = ['round', 'staged', 'whole'];
const ROUTE_VIEWS: readonly string[] = [...VIEW_NAMES, 'threads', 'history'];

export function parseRoute(search: string): Route {
  const p = new URLSearchParams(search);
  const route: Route = {};
  for (const k of KEYS) {
    const v = p.get(k);
    if (v === null || v === '') continue;
    if (k === 'view' && !ROUTE_VIEWS.includes(v)) continue;
    if (k === 'thread' && !/^t\d+$/.test(v)) continue;
    if (k === 'commit' && !/^[0-9a-f]{7,40}$/.test(v)) continue;
    if (k === 'round' && !/^[1-9]\d*$/.test(v)) continue;
    if (k === 'finish' && v !== '1') continue;
    (route as Record<string, string>)[k] = v;
  }
  return route;
}

export function toSearch(route: Route): string {
  const p = new URLSearchParams();
  for (const k of KEYS) if (route[k]) p.set(k, route[k]);
  const s = p.toString();
  return s ? `?${s}` : '?';
}

const listeners = new Set<() => void>();
let cached: { search: string; route: Route } | null = null;
const read = (): Route => {
  if (!cached || cached.search !== location.search) cached = { search: location.search, route: parseRoute(location.search) };
  return cached.route;
};
/** Test seam: forgets the parsed route, as a fresh page load would. */
export const resetRoute = () => { cached = null; };

/** Merge `patch` into the current route (`undefined` removes a key) and push it; `replace` swaps the entry instead. */
export function navigate(patch: Route, opts: { replace?: boolean } = {}): void {
  const search = toSearch({ ...read(), ...patch });
  if (search === (location.search || '?')) return;
  history[opts.replace ? 'replaceState' : 'pushState'](null, '', search);
  listeners.forEach((l) => l());
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  window.addEventListener('popstate', fn);
  return () => { listeners.delete(fn); window.removeEventListener('popstate', fn); };
}
export function useRoute(): Route {
  return useSyncExternalStore(subscribe, read);
}
