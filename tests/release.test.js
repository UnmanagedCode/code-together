// release_round: the conductor sends a held round to the worker through cc's anonymous send_prompt alias.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { world, conductor, worker } from './_world.js';
import { deliverRound, ok, mcp, openPair, readyAgain, reviewRound, threeHunkRound, world40 } from './_pair.js';
import * as store from '../src/core/store.js';
import { setAccepted, setVerdict } from '../src/proposals.js';
import { reply, startThread } from '../src/threads.js';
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

/** Round 2 drafting, then a held update per anchor in `anchors` (new threads, notices recorded): answers their thread ids. */
async function heldUpdates(anchors) {
  const id = await inReview();
  await deliverRound(id);
  const tids = [];
  for (const anchor of anchors) {
    const { thread, update } = await startThread(id, { anchor, body: `on ${anchor.kind}` });
    assert.equal((await recordResult(id, update.id, { ok: true })).submission.status, 'held');
    tids.push(thread.id);
  }
  return { id, tids };
}
const SESSION = { kind: 'session' };
const SPEC_LINE = { kind: 'spec', version: 1, startLine: 1 };
const updatesOf = (id) => store.read(id).submissions.filter((s) => s.kind === 'update');

test('release sends every held update in one prompt, threads in the order written, once; a second release sends nothing', async () => {
  // Invariant 2: per-recipient order, never twice; the conductor never carries the text.
  const { id, tids } = await heldUpdates([SESSION, SPEC_LINE]);
  await reply(id, tids[0], { body: 'and a follow-up' }, () => HUMAN);
  assert.equal(updatesOf(id).length, 3);
  const out = await ok('release_round', { session: id }, conductor());
  assert.equal(w.cc.state.sends.length, 1);
  const [sent] = w.cc.state.sends;
  assert.equal(sent.sessionId, 'w1');
  assert.equal(out.prompt, sent.text);
  assert.equal(out.round, 2);
  assert.match(sent.text, /^Code Together s-\S+ · the user commented while you work on round 2/);
  const rows = sent.text.split('\n').filter((l) => l.startsWith('- ['));
  assert.deepEqual(rows, [`- [${tids[0]}] on the session: and a follow-up`, `- [${tids[1]}] the spec#L1: on spec`]);
  assert.deepEqual(updatesOf(id).map((u) => [u.status, u.prompt === sent.text]), [['delivered', true], ['delivered', true], ['delivered', true]]);
  assert.equal(store.read(id).rounds.at(-1).state, 'drafting', 'a released update settles no round');
  assert.equal((await release(id)).code, 'ROUND_NOT_HELD');
  assert.equal(w.cc.state.sends.length, 1);
  assert.match((await mcp('release_round', { session: id }, conductor(), 'text')).error ?? '', /nothing of session/);
});

test('a spec the conductor changed before release is named in the released update prompt', async () => {
  // Invariant: the worker learns the agreed spec with the comments it settles.
  const { id } = await heldUpdates([SPEC_LINE]);
  await ok('update_spec', { session: id, spec: 'spec v2\n', base: 1 }, conductor());
  const { prompt } = await ok('release_round', { session: id }, conductor());
  assert.match(prompt, /^Spec: changed v1 → v2 \(agreed with the user\); get_round shows the diff\.$/m);
});

test('DELIVERY_FAILED leaves the held updates held, with nothing written', async () => {
  const { id } = await heldUpdates([SESSION, SESSION]);
  const before = store.read(id);
  w.cc.state.sendHook = () => ({ status: 200, body: { ok: false, code: 'SESSION_NOT_LIVE', reason: 'gone' } });
  const out = await release(id);
  assert.deepEqual([out.code, out.details.cause], ['DELIVERY_FAILED', 'SESSION_NOT_LIVE']);
  const after = store.read(id);
  assert.deepEqual(after.submissions, before.submissions);
  assert.equal(after.rev, before.rev);
});

test('a held update superseded by ready_round is not released: ROUND_NOT_HELD saying the comments ride the submission, nothing sent', async () => {
  // Invariant 3: a held round and a held update never coexist; once in review, what the user wrote rides their submission.
  const { id } = await heldUpdates([SESSION]);
  await readyAgain(id);
  const out = await release(id);
  assert.equal(out.code, 'ROUND_NOT_HELD');
  assert.match(out.error, /ride the user's submission/);
  assert.deepEqual(w.cc.state.sends, []);
});

test('an accept changed while the round is held refuses ROUND_MOVED; put back as composed, the round releases with its accepted hunks to stage', async () => {
  // Invariant: the worker is never told an accept the user has since changed; the frozen accepts are the ones released.
  w = await world();
  world40(w);
  const id = await openPair();
  const h = await threeHunkRound(w, id);
  await setAccepted(id, 'p1', { hunks: [h['a.js'][0]], accepted: true });
  await held(id);
  await setAccepted(id, 'p1', { hunks: h['b.js'], accepted: true });
  assert.equal((await release(id)).code, 'ROUND_MOVED');
  assert.deepEqual(w.cc.state.sends, []);
  await setAccepted(id, 'p1', { hunks: h['b.js'], accepted: false });
  const done = await ok('release_round', { session: id }, conductor());
  assert.match(done.prompt, /^- Stage \(approved\): p1 "Three" \(accepted hunks only: acceptedPatch\) · a\.js L7-L13$/m);
  assert.deepEqual(store.read(id).proposals.find((p) => p.id === 'p1').accepted, [h['a.js'][0]]);
});
