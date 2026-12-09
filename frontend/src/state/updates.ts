import { useMemo } from 'react';
import { toast } from 'sonner';
import { getBridge, sendPromptWithin } from '@/core/lib/bridge';
import { errorText, isBridgeCode } from '@/core/lib/refusals';
import { flight, SEND_DEADLINE_MS } from '@/core/state/submit';
import * as ep from '@/lib/endpoints';
import type { Submission } from '@/lib/types';

/**
 * Delivering updates (comments written while the worker works) through the cc bridge, one at a time per session, lowest
 * id first: each send starts only once the one before it is recorded, and the queue is re-sorted as updates join it. A
 * failure, a timeout or an unrecorded result halts the session's chain, and every later update waits behind it,
 * pending, until a Re-send. Without a bridge an update stays pending. An update is taken (and counts as in flight,
 * `flight`, so no banner offers it) from the moment it is queued or a Re-send claims it until it is through, so it is
 * never queued twice.
 */
interface Item { u: Submission; onRecorded: () => void; done: () => void }
interface Chain { queue: Item[]; taken: Set<string>; draining: boolean; halted: boolean }
const chains = new Map<string, Chain>();
const chainOf = (sessionId: string): Chain => {
  let c = chains.get(sessionId);
  if (!c) { c = { queue: [], taken: new Set(), draining: false, halted: false }; chains.set(sessionId, c); }
  return c;
};
/** Test seam: forgets every chain. */
export function resetUpdateChains(): void { chains.clear(); }

const seq = (u: Submission) => Number(u.id.slice(1));
/** Takes `id` for this page's delivery; false when it is already taken. */
function take(chain: Chain, id: string): boolean {
  if (chain.taken.has(id)) return false;
  chain.taken.add(id);
  flight(id, true);
  return true;
}
function release(chain: Chain, id: string): void {
  chain.taken.delete(id);
  flight(id, false);
}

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

/** Sends the queue lowest id first, until it is empty; started a tick after an update joins, so updates queued together sort. */
async function drain(sessionId: string, chain: Chain): Promise<void> {
  await Promise.resolve();
  while (chain.queue.length) {
    chain.queue.sort((a, b) => seq(a.u) - seq(b.u));
    const item = chain.queue.shift()!;
    try {
      await send(sessionId, item.u, chain);
    } catch (e) {
      chain.halted = true;
      toast.error(errorText(e));
    } finally {
      release(chain, item.u.id);
      item.onRecorded();
      item.done();
    }
  }
  chain.draining = false;
}

/** Queues a taken update; resolves once it is sent and recorded, skipped, or the chain halted. */
function enqueue(sessionId: string, chain: Chain, u: Submission, onRecorded: () => void): Promise<void> {
  return new Promise((done) => {
    chain.queue.push({ u, onRecorded, done });
    if (!chain.draining) {
      chain.draining = true;
      void drain(sessionId, chain);
    }
  });
}

/** Queues update `u` on its session's chain (unless it is already taken); resolves once it is through. */
export function deliverUpdate(sessionId: string, u: Submission, onRecorded: () => void): Promise<void> {
  const chain = chainOf(sessionId);
  return take(chain, u.id) ? enqueue(sessionId, chain, u, onRecorded) : Promise.resolve();
}

/**
 * Re-send: restarts the session's chain and queues `updates` (pending or failed) that are not already on their way,
 * each only if the backend still takes it (`ep.checkResend`; one it no longer takes is skipped, any other refusal
 * stops the rest). They are taken before the first check, so a second Re-send meanwhile sends nothing twice.
 * Resolves once they are all through the chain.
 */
export async function resendUpdates(sessionId: string, updates: Submission[], onRecorded: () => void): Promise<void> {
  const chain = chainOf(sessionId);
  chain.halted = false;
  const mine = [...updates].sort((a, b) => seq(a) - seq(b)).filter((u) => take(chain, u.id));
  const through: Promise<void>[] = [];
  for (const [i, u] of mine.entries()) {
    try {
      await ep.checkResend(sessionId, u.id);
    } catch (e) {
      if ((e as { code?: string }).code === 'SUBMISSION_NOT_PENDING') { release(chain, u.id); continue; }
      toast.error(errorText(e));
      for (const rest of mine.slice(i)) release(chain, rest.id);
      break;
    }
    through.push(enqueue(sessionId, chain, u, onRecorded));
  }
  await Promise.all(through);
}

/** The session's update delivery: `deliver` a freshly composed update, `resend` the ones left pending or failed. */
export function useUpdateDelivery(sessionId: string, onRecorded: () => void) {
  return useMemo(() => ({
    deliver: (u: Submission) => deliverUpdate(sessionId, u, onRecorded),
    resend: (us: Submission[]) => resendUpdates(sessionId, us, onRecorded),
  }), [sessionId, onRecorded]);
}
