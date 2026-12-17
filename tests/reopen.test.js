// reopen_round: the worker moves a round in review back to drafting, and its next ready_round gives back the user's
// verdicts on changes that come back unchanged.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { world, conductor, worker } from './_world.js';
import { a40, deliverRound, mcp, ok, openPair, reviewRound, roundHunks, threeHunkRound, world40 } from './_pair.js';
import { lines } from './_git.js';
import * as store from '../src/core/store.js';
import { getSession, roundHistory } from '../src/detail.js';
import { setAccepted, setVerdict } from '../src/proposals.js';
import { startThread } from '../src/threads.js';
import { composeSubmission, previewSubmission, recordResult } from '../src/submit.js';
import { MAX_REOPEN_REASON_CHARS } from '../src/reopen.js';
import { LIVE } from '../src/core/submissions.js';
import { MAX_FILE_BYTES } from '../src/core/git.js';

let w;
afterEach(() => { w?.cleanup(); w = null; });

const CONTINUE = { mode: 'continue', message: null, finish: false };

async function fresh() {
  w?.cleanup();
  w = await world();
  world40(w);
  return openPair();
}
/** The standard round in review (p1 a.js@10, p2 a.js@30, p3 b.js, p4 n.txt); answers [id, hunk ids by file]. */
async function inReview() {
  const id = await fresh();
  return [id, await reviewRound(w, id)];
}
const reopen = (id, reason = 'the user asked to rename five') => mcp('reopen_round', { session: id, reason }, worker());
const reopened = async (id, reason) => {
  const body = await reopen(id, reason);
  assert.ok(body.structured, JSON.stringify(body).slice(0, 400));
  return body.structured;
};
const ready = (id) => ok('ready_round', { session: id }, worker());
/** Each proposal of the round `get_round` answers: {title: [state, accepted]}. */
async function judged(id, n = 1) {
  const r = await ok('get_round', { session: id, round: n }, worker());
  return Object.fromEntries(r.proposals.map((p) => [p.title, [p.state, p.accepted]]));
}
const propose = (id, proposals) => ok('propose', { session: id, proposals }, worker());
/** The standard four proposals over the live hunks `h` (by file), b.js's being whatever is live now. */
const standard = (h) => [
  { title: 'Ten', why: 'line 10', hunks: [h['a.js'][0]] },
  { title: 'Thirty', why: 'line 30', hunks: [h['a.js'][1]] },
  { title: 'Five', why: 'b five', hunks: h['b.js'] },
  { title: 'New file', why: 'n', hunks: h['n.txt'] },
];

test('reopen_round refuses a round that is drafting (ROUND_NOT_IN_REVIEW) and reopens one in review', async () => {
  // Invariant: only a round in review moves back; a drafting round is already the worker's.
  const id = await fresh();
  assert.equal((await reopen(id)).code, 'ROUND_NOT_IN_REVIEW');
  await reviewRound(w, id);
  assert.deepEqual((await reopened(id)).round, { n: 1, state: 'drafting' });
  assert.equal((await reopen(id)).code, 'ROUND_NOT_IN_REVIEW', 'reopened, it is drafting again');
});

test('reopen_round refuses a finishing session (SESSION_FINISHING) and a closed one (SESSION_CLOSED)', async () => {
  // Invariant: a finished round is the user's last word; a closed session takes no write.
  const [id] = await inReview();
  await deliverRound(id, { ...CONTINUE, finish: true });
  assert.equal((await reopen(id)).code, 'SESSION_FINISHING');
  await ok('close_session', { session: id, outcome: 'abandoned' }, conductor());
  assert.equal((await reopen(id)).code, 'SESSION_CLOSED');
});

test('reopen_round refuses while the round\'s submission is pending or failed (ROUND_SUBMITTING) or gated (ROUND_HELD)', async () => {
  // Invariant: a submission that may still reach the worker (pending, failed: maybe arrived) or the conductor's hold
  // keeps the round in review, so no prompt ever lands on a round the worker reopened.
  const [id] = await inReview();
  const sub = (await composeSubmission(id, { choice: CONTINUE })).submission;
  assert.equal((await reopen(id)).code, 'ROUND_SUBMITTING', 'pending');
  await recordResult(id, sub.id, { ok: false, code: 'SEND_FAILED' });
  assert.equal((await reopen(id)).code, 'ROUND_SUBMITTING', 'failed');
  const held = (await composeSubmission(id, { choice: CONTINUE, note: 'ask the conductor' })).submission;
  assert.ok(held.gate);
  assert.equal((await reopen(id)).code, 'ROUND_HELD', 'gated, still pending');
  await recordResult(id, held.id, { ok: true });
  assert.equal(store.read(id).submissions.find((s) => s.id === held.id).status, 'held');
  assert.equal((await reopen(id)).code, 'ROUND_HELD', 'held');
  assert.equal(store.read(id).rounds[0].state, 'review');
});

