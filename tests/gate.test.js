// The gate: compose decides whether a submitted round goes to the worker at once or is held for the conductor.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { world, conductor, worker } from './_world.js';
import { deliverRound, ok, openPair, readyAgain, reviewRound, world40, a40 } from './_pair.js';
import * as store from '../src/core/store.js';
import { getSession } from '../src/detail.js';
import { setVerdict } from '../src/proposals.js';
import { startThread } from '../src/threads.js';
import { updateSpec } from '../src/spec.js';
import { checkResend, composeSubmission, previewSubmission, recordResult } from '../src/submit.js';
import { gateOf } from '../src/prompt.js';
import { HUMAN } from '../src/actors.js';

let w;
afterEach(() => { w?.cleanup(); w = null; });

const CONTINUE = { mode: 'continue', message: null, finish: false };
const COMMIT = { mode: 'commit', message: null, finish: false };

/** The standard round in review (p1 a.js@10, p2 a.js@30, p3 b.js, p4 n.txt). */
async function inReview() {
  w?.cleanup();
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  return id;
}
const compose = async (id, choice = CONTINUE, note) => {
  const c = await composeSubmission(id, { choice, note });
  assert.equal(c.ok, true, JSON.stringify(c));
  return c.submission;
};
const ANCHORS = {
  spec: { kind: 'spec', version: 1, startLine: 1 },
  proposal: { kind: 'proposal', proposalId: 'p1' },
  session: { kind: 'session' },
};

test('verdicts, a user edit and Commit, with no comment: the round goes to the worker at once', async () => {
  // Invariant: nothing for the conductor to settle means no gate: the stored text is the worker's prompt, with no relay line.
  const id = await inReview();
  w.wt.write('a.js', a40({ 10: 'TEN', 30: 'thirty' }));
  await setVerdict(id, 'p1', 'approved');
  await setVerdict(id, 'p2', 'rejected');
  const sub = await compose(id, COMMIT);
  assert.deepEqual([sub.recipient, sub.gate, sub.status, sub.heldAt], ['w1', null, 'pending', null]);
  assert.equal(sub.text, sub.prompt);
  assert.doesNotMatch(sub.text, /held|relay/i);
  assert.match(sub.text, /^Code Together s-\S+ · round 1 submitted · app\/pair$/m);
});

test('a new human message on a lines thread: never held; the prompt lists the thread', async () => {
  // Invariant: comments on code lines ride with the round to the worker.
  const id = await inReview();
  const t = (await startThread(id, { anchor: { kind: 'lines', file: 'a.js', startLine: 12 }, body: 'why this?' })).thread.id;
  const sub = await compose(id);
  assert.deepEqual([sub.recipient, sub.gate], ['w1', null]);
  assert.match(sub.text, new RegExp(`^- \\[${t}\\] a\\.js#L12.*: why this\\?$`, 'm'));
});

test('a spec version the conductor wrote in the round is delivered at once, and the prompt still reports the change', async () => {
  // Invariant: only a spec version written by the human holds a round (`by.kind === "human"`): the conductor's is already agreed.
  const id = await inReview();
  await ok('update_spec', { session: id, spec: 'spec v2\n', base: 1 }, conductor());
  const sub = await compose(id);
  assert.deepEqual([sub.recipient, sub.gate], ['w1', null]);
  assert.match(sub.text, /^Spec: changed v1 → v2 \(agreed with the user\); get_round shows the diff\.$/m);
});

test('a spec version the human wrote in the round holds it: the notice goes to the conductor and names the change', async () => {
  // Invariant: the held submission's `recipient` is the conductor, its `text` the notice, and `gate.spec` the change.
  const id = await inReview();
  await updateSpec(id, { text: 'spec v2\n', base: 1 }, () => HUMAN);
  const sub = await compose(id);
  assert.equal(sub.recipient, 'c1');
  assert.deepEqual(sub.gate, { spec: { from: 1, to: 2 }, note: null, threads: [] });
  assert.ok(sub.text.startsWith(`Code Together ${id} · round 1 held for you`), sub.text);
  assert.match(sub.text, /^- Spec: the user changed it v1 → v2; get_session has the current text\.$/m);
  assert.match(sub.prompt, /^Code Together s-\S+ · round 1 submitted/);
});

