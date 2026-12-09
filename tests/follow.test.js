// Threads follow their lines: the linear locator keeps core `locate`'s reanchor rules, costs an unmoved anchor only its
// own lines, stays linear when anchors move, and `followThreads` / `followSpec` move, outdate or leave threads by rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { locate, makeAnchor } from '../src/core/anchor.js';
import { fileLocator, followBudget, followSpec, followThreads, MAX_FOLLOWED_LINES, placeOn, threadFiles } from '../src/core/follow.js';

// A small deterministic PRNG (mulberry32), so every run sees the same cases.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, n) => Math.floor(r() * n);

test('the linear locator finds exactly what core locate (reanchor) finds, on random files, anchors and edits', () => {
  // Invariant: `fileLocator.find` is core `locate(anchor, lines, 'reanchor')` made linear: the same exact match (best
  // context, then nearest, then first), the same unique-context fallback with its gap bound, the same null.
  const r = rng(7);
  const words = ['a', 'b', 'c', 'd', 'e', 'f', 'a ', 'x'];
  let found = 0;
  let drifted = 0;
  let gone = 0;
  for (let c = 0; c < 4000; c++) {
    const n = 1 + pick(r, 30);
    const alphabet = 2 + pick(r, words.length - 1);
    const file = Array.from({ length: n }, () => words[pick(r, alphabet)]);
    const s = 1 + pick(r, n);
    const e = Math.min(n, s + pick(r, 4));
    const core = makeAnchor({ file: 'f', side: 'new', startLine: s, endLine: e, round: 1, fileLines: file, hunks: [] });
    const mine = placeOn(file, s, e);
    const now = [...file];
    for (let k = pick(r, 4); k > 0; k--) {
      const at = pick(r, now.length + 1);
      const op = pick(r, 3);
      if (op === 0) now.splice(at, 0, words[pick(r, words.length)]);
      else if (op === 1 && now.length) now.splice(Math.min(at, now.length - 1), 1);
      else if (now.length) now[Math.min(at, now.length - 1)] = words[pick(r, words.length)];
    }
    const want = locate(core, now, 'reanchor');
    const got = fileLocator(now).find(mine);
    assert.deepEqual(got, want, JSON.stringify({ file, s, e, now }));
    if (!want) gone++; else if (want.drifted) drifted++; else found++;
  }
  assert.ok(found > 100 && drifted > 20 && gone > 100, `the cases cover each outcome: ${found} found, ${drifted} drifted, ${gone} gone`);
});

