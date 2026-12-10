// The worker's side of a submitted round: get_round's patches (applied with real git), mark_staged and mark_committed.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { world, worker } from './_world.js';
import { ok, mcp, openPair, reviewRound, roundHunks, threeHunkRound, world40, a40 } from './_pair.js';
import * as store from '../src/core/store.js';
import { setAccepted, setVerdict } from '../src/proposals.js';
import { composeSubmission, recordResult } from '../src/submit.js';
import { getSession } from '../src/detail.js';

let w;
afterEach(() => { w?.cleanup(); w = null; });

/** Applies `patch` in the worktree with `git apply` and `args` (`--cached` stages it, `-R` reverts it). */
const apply = (patch, ...args) => execFileSync('git', ['-C', w.wt.dir, 'apply', ...args], { input: patch });

async function deliver(id, choice = { mode: 'continue', message: null, finish: false }) {
  const c = await composeSubmission(id, { choice });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal((await recordResult(id, c.submission.id, { ok: true })).ok, true);
}

/** Round 1 submitted: p1 (a.js@10, edited by the user) and p4 (n.txt) approved, p2 (a.js@30) rejected, p3 (b.js) without a verdict. */
async function submitted() {
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  w.wt.write('a.js', a40({ 10: 'TEN', 11: 'eleven', 30: 'thirty' }));
  await setVerdict(id, 'p1', 'approved');
  await setVerdict(id, 'p2', 'rejected');
  await setVerdict(id, 'p4', 'approved');
  await deliver(id);
  const round = await ok('get_round', { session: id }, worker());
  return { id, patch: Object.fromEntries(round.proposals.map((p) => [p.id, p.patch])), round };
}

test('get_round patches stage exactly what the user approved, their edit included, and revert what they rejected', async () => {
  // Invariant: `git apply --cached` of an approved proposal's patch stages its region as the user left it; `git apply -R`
  // of a rejected one restores the index's lines; the plugin applies nothing itself.
  const { id, patch, round } = await submitted();
  assert.equal(round.round.state, 'submitted');
  assert.ok(Object.values(patch).every((p) => typeof p === 'string'), 'every live proposal has a patch');
  apply(patch.p1, '--cached');
  apply(patch.p4, '--cached');
  apply(patch.p2, '-R');
  const staged = w.wt.git('diff', '--cached', '--no-color', '-U0');
  assert.match(staged, /^\+TEN$/m);
  assert.match(staged, /^\+eleven$/m);
  assert.match(staged, /^\+new$/m);
  assert.doesNotMatch(staged, /thirty|five/);
  assert.equal(fs.readFileSync(path.join(w.wt.dir, 'a.js'), 'utf8'), a40({ 10: 'TEN', 11: 'eleven' }), 'p2 reverted in the working tree');
  const after = await ok('get_round', { session: id, round: 1 }, worker());
  assert.deepEqual(after.proposals.map((p) => [p.id, p.patch === null]), [['p1', true], ['p2', true], ['p3', false], ['p4', true]], 'nothing of a staged or reverted proposal is left to patch');
});