test('get_round\'s spec change is the one the released prompt\'s Spec line names', async () => {
  // Invariant: the prompt's "get_round shows the diff" points at that same diff, a conductor version written while held included.
  const id = await inReview();
  await updateSpec(id, { text: 'spec v2\n', base: 1 }, () => HUMAN);
  const sub = await compose(id);
  assert.equal((await recordResult(id, sub.id, { ok: true })).submission.status, 'held');
  await ok('update_spec', { session: id, spec: 'spec v3\n', base: 2 }, conductor());
  const { prompt } = await ok('release_round', { session: id }, conductor());
  const [, from, to] = prompt.match(/^Spec: changed v(\d+) → v(\d+) /m);
  const { change } = (await ok('get_round', { session: id, round: 1 }, worker())).spec;
  assert.deepEqual([change.from, change.to], [Number(from), Number(to)]);
  assert.deepEqual([change.from, change.to], [1, 3]);
});

test('a note holds the round, with the note\'s thread in the gate', async () => {
  const id = await inReview();
  const sub = await compose(id, CONTINUE, 'Ship it');
  const note = store.read(id).threads.find((t) => t.messages[0].body === 'Ship it');
  assert.deepEqual([sub.recipient, sub.gate.note], ['c1', { id: note.id, body: 'Ship it' }]);
  assert.match(sub.text, new RegExp(`^- Note from the user \\[${note.id}\\]: Ship it$`, 'm'));
});

for (const kind of Object.keys(ANCHORS)) {
  test(`a new human message on a ${kind} thread holds the round, the gate naming the thread`, async () => {
    const id = await inReview();
    const t = (await startThread(id, { anchor: ANCHORS[kind], body: 'question here' })).thread.id;
    const sub = await compose(id);
    assert.equal(sub.recipient, 'c1');
    assert.deepEqual(sub.gate.threads.map((x) => [x.id, x.line]), [[t, 'question here']]);
    assert.match(sub.text, new RegExp(`^- \\[${t}\\] .*: question here$`, 'm'));
  });
}

test('a session thread whose last human message is from an earlier round does not hold a later round', async () => {
  // Invariant: an old unanswered message was settled when its own round was held; it is listed, not held again.
  const id = await inReview();
  for (const p of ['p1', 'p2', 'p3', 'p4']) await setVerdict(id, p, 'approved');
  const t = (await startThread(id, { anchor: { kind: 'session' }, body: 'still open' })).thread.id;
  await compose(id);
  assert.equal((await ok('release_round', { session: id }, conductor())).round, 1);
  const round = await ok('get_round', { session: id }, worker());
  for (const p of round.proposals) execFileSync('git', ['-C', w.wt.dir, 'apply', '--cached'], { input: p.patch });
  await ok('mark_staged', { session: id, proposals: round.proposals.map((p) => p.id) }, worker());
  await ok('ready_round', { session: id }, worker());
  const sub = await compose(id);
  assert.deepEqual([sub.recipient, sub.gate], ['w1', null]);
  assert.match(sub.text, new RegExp(`^- \\[${t}\\] on the session: still open$`, 'm'));
});

test('Finish with nothing that holds goes to the worker, and its delivery makes the session finishing', async () => {
  const id = await inReview();
  const sub = await compose(id, { ...CONTINUE, finish: true });
  assert.deepEqual([sub.recipient, sub.gate], ['w1', null]);
  assert.equal((await recordResult(id, sub.id, { ok: true })).submission.status, 'delivered');
  assert.equal(store.read(id).status, 'finishing');
});

test('the preview\'s holds and the typed note, through gateOf, equal the gate compose stores', async () => {
  // Invariant: one implementation (`gateOf`) backs the dialog's description and compose.
  const id = await inReview();
  await updateSpec(id, { text: 'spec v2\n', base: 1 }, () => HUMAN);
  await startThread(id, { anchor: ANCHORS.proposal, body: 'why?' });
  await startThread(id, { anchor: { kind: 'lines', file: 'a.js', startLine: 3 }, body: 'lines are not held' });
  const { recap } = await previewSubmission(id, { choice: CONTINUE });
  const predicted = gateOf(recap.holds, { id: recap.noteId, body: 'note' });
  assert.deepEqual(gateOf(recap.holds, null).threads.map((x) => x.id), ['t1']);
  const sub = await compose(id, CONTINUE, 'note');
  assert.deepEqual(sub.gate, predicted);
  assert.equal(gateOf({ spec: null, threads: [] }, null), null);
});

