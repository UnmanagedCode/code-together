import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { parseRoute } from '@/lib/route';
import type { DiffRow, FileHunk, RoundHistory, RoundSummary, Thread } from '@/lib/types';
import { installBridge } from '@/core/test/fakeBridge';
import { backend, detail, hunk, ID, openSession, proposal } from '@/test/session';

const SHA = 'abc1234def5678abc1234def5678abc1234def56';
const EDIT: DiffRow[] = [{ kind: 'del', oldN: 1, newN: null, text: 'ten' }, { kind: 'add', oldN: null, newN: 1, text: 'TEN' }];
const submitted: RoundSummary = {
  n: 1, state: 'submitted', openedAt: 'x', readyAt: 'x', submittedAt: 'x', specVersion: 2,
  choice: { mode: 'commit', message: 'Validate the port', finish: false }, commit: { sha: SHA, subject: 'Validate the port' },
  tally: { approved: 1, rejected: 1, noVerdict: 0, partial: 0, edited: 1, userChanges: 1 }, reopens: [],
};
const current: RoundSummary = { n: 2, state: 'drafting', openedAt: 'x', readyAt: null, submittedAt: null, specVersion: null, choice: null, commit: null, tally: null, reopens: [] };
const thread = (id: string, anchor: Thread['anchor'], body: string): Thread => ({
  id, anchor, quote: null, status: 'open', outdated: null, openedBy: { kind: 'human' }, createdAt: 'x',
  messages: [{ id: 'm1', author: { kind: 'human' }, body, at: 'x', round: 1 }],
});
const THREADS = [
  thread('t1', { kind: 'proposal', proposalId: 'p1' }, 'on p1'),
  thread('t2', { kind: 'session' }, 'the note'),
  thread('t3', { kind: 'session' }, 'a later thread'),
];
const record: RoundHistory = {
  ok: true, round: submitted,
  proposals: [
    proposal('p1', {
      verdict: 'approved', state: 'committed', edited: true, outcome: { value: 'committed', sha: SHA },
      attribution: { live: 'edited', regions: [{ hunkId: 'h-p1', file: 'a.js', kind: 'lines', byFile: null, live: 'edited', startLine: 7, endLine: 13, edit: EDIT, liveHunkIds: ['l1'] }], liveHunks: [hunk('a.js', 'l1', 'TEN')], entangledWith: [] },
    }),
    proposal('p2', { verdict: 'rejected', state: 'rejected' }),
  ],
  userChanges: [hunk('c.js', 'u1', 'mine', 20)],
  threads: ['t1', 't2'],
  snapshot: { headSha: SHA, mergeBase: SHA, views: { round: [{ path: 'a.js', status: 'modified', additions: 3, deletions: 1, hunkIds: ['l1'] }], staged: [], whole: [] } },
  submission: { id: 's1', kind: 'round', round: 1, recipient: 'c1', text: 'THE ROUND 1 PROMPT', gate: null, prompt: 'THE ROUND 1 PROMPT', heldAt: null, status: 'delivered', code: null, composedAt: 'x', deliveredAt: 'x', choice: submitted.choice! },
};
const net = () => backend(() => detail({ rounds: [submitted, current], threads: THREADS, proposals: [] }, { round: { n: 2, state: 'drafting' }, turn: 'worker' }), [
  [new RegExp(`^GET api/sessions/${ID}/rounds/1$`), record],
]);

