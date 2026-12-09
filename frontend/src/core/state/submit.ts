// Copied from code-review frontend/src/state/submit.ts; adapted: useSubmission({sessionId, compose, recipientLabel, onRecorded}) with `recipientLabel` a function of the submission with `compose` taking the dialog's input (choice and note); no recipient picker, no Guide me (`start`); `send` hands a compose refusal back to the recap, which shows it, instead of toasting it; `resend` first asks `check` whether the submission may still go, and a ROUND_MOVED refusal reopens the recap (`moved`) to compose afresh; the in-flight set is shared with update delivery (`flight`, `useInFlightAmong`); imports point into `core/`
import { useCallback, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { getBridge, sendPromptWithin } from '@/core/lib/bridge';
import * as ep from '@/lib/endpoints';
import { errorText, isBridgeCode } from '@/core/lib/refusals';
import type { Submission } from '@/lib/types';

export const SEND_DEADLINE_MS = 25_000;

/**
 * Submissions this page is delivering right now, shared by every `useSubmission` instance: the session's "not recorded
 * as delivered" banner must not offer a re-send of a prompt still on its way.
 */
const inFlight = new Set<string>();
const listeners = new Set<() => void>();
const publish = () => listeners.forEach((l) => l());
/** Marks submission `id` as on its way from this page (or queued to go), or no longer. */
export const flight = (id: string, on: boolean) => { if (on) inFlight.add(id); else inFlight.delete(id); publish(); };
export function resetInFlight(): void { inFlight.clear(); publish(); }
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
/** Whether this page is delivering submission `id` right now. */
export const useInFlight = (id: string | undefined): boolean => useSyncExternalStore(subscribe, () => id !== undefined && inFlight.has(id));
/** Which of `ids` this page is delivering (or has queued) right now. */
export function useInFlightAmong(ids: string[]): string[] {
  const key = useSyncExternalStore(subscribe, () => ids.filter((id) => inFlight.has(id)).join(','));
  return key ? key.split(',') : [];
}

export type SubmitState =
  | { phase: 'idle' }
  /** The recap dialog is open; nothing is composed yet. `moved`: a re-send refused because the round changed since it was composed. */
  | { phase: 'recap'; moved?: Submission }
  /** `viaRecap`: the recap dialog stays open while this runs. */
  | { phase: 'composing'; viaRecap?: true }
  | { phase: 'sending'; submission: Submission; viaRecap?: true }
  | { phase: 'delivered'; submission: Submission }
  | { phase: 'failed'; submission: Submission; code: string }
  | { phase: 'timedOut'; submission: Submission }
  | { phase: 'manual'; submission: Submission };

export interface SubmitDeps<T> {
  sessionId: string;
  /** Composes the submission to deliver from the recap's input (`ep.compose`). */
  compose: (input: T) => Promise<{ submission: Submission }>;
  /** Names a submission's recipient in the "Sent to …" toast. */
  recipientLabel: (submission: Submission) => string;
  /** Refetch the session after a recorded result. */
  onRecorded: () => void;
  /** Whether a submission may be sent again (`ep.checkResend`); refuses ROUND_MOVED once the round changed under it. */
  check: (submission: Submission) => Promise<unknown>;
}

/** The submit-round state machine: compose → send through the cc bridge (or hand the text to the human) → record the result. */
export function useSubmission<T>({ sessionId, compose, recipientLabel, onRecorded, check }: SubmitDeps<T>) {
  const [state, setState] = useState<SubmitState>({ phase: 'idle' });

  const record = useCallback(async (submission: Submission, result: { ok: boolean; code?: string }): Promise<'recorded' | 'stale' | 'error'> => {
    try {
      await ep.submissionResult(sessionId, submission.id, result);
      onRecorded();
      return 'recorded';
    } catch (e) {
      if ((e as { code?: string }).code === 'SUBMISSION_NOT_PENDING') {
        // Already recorded elsewhere: refetch once and leave the dialog.
        toast.info('Already recorded');
        onRecorded();
        setState({ phase: 'idle' });
        return 'stale';
      }
      toast.error(errorText(e));
      return 'error';
    }
  }, [sessionId, onRecorded]);

  const deliver = useCallback(async (submission: Submission, viaRecap?: true) => {
    const bridge = getBridge();
    if (!bridge) { setState({ phase: 'manual', submission }); return; }
    setState({ phase: 'sending', submission, ...(viaRecap && { viaRecap }) });
    // In flight until the outcome is recorded (or the send timed out), not merely until the bridge answered.
    flight(submission.id, true);
    try {
      const outcome = await sendPromptWithin(bridge, submission.recipient, submission.text, SEND_DEADLINE_MS);
      if ('timedOut' in outcome) { setState({ phase: 'timedOut', submission }); return; }
      if (outcome.ok) {
        const recorded = await record(submission, { ok: true });
        if (recorded === 'recorded') {
          setState({ phase: 'delivered', submission });
          toast.success(`Sent to ${recipientLabel(submission)}`);
        } else if (recorded === 'error') {
          // The prompt went out but its result was not recorded: refetch so the header offers "Re-send" for the pending submission.
          setState({ phase: 'idle' });
          onRecorded();
        }
        return;
      }
      // An unrecognised code (a newer cc) is not recorded: the backend would refuse it.
      if (isBridgeCode(outcome.code) && (await record(submission, { ok: false, code: outcome.code })) === 'stale') return;
      setState({ phase: 'failed', submission, code: outcome.code });
    } finally { flight(submission.id, false); }
  }, [record, recipientLabel, onRecorded]);

  /** Open the round recap; nothing is composed or sent until `send`. */
  const review = useCallback(() => setState({ phase: 'recap' }), []);
  /** From the recap: compose with its input and deliver it; a refusal returns to the recap and answers its error. */
  const send = useCallback(async (input: T): Promise<unknown> => {
    setState({ phase: 'composing', viaRecap: true });
    let submission: Submission;
    try { ({ submission } = await compose(input)); } catch (e) { setState({ phase: 'recap' }); return e; }
    await deliver(submission, true);
    return undefined;
  }, [compose, deliver]);

  /** Send an existing submission again (a failed one, or one left pending after a reload), if the round has not moved under it. */
  const resend = useCallback(async (submission: Submission) => {
    try { await check(submission); } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'ROUND_MOVED') setState({ phase: 'recap', moved: submission });
      else if (code === 'SUBMISSION_NOT_PENDING') { toast.info('Already recorded'); onRecorded(); setState({ phase: 'idle' }); }
      else toast.error(errorText(e));
      return;
    }
    await deliver(submission);
  }, [check, deliver, onRecorded]);
  const markSent = useCallback(async () => {
    if (state.phase !== 'manual' && state.phase !== 'failed' && state.phase !== 'timedOut') return;
    if ((await record(state.submission, { ok: true })) === 'recorded') setState({ phase: 'delivered', submission: state.submission });
  }, [state, record]);
  const close = useCallback(() => setState({ phase: 'idle' }), []);

  return { state, review, send, resend, markSent, close };
}
