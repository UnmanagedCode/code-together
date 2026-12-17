import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import type { DiffFile, FileEntry } from '@/core/lib/types';
import type { FileHunk, RoundHistory, RoundSummary, SpecVersion } from '@/lib/types';
import { backend, detail, hunk, ID, openSession, viewport } from '@/test/session';

// The Ignore whitespace setting is one per-browser value read by every code diff; these tests mount the real App and
// change it in one tab to see the others follow, and see the spec panel ignore it.

const reindent = (file: string, id: string): FileHunk => ({
  ...hunk(file, id, '    x', 4),
  lines: [{ t: 'del', old: 4, new: null, text: '  x' }, { t: 'add', old: null, new: 4, text: '    x' }],
}) as FileHunk;
const entry = (p: string): FileEntry => ({ path: p, oldPath: null, status: 'modified', binary: false, tooLarge: false, additions: 1, deletions: 1, hunkIds: ['s1'], sig: `sig-${p}` });
const stagedDiff = (): DiffFile => ({
  ...entry('b.js'), lineCount: { old: 6, new: 6 },
  hunks: [{ id: 's1', kind: 'text', header: '@@ -4 +4 @@', oldStart: 4, oldLines: 1, newStart: 4, newLines: 1, lines: reindent('b.js', 's1').lines }],
});
const round1: RoundSummary = {
  n: 1, state: 'submitted', openedAt: 'x', readyAt: 'x', submittedAt: 'x', specVersion: 1,
  choice: { mode: 'continue', message: null, finish: false }, commit: null,
  tally: { approved: 0, rejected: 0, noVerdict: 0, partial: 0, edited: 0, userChanges: 1 }, reopens: [],
};
const round2: RoundSummary = { n: 2, state: 'review', openedAt: 'x', readyAt: 'x', submittedAt: null, specVersion: null, choice: null, commit: null, tally: null, reopens: [] };
const record: RoundHistory = {
  ok: true, round: round1, proposals: [], userChanges: [reindent('h.js', 'u-hist')], threads: [],
  snapshot: { headSha: 'a'.repeat(40), mergeBase: 'a'.repeat(40), views: { round: [], staged: [], whole: [] } }, submission: null,
};

test('Ignore whitespace turned on in the Round tab folds a re-indent in Staged and in History too', async () => {
  // Invariant: one setting for every code diff view: Round, a Staged file's FileDiff and a History card read the same value.
  const d = detail({
    proposals: [], userChanges: [reindent('c.js', 'u-round')], rounds: [round1, round2],
    views: { round: { files: [], hunks: 0 }, staged: { files: [entry('b.js')], hunks: 1 }, whole: { files: [], hunks: 0, commits: [] } },
  }, { round: { n: 2, state: 'review' } });
  backend(() => d, [
    [new RegExp(`^GET api/sessions/${ID}/rounds/1$`), record],
    [new RegExp(`^GET api/sessions/${ID}/diff\\?`), { ok: true, view: 'staged', commit: null, readOnly: false, files: [stagedDiff()] }],
  ]);
  openSession();
  const user = userEvent.setup();
  const rowsOf = (g: HTMLElement) => within(g).getAllByRole('row').filter((r) => within(r).queryByLabelText('old line 4'));
  const round = await screen.findByRole('grid', { name: 'Changes in c.js' });
  expect(rowsOf(round)).toHaveLength(1);
  expect(within(rowsOf(round)[0]).queryByLabelText('new line 4')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Diff options' }));
  await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Ignore whitespace' }));
  await user.keyboard('{Escape}');
  const folded = (g: HTMLElement) => within(g).getAllByRole('row').filter((r) => within(r).queryByLabelText('old line 4') && within(r).queryByLabelText('new line 4'));
  expect(folded(screen.getByRole('grid', { name: 'Changes in c.js' }))).toHaveLength(1);

  await user.click(screen.getByRole('tab', { name: /Staged/ }));
  const staged = await screen.findByRole('grid', { name: /b\.js/ });
  await waitFor(() => expect(folded(staged)).toHaveLength(1));

  await user.click(screen.getByRole('tab', { name: /History/ }));
  await user.click(await screen.findByRole('button', { name: /Round 1/ }));
  const mine = await screen.findByRole('region', { name: 'Your changes outside any proposal in round 1' });
  expect(folded(within(mine).getByRole('grid', { name: 'Changes in h.js' }))).toHaveLength(1);
  expect(mine.textContent).toContain('Only whitespace changed here');
});

test('the real spec panel keeps a whitespace-only version change exact with Ignore whitespace on', async () => {
  // Invariant: spec version changes are never folded (markdown indentation is meaningful), whatever the shared setting says.
  localStorage.setItem('code-together:ignoreWhitespace', '1');
  const v1: SpecVersion = { version: 1, text: '- a\n', by: { kind: 'human' }, at: 'x', note: null, diff: null };
  const v2: SpecVersion = {
    version: 2, text: '  - a\n', by: { kind: 'human' }, at: 'x', note: null,
    diff: [{ kind: 'del', oldN: 1, newN: null, text: '- a' }, { kind: 'add', oldN: null, newN: 1, text: '  - a' }],
  };
  viewport(true);
  backend(() => detail({ spec: v2 }, { specVersion: 2 }), [[new RegExp(`^GET api/sessions/${ID}/spec/1$`), { ok: true, spec: v1 }]]);
  openSession();
  const user = userEvent.setup();
  const spec = await screen.findByRole('region', { name: 'Spec' });
  await user.click(within(spec).getByRole('button', { name: 'Changes since v1' }));
  const rows = within(await within(spec).findByRole('grid', { name: 'Changes from v1 to v2' })).getAllByRole('row');
  expect(rows).toHaveLength(2);
  expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('- a'), expect.stringContaining('  - a')]);
});
