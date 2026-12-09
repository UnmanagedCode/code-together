import { LIVE, storeSubmission } from './core/submissions.js';
import { currentRound } from './rounds.js';
import { currentSpec } from './spec.js';
import { threadRow } from './threadRows.js';
import { gateOf, HOLDING_ANCHORS, renderUpdate, renderUpdateNotice } from './prompt.js';

// Comments the user writes while the worker works: each becomes an update (a submission of kind `update`) in the same
// write as its message. One on code lines goes to the worker at once; one on the spec, a proposal or the session is held
// for the conductor, who releases it (src/release.js). `ready_round` supersedes every live update: from then on what
// the user wrote rides their submission.

/** The worker works: the session is active and its current round drafting, or the session is finishing. */
export const workerWorks = (session) => session.status === 'finishing' || (session.status === 'active' && currentRound(session).state === 'drafting');

/** The session as the prompts name it. */
export const sessionInfo = (session) => ({ id: session.id, project: session.project, worktree: session.worktree, worker: session.worker });

/**
 * The update `message` (just written on `thread`) makes, stored pending; null unless the human wrote it while the
 * worker works. The caller holds the session lock.
 */
export function composeUpdate(session, thread, message) {
  if (message.author.kind !== 'human' || !workerWorks(session)) return null;
  const n = currentRound(session).n;
  const finishing = session.status === 'finishing';
  const row = threadRow(thread);
  const gate = gateOf({ spec: null, threads: HOLDING_ANCHORS.includes(thread.anchor.kind) ? [{ id: row.id, place: row.place, line: row.line }] : [] }, null);
  const prompt = renderUpdate({ session: sessionInfo(session), round: n, threads: [row], spec: null, finishing });
  return storeSubmission(session, {
    kind: 'update', round: n,
    ...(gate
      ? { recipient: session.conductor, text: renderUpdateNotice({ session: sessionInfo(session), round: n, gate, finishing }), gate }
      : { recipient: session.worker, text: prompt, gate: null }),
    prompt,
    frozen: { threads: [thread.id], messages: [message.id], specVersion: currentSpec(session).v, choice: null },
  });
}

/** The updates held for the conductor, in id order: held ones, and gated ones still pending or failed (their notice may have arrived). */
export const heldUpdates = (session) => session.submissions.filter((s) => s.kind === 'update' && s.gate && LIVE.includes(s.status));

/**
 * Ids of the threads of round `n`'s gated updates that `ready_round` superseded: the round's prompt lists them. A gated
 * one counts whether or not its result was recorded (a notice can reach the conductor while its result POST fails);
 * listing one whose notice never arrived only repeats the user's comment to the worker.
 */
export const supersededHeldThreads = (session, n) => [...new Set(session.submissions
  .filter((s) => s.kind === 'update' && s.gate && s.round === n && s.status === 'superseded')
  .flatMap((s) => s.frozen.threads))];
