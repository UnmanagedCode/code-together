import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { world, conductor, editLines, SPEC } from './_world.js';
import { localPlace } from './_git.js';
import { buildSessionSnapshot, sessionDiff, sessionFile } from '../src/views.js';
import { openSession } from '../src/sessions.js';
import { getSession } from '../src/detail.js';

let w;
afterEach(() => { w?.cleanup(); w = null; });

const paths = (files) => files.map((f) => f.path).sort();
const open = async () => (await openSession({ project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor())).session.id;

test('Round is index → working tree plus untracked files, Staged is HEAD → index, Whole worktree is merge base → working tree', async () => {
  // Invariant: each view diffs exactly its two sides; a staged change is in Staged and Whole but not Round, an unstaged
  // one in Round and Whole, a branch commit in Whole only, an untracked file in Round and Whole.
  w = await world();
  w.wt.commit({ 'committed.txt': 'c\n' }, 'on the branch');
  w.wt.write('b.js', 'staged\n');
  w.wt.git('add', 'b.js');
  w.wt.write('a.js', editLines({ 5: 'five' }));
  w.wt.write('new.txt', 'new\n');
  w.repo.commit({ 'upstream.txt': 'u\n' }, 'upstream'); // main moves on: the merge base stays at the fork
  const snap = await buildSessionSnapshot(localPlace(w.wt.dir), 'main');
  assert.deepEqual(paths(snap.views.round.files), ['a.js', 'new.txt']);
  assert.deepEqual(paths(snap.views.staged.files), ['b.js']);
  assert.deepEqual(paths(snap.views.whole.files), ['a.js', 'b.js', 'committed.txt', 'new.txt']);
  assert.deepEqual(snap.commits.map((c) => c.subject), ['on the branch']);
  assert.equal(snap.mergeBase, w.repo.git('rev-parse', 'main~1'));
});

test('a path the index dropped but the working tree keeps is untracked in Round, deleted in Staged and modified once in Whole worktree', async () => {
  // Invariant: `rm --cached` shows as Round's added file and Staged's deletion; Whole is restaged so it shows once, against the merge base.
  w = await world();
  w.wt.git('rm', '--cached', '-q', 'b.js');
  w.wt.write('b.js', 'changed\n');
  const snap = await buildSessionSnapshot(localPlace(w.wt.dir), 'main');
  const status = (v) => snap.views[v].files.map((f) => `${f.path}:${f.status}`);
  assert.deepEqual(status('round'), ['b.js:added']);
  assert.deepEqual(status('staged'), ['b.js:deleted']);
  assert.deepEqual(status('whole'), ['b.js:modified']);
});

test('a path the index dropped that is now gitignored is modified in Whole worktree, not deleted', async () => {
  // Invariant: whether a dropped path is restaged follows the working tree, not the untracked list: an ignored file on
  // disk (`git rm --cached config.local` + .gitignore) shows against the merge base, and a `git rm` path stays deleted.
  w = await world();
  w.repo.commit({ 'config.local': 'port=1\n', 'gone.txt': 'g\n' }, 'tracked config');
  w.wt.git('merge', '-q', '--ff-only', 'main');
  w.wt.git('rm', '--cached', '-q', 'config.local');
  w.wt.git('rm', '-q', 'gone.txt');
  w.wt.write('.gitignore', 'config.local\n');
  w.wt.write('config.local', 'port=2\n');
  const snap = await buildSessionSnapshot(localPlace(w.wt.dir), 'main');
  const status = (v) => snap.views[v].files.map((f) => `${f.path}:${f.status}`).sort();
  assert.deepEqual(status('round'), ['.gitignore:added']);
  assert.deepEqual(status('staged'), ['config.local:deleted', 'gone.txt:deleted']);
  assert.deepEqual(status('whole'), ['.gitignore:added', 'config.local:modified', 'gone.txt:deleted']);
});

test('a snapshot is two exec calls; prefetched working-tree files are read in the second', async () => {
  // Invariant: SCAN then FINISH, whatever the views hold; a prefetched path needs no further call.
  w = await world();
  w.wt.write('a.js', editLines({ 5: 'five' }));
  w.wt.write('new.txt', 'new\n');
  w.cc.state.execCalls = [];
  const snap = await buildSessionSnapshot(localPlace(w.wt.dir), 'main', ['a.js']);
  assert.equal(w.cc.state.execCalls.length, 2);
  const lines = await snap.lines('round', snap.views.round.files.find((f) => f.path === 'a.js'), 'new');
  assert.equal(lines[4], 'five');
  assert.equal(w.cc.state.execCalls.length, 2, 'the prefetched file is served without a call');
});

test('a prefetch skip says why: the file\'s own size, or the byte total spent on the files before it', async () => {
  // Invariant: a path the prefetch did not read answers its true reason: 'tooLarge' when it is over the per-file size
  // cap (with nothing read before it, no measuring call; after a read, one `sizes` call), 'readLimit' when it fits the
  // cap but the prefetch's byte total was spent on the files before it.
  w = await world();
  const text = (n) => `${'y'.repeat(n - 1)}\n`;
  w.repo.commit({ 'big0.txt': text(450), 'f1.txt': text(380), 'f2.txt': text(380), 'f3.txt': text(380), 'big4.txt': text(450) }, 'files');
  w.wt.git('merge', '-q', '--ff-only', 'main');
  w.cc.state.execCalls = [];
  const order = ['big0.txt', 'f1.txt', 'f2.txt', 'f3.txt', 'big4.txt'];
  const snap = await buildSessionSnapshot(localPlace(w.wt.dir), 'main', order, { maxFileBytes: 400, maxDiffBytes: 3000 });
  assert.deepEqual(order.map((p) => { const got = snap.prefetchedLines(p); return Array.isArray(got) ? got.length : got; }), ['tooLarge', 1, 1, 'readLimit', 'tooLarge']);
  assert.equal(w.cc.state.execCalls.length, 3, 'scan, finish, and one sizes call for the skips after a read');
});

test('each view reads each side from the right place: index, HEAD and merge-base blobs, the working tree', async () => {
  // Invariant: Round old = index, new = working tree; Staged old = HEAD, new = index; Whole old = merge base, new = working tree.
  w = await world();
  w.wt.commit({ 'a.js': editLines({ 1: 'head' }) }, 'head');
  w.wt.write('a.js', editLines({ 1: 'index' }));
  w.wt.git('add', 'a.js');
  w.wt.write('a.js', editLines({ 1: 'worktree' }));
  const id = await open();
  const first = async (view, side) => (await sessionFile(id, { view, path: 'a.js', side, start: 1, end: 1 })).lines[0].text;
  assert.deepEqual(
    [await first('round', 'old'), await first('round', 'new'), await first('staged', 'old'), await first('staged', 'new'), await first('whole', 'old'), await first('whole', 'new')],
    ['index', 'worktree', 'head', 'index', 'l1', 'worktree'],
  );
});

test('a one-file diff carries its line counts; a file not in the view refuses FILE_NOT_IN_VIEW', async () => {
  w = await world();
  w.wt.write('a.js', `${editLines({ 2: 'two' })}extra\n`);
  const id = await open();
  const got = await sessionDiff(id, { view: 'round', path: 'a.js' });
  assert.deepEqual(got.files[0].lineCount, { old: 20, new: 21 });
  assert.equal((await sessionDiff(id, { view: 'staged', path: 'a.js' })).code, 'FILE_NOT_IN_VIEW');
  assert.equal((await sessionFile(id, { view: 'staged', path: 'a.js' })).code, 'FILE_NOT_IN_VIEW');
  assert.equal((await sessionDiff(id, { view: 'nope' })).code, 'INVALID_ARGUMENT');
});

test('a commit of the session drills down read-only; any other commit refuses COMMIT_NOT_IN_SESSION', async () => {
  // Invariant: only merge-base..HEAD commits are served, and only from Whole worktree.
  w = await world();
  const sha = w.wt.commit({ 'a.js': editLines({ 3: 'three' }) }, 'mine');
  const upstream = w.repo.commit({ 'up.txt': 'u\n' }, 'upstream');
  const id = await open();
  const got = await sessionDiff(id, { view: 'whole', commit: sha.slice(0, 7) });
  assert.deepEqual([got.readOnly, got.commit, paths(got.files)], [true, { sha, subject: 'mine' }, ['a.js']]);
  assert.equal((await sessionFile(id, { view: 'whole', commit: sha, path: 'a.js', side: 'new', start: 3, end: 3 })).lines[0].text, 'three');
  assert.equal((await sessionDiff(id, { view: 'whole', commit: upstream })).code, 'COMMIT_NOT_IN_SESSION');
  assert.equal((await sessionDiff(id, { view: 'whole', commit: w.repo.git('rev-parse', 'main~1') })).code, 'COMMIT_NOT_IN_SESSION', 'the merge base itself is not one');
  assert.equal((await sessionDiff(id, { view: 'round', commit: sha })).code, 'INVALID_ARGUMENT');
});

test('a base branch sharing no history refuses BASE_UNKNOWN; the session detail shows it as a viewError', async () => {
  w = await world();
  w.repo.git('checkout', '-q', '--orphan', 'lonely');
  w.repo.git('rm', '-rq', '--cached', '.');
  w.repo.commit({ 'x.txt': 'x\n' }, 'lonely root');
  w.repo.git('checkout', '-q', '-f', 'main');
  await assert.rejects(buildSessionSnapshot(localPlace(w.wt.dir), 'lonely'), { code: 'BASE_UNKNOWN' });
  w.cc.state.worktrees.app[0].baseBranch = 'lonely';
  const id = await open();
  const got = await getSession(id);
  assert.deepEqual([got.views, got.viewError.code], [null, 'BASE_UNKNOWN']);
  assert.equal((await sessionDiff(id, { view: 'round' })).code, 'BASE_UNKNOWN');
});

test('a deleted worktree is CHECKOUT_GONE: a viewError in the detail, a refusal from the diff', async () => {
  w = await world();
  const id = await open();
  w.repo.git('worktree', 'remove', '--force', w.wt.dir);
  assert.equal((await getSession(id)).viewError.code, 'CHECKOUT_GONE');
  w.cc.state.worktrees.app = [];
  assert.equal((await getSession(id)).viewError.code, 'CHECKOUT_GONE', 'also once cc no longer lists it');
  assert.equal((await sessionDiff(id, { view: 'whole' })).code, 'CHECKOUT_GONE');
});

test('an empty file read whole answers no lines; a range on it is refused', async () => {
  // Invariant: `/file` without start/end is the whole side, even when that side has no lines.
  w = await world();
  w.wt.write('empty.txt', '');
  w.wt.write('a.js', '');
  const id = await open();
  for (const path of ['empty.txt', 'a.js']) {
    const got = await sessionFile(id, { view: 'round', path, side: 'new' });
    assert.deepEqual([got.ok, got.total, got.lines], [true, 0, []], path);
  }
  assert.equal((await sessionFile(id, { view: 'round', path: 'a.js', side: 'new', start: 1, end: 1 })).code, 'INVALID_ARGUMENT');
  assert.equal((await sessionDiff(id, { view: 'round', path: 'a.js' })).files[0].lineCount.new, 0);
});

test('a binary file is listed but has no lines: BINARY_FILE', async () => {
  w = await world();
  w.wt.write('logo.bin', Buffer.from([0, 1, 2, 0, 255]));
  const id = await open();
  const f = (await sessionDiff(id, { view: 'round', path: 'logo.bin' })).files[0];
  assert.deepEqual([f.binary, f.hunks.length, f.lineCount], [true, 1, { old: null, new: null }]);
  assert.equal((await sessionFile(id, { view: 'round', path: 'logo.bin' })).code, 'BINARY_FILE');
});
