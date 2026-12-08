import * as ep from '@/lib/endpoints';
import type { ViewName } from '@/lib/types';
import { resourceKey, useResource } from '@/core/state/resource';
import { usePolling } from '@/core/state/live';

/**
 * How often an open session's detail is refetched while visible: an edit in the worktree emits no event, so the views
 * (and through their `sig`s the open file) follow it at this pace.
 */
export const IDLE_POLL_MS = 15_000;

/** Session summaries: the open ones, or all with `showClosed`. Every session event refetches them. */
export function useSessions(showClosed: boolean) {
  const status = showClosed ? 'all' : 'open';
  return useResource(resourceKey('sessions', status), { fetch: () => ep.sessions(status), matches: () => true });
}

/** One session's detail: summary, spec and live view listings. Its own events refetch it; polled while it is not closed. */
export function useSessionDetail(id: string) {
  const res = useResource(resourceKey('session', id), { fetch: () => ep.session(id), matches: (e) => e.id === id });
  usePolling(() => res.reload({ join: true }), !!res.data && res.data.session.status !== 'closed', res.loadedAt, IDLE_POLL_MS);
  return res;
}

/** The files of one commit of Whole worktree (a drill-down); a commit never changes, so the listing is never refetched. `sha` null = idle. */
export function useCommitFiles(id: string, sha: string | undefined) {
  const view: ViewName = 'whole';
  return useResource(sha ? resourceKey('commit', id, sha) : null, { fetch: () => ep.diff(id, { view, commit: sha }), maxAgeMs: Infinity });
}
