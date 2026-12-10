// Submitting a round: preview, compose (what it freezes and refuses), the bridge result, and the delivered round's settle.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { world, worker, conductor } from './_world.js';
import { execFileSync } from 'node:child_process';
import { ok, mcp, openPair, reviewRound, roundHunks, threeHunkRound, draft as draftRound, world40, a40 } from './_pair.js';
import { lines } from './_git.js';
import * as store from '../src/core/store.js';
import { getSession, roundHistory } from '../src/detail.js';
import { setAccepted, setVerdict } from '../src/proposals.js';
import { setThreadStatus, startThread } from '../src/threads.js';
import { updateSpec } from '../src/spec.js';
import { changePlaces, checkResend, composeSubmission, judgedApart, previewSubmission, recordResult, MAX_COMMIT_MESSAGE_CHARS } from '../src/submit.js';
import { threadRow } from '../src/threadRows.js';
import { renderPrompt } from '../src/prompt.js';
import { HUMAN } from '../src/actors.js';
import { MAX_BODY_CHARS } from '../src/threads.js';

let w;
afterEach(() => { w?.cleanup(); w = null; });

const CONTINUE = { mode: 'continue', message: null, finish: false };
const COMMIT = (message = null) => ({ mode: 'commit', message, finish: false });

/** The standard round in review (p1 a.js@10, p2 a.js@30, p3 b.js, p4 n.txt). */
async function inReview() {
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  return id;
}