test('reopen_round needs a non-blank reason (INVALID_ARGUMENT) and clips a long one', async () => {
  // Invariant: the user always sees why the worker took the round back, within MAX_REOPEN_REASON_CHARS.
  const [id] = await inReview();
  for (const reason of ['  ', undefined, 7]) assert.equal((await mcp('reopen_round', { session: id, reason }, worker())).code, 'INVALID_ARGUMENT', String(reason));
  const long = `  ${'x'.repeat(MAX_REOPEN_REASON_CHARS + 50)}  `;
  assert.equal((await reopened(id, long)).reopen.reason, 'x'.repeat(MAX_REOPEN_REASON_CHARS));
});

test('a reopened round is drafting and the worker\'s: proposals unjudged without regions, the reopen recorded, the human\'s writes refused', async () => {
  // Invariant: reopen gives the round back to the worker in the drafting shape (as `propose` leaves it) and records
  // who reopened it and why; the user's review writes refuse until it is readied again, and the worker may propose.
  const [id, h] = await inReview();
  await setVerdict(id, 'p1', 'approved');
  w.wt.write('c.txt', 'mine\n');
  const res = await reopened(id, 'rename five');
  const mine = (await roundHunks(id))['c.txt'];
  assert.deepEqual(res.unproposed, mine, 'the user\'s own change must be proposed again');
  const s = store.read(id);
  assert.deepEqual([s.rounds[0].state, s.rounds[0].readyAt], ['drafting', null]);
  for (const p of s.proposals) assert.deepEqual([p.verdict, p.accepted, p.regions], [null, [], null], p.id);
  assert.deepEqual(s.rounds[0].reopens.map((r) => [r.reason, r.by]), [['rename five', { kind: 'session', sessionId: 'w1', role: 'worker' }]]);
  assert.equal((await getSession(id)).session.turn, 'worker');
  assert.equal((await setVerdict(id, 'p2', 'rejected')).code, 'ROUND_NOT_IN_REVIEW');
  assert.equal((await composeSubmission(id, { choice: CONTINUE })).code, 'ROUND_NOT_IN_REVIEW');
  const again = await propose(id, [...standard(h), { title: 'Mine', why: 'yours', hunks: mine }]);
  assert.deepEqual(again.unproposed, []);
});

test('carry: unchanged hunks keep their verdicts after a re-propose; a rewritten one comes back unjudged; kept ids stay', async () => {
  // Invariant: ready_round after a reopen gives back the user's judgement exactly where the change is unchanged.
  const [id] = await inReview();
  await setVerdict(id, 'p1', 'approved');
  await setVerdict(id, 'p2', 'rejected');
  await setVerdict(id, 'p3', 'approved');
  await reopened(id);
  w.wt.write('b.js', lines(10, 'b').replace('b5\n', 'FIVE\n'));
  const made = await propose(id, standard(await roundHunks(id)));
  assert.deepEqual(made.proposals.map((p) => [p.id, p.kept]), [['p1', true], ['p2', true], ['p5', false], ['p4', true]]);
  await ready(id);
  assert.deepEqual(await judged(id), { Ten: ['approved', []], Thirty: ['rejected', []], Five: ['proposed', []], 'New file': ['proposed', []] });
});

test('carry: ready_round with no re-propose and no change gives every verdict back', async () => {
  // Invariant: a reopen the worker ends without changing anything loses the user nothing.
  const [id] = await inReview();
  await setVerdict(id, 'p1', 'approved');
  await setVerdict(id, 'p2', 'rejected');
  await reopened(id);
  await ready(id);
  assert.deepEqual(await judged(id), { Ten: ['approved', []], Thirty: ['rejected', []], Five: ['proposed', []], 'New file': ['proposed', []] });
});