test('a gated result recorded ok holds the round: still in review, the conductor\'s turn, nothing to re-send, nothing sent to the worker', async () => {
  // Invariant: the notice's delivery is not the round's; only a release settles it.
  const id = await inReview();
  const sub = await compose(id, CONTINUE, 'note');
  const r = await recordResult(id, sub.id, { ok: true });
  assert.deepEqual([r.submission.status, !!r.submission.heldAt, r.submission.deliveredAt], ['held', true, null]);
  const s = store.read(id);
  assert.deepEqual([s.rounds.at(-1).n, s.rounds.at(-1).state], [1, 'review']);
  assert.equal((await getSession(id)).session.turn, 'conductor');
  assert.equal((await recordResult(id, sub.id, { ok: true })).code, 'SUBMISSION_NOT_PENDING');
  assert.equal((await checkResend(id, sub.id)).code, 'SUBMISSION_NOT_PENDING');
  assert.deepEqual(w.cc.state.sends, []);
});

/** Round 2 drafting with a held update on a new session thread, then the worker readies round 2 (superseding it). */
async function supersededHeld({ conductorReplies = false } = {}) {
  const id = await inReview();
  await deliverRound(id);
  const { thread, update } = await startThread(id, { anchor: ANCHORS.session, body: 'while you draft' });
  assert.equal((await recordResult(id, update.id, { ok: true })).submission.status, 'held');
  if (conductorReplies) await ok('reply', { session: id, thread: thread.id, body: 'settled with the user' }, conductor());
  await readyAgain(id);
  assert.equal(store.read(id).submissions.find((x) => x.id === update.id).status, 'superseded');
  return { id, tid: thread.id };
}

test('a held update superseded at ready_round, its thread still unanswered: the user\'s Submit is held and its prompt lists the thread', async () => {
  // Invariant 4: what a superseded held update said is never lost, and still reaches the conductor first.
  const { id, tid } = await supersededHeld();
  const sub = await compose(id);
  assert.equal(sub.recipient, 'c1');
  assert.deepEqual(sub.gate.threads.map((x) => x.id), [tid]);
  assert.match(sub.prompt, new RegExp(`^- \\[${tid}\\] on the session: while you draft$`, 'm'));
});

test('a held update superseded at ready_round that the conductor answered: Submit goes to the worker, and its prompt still lists the thread', async () => {
  // Invariant 4: the worker reads the user's comment even though the conductor's reply is the thread's newest.
  const { id, tid } = await supersededHeld({ conductorReplies: true });
  const sub = await compose(id);
  assert.deepEqual([sub.recipient, sub.gate], ['w1', null]);
  assert.match(sub.prompt, new RegExp(`^- \\[${tid}\\] on the session: while you draft$`, 'm'));
});

test('Finish after a held update was superseded: held like Submit, its prompt listing the thread', async () => {
  // Invariant 4 for Finish: Finish is a round compose in review.
  const { id, tid } = await supersededHeld();
  const sub = await compose(id, { ...CONTINUE, finish: true });
  assert.equal(sub.recipient, 'c1');
  assert.match(sub.prompt, new RegExp(`^- \\[${tid}\\] on the session: while you draft$`, 'm'));
  assert.match(sub.prompt, /^Finish: draft nothing more/m);
});

test('a gated update whose notice was sent but never recorded, then answered by the conductor and superseded: the next prompt still lists its thread', async () => {
  // Invariant 4: what a superseded held update said is never lost, even when its result POST never landed (status pending, no heldAt).
  const id = await inReview();
  await deliverRound(id);
  const { thread, update } = await startThread(id, { anchor: ANCHORS.session, body: 'sent, not recorded' });
  await ok('reply', { session: id, thread: thread.id, body: 'settled with the user' }, conductor());
  await readyAgain(id);
  assert.equal(store.read(id).submissions.find((x) => x.id === update.id).status, 'superseded');
  const sub = await compose(id);
  assert.match(sub.prompt, new RegExp(`^- \\[${thread.id}\\] on the session: sent, not recorded$`, 'm'));
});
