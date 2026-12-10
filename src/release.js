import { attempt, refuse } from './core/refusals.js';
import { lastRoundSubmission, LIVE } from './core/submissions.js';
import { bump, needConductor, needNotClosed } from './actors.js';
import { sendPrompt } from './deliver.js';
import { renderPrompt, renderUpdate } from './prompt.js';
import { currentRound, roundProposals } from './rounds.js';
import { currentSpec, specChange } from './spec.js';
import { settle } from './submit.js';
import { threadRow } from './threadRows.js';
import { roundThreads } from './threads.js';
import { heldUpdates, sessionInfo, supersededHeldThreads, workerWorks } from './updates.js';
import { inSession } from './views.js';

// Release: the conductor sends what is held for it to the worker: a held round, or the comments the user wrote while
// the worker works (held updates). The plugin delivers it itself, so the conductor never carries the text; the prompt
// is rendered again with the spec and threads as they are now.

const now = () => new Date().toISOString();

/**
 * Conductor only. Sends the held round (the last round submission, gated, not yet delivered, its round still in review)
 * to the worker and settles it; with no held round, the held updates while the worker works, in one prompt.
 * ROUND_NOT_HELD when there is neither; ROUND_MOVED when the Round view or a proposal's verdict or accepted hunks changed since compose;
 * DELIVERY_FAILED (`cause`: cc's code) when the send failed, with nothing written: it stays held.
 * A pending or failed gated submission is accepted: the conductor holding the notice proves it arrived.
 */
export const releaseRound = (id, caller) => attempt(async () => {
  const actor = needConductor(caller);
  return inSession(id, (session, env) => release(session, env, actor));
});

const failed = (what, session, sent) => {
  const warn = sent.code === 'CONDUCTOR_UNAVAILABLE' ? ' — it may have arrived: check the worker before releasing again' : '';
  return { ...refuse('DELIVERY_FAILED', `${what} was not delivered to worker ${session.worker}: ${sent.code}${sent.reason ? `: ${sent.reason}` : ''}${warn}`), cause: sent.code };
};

async function release(session, env, actor) {
  needNotClosed(session);
  const sub = lastRoundSubmission(session);
  const round = currentRound(session);
  if (sub?.gate && LIVE.includes(sub.status) && round.n === sub.round && round.state === 'review') return releaseHeldRound(session, env, actor, sub);
  const updates = heldUpdates(session);
  if (updates.length && workerWorks(session)) return releaseUpdates(session, actor, updates);
  if (round.state === 'review' && supersededHeldThreads(session, round.n).length) {
    return refuse('ROUND_NOT_HELD', `nothing of session ${session.id} is held for the conductor: round ${round.n} is in review, so the comments ride the user's submission`);
  }
  return refuse('ROUND_NOT_HELD', `nothing of session ${session.id} is held for the conductor`);
}

async function releaseHeldRound(session, env, actor, sub) {
  const changed = roundProposals(session, sub.round).some((p) => (p.verdict?.value ?? null) !== (sub.frozen.verdicts[p.id] ?? null)
    || p.accepted.join('\n') !== (sub.frozen.accepted[p.id] ?? []).join('\n'));
  if (changed || (await env.snapshot()).views.round.fingerprint !== sub.frozen.snapshot.views.round.fingerprint) {
    return refuse('ROUND_MOVED', `the user changed round ${sub.round} after submitting it: they submit it again`);
  }
  const { input } = sub.frozen;
  const listed = new Set(input.threads.map((t) => t.id));
  const threads = roundThreads(session, sub.round)
    .filter((t) => t.id !== input.note?.id && (listed.has(t.id) || t.messages.at(-1).author.kind === 'human'))
    .map(threadRow);
  const prompt = renderPrompt({ ...input, spec: specChange(session, sub.round), threads });
  const sent = await sendPrompt(session.worker, prompt);
  if (!sent.delivered) return failed(`round ${sub.round}`, session, sent);
  Object.assign(sub, { status: 'delivered', code: null, deliveredAt: now(), prompt });
  sub.frozen.specVersion = currentSpec(session).v;
  sub.frozen.record.threads = roundThreads(session, sub.round).map((t) => t.id);
  settle(session, sub, actor);
  return { ok: true, round: sub.round, worker: session.worker, prompt };
}

/** The held updates in one prompt: their threads in update order, as they are now, and the spec versions written since the oldest. */
async function releaseUpdates(session, actor, updates) {
  const n = currentRound(session).n;
  const order = [...new Set(updates.flatMap((u) => u.frozen.threads))];
  const threads = order.map((tid) => threadRow(session.threads.find((t) => t.id === tid)));
  const from = updates[0].frozen.specVersion;
  const to = currentSpec(session).v;
  const prompt = renderUpdate({ session: sessionInfo(session), round: n, threads, spec: to > from ? { from, to } : null, finishing: session.status === 'finishing' });
  const sent = await sendPrompt(session.worker, prompt);
  if (!sent.delivered) return failed(`round ${n}'s comments`, session, sent);
  const at = now();
  for (const u of updates) Object.assign(u, { status: 'delivered', code: null, deliveredAt: at, prompt });
  bump(session, actor);
  return { ok: true, round: n, worker: session.worker, prompt, comments: true };
}
