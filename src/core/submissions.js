// Copied from code-review src/submissions.js; adapted: storeSubmission, recordResult and BRIDGE_CODES only, over a session object (the caller holds its lock and bumps its counters); BRIDGE_CODES is cc's current sendPrompt set (adds VIEW_ONLY, REQUEST_FAILED); a submission carries `frozen` (its view shows only `frozen.choice`, and an update's `frozen.threads`) and `kind` (`round` or `update`); a round supersedes the live rounds, an update supersedes nothing (`supersedeLive` for the rest); `lastRoundSubmission`; a delivered result calls `onDelivered(submission)`, except for a gated submission, whose delivered result makes it `held` (settled later by release); a submission carries `gate`, `prompt`, `heldAt`; held ones are superseded too; compose and preview are code-together's own (src/submit.js)
import { Refusal } from './refusals.js';

/** cc bridge codes the UI may report for a failed send (cc docs/plugins/runtime.md); any other code is refused. */
export const BRIDGE_CODES = ['INVALID_ARGUMENT', 'SESSION_UNKNOWN', 'SESSION_NOT_LIVE', 'SESSION_NOT_READY', 'VIEW_ONLY', 'SEND_FAILED', 'LOOKUP_FAILED', 'REQUEST_FAILED', 'HOST_ERROR'];
const now = () => new Date().toISOString();

/**
 * A submission as the API shows it: `frozen` stays in the store, but for its `choice` (a re-compose starts from it; null
 * for an update) and an update's `threads` (the one thread its message is on).
 */
export const submissionView = (s) => ({
  id: s.id, kind: s.kind, round: s.round, recipient: s.recipient, text: s.text, status: s.status, code: s.code, composedAt: s.composedAt, deliveredAt: s.deliveredAt,
  gate: s.gate, prompt: s.prompt, heldAt: s.heldAt, choice: s.frozen.choice, ...(s.kind === 'update' && { threads: s.frozen.threads }),
});

/** The statuses of a submission that may still be delivered. */
export const LIVE = ['pending', 'failed', 'held'];

/** The last submission of kind `round`, or null. */
export const lastRoundSubmission = (session) => session.submissions.findLast((s) => s.kind === 'round') ?? null;

/** Supersedes every pending, failed or held submission of `kind`. */
export function supersedeLive(session, kind) {
  for (const s of session.submissions) if (s.kind === kind && LIVE.includes(s.status)) s.status = 'superseded';
}

/**
 * Stores a composed submission of `kind` (`round` or `update`). A round supersedes every pending, failed or held round,
 * so the last round submission is the live round; an update supersedes nothing (each carries its own message).
 * `text` is what the page sends to `recipient`; `prompt` is what the worker receives (the same text unless `gate` holds it).
 */
export function storeSubmission(session, { kind, round, recipient, text, gate, prompt, frozen }) {
  if (kind === 'round') supersedeLive(session, 'round');
  const submission = {
    id: `s${session.nextSubmission++}`, kind, round, recipient, text, gate, prompt,
    status: 'pending', code: null, composedAt: now(), deliveredAt: null, heldAt: null, frozen,
  };
  session.submissions.push(submission);
  return submission;
}

/**
 * Records the UI's report of sending submission `sid` through the bridge: delivered (`onDelivered(submission)` then
 * runs; a gated submission is held instead; the caller makes it a no-op for an update), or failed with one of BRIDGE_CODES. Only a pending or failed submission takes a result.
 */
export function recordResult(session, sid, { ok, code } = {}, onDelivered) {
  if (typeof ok !== 'boolean') throw new Refusal('INVALID_ARGUMENT', 'ok must be a boolean');
  if (!ok && !BRIDGE_CODES.includes(code)) throw new Refusal('INVALID_ARGUMENT', `code must be one of ${BRIDGE_CODES.join(', ')}`);
  const sub = session.submissions.find((s) => s.id === sid);
  if (!sub) throw new Refusal('SUBMISSION_UNKNOWN', `unknown submission: ${sid}`);
  if (sub.status !== 'pending' && sub.status !== 'failed') throw new Refusal('SUBMISSION_NOT_PENDING', `submission ${sid} is ${sub.status}`);
  if (ok && sub.gate) {
    sub.status = 'held';
    sub.code = null;
    sub.heldAt = now();
  } else if (ok) {
    sub.status = 'delivered';
    sub.code = null;
    sub.deliveredAt = now();
    onDelivered(sub);
  } else {
    sub.status = 'failed';
    sub.code = code;
  }
  return sub;
}