test('carry: an accepted hunk stays accepted, and Reject rest stays rejected with it, when another proposal changes', async () => {
  // Invariant: per-hunk accepts carry hunk by hunk, and a fully decided proposal comes back decided.
  const id = await fresh();
  const h = await threeHunkRound(w, id);
  await setAccepted(id, 'p1', { hunks: [h['a.js'][0]], accepted: true });
  await reopened(id);
  w.wt.write('n.txt', 'new\nmore\n');
  await propose(id, [{ title: 'Three', why: 'three places', hunks: [...h['a.js'], ...h['b.js']] }, { title: 'New file', why: 'n', hunks: (await roundHunks(id))['n.txt'] }]);
  await ready(id);
  assert.deepEqual(await judged(id), { Three: ['proposed', [h['a.js'][0]]], 'New file': ['proposed', []] });
  await setVerdict(id, 'p1', 'rejected');
  await reopened(id);
  await ready(id);
  assert.deepEqual((await judged(id)).Three, ['rejected', [h['a.js'][0]]], 'Reject rest');
});

test('carry: regrouping two approved hunks is approved; adding a new hunk to an approved proposal leaves it unjudged, its old hunk accepted', async () => {
  // Invariant: the carry follows each change into whatever proposal holds it now; a new change is never judged for the user.
  const [id, h] = await inReview();
  await setVerdict(id, 'p1', 'approved');
  await setVerdict(id, 'p2', 'approved');
  await reopened(id);
  await propose(id, [{ title: 'Both', why: 'ten and thirty', hunks: h['a.js'] }, ...standard(h).slice(2)]);
  await ready(id);
  assert.deepEqual((await judged(id)).Both, ['approved', []]);

  const [id2, h2] = await inReview();
  await setVerdict(id2, 'p1', 'approved');
  await reopened(id2);
  w.wt.write('a.js', a40({ 10: 'ten', 20: 'twenty', 30: 'thirty' }));
  const now = (await roundHunks(id2))['a.js'];
  assert.equal(now.length, 3);
  assert.deepEqual([now[0], now[2]], h2['a.js'], 'the unchanged hunks keep their ids');
  await propose(id2, [{ title: 'Ten and twenty', why: 'w', hunks: [now[0], now[1]] }, { title: 'Thirty', why: 'w', hunks: [now[2]] }, ...standard(h2).slice(2)]);
  await ready(id2);
  assert.deepEqual((await judged(id2))['Ten and twenty'], ['proposed', [now[0]]]);
});

test('carry: a region the user edited and then approved carries as edited', async () => {
  // Invariant: the carry keys the live content at reopen, the user's edit included, so the worker re-proposing it keeps the approval.
  const [id, h] = await inReview();
  w.wt.write('a.js', a40({ 10: 'TEN', 30: 'thirty' }));
  await setVerdict(id, 'p1', 'approved');
  const res = await reopened(id);
  const edited = (await roundHunks(id))['a.js'][0];
  assert.notEqual(edited, h['a.js'][0]);
  assert.deepEqual(res.unproposed, [edited]);
  await propose(id, [{ title: 'Ten', why: 'w', hunks: [edited] }, ...standard(h).slice(1)]);
  await ready(id);
  assert.deepEqual((await judged(id)).Ten, ['approved', []]);
});

test('carry: two identical changes judged differently both come back unjudged', async () => {
  // Invariant: ambiguity is lost, never guessed (attribution-rules): identical content can't say which verdict was whose.
  const id = await fresh();
  w.wt.write('a.js', a40({ 10: 'l10\nX', 30: 'l30\nX' }));
  const h = (await roundHunks(id))['a.js'];
  await propose(id, [{ title: 'First', why: 'w', hunks: [h[0]] }, { title: 'Second', why: 'w', hunks: [h[1]] }]);
  await ready(id);
  await setVerdict(id, 'p1', 'approved');
  await setVerdict(id, 'p2', 'rejected');
  await reopened(id);
  await ready(id);
  assert.deepEqual(await judged(id), { First: ['proposed', []], Second: ['proposed', []] });
});

test('carry: an approved file too large to diff, rewritten after the reopen, comes back unjudged', async () => {
  // Invariant: a changed hunk never keeps a verdict, even when its id does not change: an untracked file over
  // MAX_FILE_BYTES is a synthesized file-level hunk whose id hashes only its path and status.
  const id = await fresh();
  const big = (c) => `${c.repeat(MAX_FILE_BYTES + 100_000)}\n`;
  w.wt.write('big.txt', big('a'));
  const before = (await roundHunks(id))['big.txt'];
  await propose(id, [{ title: 'Big', why: 'w', hunks: before }]);
  await ready(id);
  await setVerdict(id, 'p1', 'approved');
  await reopened(id);
  w.wt.write('big.txt', big('b'));
  const after = (await roundHunks(id))['big.txt'];
  assert.deepEqual(after, before, 'the id does not see the rewrite');
  await propose(id, [{ title: 'Big', why: 'w', hunks: after }]);
  await ready(id);
  assert.deepEqual((await judged(id)).Big, ['proposed', []]);
});