const big = (n, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix} ${i}`);

test('an anchor still where it was costs only its own lines and context: the file is not indexed', () => {
  // Invariant: the poll's steady state (nothing moved) is O(anchor) per thread, whatever the file's size.
  const lines = big(200_000);
  const a = placeOn(lines, 100_000, 100_009);
  const budget = followBudget(10 + 6);
  assert.deepEqual(fileLocator(lines, budget).find(a), { startLine: 100_000, endLine: 100_009, drifted: false });
  assert.ok(budget.used <= 16, `steps ${budget.used}`);
  assert.throws(() => fileLocator(['added', ...lines], followBudget(10 + 6)).find(a), { name: 'Error' }, 'a moved anchor needs the index');
});

test('following stays linear: 200 threads moved by a line added at the top of a 200k-line file', () => {
  // Invariant: moved anchors cost one index of the file plus their own lines and candidate windows, not file × anchor.
  const lines = big(200_000);
  const anchors = Array.from({ length: 200 }, (_, i) => placeOn(lines, 1 + i * 997, 1 + i * 997 + (i % 40)));
  const now = ['added', ...lines];
  const budget = followBudget();
  const locator = fileLocator(now, budget);
  const t = performance.now();
  for (const [i, a] of anchors.entries()) assert.equal(locator.find(a).startLine, 2 + i * 997);
  assert.ok(budget.used < now.length + 200 * 60, `steps ${budget.used}`);
  assert.ok(performance.now() - t < 2000, 'well under 2 s');
});

test('a file of one repeated line, an anchor of it moved, is located in steps linear in the file', () => {
  // Invariant: the rarest line's occurrences bound the candidates, and each candidate is checked line by line with an
  // early exit; the budget caps even this worst case.
  const n = 100_000;
  const lines = [...Array.from({ length: n }, () => 'same'), 'end'];
  const a = placeOn(lines, n - 2, n + 1); // three 'same' and 'end'
  const now = ['top', ...lines];
  const budget = followBudget();
  assert.deepEqual(fileLocator(now, budget).find(a), { startLine: n - 1, endLine: n + 2, drifted: false });
  assert.ok(budget.used < 3 * now.length, `steps ${budget.used}`);
});

const fakeSnap = (files) => ({ prefetchedLines: (p) => files[p] });
const session = (threads) => ({ seq: 9, rounds: [{ n: 1 }, { n: 2 }], threads });
const lineThread = (id, file, fileLines, s, e, extra = {}) => ({ id, status: 'open', outdated: null, anchor: { kind: 'lines', file, round: 1, ...placeOn(fileLines, s, e) }, ...extra });

test('followThreads moves a thread to its lines, outdates one whose lines are gone, and rewrites nothing unmoved', () => {
  // Invariant: a found thread takes its new place (re-anchored by context when its own lines changed: `drifted`); an
  // unfound one gets `outdated` {round, seq, at} with its status and last anchor kept; an unmoved one is left byte-identical.
  const file = big(30);
  const moved = lineThread('t1', 'a.js', file, 5, 6);
  const edited = lineThread('t2', 'a.js', file, 12, 12);
  const lost = lineThread('t3', 'a.js', file, 20, 21, { status: 'resolved' });
  const still = lineThread('t4', 'b.js', file, 3, 4);
  const s = session([moved, edited, lost, still]);
  const lostAnchor = structuredClone(lost.anchor);
  const stillBefore = JSON.stringify(still);
  const now = ['new top', ...file.slice(0, 11), 'line 11 EDITED', ...file.slice(12, 17), ...file.slice(23)];
  const report = followThreads(s, fakeSnap({ 'a.js': now, 'b.js': file }));
  assert.deepEqual(report, { moved: 2, outdated: 1 });
  assert.deepEqual([moved.anchor.startLine, moved.anchor.endLine, moved.anchor.drifted, moved.anchor.lines], [6, 7, false, ['line 4', 'line 5']]);
  assert.deepEqual([edited.anchor.startLine, edited.anchor.drifted, edited.anchor.lines], [13, true, ['line 11 EDITED']]);
  assert.deepEqual([lost.outdated.round, lost.outdated.seq, lost.status, lost.anchor], [2, 9, 'resolved', lostAnchor]);
  assert.equal(JSON.stringify(still), stillBefore);
  assert.deepEqual(followThreads(s, fakeSnap({ 'a.js': now, 'b.js': file })), { moved: 0, outdated: 0 }, 'a second follow finds every thread where it is');
});

test('a file gone outdates its threads; a file not read, too long, or past its budget leaves them where they are; outdated threads are never followed', () => {
  // Invariant: only an absent file (null) or unfound lines outdate a thread; not knowing the file's lines never does,
  // and an outdated thread stays outdated even when its lines come back.
  const file = big(10);
  const threads = {
    gone: lineThread('t1', 'gone.js', file, 2, 2),
    unasked: lineThread('t2', 'unasked.js', file, 2, 2),
    tooLarge: lineThread('t3', 'large.js', file, 2, 2),
    readLimit: lineThread('t4', 'limit.js', file, 2, 2),
    long: lineThread('t5', 'long.js', file, 2, 2),
    old: lineThread('t6', 'old.js', file, 2, 2, { outdated: { round: 1, seq: 1, at: 'x' } }),
  };
  const s = session(Object.values(threads));
  const before = structuredClone(s.threads);
  followThreads(s, fakeSnap({ 'gone.js': null, 'large.js': 'tooLarge', 'limit.js': 'readLimit', 'long.js': ['x', ...big(MAX_FOLLOWED_LINES)], 'old.js': file }));
  assert.equal(threads.gone.outdated.round, 2);
  assert.deepEqual(s.threads.slice(1), before.slice(1));
  assert.deepEqual(threadFiles(s), ['unasked.js', 'large.js', 'limit.js', 'long.js'], 'outdated threads are not read for');
});

test('past its budget a file leaves its remaining threads where they are, and other files still follow', () => {
  // Invariant: the per-file budget bounds one file's cost without outdating a thread it could not afford to locate.
  const file = big(5000);
  const threads = Array.from({ length: 50 }, (_, i) => lineThread(`t${i}`, 'a.js', file, 10 + i * 50, 10 + i * 50));
  const other = lineThread('o', 'b.js', file, 7, 7);
  const s = session([...threads, other]);
  const before = structuredClone(threads);
  const now = ['top', ...file];
  // Room for the index of 5001 lines and about ten moved anchors.
  followThreads(s, fakeSnap({ 'a.js': now, 'b.js': now }), { limit: 5001 + 10 * 12 });
  const followed = threads.filter((t, i) => t.anchor.startLine === 11 + i * 50).length;
  assert.ok(followed > 0 && followed < 50, `${followed} followed`);
  assert.ok(threads.every((t, i) => !t.outdated && (t.anchor.startLine === 11 + i * 50 || JSON.stringify(t) === JSON.stringify(before[i]))));
  assert.equal(other.anchor.startLine, 8);
});

test('followSpec moves a spec thread to the new version (naming it) or outdates it; outdated ones stay', () => {
  // Invariant: spec threads follow every new spec version with the same rules; `version` names the version their lines are of.
  const v1 = ['# Spec', '', '- one', '- two', '- three', '', 'end'];
  const spec = (id, s, e, extra = {}) => ({ id, status: 'open', outdated: null, anchor: { kind: 'spec', version: 1, ...placeOn(v1, s, e) }, ...extra });
  const two = spec('t1', 4, 4);
  const three = spec('t2', 5, 5);
  const old = spec('t3', 3, 3, { outdated: { round: 1, seq: 1, at: 'x' } });
  const s = session([two, three, old, { id: 't4', status: 'open', outdated: null, anchor: { kind: 'session' } }]);
  const v2 = ['# Spec', '', 'intro', '', '- one', '- two', '- 3', '', 'end', 'more', 'more'];
  followSpec(s, v2, 2);
  assert.deepEqual([two.anchor.version, two.anchor.startLine, two.anchor.lines], [2, 6, ['- two']]);
  assert.equal(three.outdated, null, 'its context is unique: re-anchored');
  assert.deepEqual([three.anchor.startLine, three.anchor.drifted, three.anchor.lines], [7, true, ['- 3']]);
  assert.deepEqual([old.anchor.version, old.anchor.startLine], [1, 3]);
  followSpec(s, ['all new'], 3);
  assert.deepEqual([two.outdated?.round, three.outdated?.round, two.anchor.version], [2, 2, 2], 'unfound: outdated at their last place');
});
