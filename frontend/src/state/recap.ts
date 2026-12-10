import { useEffect, useRef } from 'react';
import { useFetch } from '@/core/state/useFetch';
import * as ep from '@/lib/endpoints';
import type { Choice, SessionDetail } from '@/lib/types';

/**
 * What a recap depends on in the session detail: the Round and Staged listings (the user's edits move their `sig`s),
 * the verdicts and accepted hunks, the spec version and the threads' messages. A detail poll that changed none of them refetches nothing.
 */
export const recapKey = (d: SessionDetail): string => JSON.stringify([
  d.views?.round.files.map((f) => f.sig), d.views?.staged.files.length, d.proposals.map((p) => [p.id, p.verdict, p.accepted]), d.spec.version,
  d.threads.map((t) => [t.id, t.status, t.messages.length, !!t.outdated]),
]);

/**
 * The recap the submit dialog shows while `open` (`POST …/submissions/preview`, which composes and sends nothing). It
 * is fetched for the choice's mode and finish only, and refetched, keeping the last recap on screen, when one of them
 * or the detail's `key` (`recapKey`) changes. The note and the commit message never refetch it: the dialog renders the
 * prompt from the recap's `prompt` input (`lib/prompt.ts`).
 */
export function useRecap(sessionId: string, open: boolean, mode: Choice['mode'], finish: boolean, key: string) {
  const res = useFetch(open ? () => ep.previewSubmission(sessionId, { choice: { mode, message: null, finish } }) : null, [sessionId, open]);
  // A change after the dialog opened reloads in place (a dep change of useFetch would blank the recap).
  const seen = useRef(`${mode}|${finish}|${key}`);
  const { reload } = res;
  useEffect(() => {
    const now = `${mode}|${finish}|${key}`;
    if (seen.current === now) return;
    seen.current = now;
    // Closed, nothing is fetched; opening fetches afresh.
    if (open) reload();
  }, [mode, finish, key, open, reload]);
  return { recap: res.data?.recap, error: res.error, loading: res.loading };
}