test('mark_staged takes approved proposals of the last submitted round whose changes have left the Round view', async () => {
  // Invariant: the plugin records `staged` only for what the record approved and the checkout shows staged.
  const { id, patch } = await submitted();
  const call = (proposals) => mcp('mark_staged', { session: id, proposals }, worker());
  const unknown = await call(['p1', 'p9']);
  assert.deepEqual([unknown.code, unknown.details], ['PROPOSAL_UNKNOWN', { proposals: ['p9'] }]);
  const rejected = await call(['p1', 'p2', 'p3']);
  assert.deepEqual([rejected.code, rejected.details], ['NOT_APPROVED', { proposals: ['p2', 'p3'] }]);
  const still = await call(['p1', 'p4']);
  assert.equal(still.code, 'STILL_UNSTAGED');
  assert.deepEqual(still.details.proposals.map((x) => x.id), ['p1', 'p4']);
  apply(patch.p1, '--cached');
  const half = await call(['p1', 'p4']);
  assert.deepEqual([half.code, half.details.proposals.map((x) => x.id)], ['STILL_UNSTAGED', ['p4']], 'the edited p1 is staged, p4 not yet');
  apply(patch.p4, '--cached');
  assert.deepEqual((await ok('mark_staged', { session: id, proposals: ['p1', 'p4'] }, worker())).proposals, [{ id: 'p1', state: 'staged' }, { id: 'p4', state: 'staged' }]);
  const { rev } = store.read(id);
  await ok('mark_staged', { session: id, proposals: ['p1'] }, worker());
  assert.equal(store.read(id).rev, rev, 'marking a staged proposal again writes nothing');
  assert.equal(store.read(id).proposals.find((p) => p.id === 'p1').outcome.value, 'staged');
  for (const bad of [[], 'p1', [1]]) assert.equal((await call(bad)).code, 'INVALID_ARGUMENT');
  assert.match((await mcp('mark_staged', { session: id, proposals: ['p1'] }, worker(), 'text')).text, /^marked p1 staged$/);
});

test('mark_staged refuses approved lines the worker re-typed in the working tree and staged, until the approved lines are back and staged', async () => {
  // Invariant: a proposal is marked staged only when its working-tree region reads as the record approved it (the user's
  // edit included, and an unedited region too) and nothing of it is left unstaged. Reverting a rejected neighbour in the
  // same file is not drift.
  const { id, patch } = await submitted();
  apply(patch.p2, '-R');
  w.wt.write('a.js', a40({ 10: 'Ten again', 11: 'eleven' }));
  w.wt.write('n.txt', 'new!\n');
  w.wt.git('add', '--', 'a.js', 'n.txt');
  assert.equal(w.wt.git('diff', '--name-only'), 'b.js', 'index and working tree agree for p1 and p4 (only p3\'s file differs): STILL_UNSTAGED alone would pass');
  const { rev } = store.read(id);
  const drift = await mcp('mark_staged', { session: id, proposals: ['p1', 'p4'] }, worker());
  assert.equal(drift.code, 'NOT_AS_APPROVED');
  assert.deepEqual(drift.details.proposals, [
    { id: 'p1', regions: [{ file: 'a.js', approved: a40({ 10: 'TEN', 11: 'eleven' }).split('\n').slice(6, 13) }] },
    { id: 'p4', regions: [{ file: 'n.txt', approved: ['new'] }] },
  ]);
  assert.equal(store.read(id).rev, rev, 'a refusal writes nothing');
  w.wt.write('a.js', a40({ 10: 'TEN', 11: 'eleven' }));
  w.wt.write('n.txt', 'new\n');
  const still = await mcp('mark_staged', { session: id, proposals: ['p1', 'p4'] }, worker());
  assert.deepEqual([still.code, still.details.proposals.map((x) => x.id)], ['STILL_UNSTAGED', ['p1', 'p4']], 'the index still holds the re-typed lines');
  const round = await ok('get_round', { session: id }, worker());
  for (const p of round.proposals.filter((x) => ['p1', 'p4'].includes(x.id))) apply(p.patch, '--cached');
  assert.deepEqual((await ok('mark_staged', { session: id, proposals: ['p1', 'p4'] }, worker())).proposals, [{ id: 'p1', state: 'staged' }, { id: 'p4', state: 'staged' }]);
  assert.equal(w.wt.git('show', ':a.js'), a40({ 10: 'TEN', 11: 'eleven' }).trimEnd());
});

