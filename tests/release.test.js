// release_round: the conductor sends a held round to the worker through cc's anonymous send_prompt alias.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { world, conductor, worker } from './_world.js';
import { ok, mcp, openPair, reviewRound, world40 } from './_pair.js';
import * as store from '../src/core/store.js';
import { setVerdict } from '../src/proposals.js';
import { startThread } from '../src/threads.js';
import { updateSpec } from '../src/spec.js';
import { composeSubmission, recordResult } from '../src/submit.js';
import { HUMAN } from '../src/actors.js';

let w;
afterEach(() => { w?.cleanup(); w = null; });

const CONTINUE = { mode: 'continue', message: null, finish: false };

async function inReview() {
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  return id;
}
/** A round held by the user's spec change, its notice recorded as delivered. */
async function held(id) {
  await updateSpec(id, { text: 'spec v2\n', base: 1 }, () => HUMAN);
  const c = await composeSubmission(id, { choice: CONTINUE });
  assert.equal((await recordResult(id, c.submission.id, { ok: true })).submission.status, 'held');
  return c.submission;
}
const release = (id, caller = conductor()) => mcp('release_round', { session: id }, caller);
const sub = (id, i = 0) => store.read(id).submissions[i];

test('releasing a held round sends the worker its prompt, once, and settles the round', async () => {
  // Invariant: the plugin delivers; the conductor never carries the text. The answer quotes what the worker got.
  const id = await inReview();
  await held(id);
  const out = await ok('release_round', { session: id }, conductor());
  assert.equal(w.cc.state.sends.length, 1);
  const [sent] = w.cc.state.sends;
  assert.equal(sent.sessionId, 'w1');
  assert.match(sent.text, /^Code Together s-\S+ · round 1 submitted/);
  assert.doesNotMatch(sent.text, /relay/i);
  assert.deepEqual([out.round, out.worker, out.prompt], [1, 'w1', sent.text]);
  const s = store.read(id);
  assert.deepEqual(s.rounds.map((r) => [r.n, r.state]), [[1, 'submitted'], [2, 'drafting']]);
  assert.deepEqual([s.submissions[0].status, s.submissions[0].prompt], ['delivered', sent.text]);
});

test('release renders the spec and threads as they are now, and updates the frozen spec version and thread list', async () => {
  // Invariant: the worker sees the agreed spec, not the one at compose; the note appears only on its own line.
  const id = await inReview();
  await updateSpec(id, { text: 'spec v2\n', base: 1 }, () => HUMAN);
  const t1 = (await startThread(id, { anchor: { kind: 'session' }, body: 'question' })).thread.id;
  const c = await composeSubmission(id, { choice: CONTINUE, note: 'the note' });
  const t2 = store.read(id).threads.find((t) => t.messages[0].body === 'the note').id;
  await recordResult(id, c.submission.id, { ok: true });
  await ok('update_spec', { session: id, spec: 'spec v3\n', base: 2 }, conductor());
  await ok('reply', { session: id, thread: t1, body: 'settled' }, conductor());
  const t3 = (await startThread(id, { anchor: { kind: 'lines', file: 'a.js', startLine: 12 }, body: 'new line comment' })).thread.id;
  const { prompt } = await ok('release_round', { session: id }, conductor());
  assert.match(prompt, /^Spec: changed v1 → v3 \(agreed with the user\)/m);
  assert.match(prompt, new RegExp(`^- \\[${t1}\\] on the session: question$`, 'm'));
  assert.match(prompt, new RegExp(`^- \\[${t3}\\] a\\.js#L12.*: new line comment$`, 'm'));
  assert.doesNotMatch(prompt, new RegExp(`^- \\[${t2}\\]`, 'm'));
  assert.match(prompt, new RegExp(`^Note from the user \\[${t2}\\] \\(reply on that thread\\): the note$`, 'm'));
  const s = store.read(id);
  assert.equal(s.submissions[0].frozen.specVersion, 3);
  assert.equal(s.rounds[0].specVersion, 3);
  assert.deepEqual(s.rounds[0].record.threads, [t1, t2, t3]);
});