/** Composes and records the submission delivered; answers the submission. */
async function deliver(id, choice, note) {
  const c = await composeSubmission(id, { choice, note });
  assert.equal(c.ok, true, JSON.stringify(c));
  const r = await recordResult(id, c.submission.id, { ok: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.submission;
}

test('preview writes nothing and recaps the round: counts, the user\'s changes, threads to answer, the spec change, and the prompt\'s input with the note\'s predicted thread', async () => {
  // Invariant: preview is a pure read: no submission, no thread, no rev change; its `prompt` renders the round's steps.
  const id = await inReview();
  w.wt.write('a.js', a40({ 10: 'TEN', 30: 'thirty' }));
  w.wt.write('mine.txt', 'mine\n');
  await setVerdict(id, 'p1', 'approved');
  await setVerdict(id, 'p3', 'rejected');
  await startThread(id, { anchor: { kind: 'proposal', proposalId: 'p1' }, body: 'why ten?\nmore' });
  await updateSpec(id, { text: 'spec v2\n', base: 1 }, () => HUMAN);
  const { rev } = store.read(id);
  const got = await previewSubmission(id, { choice: CONTINUE });
  assert.equal(got.ok, true, JSON.stringify(got));
  const { recap } = got;
  assert.deepEqual(recap.counts, { approved: 1, approvedEdited: 1, rejected: 1, noVerdict: 2, partial: 0, lost: 0, userChanges: 1 });
  assert.deepEqual(recap.userChanges, [{ file: 'mine.txt', place: '(new file)' }]);
  assert.deepEqual([recap.threads, recap.spec, recap.staged, recap.canCommit, recap.blockers], [1, { from: 1, to: 2 }, 0, true, []]);
  assert.equal(recap.noteId, 't2');
  const text = renderPrompt({ ...recap.prompt, choice: CONTINUE, note: { id: recap.noteId, body: 'a note' } });
  assert.match(text, /^- Stage \(approved\): p1 "Ten" · a\.js L7-L13 \(with the user's edit\)$/m);
  assert.match(text, /^- \[t1\] on p1: why ten\?$/m);
  assert.match(text, /^Note from the user \[t2\] \(reply on that thread\): a note$/m);
  const s = store.read(id);
  assert.deepEqual([s.rev, s.submissions.length, s.threads.length], [rev, 0, 1]);
});

test('a spec version the conductor writes in the round is its recap\'s spec change and the prompt\'s Spec line; v1 alone is none', async () => {
  // Invariant: a submission's spec change is every version written in its round after v1, whoever wrote it.
  const id = await inReview();
  assert.equal((await previewSubmission(id, { choice: CONTINUE })).recap.spec, null);
  await ok('update_spec', { session: id, spec: 'spec v2\n', base: 1 }, conductor());
  const { recap } = await previewSubmission(id, { choice: CONTINUE });
  assert.deepEqual(recap.spec, { from: 1, to: 2 });
  assert.match(renderPrompt({ ...recap.prompt, choice: CONTINUE, note: null }), /^Spec: changed v1 → v2 \(agreed with the user\); get_round shows the diff\.$/m);
});

test('compose freezes the record, stores the submission pending (held for the conductor: it carries a note and a session thread), and a note becomes a session thread', async () => {
  // Invariant: what the prompt says (verdicts, attribution, the user's changes, the round's threads, choice, spec
  // version, view listings) is frozen at compose; the round stays in review until the result is recorded.
  const id = await inReview();
  w.wt.write('a.js', a40({ 10: 'TEN', 30: 'thirty' }));
  w.wt.write('mine.txt', 'mine\n');
  await setVerdict(id, 'p1', 'approved');
  await setVerdict(id, 'p2', 'rejected');
  const t = (await startThread(id, { anchor: { kind: 'session' }, body: 'q' })).thread.id;
  const res = await composeSubmission(id, { choice: COMMIT('  Ten and thirty  '), note: 'Ship it' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual([res.submission.id, res.submission.round, res.submission.recipient, res.submission.status], ['s1', 1, 'c1', 'pending']);
  assert.match(res.submission.text, /^Code Together s-\S+ · round 1 held for you/);
  assert.match(res.submission.prompt, /^Commit: commit the staged set with this message: "Ten and thirty"\. Then mark_committed with the sha\.$/m);
  const s = store.read(id);
  const sub = s.submissions[0];
  assert.deepEqual(sub.frozen.verdicts, { p1: 'approved', p2: 'rejected', p3: null, p4: null });
  assert.deepEqual(sub.frozen.choice, { mode: 'commit', message: 'Ten and thirty', finish: false });
  assert.equal(sub.frozen.specVersion, 1);
  const p1 = sub.frozen.record.proposals.p1;
  assert.deepEqual([p1.verdict, p1.live, p1.edited], ['approved', 'edited', true]);
  assert.deepEqual(p1.regions[0].edit.filter((r) => r.kind !== 'ctx').map((r) => `${r.kind} ${r.text}`), ['del ten', 'add TEN']);
  assert.deepEqual(sub.frozen.record.userChanges.map((h) => h.file), ['mine.txt']);
  const note = s.threads.find((x) => x.messages[0].body === 'Ship it');
  assert.deepEqual([note.anchor, note.openedBy], [{ kind: 'session' }, { kind: 'human' }]);
  assert.deepEqual(sub.frozen.record.threads, [t, note.id]);
  assert.deepEqual(Object.keys(sub.frozen.snapshot.views), ['round', 'staged', 'whole']);
  assert.ok(sub.frozen.snapshot.views.round.files.some((f) => f.path === 'mine.txt'));
  assert.equal(s.rounds[0].state, 'review');
  assert.equal((await getSession(id)).session.turn, 'sending');
});

test('a delivered submission settles the round: submitted with its record, the frozen verdicts kept, round 2 drafting, and History reads it after the files change again', async () => {
  // Invariant: delivery moves review → submitted exactly once, adopting what the prompt said; History never re-reads git.
  const id = await inReview();
  w.wt.write('a.js', a40({ 10: 'TEN', 30: 'thirty' }));
  await setVerdict(id, 'p1', 'approved');
  const c = await composeSubmission(id, { choice: CONTINUE });
  await setVerdict(id, 'p2', 'approved'); // after compose: not what the prompt said
  await recordResult(id, c.submission.id, { ok: true });
  const s = store.read(id);
  assert.deepEqual(s.rounds.map((r) => [r.n, r.state]), [[1, 'submitted'], [2, 'drafting']]);
  assert.deepEqual([s.rounds[0].choice, s.rounds[0].specVersion, !!s.rounds[0].submittedAt], [CONTINUE, 1, true]);
  assert.deepEqual(s.rounds[0].record, s.submissions[0].frozen.record);
  assert.deepEqual(s.proposals.map((p) => [p.id, p.verdict?.value ?? null]), [['p1', 'approved'], ['p2', null], ['p3', null], ['p4', null]]);
  const detail = await getSession(id);
  assert.deepEqual([detail.session.turn, detail.session.round, detail.session.lastSubmission.status], ['worker', { n: 2, state: 'drafting' }, 'delivered']);
  assert.deepEqual(detail.rounds.map((r) => [r.n, r.state, r.tally]), [
    [1, 'submitted', { approved: 1, rejected: 0, noVerdict: 3, partial: 0, edited: 1, userChanges: 0 }], [2, 'drafting', null],
  ]);
  assert.equal((await setVerdict(id, 'p1', 'rejected')).code, 'ROUND_NOT_IN_REVIEW');

  w.wt.write('a.js', 'rewritten\n');
  const h = await roundHistory(id, 1);
  assert.equal(h.ok, true);
  const p1 = h.proposals.find((p) => p.id === 'p1');
  assert.deepEqual([p1.state, p1.edited, p1.attribution.live], ['approved', true, 'edited']);
  assert.ok(p1.attribution.regions[0].edit.some((r) => r.kind === 'add' && r.text === 'TEN'));
  assert.equal(h.submission.id, 's1');
  assert.equal((await roundHistory(id, 2)).code, 'ROUND_UNKNOWN');
});

test('a Finish submission opens no next round: the session goes finishing and the turn is done', async () => {
  const id = await inReview();
  await setVerdict(id, 'p1', 'approved');
  await deliver(id, { mode: 'commit', message: 'Land', finish: true });
  const s = store.read(id);
  assert.deepEqual([s.status, s.rounds.length, s.rounds[0].state], ['finishing', 1, 'submitted']);
  assert.equal((await getSession(id)).session.turn, 'done');
  assert.equal((await composeSubmission(id, { choice: CONTINUE })).code, 'ROUND_NOT_IN_REVIEW');
});

test('ENTANGLED_VERDICTS: proposals one edit joined must share a verdict; one verdict for the group submits', async () => {
  // Invariant: a live hunk in two proposals can't be both staged and reverted, so the group gets one verdict.
  const id = await inReview();
  w.wt.write('a.js', a40({ 10: 'ten', 14: 'j', 18: 'j', 22: 'j', 26: 'j', 30: 'thirty' }));
  await setVerdict(id, 'p1', 'approved');
  await setVerdict(id, 'p2', 'rejected');
  const pre = await previewSubmission(id, { choice: CONTINUE });
  assert.deepEqual(pre.recap.blockers.map((b) => [b.code, b.groups]), [['ENTANGLED_VERDICTS', [['p1', 'p2']]]]);
  const refused = await composeSubmission(id, { choice: CONTINUE });
  assert.deepEqual([refused.code, refused.groups], ['ENTANGLED_VERDICTS', [['p1', 'p2']]]);
  assert.equal(store.read(id).submissions.length, 0);
  await setVerdict(id, 'p2', null);
  assert.equal((await composeSubmission(id, { choice: CONTINUE })).code, 'ENTANGLED_VERDICTS', 'no verdict differs from approved');
  await setVerdict(id, 'p2', 'approved');
  assert.equal((await composeSubmission(id, { choice: CONTINUE })).ok, true);
});

test('PROPOSAL_LOST: an approved proposal the user\'s edits have since lost blocks the submission', async () => {
  const id = await inReview();
  await setVerdict(id, 'p3', 'approved');
  w.wt.write('b.js', 'all\nnew\n');
  const pre = await previewSubmission(id, { choice: CONTINUE });
  assert.deepEqual(pre.recap.blockers.map((b) => [b.code, b.proposals]), [['PROPOSAL_LOST', ['p3']]]);
  const refused = await composeSubmission(id, { choice: CONTINUE });
  assert.deepEqual([refused.code, refused.proposals], ['PROPOSAL_LOST', ['p3']]);
  await setVerdict(id, 'p3', 'rejected');
  assert.equal((await composeSubmission(id, { choice: CONTINUE })).ok, true);
});

test('FINISH_NEEDS_COMMIT: finishing with Continue is refused while anything is approved or staged', async () => {
  // Invariant: finishing lands the worktree, so whatever is approved or already staged must be committed first.
  const id = await inReview();
  const finish = { mode: 'continue', message: null, finish: true };
  assert.deepEqual((await previewSubmission(id, { choice: finish })).recap.blockers, []);
  await setVerdict(id, 'p1', 'approved');
  assert.equal((await previewSubmission(id, { choice: finish })).recap.canCommit, true);
  assert.equal((await composeSubmission(id, { choice: finish })).code, 'FINISH_NEEDS_COMMIT');
  await setVerdict(id, 'p1', null);
  w.wt.git('add', 'b.js'); // staged by hand: Staged is not empty
  assert.equal((await composeSubmission(id, { choice: finish })).code, 'FINISH_NEEDS_COMMIT');
  w.wt.git('reset', '-q', 'b.js');
  assert.equal((await composeSubmission(id, { choice: finish })).ok, true);
});

test('a failed send is recorded with its bridge code; a new compose supersedes it; only pending or failed take a result', async () => {
  // Invariant: the last submission is the live one; results are accepted once, with cc's bridge codes only.
  const id = await inReview();
  const first = (await composeSubmission(id, { choice: CONTINUE })).submission;
  assert.equal((await recordResult(id, first.id, { ok: false, code: 'NOPE' })).code, 'INVALID_ARGUMENT');
  assert.equal((await recordResult(id, first.id, { ok: 'yes' })).code, 'INVALID_ARGUMENT');
  assert.equal((await recordResult(id, 's9', { ok: true })).code, 'SUBMISSION_UNKNOWN');
  for (const code of ['VIEW_ONLY', 'SESSION_NOT_READY']) {
    const failed = await recordResult(id, first.id, { ok: false, code });
    assert.deepEqual([failed.submission.status, failed.submission.code], ['failed', code]);
  }
  let d = await getSession(id);
  assert.deepEqual([d.session.turn, d.session.lastSubmission], ['sending', { id: 's1', round: 1, status: 'failed', code: 'SESSION_NOT_READY' }]);
  assert.equal(d.session.round.state, 'review');
  const second = (await composeSubmission(id, { choice: CONTINUE })).submission;
  assert.equal(store.read(id).submissions[0].status, 'superseded');
  assert.equal((await recordResult(id, first.id, { ok: true })).code, 'SUBMISSION_NOT_PENDING');
  await recordResult(id, second.id, { ok: false, code: 'SEND_FAILED' });
  assert.equal((await recordResult(id, second.id, { ok: true })).submission.status, 'delivered', 'a failed one may be re-sent');
  assert.equal((await recordResult(id, second.id, { ok: true })).code, 'SUBMISSION_NOT_PENDING');
  d = await getSession(id);
  assert.deepEqual(d.submissions.map((x) => [x.id, x.status]), [['s1', 'superseded'], ['s2', 'delivered']]);
});

test('compose and preview refuse outside review, on a malformed choice or an oversized note or message; a closed session refuses a result too', async () => {
  w = await world();
  world40(w);
  const id = await openPair();
  assert.equal((await composeSubmission(id, { choice: CONTINUE })).code, 'ROUND_NOT_IN_REVIEW');
  assert.equal((await previewSubmission(id, { choice: CONTINUE })).code, 'ROUND_NOT_IN_REVIEW');
  await reviewRound(w, id);
  for (const choice of [undefined, 'x', { mode: 'push', finish: false }, { mode: 'commit' }, { mode: 'continue', message: 'm', finish: false }, { mode: 'commit', message: 3, finish: false }]) {
    assert.equal((await composeSubmission(id, { choice })).code, 'INVALID_ARGUMENT', JSON.stringify(choice));
  }
  assert.equal((await composeSubmission(id, { choice: CONTINUE, note: 3 })).code, 'INVALID_ARGUMENT');
  assert.equal((await composeSubmission(id, { choice: CONTINUE, note: 'x'.repeat(MAX_BODY_CHARS + 1) })).code, 'BODY_TOO_LARGE');
  assert.equal((await composeSubmission(id, { choice: COMMIT('m'.repeat(MAX_COMMIT_MESSAGE_CHARS + 1)) })).code, 'BODY_TOO_LARGE');
  const sub = (await composeSubmission(id, { choice: CONTINUE, note: '   ' })).submission;
  assert.equal(store.read(id).threads.length, 0, 'a blank note opens no thread');
  await ok('close_session', { session: id, outcome: 'abandoned' }, conductor());
  assert.equal((await recordResult(id, sub.id, { ok: true })).code, 'SESSION_CLOSED');
  assert.equal((await composeSubmission(id, { choice: CONTINUE })).code, 'SESSION_CLOSED');
});

test('get_round defaults to the last submitted round while the next one drafts, then to the current one once it is readied', async () => {
  // Invariant: the worker reading get_round after a submission gets the round it must act on.
  const id = await inReview();
  assert.equal((await ok('get_round', { session: id }, worker())).round.n, 1);
  await setVerdict(id, 'p1', 'approved');
  await deliver(id, CONTINUE);
  const got = await ok('get_round', { session: id }, worker());
  assert.deepEqual([got.round.n, got.round.state, got.round.choice], [1, 'submitted', CONTINUE]);
  // Round 2: the worker stages p1, reverts the rest and drafts anew.
  w.wt.git('add', 'a.js');
  w.wt.git('checkout', '--', 'b.js');
  w.wt.remove('n.txt');
  w.wt.write('b.js', lines(10, 'b').replace('b2\n', 'two\n'));
  const h = (await ok('get_session', { session: id }, worker())).views.round.files.flatMap((f) => f.hunkIds);
  await ok('propose', { session: id, proposals: [{ title: 'Two', why: 'w', hunks: h }] }, worker());
  assert.equal((await ok('get_round', { session: id }, worker())).round.n, 1, 'still the submitted round while drafting');
  await ok('ready_round', { session: id }, worker());
  assert.deepEqual((await ok('get_round', { session: id }, worker())).round, { n: 2, state: 'review', choice: null, specVersion: null });
  assert.equal((await mcp('get_round', { session: id, round: 3 }, worker())).code, 'ROUND_UNKNOWN');
});

test('the preview\'s prompt input, rendered with the dialog\'s message and note, is exactly what compose sends', async () => {
  // Invariant: the UI renders the prompt preview from `recap.prompt` with the shared renderPrompt (no preview per
  // keystroke), so that input must carry everything compose renders: the message and note trimmed as compose trims them.
  const id = await inReview();
  w.wt.write('a.js', a40({ 10: 'TEN', 30: 'thirty' }));
  await setVerdict(id, 'p1', 'approved');
  await startThread(id, { anchor: { kind: 'lines', file: 'a.js', startLine: 20, endLine: 20 }, body: 'line twenty?' });
  const { recap } = await previewSubmission(id, { choice: { mode: 'commit', message: null, finish: true } });
  const shown = renderPrompt({ ...recap.prompt, choice: { mode: 'commit', message: 'Ship it', finish: true }, note: { id: recap.noteId, body: 'thanks' } });
  const { submission } = await composeSubmission(id, { choice: { mode: 'commit', message: '  Ship it ', finish: true }, note: ' thanks\n' });
  assert.equal(submission.prompt, shown);
});

test('preview persists no thread follow: a line thread the user\'s edit moved stays stored where it was', async () => {
  // Invariant: preview runs without the read path's persist, so it writes nothing at all (no rev bump, no event).
  const id = await inReview();
  await startThread(id, { anchor: { kind: 'lines', file: 'a.js', startLine: 20, endLine: 20 }, body: 'here' });
  const before = store.read(id);
  w.wt.write('a.js', a40({ 1: 'one\nzero', 10: 'ten', 30: 'thirty' }));
  assert.equal((await previewSubmission(id, { choice: CONTINUE })).ok, true);
  const after = store.read(id);
  assert.deepEqual([after.rev, after.threads[0].anchor.startLine], [before.rev, 20]);
});

test('a failed or pending submission may be re-sent only while the Round view is as it was composed: else ROUND_MOVED', async () => {
  // Invariant: a re-send never carries changes its frozen record does not show; recording a delivery is never refused for it.
  const id = await inReview();
  const sub = (await composeSubmission(id, { choice: COMMIT('m') })).submission;
  assert.deepEqual((await checkResend(id, sub.id)).submission.id, sub.id, 'pending, nothing moved');
  await recordResult(id, sub.id, { ok: false, code: 'SEND_FAILED' });
  assert.equal((await checkResend(id, sub.id)).ok, true, 'failed, nothing moved');
  w.wt.write('a.js', a40({ 10: 'ten', 12: 'more', 30: 'thirty' }));
  const moved = await checkResend(id, sub.id);
  assert.deepEqual([moved.code, moved.choice], ['ROUND_MOVED', { mode: 'commit', message: 'm', finish: false }]);
  assert.equal(store.read(id).submissions[0].status, 'failed', 'the check writes nothing');
  assert.equal((await checkResend(id, 's9')).code, 'SUBMISSION_UNKNOWN');
  assert.equal((await recordResult(id, sub.id, { ok: true })).submission.status, 'delivered', 'a delivery already made is still recorded');
  assert.equal((await checkResend(id, sub.id)).code, 'SUBMISSION_NOT_PENDING');
});

test('the user\'s changes are placed without spreading their lines into Math.min/max: a 200k-line hunk is fine', () => {
  // Invariant: changePlaces' span is a loop, so a regenerated large file cannot overflow the stack (and 500 the dialog).
  const n = 200_000;
  const hunk = { file: 'big.txt', fileStatus: 'modified', kind: 'text', newStart: 1, lines: Array.from({ length: n }, () => ({ t: 'add', text: 'x' })) };
  assert.deepEqual(changePlaces([hunk]), [{ file: 'big.txt', place: `L1-L${n}` }]);
});

test('the preview lists every open thread of the session, outdated ones included and resolved ones left out, as thread rows', async () => {
  // Invariant: Finish's warning lists exactly what is still open, whatever round it was written in.
  const id = await inReview();
  const line = (await startThread(id, { anchor: { kind: 'lines', file: 'a.js', startLine: 12 }, body: 'from round 1' })).thread.id;
  for (const p of ['p1', 'p2', 'p3', 'p4']) await setVerdict(id, p, 'approved');
  await deliver(id, CONTINUE);
  const round = await ok('get_round', { session: id }, worker());
  for (const p of round.proposals) execFileSync('git', ['-C', w.wt.dir, 'apply', '--cached'], { input: p.patch });
  await ok('mark_staged', { session: id, proposals: round.proposals.map((p) => p.id) }, worker());
  await ok('ready_round', { session: id }, worker());
  const session = (await startThread(id, { anchor: { kind: 'session' }, body: 'still open\nmore' })).thread.id;
  const resolved = (await startThread(id, { anchor: { kind: 'session' }, body: 'settled' })).thread.id;
  await setThreadStatus(id, resolved, { status: 'resolved' });
  const spec = (await startThread(id, { anchor: { kind: 'spec', version: 1, startLine: 3 }, body: 'on the spec' })).thread.id;
  await ok('update_spec', { session: id, spec: '# Other\n', base: 1 }, conductor());
  const { recap } = await previewSubmission(id, { choice: { ...CONTINUE, finish: true } });
  const stored = store.read(id).threads;
  assert.deepEqual(recap.openThreads, [line, session, spec].map((tid) => threadRow(stored.find((t) => t.id === tid))));
  assert.deepEqual(recap.openThreads.map((t) => [t.id, t.outdated, t.line]), [[line, false, 'from round 1'], [session, false, 'still open'], [spec, true, 'on the spec']]);
});

/** A round in review whose p1 "Three" has three hunks (a.js@10, a.js@30, b.js@5), p2 n.txt; answers the session and hunk ids. */
async function threeInReview() {
  w = await world();
  world40(w);
  const id = await openPair();
  const h = await threeHunkRound(w, id);
  return { id, h, h10: h['a.js'][0], h30: h['a.js'][1], b5: h['b.js'][0] };
}

test('a partly accepted proposal counts as partial only, makes Commit possible, and its accepts are frozen at compose and adopted on delivery', async () => {
  // Invariant: the accepts the prompt speaks of are the ones frozen at compose (record, `frozen.accepted`, the prompt
  // input's region flags); delivery adopts them even when they changed after compose; the tally counts the proposal partial.
  const { id, h10, h30, b5 } = await threeInReview();
  await setAccepted(id, 'p1', { hunks: [h10, b5], accepted: true });
  const finish = { mode: 'continue', message: null, finish: true };
  const pre = (await previewSubmission(id, { choice: CONTINUE })).recap;
  assert.deepEqual(pre.counts, { approved: 0, approvedEdited: 0, rejected: 0, noVerdict: 1, partial: 1, lost: 0, userChanges: 0 });
  assert.equal(pre.canCommit, true, 'accepted hunks get staged: Commit is possible');
  assert.deepEqual((await previewSubmission(id, { choice: finish })).recap.blockers.map((b) => b.code), ['FINISH_NEEDS_COMMIT']);
  const p1 = pre.prompt.proposals.find((x) => x.id === 'p1');
  assert.deepEqual(p1.regions.map((g) => [g.file, g.accepted, g.edited]), [['a.js', true, false], ['a.js', false, false], ['b.js', true, false]]);
  await setVerdict(id, 'p1', 'rejected');
  assert.deepEqual((await previewSubmission(id, { choice: CONTINUE })).recap.counts, { approved: 0, approvedEdited: 0, rejected: 0, noVerdict: 1, partial: 1, lost: 0, userChanges: 0 }, 'rest rejected: still partial only');

  const c = await composeSubmission(id, { choice: CONTINUE });
  assert.equal(c.ok, true, JSON.stringify(c));
  const { frozen } = store.read(id).submissions[0];
  assert.deepEqual(frozen.accepted, { p1: [h10, b5], p2: [] });
  assert.deepEqual([frozen.record.proposals.p1.verdict, frozen.record.proposals.p1.accepted], ['rejected', [h10, b5]]);
  assert.deepEqual(frozen.record.proposals.p1.regions.map((g) => g.liveHunkIds), [[h10], [h30], [b5]]);
  await setAccepted(id, 'p1', { hunks: [b5], accepted: false }); // after compose: not what the prompt said
  await recordResult(id, c.submission.id, { ok: true });
  const p = store.read(id).proposals.find((x) => x.id === 'p1');
  assert.deepEqual([p.verdict?.value, p.accepted], ['rejected', [h10, b5]]);
  assert.deepEqual((await getSession(id)).rounds[0].tally, { approved: 0, rejected: 0, noVerdict: 1, partial: 1, edited: 0, userChanges: 0 });
});

test('entangled verdicts are judged hunk by hunk: an accepted region and its partner\'s unjudged one block, both approved submit', async () => {
  // Invariant: every region holding one live hunk, across proposals, must share one effective verdict; only the
  // regions holding the joined hunk count, so a partner may approve while the other proposal accepts that hunk alone.
  w = await world();
  world40(w);
  const id = await openPair();
  draftRound(w.wt);
  const h = await roundHunks(id);
  await ok('propose', { session: id, proposals: [{ title: 'Ten and five', why: 'w', hunks: [h['a.js'][0], ...h['b.js']] }, { title: 'Thirty', why: 'w', hunks: [h['a.js'][1]] }, { title: 'New', why: 'w', hunks: h['n.txt'] }] }, worker());
  await ok('ready_round', { session: id }, worker());
  w.wt.write('a.js', a40({ 10: 'ten', 14: 'j', 18: 'j', 22: 'j', 26: 'j', 30: 'thirty' }));
  await setAccepted(id, 'p1', { hunks: [h['a.js'][0]], accepted: true });
  const pre = await previewSubmission(id, { choice: CONTINUE });
  assert.deepEqual(pre.recap.blockers.map((b) => [b.code, b.groups]), [['ENTANGLED_VERDICTS', [['p1', 'p2']]]]);
  await setVerdict(id, 'p2', 'approved');
  assert.deepEqual((await previewSubmission(id, { choice: CONTINUE })).recap.blockers, [], 'p1\'s b.js region stays unjudged');
  assert.equal((await composeSubmission(id, { choice: CONTINUE })).ok, true);
});

test('JOINED_HUNKS: an edit joining an accepted and an unaccepted hunk of one proposal blocks until both are accepted or neither', async () => {
  // Invariant: one live hunk is staged whole or not at all, so the regions of one proposal holding it share their accept.
  const { id, h10, h30 } = await threeInReview();
  w.wt.write('a.js', a40({ 10: 'ten', 14: 'j', 18: 'j', 22: 'j', 26: 'j', 30: 'thirty' }));
  await setAccepted(id, 'p1', { hunks: [h10], accepted: true });
  const pre = await previewSubmission(id, { choice: CONTINUE });
  assert.deepEqual(pre.recap.blockers.map((b) => [b.code, b.proposals]), [['JOINED_HUNKS', ['p1']]]);
  const refused = await composeSubmission(id, { choice: CONTINUE });
  assert.deepEqual([refused.code, refused.proposals], ['JOINED_HUNKS', ['p1']]);
  await setAccepted(id, 'p1', { hunks: [h30], accepted: true });
  assert.equal((await composeSubmission(id, { choice: CONTINUE })).ok, true);
});

test('PROPOSAL_LOST covers a partly accepted proposal lost after the accept: rejecting the rest keeps it blocked, un-accepting frees it', async () => {
  // Invariant: no hunk of a lost proposal is staged, whether approved whole or accepted one by one.
  const { id, b5 } = await threeInReview();
  await setAccepted(id, 'p1', { hunks: [b5], accepted: true });
  w.wt.write('a.js', a40({ ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => [5 + i, `gone ${i}`])), 30: 'thirty' }));
  assert.deepEqual((await previewSubmission(id, { choice: CONTINUE })).recap.blockers.map((b) => [b.code, b.proposals]), [['PROPOSAL_LOST', ['p1']]]);
  await setVerdict(id, 'p1', 'rejected');
  assert.equal((await composeSubmission(id, { choice: CONTINUE })).code, 'PROPOSAL_LOST');
  await setAccepted(id, 'p1', { hunks: [b5], accepted: false });
  assert.equal((await composeSubmission(id, { choice: CONTINUE })).ok, true);
});

// A proposal as judgedApart reads it: each region's frozen hunk id (`r<id>`) and the live hunks it holds.
const judgedOf = (id, verdict, live) => ({ id, verdict, accepted: [], regions: [{ hunkId: `r${id}`, liveHunkIds: live }] });

test('judgedApart: a chain of entangled proposals is one group however its members are placed', () => {
  // Invariant: proposals linked through shared live hunks form one ENTANGLED_VERDICTS group, whichever member the
  // traversal starts from: here the chain p1–p2–p3 is placed p1, p3, p2, so p2 (the middle) is no hunk's first holder
  // and p3 is reachable from p1 only through an edge back from a later holder.
  const ps = [judgedOf('p1', 'approved', ['h12']), judgedOf('p3', 'approved', ['h23']), judgedOf('p2', 'rejected', ['h12', 'h23'])];
  assert.deepEqual(judgedApart(ps), { torn: [['p1', 'p2', 'p3']], joined: [] });
});

test('judgedApart: one live hunk three proposals hold makes one group of all three', () => {
  // Invariant: every holder of a shared live hunk joins its group, not only the first two.
  const ps = [judgedOf('p2', 'approved', ['h']), judgedOf('p1', 'rejected', ['h']), judgedOf('p3', 'approved', ['h'])];
  assert.deepEqual(judgedApart(ps), { torn: [['p1', 'p2', 'p3']], joined: [] });
});