test('a re-typed patch staged with git apply --cached is refused STILL_UNSTAGED, and get_round\'s patch then stages the approved lines', async () => {
  // Invariant: drift in the index alone never marks staged: the working tree still holds the approved lines, and
  // get_round's patch carries the index back to them.
  const { id, patch } = await submitted();
  apply(patch.p1.replace(/^\+TEN$/m, '+Ten (retyped)'), '--cached');
  const still = await mcp('mark_staged', { session: id, proposals: ['p1'] }, worker());
  assert.deepEqual([still.code, still.details.proposals.map((x) => x.id)], ['STILL_UNSTAGED', ['p1']]);
  const round = await ok('get_round', { session: id }, worker());
  apply(round.proposals.find((p) => p.id === 'p1').patch, '--cached');
  assert.deepEqual((await ok('mark_staged', { session: id, proposals: ['p1'] }, worker())).proposals, [{ id: 'p1', state: 'staged' }]);
  assert.equal(w.wt.git('show', ':a.js'), a40({ 10: 'TEN', 11: 'eleven' }).trimEnd());
});

test('mark_staged refuses a region whose context the worker destroyed and staged, which STILL_UNSTAGED alone lets through', async () => {
  // Invariant: a region whose context was destroyed (here its file deleted and the deletion staged) never passes as
  // staged: it has no live hunk left, so STILL_UNSTAGED alone would let it through.
  const { id } = await submitted();
  w.wt.git('rm', '-q', '-f', 'a.js');
  assert.equal(w.wt.git('diff', '--name-only'), 'b.js', 'nothing of a.js is left between the index and the working tree');
  const { rev } = store.read(id);
  const lost = await mcp('mark_staged', { session: id, proposals: ['p1'] }, worker());
  assert.equal(lost.code, 'NOT_AS_APPROVED');
  assert.deepEqual(lost.details.proposals, [{ id: 'p1', regions: [{ file: 'a.js', approved: a40({ 10: 'TEN', 11: 'eleven' }).split('\n').slice(6, 13) }] }]);
  assert.equal(store.read(id).rev, rev, 'a refusal writes nothing');
});

test('mark_committed marks every staged proposal committed in a commit of the session and records it on the round', async () => {
  // Invariant: a commit is recorded only when something was marked staged and the sha is on the session's branch.
  const { id, patch } = await submitted();
  assert.equal((await mcp('mark_committed', { session: id, sha: 'abcdef0' }, worker())).code, 'NOTHING_STAGED');
  apply(patch.p1, '--cached');
  apply(patch.p4, '--cached');
  await ok('mark_staged', { session: id, proposals: ['p1', 'p4'] }, worker());
  const unrelated = w.repo.git('rev-parse', 'main');
  for (const sha of ['abcdef0', unrelated, 'abc']) assert.equal((await mcp('mark_committed', { session: id, sha }, worker())).code, 'COMMIT_NOT_IN_SESSION', sha);
  w.wt.git('commit', '-q', '-m', 'Ten and new');
  const sha = w.wt.git('rev-parse', 'HEAD');
  const done = await ok('mark_committed', { session: id, sha: sha.slice(0, 9) }, worker());
  assert.deepEqual(done, { commit: { sha, subject: 'Ten and new' }, proposals: ['p1', 'p4'] });
  const s = store.read(id);
  assert.deepEqual(s.proposals.map((p) => [p.id, p.outcome?.value ?? null, p.outcome?.sha ?? null]), [['p1', 'committed', sha], ['p2', null, null], ['p3', null, null], ['p4', 'committed', sha]]);
  assert.deepEqual(s.rounds[0].commit, { sha, subject: 'Ten and new' });
  assert.equal((await mcp('mark_committed', { session: id, sha }, worker())).code, 'NOTHING_STAGED');
  const detail = await getSession(id);
  assert.deepEqual(detail.rounds[0].commit, { sha, subject: 'Ten and new' });
  assert.deepEqual(detail.views.whole.commits.map((c) => c.sha), [sha]);
});