test('History lists every round newest first with its state, choice, commit, spec version and tally', async () => {
  // Invariant: the round summaries come from the detail's `rounds`; only submitted rounds expand.
  net();
  openSession('view=history');
  const r1 = await screen.findByRole('region', { name: /^Round 1/ });
  const r2 = screen.getByRole('region', { name: /^Round 2/ });
  expect(r2.compareDocumentPosition(r1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(r1.textContent).toContain('Commit: “Validate the port”');
  expect(r1.textContent).toContain('abc1234 Validate the port');
  expect(r1.textContent).toContain('spec v2');
  expect(r1.textContent).toContain('1 approved · 1 rejected · 1 with your edit · 1 of your changes');
  expect(within(r1).getByRole('button', { name: /Round 1/ }).getAttribute('aria-expanded')).toBe('false');
  expect(within(r2).queryByRole('button')).toBeNull();
});

test('a past round expands through the route into its frozen record', async () => {
  // Invariant: History renders a submitted round from `GET …/rounds/:n` (its record), with the worker's outcome and the record's threads only.
  installBridge();
  const n = net();
  openSession('view=history');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /Round 1/ }));
  expect(parseRoute(location.search).round).toBe('1');
  const p1 = await screen.findByRole('article', { name: /Title p1/ });
  expect(within(p1).getByText(/^Committed/).textContent).toBe('Committed abc1234 · your edit');
  // Approved, its hunk is accepted: collapsed until expanded, its edit with it.
  await user.click(within(p1).getByRole('button', { name: /^✓ Accepted/ }));
  expect(within(p1).getByRole('grid', { name: 'Proposed → yours in a.js' })).toBeTruthy();
  expect(within(p1).queryByRole('button', { name: /Approve|Reject|Comment/ })).toBeNull();
  expect(within(p1).queryByRole('link', { name: 'Open in editor' })).toBeNull();
  expect(p1.textContent).toContain('on p1');
  expect(within(await screen.findByRole('article', { name: /Title p2/ })).getByText('Rejected')).toBeTruthy();
  const mine = screen.getByRole('region', { name: 'Your changes outside any proposal in round 1' });
  expect(within(mine).getByRole('grid', { name: 'Changes in c.js' }).textContent).toContain('mine');
  // Frozen line numbers no longer match the working tree: labelled, but nothing to open, even inside cc.
  expect(within(mine).getByText('c.js')).toBeTruthy();
  expect(screen.queryAllByRole('link', { name: /^Open L/ })).toHaveLength(0);
  const others = screen.getByRole('region', { name: 'Threads of round 1' });
  expect(others.textContent).toContain('the note');
  expect(others.textContent).not.toContain('a later thread');
  expect(screen.getByRole('region', { name: 'Views when round 1 was submitted' }).textContent).toContain('1 file · +3 −1');
  expect(screen.getByLabelText('Prompt of round 1').textContent).toBe('THE ROUND 1 PROMPT');
  expect(n.count(`GET api/sessions/${ID}/rounds/1`)).toBe(1);
});

test('a History link with round= opens that round; pressing it again collapses it', async () => {
  net();
  openSession('view=history&round=1');
  await screen.findByRole('article', { name: /Title p1/ });
  await userEvent.setup().click(screen.getByRole('button', { name: /Round 1/ }));
  await waitFor(() => expect(screen.queryByRole('article', { name: /Title p1/ })).toBeNull());
  expect(parseRoute(location.search).round).toBeUndefined();
});

test('with no submitted round History says so', async () => {
  backend(() => detail({ rounds: [{ ...current, n: 1, state: 'review' }] }));
  openSession('view=history');
  expect(await screen.findByText('No submitted rounds yet')).toBeTruthy();
});

test('a submitted round with no proposals reads as having none in History', async () => {
  // Invariant: an empty round's History row says so instead of listing zero counts.
  const empty: RoundSummary = { ...submitted, tally: { approved: 0, rejected: 0, noVerdict: 0, partial: 0, edited: 0, userChanges: 0 } };
  backend(() => detail({ rounds: [empty, { ...current, n: 2 }], proposals: [] }, { round: { n: 2, state: 'drafting' }, turn: 'worker' }));
  openSession('view=history');
  const r1 = await screen.findByRole('region', { name: /^Round 1/ });
  expect(r1.textContent).toContain('No proposals');
  expect(r1.textContent).not.toContain('0 approved');
});

const cont: RoundSummary = { ...submitted, n: 1, choice: { mode: 'continue', message: null, finish: false } };
const drafting = { round: { n: 3, state: 'drafting' as const }, turn: 'worker' as const };

test('a Continue round whose staged work a later Commit landed names that round, and the Commit round shows its commit bare', async () => {
  // Invariant: a commit shows unlabelled only on a round that chose Commit; a Continue round carrying it names the Commit round with the same sha.
  backend(() => detail({ rounds: [cont, { ...submitted, n: 2 }, { ...current, n: 3 }], proposals: [] }, drafting));
  openSession('view=history');
  const r1 = await screen.findByRole('region', { name: /^Round 1/ });
  const r2 = screen.getByRole('region', { name: /^Round 2/ });
  expect(r1.textContent).toContain('committed in round 2 · abc1234 Validate the port');
  expect(r1.textContent).not.toContain('Continueabc1234');
  expect(r2.textContent).toContain('abc1234 Validate the port');
  expect(r2.textContent).not.toContain('committed in round');
  expect(r2.textContent).not.toContain('committed later');
});

test('a Continue round whose commit no later Commit round carries reads as committed later', async () => {
  // Invariant: a commit stamped on a non-Commit round is never shown bare, even with no Commit round to name.
  backend(() => detail({ rounds: [cont, { ...current, n: 2 }], proposals: [] }, { round: { n: 2, state: 'drafting' }, turn: 'worker' }));
  openSession('view=history');
  const r1 = await screen.findByRole('region', { name: /^Round 1/ });
  expect(r1.textContent).toContain('committed later · abc1234 Validate the port');
});