test('carry: a second reopen carries the verdicts as they were at that reopen', async () => {
  // Invariant: each ready_round applies its round's latest reopen, never an older one.
  const [id] = await inReview();
  await setVerdict(id, 'p1', 'approved');
  await reopened(id);
  await ready(id);
  await setVerdict(id, 'p1', 'rejected');
  await setVerdict(id, 'p2', 'approved');
  await reopened(id, 'again');
  await ready(id);
  const got = await judged(id);
  assert.deepEqual([got.Ten, got.Thirty], [['rejected', []], ['approved', []]]);
  assert.deepEqual(store.read(id).rounds[0].reopens.map((r) => r.reason), ['the user asked to rename five', 'again']);
});

test('race: a composed submission refuses the reopen, and its delivery settles the round as before', async () => {
  // Invariant: compose first wins; the round stays in review and its prompt settles it.
  const [id] = await inReview();
  const sub = (await composeSubmission(id, { choice: CONTINUE })).submission;
  assert.equal((await reopen(id)).code, 'ROUND_SUBMITTING');
  await recordResult(id, sub.id, { ok: true });
  assert.deepEqual(store.read(id).rounds.map((r) => r.state), ['submitted', 'drafting']);
});

test('race: a reopen first refuses the compose (ROUND_NOT_IN_REVIEW), storing no submission', async () => {
  // Invariant: reopen first wins; nothing the user composes lands on a drafting round.
  const [id] = await inReview();
  await reopened(id);
  assert.equal((await composeSubmission(id, { choice: CONTINUE })).code, 'ROUND_NOT_IN_REVIEW');
  assert.deepEqual(store.read(id).submissions, []);
});

test('race: a compose and a reopen at once: exactly one wins and the store holds that one\'s outcome', async () => {
  // Invariant: both run under the session lock, so the store is either pending-in-review or drafting-with-no-submission.
  const [id] = await inReview();
  const [c, r] = await Promise.all([composeSubmission(id, { choice: CONTINUE }), reopen(id)]);
  const s = store.read(id);
  if (c.ok) {
    assert.equal(r.code, 'ROUND_SUBMITTING');
    assert.deepEqual([s.rounds[0].state, s.submissions.map((x) => x.status)], ['review', ['pending']]);
  } else {
    assert.ok(r.structured, JSON.stringify(r));
    assert.equal(c.code, 'ROUND_NOT_IN_REVIEW');
    assert.deepEqual([s.rounds[0].state, s.submissions], ['drafting', []]);
  }
});

test('threads: a comment written in review rides the re-readied round; one written after the reopen is an update; reopen answers the first', async () => {
  // Invariant: reopen turns no review comment into an update, and leaves no live update; comments while the worker
  // works are updates as in any drafting round.
  const [id] = await inReview();
  const before = (await startThread(id, { anchor: { kind: 'lines', file: 'a.js', startLine: 12 }, body: 'why this?\nmore' })).thread.id;
  const res = await reopened(id);
  assert.deepEqual(res.threads.map((t) => [t.id, t.line]), [[before, 'why this?']]);
  assert.deepEqual(store.read(id).submissions.filter((s) => s.kind === 'update' && LIVE.includes(s.status)), []);
  const after = await startThread(id, { anchor: { kind: 'lines', file: 'a.js', startLine: 3 }, body: 'and here' });
  assert.deepEqual([after.update?.kind, after.update?.recipient], ['update', 'w1']);
  await ready(id);
  const recap = (await previewSubmission(id, { choice: CONTINUE })).recap;
  assert.ok(recap.prompt.threads.some((t) => t.id === before), 'the review comment rides the round');
});

test('the reopen shows in the session detail\'s rounds and, once submitted, in the round\'s History', async () => {
  // Invariant: the user sees each reopen ({at, reason}) on the round, live and frozen alike; the carry stays in the store.
  const [id] = await inReview();
  const res = await reopened(id, 'rename five');
  assert.deepEqual((await getSession(id)).rounds[0].reopens, [{ at: res.reopen.at, reason: 'rename five' }]);
  await ready(id);
  await deliverRound(id);
  assert.deepEqual((await roundHistory(id, 1)).round.reopens, [{ at: res.reopen.at, reason: 'rename five' }]);
});
