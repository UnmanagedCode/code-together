import * as ep from '@/lib/endpoints';
import type { ViewName } from '@/lib/types';
import { resourceKey, useResource } from '@/core/state/resource';
import { usePolling } from '@/core/state/live';

/**
 * How often an open session's detail is refetched while visible: an edit in the worktree emits no event, so the views
 * (and through their `sig`s the open file) follow it at this pace — REVIEW_POLL_MS while the round is in review (the
 * user edits in their own editor and expects the proposals to follow), IDLE_POLL_MS otherwise.
 */
export const REVIEW_POLL_MS = 3_000;
export const IDLE_POLL_MS = 15_000;

/** Session summaries: the open ones, or all with `showClosed`. Every session event refetches them. */
export function useSessions(showClosed: boolean) {
  const status = showClosed ? 'all' : 'open';
  return useResource(resourceKey('sessions', status), { fetch: () => ep.sessions(status), matches: () => true });
}

/** One session's detail: summary, spec, live view listings and the round. Its own events refetch it; polled while it is not closed. */
export function useSessionDetail(id: string) {
  const res = useResource(resourceKey('session', id), { fetch: () => ep.session(id), matches: (e) => e.id === id });
  const review = res.data?.session.round.state === 'review';
  usePolling(() => res.reload({ join: true }), !!res.data && res.data.session.status !== 'closed', res.loadedAt, review ? REVIEW_POLL_MS : IDLE_POLL_MS);
  return res;
}

/** One spec version (a past one never changes). `v` null = idle. */
export function useSpecVersion(id: string, v: number | null) {
  return useResource(v ? resourceKey('spec', id, String(v)) : null, { fetch: () => ep.specVersion(id, v!), maxAgeMs: Infinity });
}

/** The files of one commit of Whole worktree (a drill-down); a commit never changes, so the listing is never refetched. `sha` null = idle. */
export function useCommitFiles(id: string, sha: string | undefined) {
  const view: ViewName = 'whole';
  return useResource(sha ? resourceKey('commit', id, sha) : null, { fetch: () => ep.diff(id, { view, commit: sha }), maxAgeMs: Infinity });
}

/** A submitted round as History shows it (its frozen record); the session's events refetch it, for what the worker did since. `n` null = idle. */
export function useRoundHistory(id: string, n: number | null) {
  return useResource(n ? resourceKey('round', id, String(n)) : null, { fetch: () => ep.roundHistory(id, n!), matches: (e) => e.id === id });
}
