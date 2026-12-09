import { attempt, refuse } from './core/refusals.js';
import { needConductor, needNotClosed } from './actors.js';
import { sendPrompt } from './deliver.js';
import { renderPrompt } from './prompt.js';
import { currentRound, roundProposals } from './rounds.js';
import { currentSpec } from './spec.js';
import { settle, specChange, threadRow } from './submit.js';
import { roundThreads } from './threads.js';
import { inSession } from './views.js';

// Release: the conductor sends a held round to its worker. The plugin delivers it itself, so the conductor never carries
// the text; the prompt is rendered again from the frozen input with the spec and threads as they are now.

const now = () => new Date().toISOString();

/**
 * Conductor only. Sends the held round (the last submission, gated, not yet delivered, its round still in review) to the
 * worker and settles it. ROUND_NOT_HELD when there is none; ROUND_MOVED when the Round view or a proposal's verdict changed since compose;
 * DELIVERY_FAILED (`cause`: cc's code) when the send failed, with nothing written: the round stays held.
 * A pending or failed gated submission is accepted: the conductor holding the notice proves it arrived.
 */
export const releaseRound = (id, caller) => attempt(async () => {
  const actor = needConductor(caller);
  return inSession(id, (session, env) => release(session, env, actor));
});

async function release(session, env, actor) {
  needNotClosed(session);
  const sub = session.submissions.at(-1);
  const round = currentRound(session);
  if (!sub?.gate || !['pending', 'failed', 'held'].includes(sub.status) || round.n !== sub.round || round.state !== 'review') {
    return refuse('ROUND_NOT_HELD', `no round of session ${session.id} is held for the conductor`);
  }
  const changed = roundProposals(session, sub.round).some((p) => (p.verdict?.value ?? null) !== (sub.frozen.verdicts[p.id] ?? null));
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
  if (!sent.delivered) {
    const warn = sent.code === 'CONDUCTOR_UNAVAILABLE' ? ' — it may have arrived: check the worker before releasing again' : '';
    return { ...refuse('DELIVERY_FAILED', `round ${sub.round} was not delivered to worker ${session.worker}: ${sent.code}${sent.reason ? `: ${sent.reason}` : ''}${warn}`), cause: sent.code };
  }
  Object.assign(sub, { status: 'delivered', code: null, deliveredAt: now(), prompt });
  sub.frozen.specVersion = currentSpec(session).v;
  sub.frozen.record.threads = roundThreads(session, sub.round).map((t) => t.id);
  settle(session, sub, actor);
  return { ok: true, round: sub.round, worker: session.worker, prompt };
}
