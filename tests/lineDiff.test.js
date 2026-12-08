import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineDiff, MAX_LCS_CELLS } from '../src/lineDiff.js';

/** The two sides a diff's rows describe, with their line numbers checked to run 1..n on each side. */
function sides(rows) {
  const old = rows.filter((r) => r.kind !== 'add');
  const neu = rows.filter((r) => r.kind !== 'del');
  assert.deepEqual(old.map((r) => r.oldN), old.map((_, i) => i + 1));
  assert.deepEqual(neu.map((r) => r.newN), neu.map((_, i) => i + 1));
  for (const r of rows) {
    if (r.kind === 'add') assert.equal(r.oldN, null);
    if (r.kind === 'del') assert.equal(r.newN, null);
  }
  return [old.map((r) => r.text), neu.map((r) => r.text)];
}

const kinds = (rows) => rows.map((r) => `${{ ctx: ' ', del: '-', add: '+' }[r.kind]}${r.text}`);

test('the rows reproduce both sides with their own line numbers', () => {
  // Invariant: a diff is faithful: its old rows are `a`, its new rows are `b`, numbered on each side.
  const cases = [
    [[], []], [['a'], []], [[], ['a']], [['a', 'b', 'c'], ['a', 'x', 'c']],
    [['a', 'b', 'c', 'd'], ['b', 'c', 'd', 'e']], [['x', 'a', 'x', 'b', 'x'], ['a', 'x', 'x', 'b']],
  ];
  for (const [a, b] of cases) assert.deepEqual(sides(lineDiff(a, b)), [a, b], JSON.stringify([a, b]));
});

test('unchanged lines are context; a changed run lists its deletions before its additions', () => {
  // Invariant: the diff keeps every common line as context (a longest common subsequence), so a one-line edit shows as one − and one +.
  assert.deepEqual(kinds(lineDiff(['a', 'b', 'c'], ['a', 'B', 'c'])), [' a', '-b', '+B', ' c']);
  assert.deepEqual(kinds(lineDiff(['a', 'b', 'c', 'd'], ['a', 'c', 'x', 'd'])), [' a', '-b', ' c', '+x', ' d']);
  assert.deepEqual(kinds(lineDiff(['a'], ['a'])), [' a']);
});

test('a middle past MAX_LCS_CELLS is shown deleted then added, with the common head and tail kept as context', () => {
  // Invariant: the diff never spends more than MAX_LCS_CELLS on its LCS; past it, it stays a correct diff.
  const n = Math.ceil(Math.sqrt(MAX_LCS_CELLS));
  const a = ['head', ...Array.from({ length: n }, (_, i) => `a${i}`), 'tail'];
  const b = ['head', ...Array.from({ length: n }, (_, i) => `b${i}`), 'tail'];
  const rows = lineDiff(a, b);
  assert.deepEqual(sides(rows), [a, b]);
  assert.deepEqual(rows.map((r) => r.kind), ['ctx', ...Array(n).fill('del'), ...Array(n).fill('add'), 'ctx']);
});
