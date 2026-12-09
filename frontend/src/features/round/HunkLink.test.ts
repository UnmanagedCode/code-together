import { expect, test } from 'vitest';
import type { DiffLine, Hunk } from '@/core/lib/types';
import { hunkSpan } from './HunkLink';

const ctx = (n: number, o = n): DiffLine => ({ t: 'ctx', old: o, new: n, text: 'c' });
const add = (n: number): DiffLine => ({ t: 'add', old: null, new: n, text: 'a' });
const del = (o: number): DiffLine => ({ t: 'del', old: o, new: null, text: 'd' });
const text = (lines: DiffLine[], newStart: number): Hunk => ({ id: 'h', kind: 'text', header: '@@', oldStart: 1, oldLines: 1, newStart, newLines: lines.filter((l) => l.new !== null).length, lines });

// Invariant: a hunk's jump target is always working-tree (new-side) lines containing or bordering the change.
test('a hunk with additions spans its first to last added line, not its context', () => {
  expect(hunkSpan(text([ctx(5), del(6), add(6), ctx(7), add(8), ctx(9)], 5))).toEqual({ line: 6, endLine: 8 });
});

test('a deletion-only hunk spans the context lines either side of the removal, not newStart', () => {
  expect(hunkSpan(text([ctx(3), ctx(4), ctx(5), del(6), del(7), ctx(6, 8), ctx(7, 9), ctx(8, 10)], 3))).toEqual({ line: 5, endLine: 6 });
});

test('a deletion at the top of the file points at the line after it; at the bottom, the line before', () => {
  expect(hunkSpan(text([del(1), ctx(1, 2), ctx(2, 3)], 1))).toEqual({ line: 1, endLine: 1 });
  expect(hunkSpan(text([ctx(8), ctx(9), del(10)], 8))).toEqual({ line: 9, endLine: 9 });
});

test('a file emptied by the change and a non-text hunk have no line to open', () => {
  expect(hunkSpan(text([del(1), del(2)], 0))).toBeNull();
  expect(hunkSpan({ id: 'f', kind: 'file', lines: [] })).toBeNull();
});