test('a past partly accepted card shows its accepted hunk collapsed and expandable, read-only, and the tally counts it', async () => {
  // Invariant: History renders the record's accepts as the Round tab did, with no control that would change them.
  const hs = [hunk('a.js', 'h-a', 'kept', 4), hunk('a.js', 'h-b', 'rest', 30)];
  const partial = proposal('p3', {
    hunks: hs, accepted: ['h-a'], state: 'staged', outcome: { value: 'staged', sha: null },
    attribution: { live: 'unchanged', regions: hs.map((h) => ({ hunkId: h.id, file: 'a.js', kind: 'lines' as const, byFile: null, live: 'unchanged' as const, startLine: 1, endLine: 7, edit: null, liveHunkIds: [h.id] })), liveHunks: hs, entangledWith: [] },
  });
  const tally = { ...submitted.tally!, approved: 0, rejected: 0, partial: 1, edited: 0, userChanges: 0 };
  backend(() => detail({ rounds: [{ ...submitted, tally }, current], threads: [], proposals: [] }, { round: { n: 2, state: 'drafting' }, turn: 'worker' }), [
    [new RegExp(`^GET api/sessions/${ID}/rounds/1$`), { ...record, round: { ...submitted, tally }, proposals: [partial] }],
  ]);
  openSession('view=history&round=1');
  const c = await screen.findByRole('article', { name: /Title p3/ });
  expect(screen.getByRole('region', { name: /^Round 1/ }).textContent).toContain('0 approved · 0 rejected · 1 partly accepted');
  expect(within(c).getByText('Staged · 1 of 2 hunks')).toBeTruthy();
  const grid = within(c).getByRole('grid', { name: 'Changes in a.js' });
  expect(grid.textContent).not.toContain('kept');
  expect(grid.textContent).toContain('rest');
  expect(within(c).queryByRole('button', { name: /^(Accept|Un-accept) / })).toBeNull();
  await userEvent.setup().click(within(grid).getByRole('button', { name: /^✓ Accepted · L4/ }));
  expect(grid.textContent).toContain('kept');
  expect(within(c).getByRole('button', { name: 'Collapse L4 of a.js' })).toBeTruthy();
  expect(within(c).queryByRole('button', { name: /^(Accept|Un-accept) / })).toBeNull();
});

test('History has the Ignore whitespace option, and with it on a frozen card folds a whitespace-only hunk', async () => {
  // Invariant: frozen cards honour the same per-browser setting as the Round tab; the control offers no Context lines.
  const ws = { ...hunk('c.js', 'u2', '    x', 4), lines: [{ t: 'del' as const, old: 4, new: null, text: '  x' }, { t: 'add' as const, old: null, new: 4, text: '    x' }] } as FileHunk;
  backend(() => detail({ rounds: [submitted, current], threads: THREADS, proposals: [] }, { round: { n: 2, state: 'drafting' }, turn: 'worker' }), [
    [new RegExp(`^GET api/sessions/${ID}/rounds/1$`), { ...record, userChanges: [ws] }],
  ]);
  openSession('view=history&round=1');
  const user = userEvent.setup();
  const section = await screen.findByRole('region', { name: /Your changes outside any proposal in round 1/ });
  expect(section.textContent).not.toContain('Only whitespace changed here');
  await user.click(screen.getByRole('button', { name: 'Diff options' }));
  expect(screen.queryByText('Context lines')).toBeNull();
  await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Ignore whitespace' }));
  await waitFor(() => expect(section.textContent).toContain('Only whitespace changed here'));
});

test('History shows each reopen under its round\'s head with its reason, submitted or not', async () => {
  // Invariant: the user can see, per round, every time the worker took it back from review and why (`reopens`).
  backend(() => detail({
    rounds: [{ ...submitted, reopens: [{ at: 'a1', reason: 'rename five' }] }, { ...current, reopens: [{ at: 'a2', reason: 'split the check' }, { at: 'a3', reason: 'and the docs' }] }],
    proposals: [],
  }, { round: { n: 2, state: 'drafting' }, turn: 'worker' }));
  openSession('view=history');
  const r1 = await screen.findByRole('region', { name: /^Round 1/ });
  const r2 = screen.getByRole('region', { name: /^Round 2/ });
  expect(within(r1).getByText('Reopened: rename five')).toBeTruthy();
  expect(within(r2).getAllByText(/^Reopened: /).map((e) => e.textContent)).toEqual(['Reopened: split the check', 'Reopened: and the docs']);
});