test('patches carry new, deleted, executable, no-newline and oddly named files, and every one applies', async () => {
  // Invariant: `patchOf` writes headers git apply accepts for each kind of file the Round view lists; file-level
  // changes have no patch.
  w = await world();
  w.repo.commit({ 'gone.txt': 'g1\ng2\n', 'noeol.txt': 'a\nb', 'sp ace.txt': 'x\n', 'é.txt': 'e\n', 'bin.dat': Buffer.from([0, 1, 2]) }, 'odd');
  w.wt.git('merge', '-q', '--ff-only', 'main');
  const id = await openPair();
  w.wt.remove('gone.txt');
  w.wt.write('noeol.txt', 'a\nB');
  w.wt.write('sp ace.txt', 'y\n');
  w.wt.write('é.txt', 'E\n');
  w.wt.write('run.sh', '#!/bin/sh\necho hi\n');
  fs.chmodSync(path.join(w.wt.dir, 'run.sh'), 0o755);
  w.wt.write('bin.dat', Buffer.from([0, 9, 2]));
  const h = await roundHunks(id);
  const files = Object.keys(h).sort();
  assert.deepEqual(files, ['bin.dat', 'gone.txt', 'noeol.txt', 'run.sh', 'sp ace.txt', 'é.txt']);
  await ok('propose', { session: id, proposals: files.map((f) => ({ title: f, why: 'w', hunks: h[f] })) }, worker());
  await ok('ready_round', { session: id }, worker());
  for (const pid of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']) await setVerdict(id, pid, 'approved');
  await deliver(id);
  const round = await ok('get_round', { session: id }, worker());
  const byTitle = Object.fromEntries(round.proposals.map((p) => [p.title, p.patch]));
  assert.equal(byTitle['bin.dat'], null, 'a binary change has no patch');
  assert.match(byTitle['run.sh'], /^new file mode 100755$/m);
  assert.match(byTitle['gone.txt'], /^deleted file mode 100644$/m);
  assert.match(byTitle['noeol.txt'], /^\\ No newline at end of file$/m);
  for (const f of files.filter((x) => x !== 'bin.dat')) apply(byTitle[f], '--cached');
  w.wt.git('add', '--', 'bin.dat');
  assert.equal(w.wt.git('diff', '--name-only'), '', 'every change staged: nothing left between the index and the working tree');
  assert.equal(w.wt.git('status', '--porcelain', '--untracked-files=all'), [
    'M  bin.dat', 'D  gone.txt', 'M  noeol.txt', 'A  run.sh', 'M  "sp ace.txt"', 'M  "\\303\\251.txt"',
  ].join('\n'));
  assert.equal(w.wt.git('ls-files', '-s', 'run.sh').split(' ')[0], '100755');
  // Invariant: exactly applied patches of every file kind pass mark_staged; a file-level change has no lines to compare.
  const all = round.proposals.map((p) => p.id);
  assert.deepEqual((await ok('mark_staged', { session: id, proposals: all }, worker())).proposals.map((p) => p.state), all.map(() => 'staged'));
  // Reverting the same patches restores the index's side in the working tree.
  w.wt.git('reset', '-q');
  for (const f of ['noeol.txt', 'sp ace.txt', 'é.txt']) apply(byTitle[f], '-R');
  assert.equal(fs.readFileSync(path.join(w.wt.dir, 'noeol.txt'), 'utf8'), 'a\nb');
  assert.equal(fs.readFileSync(path.join(w.wt.dir, 'sp ace.txt'), 'utf8'), 'x\n');
});

/**
 * Round 1 with an entangled pair: hunks at a.js 5/15/25/35, p1 = [5, 25], p2 = [15, 35]; the user's edit of line 10
 * joins the hunks at 5 and 15 into one live hunk. Both proposals get `verdict`, the round is delivered, and its patches
 * come back by proposal id.
 */
async function entangled(verdict) {
  w = await world();
  world40(w);
  const id = await openPair();
  w.wt.write('a.js', a40({ 5: 'five', 15: 'fifteen', 25: 'twentyfive', 35: 'thirtyfive' }));
  const [h5, h15, h25, h35] = (await roundHunks(id))['a.js'];
  await ok('propose', { session: id, proposals: [{ title: 'Odd', why: 'o', hunks: [h5, h25] }, { title: 'Even', why: 'e', hunks: [h15, h35] }] }, worker());
  await ok('ready_round', { session: id }, worker());
  w.wt.write('a.js', a40({ 5: 'five', 10: 'TEN', 15: 'fifteen', 25: 'twentyfive', 35: 'thirtyfive' }));
  const { proposals } = await getSession(id);
  assert.deepEqual(proposals.map((p) => p.attribution.entangledWith), [['p2'], ['p1']], 'the edit entangles p1 and p2');
  await setVerdict(id, 'p1', verdict);
  await setVerdict(id, 'p2', verdict);
  await deliver(id);
  const round = await ok('get_round', { session: id }, worker());
  return { id, patch: Object.fromEntries(round.proposals.map((p) => [p.id, p.patch])) };
}

test('an entangled pair\'s patches share no hunk: approved, both apply and stage every change, and both mark staged', async () => {
  // Invariant: each live hunk travels in exactly one member's patch (the shared one in the lowest id's), so applying
  // every approved patch in turn succeeds and leaves nothing of the group in Round; mark_staged checks each member's
  // whole attribution, so the group is staged only once every member's patch is applied.
  const { id, patch } = await entangled('approved');
  const early = await mcp('mark_staged', { session: id, proposals: ['p2'] }, worker());
  assert.equal(early.code, 'STILL_UNSTAGED', 'p2 still has its shared hunk and its own in Round');
  apply(patch.p1, '--cached');
  apply(patch.p2, '--cached');
  assert.equal(w.wt.git('diff', '--no-color'), '', 'nothing of the group is left unstaged');
  assert.equal(w.wt.git('show', ':a.js'), a40({ 5: 'five', 10: 'TEN', 15: 'fifteen', 25: 'twentyfive', 35: 'thirtyfive' }).trimEnd());
  assert.deepEqual((await ok('mark_staged', { session: id, proposals: ['p1', 'p2'] }, worker())).proposals, [{ id: 'p1', state: 'staged' }, { id: 'p2', state: 'staged' }]);
});

test('in a file several approved proposals share, NOT_AS_APPROVED names only the proposal whose region drifted', async () => {
  // Invariant: drift is reported per region and per proposal, with that region's approved lines.
  const { id, patch } = await entangled('approved');
  apply(patch.p1, '--cached');
  apply(patch.p2, '--cached');
  w.wt.write('a.js', a40({ 5: 'five', 10: 'TEN', 15: 'fifteen', 25: 'twenty-five', 35: 'thirtyfive' }));
  w.wt.git('add', 'a.js');
  const { rev } = store.read(id);
  const drift = await mcp('mark_staged', { session: id, proposals: ['p1', 'p2'] }, worker());
  assert.equal(drift.code, 'NOT_AS_APPROVED');
  assert.deepEqual(drift.details.proposals, [{ id: 'p1', regions: [{ file: 'a.js', approved: a40({ 5: 'five', 10: 'TEN', 15: 'fifteen', 25: 'twentyfive', 35: 'thirtyfive' }).split('\n').slice(21, 28) }] }]);
  assert.equal(store.read(id).rev, rev, 'no outcome written');
});

test('an entangled pair\'s patches share no hunk: rejected, both revert and restore the index\'s lines', async () => {
  // Invariant: `git apply -R` of every rejected member's patch in turn succeeds and reverts the whole group, the user's
  // joining edit included.
  const { patch } = await entangled('rejected');
  apply(patch.p1, '-R');
  apply(patch.p2, '-R');
  assert.equal(fs.readFileSync(path.join(w.wt.dir, 'a.js'), 'utf8'), a40());
});

test('a commit holding staged proposals of several rounds is recorded on each of those rounds', async () => {
  // Invariant: mark_committed stamps `commit` on every submitted round owning a proposal it commits, so History shows the
  // commit wherever it shows a Committed card (round 1 Continue, round 2 Finish with Commit).
  const { id, patch } = await submitted();
  apply(patch.p1, '--cached');
  apply(patch.p4, '--cached');
  apply(patch.p2, '-R');
  await ok('mark_staged', { session: id, proposals: ['p1', 'p4'] }, worker());
  // Round 2: p3's b.js change, left without a verdict, proposed again.
  await ok('propose', { session: id, proposals: [{ title: 'Five again', why: 'b five', hunks: (await roundHunks(id))['b.js'] }] }, worker());
  await ok('ready_round', { session: id }, worker());
  await setVerdict(id, 'p5', 'approved');
  await deliver(id, { mode: 'commit', message: null, finish: true });
  const r2 = await ok('get_round', { session: id }, worker());
  assert.equal(r2.round.n, 2);
  apply(r2.proposals.find((p) => p.id === 'p5').patch, '--cached');
  await ok('mark_staged', { session: id, proposals: ['p5'] }, worker());
  w.wt.git('commit', '-q', '-m', 'Both rounds');
  const sha = w.wt.git('rev-parse', 'HEAD');
  await ok('mark_committed', { session: id, sha }, worker());
  const commit = { sha, subject: 'Both rounds' };
  assert.deepEqual(store.read(id).rounds.map((r) => [r.n, r.commit]), [[1, commit], [2, commit]]);
});

/**
 * Round 1 submitted with p1 "Three" (a.js@10 edited by the user to add `eleven`, a.js@30, b.js@5) partly accepted: its
 * a.js@10 and b.js hunks accepted, the rest's verdict `rest`; p2 (n.txt) without a verdict.
 */
async function partlySubmitted(rest) {
  w = await world();
  world40(w);
  const id = await openPair();
  const h = await threeHunkRound(w, id);
  w.wt.write('a.js', a40({ 10: 'ten', 11: 'eleven', 30: 'thirty' }));
  await setAccepted(id, 'p1', { hunks: [h['a.js'][0], ...h['b.js']], accepted: true });
  if (rest) await setVerdict(id, 'p1', rest);
  await deliver(id);
  const round = await ok('get_round', { session: id }, worker());
  return { id, h, p1: round.proposals.find((p) => p.id === 'p1') };
}
const staged = () => w.wt.git('diff', '--cached', '--no-color');

test('a partly accepted proposal\'s acceptedPatch stages its accepted hunks, its restPatch reverts the rest, and the two together are its patch', async () => {
  // Invariant: `acceptedPatch` and `restPatch` split `patch` by region (each live hunk in exactly one), and each
  // applies on its own with real git: the accepted part with --cached (index coordinates), the rest with -R after it
  // (working-tree coordinates); mark_staged then takes the proposal.
  const { id, h, p1 } = await partlySubmitted('rejected');
  assert.deepEqual(p1.accepted, [h['a.js'][0], ...h['b.js']]);
  assert.deepEqual([p1.hunks.map((x) => x.accepted), p1.regions.map((g) => g.accepted)], [[true, false, true], [true, false, true]]);
  assert.match(p1.acceptedPatch, /^\+eleven$/m);
  assert.match(p1.acceptedPatch, /^\+five$/m);
  assert.doesNotMatch(p1.acceptedPatch, /thirty/);
  assert.match(p1.restPatch, /^\+thirty$/m);
  assert.doesNotMatch(p1.restPatch, /ten|five/);

  apply(p1.acceptedPatch, '--cached');
  apply(p1.restPatch, '--cached');
  const both = staged();
  w.wt.git('reset', '-q');
  apply(p1.patch, '--cached');
  assert.equal(staged(), both, 'acceptedPatch then restPatch stage what patch stages');
  w.wt.git('reset', '-q');

  apply(p1.acceptedPatch, '--cached');
  apply(p1.restPatch, '-R');
  assert.match(staged(), /^\+eleven$/m);
  assert.doesNotMatch(staged(), /thirty/);
  assert.equal(fs.readFileSync(path.join(w.wt.dir, 'a.js'), 'utf8'), a40({ 10: 'ten', 11: 'eleven' }), 'the rest reverted in the working tree');
  assert.deepEqual((await ok('mark_staged', { session: id, proposals: ['p1'] }, worker())).proposals, [{ id: 'p1', state: 'staged' }]);
});

test('mark_staged takes a partly accepted proposal once its accepted hunks are staged, the undecided rest still in the Round view (revised or not)', async () => {
  // Invariant: STILL_UNSTAGED and NOT_AS_APPROVED judge the accepted regions only: the rest is the worker's to keep or
  // revise and propose again; a proposal with neither approval nor accepts is NOT_APPROVED.
  const { id, h, p1 } = await partlySubmitted(null);
  assert.equal(p1.restPatch.includes('+thirty'), true);
  const none = await mcp('mark_staged', { session: id, proposals: ['p1', 'p2'] }, worker());
  assert.deepEqual([none.code, none.details], ['NOT_APPROVED', { proposals: ['p2'] }]);
  assert.match(none.error, /approved or partly accepted/);
  const still = await mcp('mark_staged', { session: id, proposals: ['p1'] }, worker());
  assert.equal(still.code, 'STILL_UNSTAGED');
  assert.equal(still.details.proposals[0].hunks.length, 2, 'the accepted hunks only');
  assert.ok(!still.details.proposals[0].hunks.includes(h['a.js'][1]), 'the rest is not asked for');
  apply(p1.acceptedPatch, '--cached');
  w.wt.write('a.js', a40({ 10: 'ten', 11: 'eleven', 30: 'thirty, revised' }));
  assert.deepEqual((await ok('mark_staged', { session: id, proposals: ['p1'] }, worker())).proposals, [{ id: 'p1', state: 'staged' }]);
  assert.match(w.wt.git('diff', '--no-color'), /^\+thirty, revised$/m, 'the rest stays in the Round view');
});

test('a live hunk an edit after submission joined across an accepted and an unaccepted region of one proposal goes to restPatch only', async () => {
  // Invariant: `acceptedPatch` holds a live hunk only when every region holding it is accepted (`splitPatches`); one
  // held by an accepted and an unaccepted region (joined after compose, so no JOINED_HUNKS refused it) is the rest's.
  const { id } = await partlySubmitted(null);
  // Changes at 13 and 27 fall inside the two a.js regions; 17, 20 and 23 bridge them, so -U3 makes one live hunk.
  w.wt.write('a.js', a40({ 10: 'ten', 11: 'eleven', 13: 'x13', 17: 'x17', 20: 'x20', 23: 'x23', 27: 'x27', 30: 'thirty' }));
  const p1 = (await ok('get_round', { session: id }, worker())).proposals.find((p) => p.id === 'p1');
  assert.equal(p1.lost, false);
  assert.deepEqual(p1.regions.filter((g) => g.file === 'a.js').map((g) => [g.startLine, g.endLine, g.accepted]), [[7, 13, true], [27, 33, false]], 'both a.js regions found, holding the joined lines 11-13 and 27-30');
  assert.equal((p1.patch.match(/^@@ /gm) ?? []).length, 2, 'one joined a.js hunk and the b.js hunk');
  assert.match(p1.restPatch, /^\+eleven$/m);
  assert.match(p1.restPatch, /^\+thirty$/m);
  assert.doesNotMatch(p1.acceptedPatch, /eleven|thirty|x20/);
  assert.match(p1.acceptedPatch, /^\+five$/m);
});

test('NOT_AS_APPROVED for a partly accepted proposal names only its accepted regions that drifted', async () => {
  // Invariant: the record's accepted lines are what must reach the index; an accepted region re-typed and staged is refused.
  const { id } = await partlySubmitted(null);
  w.wt.write('a.js', a40({ 10: 'Ten again', 11: 'eleven', 30: 'thirty, revised' }));
  w.wt.git('add', '--', 'a.js');
  const drift = await mcp('mark_staged', { session: id, proposals: ['p1'] }, worker());
  assert.equal(drift.code, 'NOT_AS_APPROVED');
  assert.deepEqual(drift.details.proposals, [{ id: 'p1', regions: [{ file: 'a.js', approved: a40({ 10: 'ten', 11: 'eleven' }).split('\n').slice(6, 13) }] }]);
});
