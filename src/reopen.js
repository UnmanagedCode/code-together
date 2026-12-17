import { attempt, refuse, Refusal } from './core/refusals.js';
import { bump, needNotClosed, needWorker } from './actors.js';
import { lastRoundSubmission, LIVE } from './core/submissions.js';
import { currentRound, liveRound, regionFiles, roundProposals, unproposedHunks } from './rounds.js';
import { carryOf } from './carry.js';
import { roundThreads } from './threads.js';
import { threadRow } from './threadRows.js';
import { inSession } from './views.js';

/** The longest reopen reason, in characters; a longer one is clipped. */
export const MAX_REOPEN_REASON_CHARS = 500;

/**
 * Worker only. Moves the current round from review back to drafting, so the worker can change it after the user asked
 * in chat: its proposals lose their verdicts, accepted hunks and regions, and the round records the reopen
 * (`reopens`: {at, seq, by, reason, carry}), `carry` being the user's judgements its next `ready_round` gives back to
 * changes that return unchanged (`carryOf`). Refuses a finishing session (SESSION_FINISHING), a round not in review
 * (ROUND_NOT_IN_REVIEW), and a round whose submission is still live: gated for the conductor (ROUND_HELD), whatever
 * its status, else pending or failed (ROUND_SUBMITTING), since it may still reach the worker. Answers the live hunks no
 * proposal lists (`unproposed`: the user's changes and edited hunks) and the round's threads the user spoke last on
 * (`threadRow`s).
 */
export const reopenRound = (id, reason, caller) => attempt(() => inSession(id, async (session, env) => {
  const author = needWorker(session, caller);
  if (typeof reason !== 'string' || !reason.trim()) throw new Refusal('INVALID_ARGUMENT', 'reason must be a non-blank string');
  needNotClosed(session);
  if (session.status === 'finishing') return refuse('SESSION_FINISHING', `session ${session.id} is finishing: the user submitted its last round`);
  const round = currentRound(session);
  if (round.state !== 'review') return refuse('ROUND_NOT_IN_REVIEW', `round ${round.n} is ${round.state}: only a round in review is reopened`);
  const last = lastRoundSubmission(session);
  if (last?.round === round.n && LIVE.includes(last.status)) {
    return last.gate
      ? refuse('ROUND_HELD', `round ${round.n}'s submission is gated for the conductor's release_round (${last.status})`)
      : refuse('ROUND_SUBMITTING', `round ${round.n}'s submission is ${last.status}; it may still reach you`);
  }
  const snap = await env.snapshot();
  const proposals = roundProposals(session, round.n);
  const carry = carryOf(liveRound(session, snap), snap.views.round.files, proposals);
  for (const p of proposals) Object.assign(p, { verdict: null, accepted: [], regions: null });
  round.state = 'drafting';
  round.readyAt = null;
  const seq = bump(session, author);
  const reopen = { at: new Date().toISOString(), seq, by: author, reason: reason.trim().slice(0, MAX_REOPEN_REASON_CHARS), carry };
  round.reopens.push(reopen);
  return {
    ok: true, round: { n: round.n, state: round.state }, reopen: { at: reopen.at, reason: reopen.reason },
    unproposed: unproposedHunks(session, snap).map((h) => h.id),
    threads: roundThreads(session, round.n).filter((t) => t.messages.at(-1).author.kind === 'human').map(threadRow),
  };
}, { prefetch: regionFiles }));
