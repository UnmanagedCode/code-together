// Updates: a comment the user writes while the worker works is composed, in the same write, into an update to the
// worker (code lines) or to the conductor (spec, proposal, session), one message each.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { world, conductor, worker } from './_world.js';
import { deliverRound, mcp, ok, openPair, readyAgain, reviewRound, world40 } from './_pair.js';
import * as store from '../src/core/store.js';
import { reply as replyAs, startThread } from '../src/threads.js';
import { composeSubmission, recordResult } from '../src/submit.js';
import { threadSection } from '../src/prompt.js';
import { getSession } from '../src/detail.js';
import { HUMAN, needAgent } from '../src/actors.js';

let w;
afterEach(() => { w?.cleanup(); w = null; });

const CONTINUE = { mode: 'continue', message: null, finish: false };
const ANCHORS = {
  lines: { kind: 'lines', file: 'a.js', startLine: 12 },
  spec: { kind: 'spec', version: 1, startLine: 1 },
  proposal: { kind: 'proposal', proposalId: 'p1' },
  session: { kind: 'session' },
};
const reply = (id, tid, body) => replyAs(id, tid, { body }, () => HUMAN);

/** The standard round in review, with one thread per anchor kind in `kinds` (each answered by the conductor, so none holds the round). */
async function inReview(kinds = []) {
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  const tids = {};
  for (const k of kinds) {
    tids[k] = (await startThread(id, { anchor: ANCHORS[k], body: `first on ${k}` })).thread.id;
    await ok('reply', { session: id, thread: tids[k], body: 'noted' }, conductor());
  }
  return { id, tids };
}
/** `inReview`, then round 1 delivered: round 2 is drafting. */
async function drafting(kinds) {
  const r = await inReview(kinds);
  await deliverRound(r.id);
  return r;
}
const updates = (id) => store.read(id).submissions.filter((s) => s.kind === 'update');

test('a line reply while drafting composes one update to the worker, ungated, listing the thread as the round prompt does', async () => {
  // Invariant 6 and routing: a comment on code lines reaches the worker at once, through the same thread renderer as a round.
  const { id, tids } = await drafting(['lines']);
  const out = await reply(id, tids.lines, 'rename this\nplease');
  const u = out.update;
  assert.deepEqual([u.kind, u.round, u.recipient, u.gate, u.status, u.threads], ['update', 2, 'w1', null, 'pending', [tids.lines]]);
  assert.equal(u.text, u.prompt);
  const section = threadSection([{ id: tids.lines, place: 'a.js#L12', outdated: false, status: 'open', line: 'rename this' }]).join('\n');
  assert.ok(u.text.includes(section), u.text);
  assert.match(u.text, new RegExp(`^Code Together ${id} · the user commented while you work on round 2 · app/pair$`, 'm'));
  const fresh = (await startThread(id, { anchor: { kind: 'lines', file: 'a.js', startLine: 3 }, body: 'and here' })).update;
  assert.deepEqual([fresh.recipient, fresh.gate], ['w1', null], 'a new line thread routes the same way');
});

test('a spec, proposal or session reply, and a new session thread, while drafting each compose an update held for the conductor', async () => {
  // Invariant: the gate (`HOLDING_ANCHORS`) routes these to the conductor; a recorded notice holds the update, never the round.
  const { id, tids } = await drafting(['spec', 'proposal', 'session']);
  const made = [];
  for (const k of ['spec', 'proposal', 'session']) made.push([(await reply(id, tids[k], `about ${k}`)).update, tids[k]]);
  const t = await startThread(id, { anchor: ANCHORS.session, body: 'a new one' });
  made.push([t.update, t.thread.id]);
  for (const [u, tid] of made) {
    assert.equal(u.recipient, 'c1');
    assert.deepEqual(u.gate.threads.map((x) => x.id), [tid]);
    assert.match(u.text, new RegExp(`^Code Together ${id} · round 2 comments held for you`));
    assert.match(u.prompt, /the user commented while you work on round 2/);
    assert.equal((await recordResult(id, u.id, { ok: true })).submission.status, 'held');
  }
  const s = store.read(id);
  assert.deepEqual([s.rounds.at(-1).n, s.rounds.at(-1).state], [2, 'drafting']);
  assert.equal((await getSession(id)).session.turn, 'worker', 'an update never changes whose turn it is');
  assert.deepEqual(w.cc.state.sends, []);
});

