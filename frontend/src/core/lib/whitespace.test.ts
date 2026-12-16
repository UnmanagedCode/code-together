import { expect, test } from 'vitest';
import type { DiffLine, TextHunk } from './types';
import { ignoreWhitespace, ignoreWhitespaceLines, isWhitespaceOnly } from './whitespace';

const del = (old: number, text: string, noEol = false): DiffLine => ({ t: 'del', old, new: null, text, ...(noEol ? { noEol: true } : {}) });
const add = (n: number, text: string, noEol = false): DiffLine => ({ t: 'add', old: null, new: n, text, ...(noEol ? { noEol: true } : {}) });
const hunk = (lines: DiffLine[]): TextHunk => ({ id: 'h1', kind: 'text', header: '@@ -4,3 +4,3 @@', oldStart: 4, oldLines: 3, newStart: 4, newLines: 3, lines });

test('a re-indented del/add pair folds to one context row carrying both numbers and the new text', () => {
  // Invariant: Ignore whitespace shows a whitespace-only change as unchanged, keeping both line numbers.
  const [h] = ignoreWhitespace([hunk([del(4, '  x'), add(4, '    x')])]) as TextHunk[];
  expect(h.lines).toEqual([{ t: 'ctx', old: 4, new: 4, text: '    x' }]);
  expect(isWhitespaceOnly(h)).toBe(true);
});

test('a real change beside a re-indent keeps its del/add, and every old and new number keeps exactly one row in order', () => {
  // Invariant: the fold is display-only: ids and coordinates survive and no line number is dropped or duplicated.
  const src = hunk([del(4, '  x'), del(5, 'old'), add(4, '    x'), add(5, 'new')]);
  const [h] = ignoreWhitespace([src]) as TextHunk[];
  expect(h.lines.map((l) => l.t)).toEqual(['ctx', 'del', 'add']);
  expect(isWhitespaceOnly(h)).toBe(false);
  expect([h.id, h.oldStart, h.newStart, h.header]).toEqual([src.id, src.oldStart, src.newStart, src.header]);
  expect(h.lines.map((l) => l.old).filter((n) => n !== null)).toEqual([4, 5]);
  expect(h.lines.map((l) => l.new).filter((n) => n !== null)).toEqual([4, 5]);
});

test('a pair that differs in its missing end-of-file newline is not folded', () => {
  // Invariant: -w semantics: a missing final newline still counts as a change.
  const hunks = [hunk([del(4, 'x', true), add(4, 'x')])];
  expect(ignoreWhitespace(hunks)).toBe(hunks);
});

test('hunks with nothing to fold are returned identical, and the line fold agrees with the hunk fold', () => {
  // Invariant: no needless new objects (memo stability); `RowDiff` and `Hunks` fold alike.
  const plain = [hunk([del(4, 'a'), add(4, 'b')])];
  expect(ignoreWhitespace(plain)).toBe(plain);
  expect(ignoreWhitespaceLines(plain[0].lines)).toBe(plain[0].lines);
  const ws = hunk([del(4, ' x'), add(4, 'x')]);
  expect(ignoreWhitespaceLines(ws.lines)).toEqual((ignoreWhitespace([ws])[0] as TextHunk).lines);
});