test('release refuses a non-conductor, a missing caller, a round not held and a closed session, sending nothing', async () => {
  // Invariant: the role check comes first; only a held (or unrecorded gated) round, still in review, is released.
  const id = await inReview();
  await held(id);
  assert.equal((await release(id, worker())).code, 'NOT_CONDUCTOR');
  assert.equal((await release(id, null)).code, 'CALLER_UNKNOWN');
  assert.equal((await release('s-0000000000')).code, 'SESSION_UNKNOWN');
  assert.deepEqual(w.cc.state.sends, []);
  w.cleanup();
  const none = await inReview();
  assert.equal((await release(none)).code, 'ROUND_NOT_HELD', 'no submission');
  const plain = await composeSubmission(none, { choice: CONTINUE });
  assert.equal(plain.submission.gate, null);
  assert.equal((await release(none)).code, 'ROUND_NOT_HELD', 'a submission that goes straight to the worker');
  await recordResult(none, plain.submission.id, { ok: true });
  assert.equal((await release(none)).code, 'ROUND_NOT_HELD', 'a delivered one');
  await ok('close_session', { session: none, outcome: 'abandoned' }, conductor());
  assert.equal((await release(none)).code, 'SESSION_CLOSED');
  assert.deepEqual(w.cc.state.sends, []);
});

test('ROUND_MOVED: a Round view that changed since compose refuses the release; the round stays held', async () => {
  const id = await inReview();
  await held(id);
  w.wt.write('mine.txt', 'mine\n');
  const out = await release(id);
  assert.equal(out.code, 'ROUND_MOVED');
  assert.deepEqual(w.cc.state.sends, []);
  assert.equal(sub(id).status, 'held');
});

test('DELIVERY_FAILED keeps the round held with cc\'s code as the cause; a second release delivers; a lost answer warns it may have arrived', async () => {
  // Invariant: nothing is written on a failed send, and a transport failure (unknown outcome) is never retried by the plugin.
  const id = await inReview();
  await held(id);
  w.cc.state.sendHook = () => ({ status: 200, body: { ok: false, code: 'SESSION_NOT_LIVE', reason: 'the worker is gone' } });
  let out = await release(id);
  assert.deepEqual([out.code, out.details.cause], ['DELIVERY_FAILED', 'SESSION_NOT_LIVE']);
  assert.equal(sub(id).status, 'held');
  w.cc.state.sendHook = () => 'reset';
  out = await release(id);
  assert.deepEqual([out.code, out.details.cause], ['DELIVERY_FAILED', 'CONDUCTOR_UNAVAILABLE']);
  assert.match(out.error, /it may have arrived/);
  assert.equal(w.cc.state.sends.length, 2, 'one attempt per release');
  w.cc.state.sendHook = null;
  assert.equal((await ok('release_round', { session: id }, conductor())).round, 1);
  assert.equal(sub(id).status, 'delivered');
});

test('a gated submission whose notice result was never recorded can still be released', async () => {
  // Invariant: a conductor holding the notice is proof it arrived (copy fallback, or a result the page never recorded).
  const id = await inReview();
  const c = await composeSubmission(id, { choice: CONTINUE, note: 'n' });
  assert.equal(c.submission.status, 'pending');
  assert.equal((await ok('release_round', { session: id }, conductor())).round, 1);
  assert.equal(sub(id).status, 'delivered');
});

test('re-composing while a round is held supersedes it; release then acts on the new submission', async () => {
  const id = await inReview();
  const first = await held(id);
  const second = (await composeSubmission(id, { choice: CONTINUE, note: 'again' })).submission;
  assert.deepEqual(store.read(id).submissions.map((s) => [s.id, s.status]), [[first.id, 'superseded'], [second.id, 'pending']]);
  await ok('release_round', { session: id }, conductor());
  assert.deepEqual(store.read(id).submissions.map((s) => s.status), ['superseded', 'delivered']);
  assert.match(w.cc.state.sends[0].text, /^Note from the user .*: again$/m);
});

test('a verdict changed while the round is held refuses ROUND_MOVED, keeping the new verdict; an unchanged verdict set releases', async () => {
  // Invariant: the worker is never told a verdict the user has since changed, and the change is never overwritten at release.
  const id = await inReview();
  await setVerdict(id, 'p2', 'rejected');
  await held(id);
  await setVerdict(id, 'p1', 'approved');
  const out = await release(id);
  assert.equal(out.code, 'ROUND_MOVED');
  assert.deepEqual(w.cc.state.sends, []);
  const s = store.read(id);
  assert.deepEqual([s.submissions[0].status, s.proposals.find((p) => p.id === 'p1').verdict?.value], ['held', 'approved']);
  await setVerdict(id, 'p1', null);
  const done = await ok('release_round', { session: id }, conductor());
  assert.match(done.prompt, /^- Revert \(rejected.*p2/m);
  assert.deepEqual(store.read(id).proposals.map((p) => p.verdict?.value ?? null), [null, 'rejected', null, null]);
});

test('the role check comes first: a worker on an unknown session is NOT_CONDUCTOR', async () => {
  w = await world();
  assert.equal((await release('s-0000000000', worker())).code, 'NOT_CONDUCTOR');
  assert.equal((await release('s-0000000000', conductor())).code, 'SESSION_UNKNOWN');
});