test('a burst of replies makes one update per message, ids ascending, no message in two; a result is taken once', async () => {
  // Invariants 1 and 2: one message, one update; no update is recorded twice.
  const { id, tids } = await drafting(['lines', 'session']);
  const a = (await reply(id, tids.lines, 'one')).update;
  const b = (await reply(id, tids.session, 'two')).update;
  const c = (await reply(id, tids.lines, 'three')).update;
  const [x, y, z] = [a, b, c].map((u) => Number(u.id.slice(1)));
  assert.ok(x < y && y < z, 'update ids ascend with message seq');
  const stored = updates(id);
  assert.deepEqual(stored.map((u) => u.id), [a.id, b.id, c.id]);
  const messages = stored.map((u) => u.frozen.messages);
  assert.ok(messages.every((m) => m.length === 1));
  assert.equal(new Set(messages.flat()).size, 3);
  assert.deepEqual(stored.map((u) => u.status), ['pending', 'pending', 'pending'], 'an update supersedes no other update');
  assert.equal((await recordResult(id, a.id, { ok: true })).submission.status, 'delivered');
  assert.equal((await recordResult(id, a.id, { ok: true })).code, 'SUBMISSION_NOT_PENDING');
});

test('no update outside the worker\'s work: replies in review, while sending, on a held round, and agent replies while drafting', async () => {
  // Invariant: in every other state a comment rides the next submission, as before; an agent's message is never an update.
  const { id, tids } = await inReview(['session', 'lines']);
  assert.equal((await reply(id, tids.lines, 'in review')).update, null);
  const sending = (await composeSubmission(id, { choice: CONTINUE })).submission;
  assert.equal((await reply(id, tids.lines, 'while sending')).update, null);
  const held = (await composeSubmission(id, { choice: CONTINUE, note: 'hold it' })).submission;
  assert.equal(sending.kind, 'round');
  await recordResult(id, held.id, { ok: true });
  assert.equal((await getSession(id)).session.turn, 'conductor');
  assert.equal((await reply(id, tids.session, 'while held')).update, null);
  await ok('release_round', { session: id }, conductor());
  assert.equal(store.read(id).rounds.at(-1).state, 'drafting');
  assert.equal((await replyAs(id, tids.session, { body: 'worker says' }, (s) => needAgent(s, worker()))).update, null);
  assert.ok((await mcp('reply', { session: id, thread: tids.lines, body: 'conductor says' }, conductor())).structured);
  assert.deepEqual(updates(id), []);
});

test('ready_round supersedes pending, failed and held updates: the user\'s turn, nothing held', async () => {
  // Invariant 3: once the round is in review everything the user wrote rides their submission; no update stays live.
  const { id, tids } = await drafting(['lines', 'session']);
  const pending = (await reply(id, tids.lines, 'pending')).update;
  const failed = (await reply(id, tids.lines, 'failed')).update;
  assert.equal((await recordResult(id, failed.id, { ok: false, code: 'SEND_FAILED' })).submission.status, 'failed');
  const held = (await reply(id, tids.session, 'held')).update;
  assert.equal((await recordResult(id, held.id, { ok: true })).submission.status, 'held');
  await readyAgain(id);
  assert.deepEqual(updates(id).map((u) => [u.id, u.status]), [[pending.id, 'superseded'], [failed.id, 'superseded'], [held.id, 'superseded']]);
  const { session } = await getSession(id);
  assert.deepEqual([session.turn, session.round], ['human', { n: 2, state: 'review' }]);
  assert.equal((await recordResult(id, pending.id, { ok: true })).code, 'SUBMISSION_NOT_PENDING', 'a late result of a superseded update is refused');
});
