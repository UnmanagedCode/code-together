// Copied from code-review frontend/src/state/diffResource.ts; adapted: keyed by session, view and commit; no local patches; imports point into `core/`
import { useEffect, useRef } from 'react';
import * as ep from '@/lib/endpoints';
import type { ViewName } from '@/lib/types';
import type { DiffFile } from '@/core/lib/types';
import { resourceKey, useResource, type Spec } from './resource';

export interface DiffScope { sessionId: string; view: ViewName; commit?: string }

/** The cache key of one file's diff in a view (or a commit of Whole worktree). */
export const diffKey = ({ sessionId, view, commit }: DiffScope, path: string): string => resourceKey('diff', sessionId, view, commit, path);

/** Never aged out: a file's diff is refetched when its `sig` moves, not by time or events. */
export const diffSpec = (scope: DiffScope, path: string): Spec<DiffFile> => ({
  fetch: async () => (await ep.diff(scope.sessionId, { view: scope.view, path, commit: scope.commit })).files[0],
  maxAgeMs: Infinity,
});

/**
 * One file's cached diff, refetched when the view's `sig` for it differs from the cached diff's. Compared once per
 * (file, view sig). `path` null/undefined = idle. `sig` undefined until the view's file list has loaded.
 */
export function useDiffEntry(scope: DiffScope, path: string | null | undefined, sig: string | undefined) {
  const key = path ? diffKey(scope, path) : null;
  const fetched = useResource(key, diffSpec(scope, path ?? ''), { keepPrevious: true });
  const switching = fetched.placeholder;
  const compared = useRef('');
  useEffect(() => {
    if (!key || sig === undefined || switching || fetched.loading || !fetched.data) return;
    const id = `${key}\0${sig}`;
    if (compared.current === id) return;
    compared.current = id;
    if (fetched.data.sig !== sig) fetched.reload();
  }, [key, sig, switching, fetched.loading, fetched.data]);
  return fetched;
}
