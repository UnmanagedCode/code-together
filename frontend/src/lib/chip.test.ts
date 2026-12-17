import { describe, expect, test } from 'vitest';
import type { Row } from '@/core/lib/diffRows';
import type { DiffLine, Hunk } from '@/core/lib/types';
import { buildHunkChip, buildSelectionChip, CC_CHIP_TITLE_MAX, chipTitle, escapeInline, fenceFor, MAX_CHIP_CODE_CHARS, selectedLines } from './chip';

const session = { id: 's3', project: 'app', worktree: 'pair' };
const sel = (start: number, end: number) => ({ side: 'new' as const, start, end, anchorLine: start });
const line = (n: number, text = `l${n}`): Row => ({ kind: 'line', key: `k${n}`, hunkId: 'h', line: { t: 'ctx', old: n, new: n, text } });
const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ n: from + i, text: `l${from + i}` }));
/** The query of the open link in a chip's first line (cc's links keep it after the `#`). */
const linkParams = (data: string) => new URLSearchParams(/\?([^)]*)\)/.exec(data.split('\n')[0])![1]);
const hunk = (ls: DiffLine[]): Hunk => ({ id: 'h', kind: 'text', header: '@@ -1 +1 @@', oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ls });

describe('chipTitle', () => {
  test('names the file and its lines: basename:start-end, or :n for one line', () => {
    // Invariant: the title is the basename plus the line suffix, with the end only when it differs from the start.
    expect(chipTitle('src/a/b.js', { start: 4, end: 9 })).toBe('b.js:4-9');
    expect(chipTitle('src/a/b.js', { start: 4, end: 4 })).toBe('b.js:4');
    expect(chipTitle('src/a/b.js', null)).toBe('b.js');
  });

  test('an overlong name is cut with an ellipsis and the line suffix stays, within cc\'s bound', () => {
    // Invariant: the title never exceeds CC_CHIP_TITLE_MAX and always keeps the line numbers.
    const t = chipTitle(`d/${'x'.repeat(500)}.js`, { start: 12, end: 20 });
    expect(t.length).toBeLessThanOrEqual(CC_CHIP_TITLE_MAX);
    expect(t.endsWith('…:12-20')).toBe(true);
  });
});

describe('buildSelectionChip', () => {
  test('links the file by project, worktree and repo-relative path, with the line range and no absolute path', () => {
    // Invariant: the link carries what cc needs to open the file and the worker's cwd resolves the label's relative path.
    const c = buildSelectionChip({ session, place: { path: 'src/a.js', round: 2, proposal: 'p2' }, sel: sel(3, 5), lines: lines(3, 5) });
    const first = c.data.split('\n')[0];
    expect(Object.fromEntries(linkParams(c.data))).toEqual({ project: 'app', worktree: 'pair', path: 'src/a.js', line: '3', endLine: '5' });
    expect(first.startsWith('[src/a.js:3-5](')).toBe(true);
    expect(c.title).toBe('a.js:3-5');
  });

  test('the place line names only what the source has', () => {
    // Invariant: a proposal's code names round and proposal, a user change only the round, a worktree file only the session.
    const at = (round?: number, proposal?: string) => buildSelectionChip({ session, place: { path: 'a.js', round, proposal }, sel: sel(1, 1), lines: lines(1, 1) }).data.split('\n')[1];
    expect(at(2, 'p2')).toBe('Code Together s3 · round 2 · proposal p2');
    expect(at(2)).toBe('Code Together s3 · round 2');
    expect(at()).toBe('Code Together s3');
  });

  test('the label and place line are inert markdown: punctuation escaped, control characters encoded', () => {
    // Invariant: an untrusted path cannot open a link, emphasis or a new line inside the chip's first lines.
    expect(escapeInline('a]b[c*_\n(x)')).toBe('a\\]b\\[c\\*\\_%0A\\(x\\)');
    const c = buildSelectionChip({ session, place: { path: 'we]ird\nname.js' }, sel: sel(1, 1), lines: lines(1, 1) });
    expect(c.data.split('\n')[0].startsWith('[we\\]ird%0Aname.js:1](')).toBe(true);
  });

  test('the fence outgrows any backtick run in the code and carries the language of the file', () => {
    // Invariant: quoted code can never close its own fence.
    expect(fenceFor('a ```` b')).toBe('`````');
    expect(fenceFor('none')).toBe('```');
    const c = buildSelectionChip({ session, place: { path: 'a.js' }, sel: sel(1, 1), lines: [{ n: 1, text: 'x = ```' }] });
    expect(c.data).toContain('````javascript\nx = ```\n````');
  });

  test('a selection across two hunks gets one fence per run of adjacent lines, each under its own range', () => {
    // Invariant: lines that are not adjacent in the file are never presented as if they were.
    const rows = [line(1), line(2), line(7), line(8), line(9)];
    const picked = selectedLines(rows, sel(2, 8));
    expect(picked.map((l) => l.n)).toEqual([2, 7, 8]);
    const c = buildSelectionChip({ session, place: { path: 'a.js' }, sel: sel(2, 8), lines: picked });
    expect(c.data).toContain('Lines 2–2:\n```javascript\nl2\n```\n\nLines 7–8:\n```javascript\nl7\nl8\n```');
    expect(c.title).toBe('a.js:2-8');
  });

  test('selectedLines keeps each line once, in row order, inside the range', () => {
    // Invariant: a line number shown twice (e.g. a changed line's two rows) is quoted once.
    const rows = [line(1), line(2, 'first'), line(2, 'dup'), line(3), line(4)];
    expect(selectedLines(rows, sel(2, 3)).map((l) => l.text)).toEqual(['first', 'l3']);
  });

  test('code past the cap is cut at a line boundary and says how many lines are shown', () => {
    // Invariant: a chip never exceeds MAX_CHIP_CODE_CHARS of code and the marker counts shown lines honestly.
    const long = Array.from({ length: 100 }, (_, i) => ({ n: i + 1, text: 'x'.repeat(MAX_CHIP_CODE_CHARS / 10) }));
    const c = buildSelectionChip({ session, place: { path: 'a.js' }, sel: sel(1, 100), lines: long });
    expect(c.data.split('\n').at(-1)).toBe('[truncated: first 9 of 100 lines shown]');
    expect(c.data).not.toContain('x'.repeat(MAX_CHIP_CODE_CHARS / 10 + 1));
  });

  test('a cut first line is named without a file line number, and counts the lines left out with the right grammar', () => {
    // Invariant: the marker never labels the cut line by an index that could clash with the file numbering (the chip is titled by file lines), and singularises its count.
    const big = 'y'.repeat(MAX_CHIP_CODE_CHARS + 1);
    const tail = (n: number) => buildSelectionChip({ session, place: { path: 'a.js' }, sel: sel(42, 41 + n), lines: [{ n: 42, text: big }, ...lines(43, 41 + n)] }).data.split('\n').at(-1);
    const cut = `the first line is cut at ${MAX_CHIP_CODE_CHARS} of ${MAX_CHIP_CODE_CHARS + 1} characters`;
    expect(tail(1)).toBe(`[truncated: ${cut}]`);
    expect(tail(2)).toBe(`[truncated: ${cut}; 1 more line not shown]`);
    expect(tail(4)).toBe(`[truncated: ${cut}; 3 more lines not shown]`);
  });

  test('a single overlong first line is cut inside it', () => {
    // Invariant: the cap holds even when the first line alone exceeds it, and the marker says the line itself was cut (not that the chip is complete).
    const c = buildSelectionChip({ session, place: { path: 'a.js' }, sel: sel(1, 1), lines: [{ n: 1, text: 'y'.repeat(MAX_CHIP_CODE_CHARS + 50) }] });
    expect(c.data).toContain('y'.repeat(MAX_CHIP_CODE_CHARS) + '\n```');
    expect(c.data).not.toContain('y'.repeat(MAX_CHIP_CODE_CHARS + 1));
    expect(c.data).toContain(`[truncated: the first line is cut at ${MAX_CHIP_CODE_CHARS} of ${MAX_CHIP_CODE_CHARS + 50} characters]`);
  });
});

