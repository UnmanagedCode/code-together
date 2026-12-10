// An empty round: the worker has nothing left to propose, readies the round, and the user commits or finishes from it.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { world, worker } from './_world.js';
import { ok, openPair, reviewRound, world40 } from './_pair.js';
import * as store from '../src/core/store.js';
import { setVerdict } from '../src/proposals.js';
import { composeSubmission, previewSubmission, recordResult } from '../src/submit.js';
import { getSession, roundHistory } from '../src/detail.js';

let w;
afterEach(() => { w?.cleanup(); w = null; });

const CONTINUE = { mode: 'continue', message: null, finish: false };
const COMMIT = { mode: 'commit', message: null, finish: false };

async function deliver(id, choice) {
  const c = await composeSubmission(id, { choice });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal((await recordResult(id, c.submission.id, { ok: true })).ok, true);
  return c.submission;
}

/** The worker stages every proposal of the last submitted round (`git apply --cached` of its patch) and reports it. */
async function stageAll(id) {
  const round = await ok('get_round', { session: id }, worker());
  for (const p of round.proposals) execFileSync('git', ['-C', w.wt.dir, 'apply', '--cached'], { input: p.patch });
  await ok('mark_staged', { session: id, proposals: round.proposals.map((p) => p.id) }, worker());
}

/** Round 1 approved in full and submitted with `choice`, the worker having staged it; round 2 readied empty and in review. */
async function emptyRound(choice) {
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  for (const p of ['p1', 'p2', 'p3', 'p4']) await setVerdict(id, p, 'approved');
  await deliver(id, choice);
  await stageAll(id);
  return id;
}

const readyEmpty = async (id) => ok('ready_round', { session: id }, worker());

test('after a Continue round approved in full, ready_round readies the empty round and the user has the turn', async () => {
  // Invariant: a worker with nothing left can always end its turn; the empty round is the human's, with nothing to judge.
  const id = await emptyRound(CONTINUE);
  const ready = await readyEmpty(id);
  assert.deepEqual(ready.round, { n: 2, state: 'review' });
  const d = await getSession(id);
  assert.equal(d.session.turn, 'human');
  assert.deepEqual([d.proposals, d.userChanges, d.unproposed], [[], [], []]);
});

test('an empty round with staged work commits it: Commit is offered, the prompt carries no step lines, and the commit lands on both rounds', async () => {
  // Invariant: work stranded in Staged by Continue is reachable through Commit from the empty round; its record and History are well-formed.
  const id = await emptyRound(CONTINUE);
  await readyEmpty(id);
  const { recap } = await previewSubmission(id, { choice: COMMIT });
  assert.deepEqual(recap.counts, { approved: 0, approvedEdited: 0, rejected: 0, noVerdict: 0, partial: 0, lost: 0, userChanges: 0 });
  assert.deepEqual([recap.canCommit, recap.blockers], [true, []]);
  assert.ok(recap.staged > 0);
  const sub = await deliver(id, COMMIT);
  assert.doesNotMatch(sub.prompt, /Stage|mark_staged/);
  assert.match(sub.prompt, /^Commit:/m);
  w.wt.git('commit', '-q', '-m', 'All of it');
  const sha = w.wt.git('rev-parse', 'HEAD');
  const done = await ok('mark_committed', { session: id, sha }, worker());
  assert.deepEqual(done.proposals, ['p1', 'p2', 'p3', 'p4']);
  const commit = { sha, subject: 'All of it' };
  assert.deepEqual(store.read(id).rounds.slice(0, 2).map((r) => [r.n, r.commit]), [[1, commit], [2, commit]]);
  const h = await roundHistory(id, 2);
  assert.deepEqual(h.proposals, []);
  assert.deepEqual(h.round.tally, { approved: 0, rejected: 0, noVerdict: 0, partial: 0, edited: 0, userChanges: 0 });
});

test('Finish from an empty round with staged work must commit', async () => {
  // Invariant: Finish with something staged refuses Continue (FINISH_NEEDS_COMMIT) and accepts Commit, ending in `finishing`.
  const id = await emptyRound(CONTINUE);
  await readyEmpty(id);
  assert.equal((await composeSubmission(id, { choice: { ...CONTINUE, finish: true } })).code, 'FINISH_NEEDS_COMMIT');
  await deliver(id, { ...COMMIT, finish: true });
  assert.equal(store.read(id).status, 'finishing');
});

test('after a Commit round approved in full, the empty round can Finish with nothing to commit', async () => {
  // Invariant: once everything is committed Finish is reachable: canCommit is false and Continue + finish composes.
  const id = await emptyRound(COMMIT);
  w.wt.git('commit', '-q', '-m', 'All of it');
  await ok('mark_committed', { session: id, sha: w.wt.git('rev-parse', 'HEAD') }, worker());
  await readyEmpty(id);
  const finish = { ...CONTINUE, finish: true };
  assert.equal((await previewSubmission(id, { choice: finish })).recap.canCommit, false);
  const sub = await deliver(id, finish);
  assert.match(sub.prompt, /^Finish:/m);
  assert.equal(store.read(id).status, 'finishing');
});

test('an empty round still attributes the user\'s review-time edits and hands them to the worker', async () => {
  // Invariant: with no proposals every live hunk is the user's, listed and carried into the prompt.
  const id = await emptyRound(CONTINUE);
  await readyEmpty(id);
  w.wt.write('mine.txt', 'mine\n');
  const d = await getSession(id);
  assert.deepEqual(d.userChanges.map((u) => u.file), ['mine.txt']);
  const sub = await deliver(id, CONTINUE);
  assert.match(sub.prompt, /user's own changes/);
});

test('a Continue round that owns no committed proposal is never stamped with a commit', async () => {
  // Invariant: mark_committed records the commit on the last submitted round only when it chose Commit; an empty Continue round stays uncommitted.
  const id = await emptyRound(CONTINUE);
  await readyEmpty(id);
  await deliver(id, CONTINUE);
  w.wt.git('commit', '-q', '-m', 'All of it');
  const sha = w.wt.git('rev-parse', 'HEAD');
  await ok('mark_committed', { session: id, sha }, worker());
  assert.deepEqual(store.read(id).rounds.slice(0, 2).map((r) => [r.n, r.commit?.sha ?? null]), [[1, sha], [2, null]]);
});
