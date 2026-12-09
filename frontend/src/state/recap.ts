import { useEffect, useRef, useState } from 'react';
import { useFetch } from '@/core/state/useFetch';
import * as ep from '@/lib/endpoints';

export const INPUT_DEBOUNCE_MS = 300;

/**
 * The recap the submit dialog shows while `open` (`POST …/submissions/preview`, which writes nothing). It refetches,
 * keeping the last recap on screen, when the session's detail reloaded (`version`: verdicts and the user's edits move
 * the counts) and when the input changes — typed text debounced — so the prompt preview is always what would be sent.
 */
export function useRecap(sessionId: string, open: boolean, input: ep.SubmitInput, version: number) {
  const key = JSON.stringify(input);
  const [debounced, setDebounced] = useState(key);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(key), INPUT_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [key]);
  const res = useFetch(open ? () => ep.previewSubmission(sessionId, JSON.parse(debounced) as ep.SubmitInput) : null, [sessionId, open]);
  // A change after the dialog opened reloads in place (a dep change of useFetch would blank the recap).
  const seen = useRef({ debounced, version });
  const { reload } = res;
  useEffect(() => {
    if (seen.current.debounced === debounced && seen.current.version === version) return;
    seen.current = { debounced, version };
    if (open) reload();
  }, [debounced, version, open, reload]);
  return { recap: res.data?.recap, error: res.error, loading: res.loading };
}