describe('buildHunkChip', () => {
  const ctx = (n: number): DiffLine => ({ t: 'ctx', old: n, new: n, text: `c${n}` });
  const add = (n: number, text: string): DiffLine => ({ t: 'add', old: null, new: n, text });
  const del = (o: number, text: string): DiffLine => ({ t: 'del', old: o, new: null, text });

  test('quotes the raw hunk as a diff fence under its header, linked to its added lines', () => {
    // Invariant: the worker sees the change as git shows it, and the link opens the lines it touches.
    const c = buildHunkChip({ session, place: { path: 'a.js', round: 1, proposal: 'p1' }, hunk: hunk([ctx(4), del(5, 'old'), add(5, 'new'), ctx(6)]) });
    expect(c.title).toBe('a.js:5');
    expect(c.data).toContain('```diff\n@@ -1 +1 @@\n c4\n-old\n+new\n c6\n```');
    expect(c.data.split('\n')[0]).toContain('line=5');
  });

  test('a deletion-only hunk spans the context either side of the removal', () => {
    // Invariant: a hunk with nothing on the new side still points at where it was.
    const c = buildHunkChip({ session, place: { path: 'a.js' }, hunk: hunk([ctx(4), del(5, 'gone'), ctx(5)]) });
    expect(c.title).toBe('a.js:4-5');
    expect(linkParams(c.data).get('endLine')).toBe('5');
  });

  test('a hunk past the cap is cut at a line boundary and says so', () => {
    // Invariant: a long hunk never exceeds MAX_CHIP_CODE_CHARS and the truncation marker is present, like a selection's.
    const body = Array.from({ length: 50 }, (_, i): DiffLine => add(i + 1, 'z'.repeat(MAX_CHIP_CODE_CHARS / 10)));
    const c = buildHunkChip({ session, place: { path: 'a.js' }, hunk: hunk(body) });
    expect(c.data.split('\n').at(-1)).toBe('[truncated: first 10 of 51 lines shown]');
    expect(c.data.length).toBeLessThan(MAX_CHIP_CODE_CHARS + 1000);
  });

  test('a file-level hunk links the file with no line and says there are no lines to show', () => {
    // Invariant: a binary or mode-change hunk is named by file only, and never fakes a code block.
    const c = buildHunkChip({ session, place: { path: 'img/a.png' }, hunk: { id: 'h', kind: 'file', lines: [] } });
    expect(c.title).toBe('a.png');
    expect(linkParams(c.data).has('line')).toBe(false);
    expect(c.data).toContain('No lines to show (binary, too large, or a mode or name change).');
    expect(c.data).not.toContain('```');
  });
});
