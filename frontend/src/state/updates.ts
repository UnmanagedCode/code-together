import { useMemo } from 'react';
import { toast } from 'sonner';
import { getBridge, sendPromptWithin } from '@/core/lib/bridge';
import { errorText, isBridgeCode } from '@/core/lib/refusals';
import { flight, SEND_DEADLINE_MS } from '@/core/state/submit';
import * as ep from '@/lib/endpoints';
import type { Submission } from '@/lib/types';

/**
 * Delivering updates (comments written while the worker works) through the cc bridge, one at a time per session, in
 * the order they were composed: each send starts only once the one before it is recorded. A failure, a timeout or an
 * unrecorded result halts the session's chain, and every later update waits behind it, pending, until a Re-send.
 * Without a bridge an update stays pending. Each queued update counts as in flight (`flight`), so no banner offers it.
 */
interface Chain { tail: Promise<void>; halted: boolean }
const chains = new Map<string, Chain>();
const chainOf = (sessionId: string): Chain => {
  let c = chains.get(sessionId);
  if (!c) { c = { tail: Promise.resolve(), halted: false }; chains.set(sessionId, c); }
  return c;
};
/** Test seam: forgets every chain. */
export function resetUpdateChains(): void { chains.clear(); }

const who = (u: Submission) => (u.gate ? 'the conductor' : 'the worker');

async function send(sessionId: string, u: Submission, chain: Chain): Promise<void> {
  const bridge = getBridge();
  if (chain.halted || !bridge) return;
  const outcome = await sendPromptWithin(bridge, u.recipient, u.text, SEND_DEADLINE_MS);
  if ('timedOut' in outcome) {
    chain.halted = true;
    toast.error(`Your comment may not have reached ${who(u)}: no answer from cc`);
    return;
  }
  if (!outcome.ok) {
    chain.halted = true;
    if (isBridgeCode(outcome.code)) await ep.submissionResult(sessionId, u.id, { ok: false, code: outcome.code }).catch(() => undefined);
    toast.error(`Your comment wasn’t delivered to ${who(u)} (${outcome.code})`);
    return;
  }
  try {
    await ep.submissionResult(sessionId, u.id, { ok: true });
  } catch (e) {
    // Superseded (the worker readied the round) or recorded elsewhere: nothing waits on it.
    if ((e as { code?: string }).code === 'SUBMISSION_NOT_PENDING') return;
    chain.halted = true;
    toast.error(errorText(e));
  }
}

/** Queues update `u` on its session's chain; resolves once it is sent and recorded, skipped, or the chain halted. */
export function deliverUpdate(sessionId: string, u: Submission, onRecorded: () => void): Promise<void> {
  const chain = chainOf(sessionId);
  flight(u.id, true);
  chain.tail = chain.tail.then(() => send(sessionId, u, chain)).catch((e) => { chain.halted = true; toast.error(errorText(e)); }).finally(() => { flight(u.id, false); onRecorded(); });
  return chain.tail;
}

/**
 * Re-send: restarts the session's chain and queues `updates` (pending or failed), oldest first, each only if the backend
 * still takes it (`ep.checkResend`; one it no longer takes is skipped, any other refusal stops the rest so none goes
 * ahead of it). Resolves once they are all through the chain.
 */
export async function resendUpdates(sessionId: string, updates: Submission[], onRecorded: () => void): Promise<void> {
  const chain = chainOf(sessionId);
  chain.halted = false;
  const ordered = [...updates].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
  for (const u of ordered) {
    try {
      await ep.checkResend(sessionId, u.id);
    } catch (e) {
      if ((e as { code?: string }).code === 'SUBMISSION_NOT_PENDING') continue;
      toast.error(errorText(e));
      break;
    }
    void deliverUpdate(sessionId, u, onRecorded);
  }
  await chain.tail;
}

/** The session's update delivery: `deliver` a freshly composed update, `resend` the ones left pending or failed. */
export function useUpdateDelivery(sessionId: string, onRecorded: () => void) {
  return useMemo(() => ({
    deliver: (u: Submission) => deliverUpdate(sessionId, u, onRecorded),
    resend: (us: Submission[]) => resendUpdates(sessionId, us, onRecorded),
  }), [sessionId, onRecorded]);
}
