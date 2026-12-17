import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { canSetChip, getBridge, SET_CHIP_TIMEOUT_MS, setChipWithin, type ChipContent } from '@/core/lib/bridge';
import { useThreads } from './threads';

/** What the human is told for each `setChip` refusal code cc gives. */
const CHIP_REFUSALS: Record<string, string> = {
  SESSION_NOT_LIVE: "The worker's session isn't running, so it didn't take the context.",
  VIEW_ONLY: 'cc is in view-only mode for the worker\'s session, so it does not take context.',
  REQUEST_FAILED: 'cc could not reach its server to add the context. Try again.',
  HOST_ERROR: 'cc failed to add the context. Try again.',
  INVALID_ARGUMENT: 'cc refused the context as invalid.',
};
export const chipRefusal = (code: string): string => CHIP_REFUSALS[code] ?? `cc refused the context (${code}).`;
const TIMED_OUT = "cc didn't answer in time; the context may or may not have been added. Check the worker's composer before adding again.";

/**
 * "Add to prompt": puts a chip on the worker's cc session composer. `available`: cc takes chips and the session is
 * open; `add(build)` sends what `build` returns, one call at a time (`busy`), and always toasts the outcome.
 */
export function useAddToPrompt() {
  const { session } = useThreads();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const available = canSetChip() && session.status !== 'closed';
  const add = async (build: () => ChipContent) => {
    const bridge = getBridge();
    if (pending.current || !bridge || !canSetChip()) return;
    pending.current = true;
    setBusy(true);
    try {
      const r = await setChipWithin(bridge, session.worker, build(), SET_CHIP_TIMEOUT_MS);
      if ('timedOut' in r) toast.warning(TIMED_OUT);
      else if (r.ok) toast.success("Added to the worker's prompt");
      else toast.error(chipRefusal(r.code));
    } catch (e) {
      toast.error(`Could not build the context: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return { available, busy, add };
}
