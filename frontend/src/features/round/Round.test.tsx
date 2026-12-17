import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { App } from '@/App';
import { resetDiffPrefs } from '@/core/state/diffPrefs';
import { RowDiff } from './Hunks';
import { installBridge } from '@/core/test/fakeBridge';
import { FakeEventSource, installFakeEventSource } from '@/core/test/fakeEventSource';
import type { FileEntry } from '@/core/lib/types';
import { json, stubFetch } from '@/core/test/stubFetch';
import type { DiffRow, FileHunk, Proposal, SessionDetail, SessionSummary } from '@/lib/types';
import { IDLE_POLL_MS, REVIEW_POLL_MS } from '@/state/session';
import { viewport } from '@/test/session';

const ID = 's-0123456789';
const summary = (state: SessionSummary['round']['state']): SessionSummary => ({
  id: ID, title: 'Validate the port', project: 'app', worktree: 'pair', branch: 'pair', baseBranch: 'main', worker: 'w1', conductor: 'c1',
  status: 'active', outcome: null, round: { n: 1, state }, specVersion: 2, turn: state === 'review' ? 'human' : 'worker', lastSubmission: null,
  counts: { threads: { open: 0, resolved: 0, outdated: 0 } },
  createdAt: '2026-01-01T00:00:00.000Z', lastActivityAt: '2026-01-01T00:00:00.000Z', link: `http://cc.internal/#plugin/code-together/?session=${ID}`,
});
const hunk = (file: string, id: string, text: string, at = 10): FileHunk => ({
  id, kind: 'text', header: `@@ -${at} +${at} @@`, oldStart: at, oldLines: 1, newStart: at, newLines: 1, file, fileStatus: 'modified',
  lines: [{ t: 'del', old: at, new: null, text: 'old' }, { t: 'add', old: null, new: at, text }],
});
const EDIT: DiffRow[] = [{ kind: 'ctx', oldN: 1, newN: 1, text: 'l9' }, { kind: 'del', oldN: 2, newN: null, text: 'ten' }, { kind: 'add', oldN: null, newN: 2, text: 'TEN' }];
const proposal = (id: string, over: Partial<Proposal> = {}): Proposal => {
  const h = hunk('a.js', `h-${id}`, `draft ${id}`);
  return {
    id, round: 1, title: `Title ${id}`, why: `Because **${id}**`, specRef: null, proposedBy: { kind: 'session', sessionId: 'w1', role: 'worker' },
    createdAt: '2026-01-01T00:00:00.000Z', hunks: [h], verdict: null, accepted: [], state: 'proposed', edited: false, lost: false, entangled: false, commented: false, outcome: null,
    attribution: { live: 'unchanged', regions: [{ hunkId: h.id, file: 'a.js', kind: 'lines', byFile: null, live: 'unchanged', startLine: 7, endLine: 13, edit: null, liveHunkIds: [h.id] }], liveHunks: [h], entangledWith: [] },
    ...over,
  };
};
const edited = proposal('p1', {
  edited: true,
  attribution: { live: 'edited', regions: [{ hunkId: 'h-p1', file: 'a.js', kind: 'lines', byFile: null, live: 'edited', startLine: 7, endLine: 13, edit: EDIT, liveHunkIds: ['live1'] }], liveHunks: [hunk('a.js', 'live1', 'TEN')], entangledWith: [] },
});
const lost = proposal('p2', { lost: true, attribution: { live: 'lost', regions: [{ hunkId: 'h-p2', file: 'b.js', kind: 'lines', byFile: null, live: 'lost', startLine: null, endLine: null, edit: null, liveHunkIds: [] }], liveHunks: [], entangledWith: [] } });
const tangled = (id: string, other: string) => proposal(id, { entangled: true, attribution: { ...proposal(id).attribution!, entangledWith: [other] } });

function detail(state: SessionSummary['round']['state'], over: Partial<SessionDetail> = {}): SessionDetail {
  return {
    ok: true, session: summary(state),
    spec: { version: 2, text: '# Port check\n\n- range 1..65535\n', by: { kind: 'session', sessionId: 'w1', role: 'worker' }, at: 'x', note: 'range', diff: [{ kind: 'add', oldN: null, newN: 3, text: '- range 1..65535' }] },
    views: { round: { files: [], hunks: 0 }, staged: { files: [], hunks: 0 }, whole: { files: [], hunks: 0, commits: [] } },
    viewError: null, proposals: [], userChanges: [], unproposed: [], threads: [], rounds: [], submissions: [], ...over,
  };
}

/** The backend of one session whose detail is `d()` on every read; verdict and spec writes answer with `write`. */
function backend(d: () => SessionDetail, write: (url: URL, init?: RequestInit) => unknown = () => ({ ok: true })) {
  installFakeEventSource();
  return stubFetch([
    [/^GET api\/sessions\?status=open$/, () => ({ ok: true, sessions: [d().session] })],
    [new RegExp(`^GET api/sessions/${ID}$`), () => d()],
    [new RegExp(`^GET api/sessions/${ID}/spec/1$`), { ok: true, spec: { version: 1, text: '# Port check v1\n', by: { kind: 'session', sessionId: 'c1', role: 'conductor' }, at: 'x', note: null, diff: null } }],
    [new RegExp(`^PUT api/sessions/${ID}/`), write],
  ]);
}
const open = () => { history.replaceState(null, '', `?session=${ID}`); render(<App />); };
const card = (id: string) => screen.findByRole('article', { name: new RegExp(`Title ${id}`) });

test('a reopened drafting round says the worker reopened it, with its latest reason, and that unchanged verdicts return', async () => {
  // Invariant: while the worker redoes a round it took back from review, the user sees why and that it is the worker's turn.
  const round = { n: 1, state: 'drafting' as const, openedAt: 'x', readyAt: null, submittedAt: null, specVersion: null, choice: null, commit: null, tally: null };
  backend(() => detail('drafting', { rounds: [{ ...round, reopens: [{ at: 'a1', reason: 'old reason' }, { at: 'a2', reason: 'rename five to FIVE' }] }] }));
  open();
  const alert = await screen.findByRole('alert');
  expect(within(alert).getByText('Worker reopened round 1')).toBeTruthy();
  expect(within(alert).getByText('rename five to FIVE')).toBeTruthy();
  expect(within(alert).queryByText('old reason')).toBeNull();
  expect(alert.textContent).toContain('your verdicts on changes that come back unchanged return');
});

test('a verdict button records the verdict, shows it pressed, and pressing it again clears it', async () => {
  // Invariant: the card writes the human's verdict through PUT …/verdict and reflects the stored one (aria-pressed).
  let current = detail('review', { proposals: [proposal('p3')] });
  const api = backend(() => current, (u, init) => {
    const { verdict } = JSON.parse(String(init!.body));
    const p = current.proposals[0];
    current = { ...current, proposals: [{ ...p, verdict, state: verdict ?? 'proposed' }] };
    return { ok: true, proposal: { id: 'p3', verdict } };
  });
  open();
  const user = userEvent.setup();
  const approve = within(await card('p3')).getByRole('button', { name: 'Approve' });
  expect(approve.getAttribute('aria-pressed')).toBe('false');
  await user.click(approve);
  await waitFor(() => expect(within(screen.getByRole('article', { name: /Title p3/ })).getByRole('button', { name: 'Approve' }).getAttribute('aria-pressed')).toBe('true'));
  expect(within(screen.getByRole('article', { name: /Title p3/ })).getByText('Approved')).toBeTruthy();
  await user.click(within(screen.getByRole('article', { name: /Title p3/ })).getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(api.calls.filter((c) => c.method === 'PUT').length).toBe(2));
  expect(api.calls.filter((c) => c.method === 'PUT').map((c) => [c.url.pathname, c.body])).toEqual([
    [`/api/sessions/${ID}/proposals/p3/verdict`, { verdict: 'approved' }],
    [`/api/sessions/${ID}/proposals/p3/verdict`, { verdict: null }],
  ]);
});

test('an edited proposal shows the user\'s edit as proposed → yours, and rejecting it asks first', async () => {
  // Invariant: rejecting an edited proposal reverts the user's edit too, so it is confirmed before the verdict is written.
  const api = backend(() => detail('review', { proposals: [edited] }));
  open();
  const user = userEvent.setup();
  const c = await card('p1');
  expect(within(c).getByText(/Approved|No verdict/).textContent).toBe('No verdict · your edit');
  const rows = within(c).getByRole('grid', { name: 'Proposed → yours in a.js' });
  expect(within(rows).getAllByRole('row').map((r) => r.textContent)).toEqual([expect.stringContaining('l9'), expect.stringContaining('ten'), expect.stringContaining('TEN')]);
  await user.click(within(c).getByRole('button', { name: 'Reject' }));
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('Rejecting reverts this region, including your edit.');
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(api.calls.some((x) => x.method === 'PUT')).toBe(false);
  await user.click(within(c).getByRole('button', { name: 'Reject' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Reject' }));
  await waitFor(() => expect(api.calls.find((x) => x.method === 'PUT')?.body).toEqual({ verdict: 'rejected' }));
});

test('a lost proposal says so and cannot be approved; entangled ones name each other', async () => {
  backend(() => detail('review', { proposals: [lost, tangled('p3', 'p4'), tangled('p4', 'p3')] }));
  open();
  const l = await card('p2');
  expect(l.textContent).toContain('Can’t find this proposal’s lines after your edits');
  expect((within(l).getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true);
  expect((within(l).getByRole('button', { name: 'Reject' }) as HTMLButtonElement).disabled).toBe(false);
  expect((await card('p3')).textContent).toContain('Your edit joined this with p4: give them the same verdict.');
  expect((await card('p4')).textContent).toContain('Your edit joined this with p3');
});

test('in review the user\'s changes outside any proposal get their own section, with an Open link per hunk inside cc', async () => {
  // Invariant: the user's changes are labelled by file and each hunk opens its own file at its own lines; the card's Where row keeps its region link.
  installBridge();
  backend(() => detail('review', { proposals: [proposal('p1')], userChanges: [hunk('c.js', 'u1', 'mine', 20)] }));
  open();
  const section = await screen.findByRole('region', { name: 'Your changes outside any proposal' });
  expect(section.textContent).toContain('The worker keeps these and proposes them next round.');
  expect(within(section).getByRole('link', { name: /^Open L20 / }).getAttribute('href')).toBe('http://cc.internal/#open/file/?project=app&worktree=pair&path=c.js&line=20');
  expect(within(await card('p1')).getByRole('link', { name: 'Open in editor' }).getAttribute('href')).toBe('http://cc.internal/#open/file/?project=app&worktree=pair&path=a.js&line=7&endLine=13');
  expect(screen.getByText('Edit the files in your own editor; changes show here within seconds.')).toBeTruthy();
});

const multi = () => proposal('m1', {
  hunks: [hunk('a.js', 'm-a1', 'one', 4), hunk('a.js', 'm-a2', 'two', 30), hunk('b.js', 'm-b1', 'three', 8)],
  attribution: { live: 'unchanged', regions: [], liveHunks: [hunk('a.js', 'm-a1', 'one', 4), hunk('a.js', 'm-a2', 'two', 30), hunk('b.js', 'm-b1', 'three', 8), hunk('gone.js', 'm-g1', 'bye', 2)], entangledWith: [] },
});

test('a card with hunks in several files labels each file once, before its hunks', async () => {
  // Invariant: every hunk grid follows its own file's label, and consecutive hunks of one file share a single label.
  backend(() => detail('review', { proposals: [multi()] }));
  open();
  const c = await card('m1');
  const order = [...c.querySelectorAll('[data-file-label],[role="grid"]')].map((el) => (el.hasAttribute('data-file-label') ? `label:${el.getAttribute('data-file-label')}` : `grid:${el.getAttribute('aria-label')}`));
  expect(order).toEqual(['label:a.js', 'grid:Changes in a.js', 'label:b.js', 'grid:Changes in b.js', 'label:gone.js', 'grid:Changes in gone.js']);
});

test('in review inside cc each hunk opens its own file at its own lines; a deleted file has no link', async () => {
  // Invariant: the href names the hunk's own file and its new-side span; a file the working tree no longer has offers none.
  installBridge();
  const m = multi();
  const gone = { ...m.attribution!.liveHunks[3], fileStatus: 'deleted' as const };
  m.attribution!.liveHunks[3] = gone;
  backend(() => detail('review', { proposals: [m] }));
  open();
  const c = await card('m1');
  const links = within(c).getAllByRole('link', { name: /^Open L/ });
  expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
    ['Open L4', 'http://cc.internal/#open/file/?project=app&worktree=pair&path=a.js&line=4'],
    ['Open L30', 'http://cc.internal/#open/file/?project=app&worktree=pair&path=a.js&line=30'],
    ['Open L8', 'http://cc.internal/#open/file/?project=app&worktree=pair&path=b.js&line=8'],
  ]);
  expect(links.map((a) => a.getAttribute('aria-label'))).toEqual(['Open L4 of a.js in editor', 'Open L30 of a.js in editor', 'Open L8 of b.js in editor']);
});

test('a hunk with no lines to show offers the file itself', async () => {
  // Invariant: a non-text hunk has no span, so its row links the file with no line.
  installBridge();
  const bin: FileHunk = { id: 'bin', kind: 'file', lines: [], file: 'img.png', fileStatus: 'modified' };
  backend(() => detail('review', { userChanges: [bin] }));
  open();
  const section = await screen.findByRole('region', { name: 'Your changes outside any proposal' });
  expect(within(section).getByRole('link', { name: 'Open img.png in editor' }).getAttribute('href')).toBe('http://cc.internal/#open/file/?project=app&worktree=pair&path=img.png');
});

const STAGED_FILE: FileEntry = { path: 'a.js', oldPath: null, status: 'modified', additions: 1, deletions: 1, binary: false, tooLarge: false, sig: 'x', hunkIds: ['s1'] };

test('in review with no proposals: the Round tab says nothing is left to review, and Submit round and Finish session are enabled', async () => {
  // Invariant: an empty round is actionable from the header, with staged work to commit.
  installBridge();
  backend(() => detail('review', { views: { round: { files: [], hunks: 0 }, staged: { files: [STAGED_FILE], hunks: 1 }, whole: { files: [], hunks: 0, commits: [] } } }));
  open();
  expect(await screen.findByRole('region', { name: 'Nothing left to review' })).toBeTruthy();
  expect(screen.queryAllByRole('article')).toHaveLength(0);
  expect((screen.getByRole('button', { name: 'Submit round' }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole('button', { name: 'Finish session' }) as HTMLButtonElement).disabled).toBe(false);
});

test('in review with no proposals and nothing staged: the same empty state shows', async () => {
  // Invariant: the empty state shows with or without staged work.
  installBridge();
  backend(() => detail('review'));
  open();
  expect(await screen.findByRole('region', { name: 'Nothing left to review' })).toBeTruthy();
  expect(screen.queryAllByRole('article')).toHaveLength(0);
});

test('while the worker drafts: the banner, read-only cards, and what is not proposed yet', async () => {
  installBridge();
  const p = { ...proposal('p1'), attribution: null };
  backend(() => detail('drafting', { proposals: [p], unproposed: [hunk('b.js', 'h9', 'wip', 5)] }));
  open();
  expect((await screen.findByRole('alert')).textContent).toContain('Worker is drafting round 1');
  const c = await card('p1');
  expect(within(c).queryByRole('button', { name: 'Approve' })).toBeNull();
  const loose = screen.getByRole('region', { name: 'Not proposed' });
  expect(within(loose).getByRole('grid', { name: 'Changes in b.js' }).textContent).toContain('wip');
  expect(within(loose).queryByRole('link')).toBeNull();
  // The worker owns the files meanwhile: no hunk link on a card either.
  expect(within(c).queryByRole('link', { name: /^Open L/ })).toBeNull();
  expect(within(loose).getByText('b.js')).toBeTruthy();
});

test('the session detail is polled every REVIEW_POLL_MS while the round is in review, every IDLE_POLL_MS otherwise', async () => {
  // Invariant: edits in the user's own editor emit no event, so a round in review is re-read at the faster pace.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  let state: SessionSummary['round']['state'] = 'review';
  const api = backend(() => detail(state));
  open();
  await screen.findByRole('heading', { level: 2, name: 'Validate the port' });
  const reads = () => api.count(`GET api/sessions/${ID}`);
  const first = reads();
  await act(() => vi.advanceTimersByTimeAsync(REVIEW_POLL_MS + 50));
  expect(reads()).toBe(first + 1);
  state = 'drafting';
  await act(() => vi.advanceTimersByTimeAsync(REVIEW_POLL_MS + 50));
  const drafting = reads();
  await act(() => vi.advanceTimersByTimeAsync(REVIEW_POLL_MS + 50));
  expect(reads()).toBe(drafting);
  await act(() => vi.advanceTimersByTimeAsync(IDLE_POLL_MS));
  expect(reads()).toBe(drafting + 1);
});

test('the spec: an older version and the changes since the one before; a save that conflicts keeps the draft', async () => {
  // Invariant: SPEC_CONFLICT never discards what the user typed.
  const api = backend(() => detail('review'), () => json({ ok: false, code: 'SPEC_CONFLICT', reason: 'moved', version: 3 }, 409));
  open();
  const user = userEvent.setup();
  const spec = await screen.findByRole('region', { name: 'Spec' });
  await user.click(within(spec).getByRole('button', { name: 'Changes since v1' }));
  expect(within(spec).getByRole('grid', { name: 'Changes from v1 to v2' }).textContent).toContain('- range 1..65535');
  await user.selectOptions(within(spec).getByRole('combobox', { name: 'Spec version' }), '1');
  expect(await within(spec).findByRole('heading', { name: 'Port check v1' })).toBeTruthy();
  await user.selectOptions(within(spec).getByRole('combobox', { name: 'Spec version' }), '2');
  await user.click(within(spec).getByRole('button', { name: 'Changes since v1' }));
  await user.click(within(spec).getByRole('button', { name: 'Edit' }));
  const box = within(spec).getByRole('textbox', { name: 'Spec text' });
  await user.clear(box);
  await user.type(box, 'my version');
  await user.click(within(spec).getByRole('button', { name: 'Save as v3' }));
  expect(await within(spec).findByText(/The spec changed to v2 while you were editing/)).toBeTruthy();
  expect((within(spec).getByRole('textbox', { name: 'Spec text' }) as HTMLTextAreaElement).value).toBe('my version');
  expect(api.calls.find((c) => c.method === 'PUT')?.body).toEqual({ text: 'my version', base: 2 });
});

test('an unsaved spec draft survives switching tabs and the window crossing the desktop breakpoint', async () => {
  // Invariant: what the user typed into the spec is kept until they save or cancel, wherever the spec panel is shown.
  const vp = viewport(true);
  backend(() => detail('review'));
  open();
  const user = userEvent.setup();
  const draftBox = () => within(screen.getByRole('region', { name: 'Spec' })).getByRole('textbox', { name: 'Spec text' }) as HTMLTextAreaElement;
  await user.click(within(await screen.findByRole('region', { name: 'Spec' })).getByRole('button', { name: 'Edit' }));
  await user.clear(draftBox());
  await user.type(draftBox(), 'my draft');
  await vp.set(false);
  expect(screen.queryByRole('region', { name: 'Spec' })).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'Spec' }));
  expect(draftBox().value).toBe('my draft');
  await user.click(screen.getByRole('tab', { name: /Round/ }));
  await user.click(screen.getByRole('tab', { name: 'Spec' }));
  expect(draftBox().value).toBe('my draft');
  await vp.set(true);
  expect(draftBox().value).toBe('my draft');
});

test('a verdict button keeps keyboard focus while its write is in flight, and ignores presses until it lands', async () => {
  // Invariant: the pressed button stays focused and focusable (aria-disabled, not disabled) so a keyboard user can act
  // again once the write lands; presses while it is in flight send nothing.
  let land!: () => void;
  let current = detail('review', { proposals: [proposal('p3')] });
  const api = backend(() => current, (_u, init) => new Promise((done) => {
    land = () => {
      const { verdict } = JSON.parse(String(init!.body));
      current = { ...current, proposals: [{ ...current.proposals[0], verdict, state: verdict ?? 'proposed' }] };
      done({ ok: true, proposal: { id: 'p3', verdict } });
    };
  }));
  open();
  const user = userEvent.setup();
  const approve = () => within(screen.getByRole('article', { name: /Title p3/ })).getByRole('button', { name: 'Approve' }) as HTMLButtonElement;
  await card('p3');
  approve().focus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(approve().getAttribute('aria-disabled')).toBe('true'));
  expect([document.activeElement === approve(), approve().disabled]).toEqual([true, false]);
  await user.keyboard('{Enter}');
  expect(api.calls.filter((c) => c.method === 'PUT').length).toBe(1);
  await act(async () => land());
  await waitFor(() => expect(approve().getAttribute('aria-pressed')).toBe('true'));
  expect(document.activeElement).toBe(approve());
  await user.keyboard('{Enter}');
  await waitFor(() => expect(api.calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ verdict: 'approved' }, { verdict: null }]));
});

test("a proposal whose file is attributed as a whole says the user's edit there can't be compared, and why, and rejecting it asks first", async () => {
  // Invariant: a file-level attribution never hides the user's edit: the card is marked edited, says the edit can't be
  // compared with the proposal for the reason the region gives (the file's own size, or the round's read limit), and a
  // reject still asks before reverting the edit.
  const whole = (id: string, file: string, byFile: 'tooLarge' | 'readLimit') => proposal(id, {
    edited: true,
    attribution: { live: 'edited', regions: [{ hunkId: `h-${id}`, file, kind: 'file', byFile, live: 'edited', startLine: null, endLine: null, edit: null, liveHunkIds: [`h-${id}`, `u-${id}`] }], liveHunks: [hunk(file, `h-${id}`, 'ten'), hunk(file, `u-${id}`, 'mine', 5000)], entangledWith: [] },
  });
  const api = backend(() => detail('review', { proposals: [whole('p5', 'big.txt', 'tooLarge'), whole('p6', 'b.txt', 'readLimit')] }));
  open();
  const user = userEvent.setup();
  const c = await card('p5');
  expect(c.textContent).toMatch(/Your edit in big\.txt can’t be compared with the proposal: the file is too large/);
  expect((await card('p6')).textContent).toMatch(/Your edit in b\.txt can’t be compared with the proposal: this round’s files are too large to read together/);
  await user.click(within(c).getByRole('button', { name: 'Reject' }));
  expect((await screen.findByRole('dialog')).textContent).toContain('Rejecting reverts this region, including your edit.');
  expect(api.calls.some((x) => x.method === 'PUT')).toBe(false);
});

test('a spec version written while the user edits is never overwritten unseen: the save goes against the version edited', async () => {
  // Invariant: a draft keeps the version it started from. A newer version arriving is shown; a save is refused
  // SPEC_CONFLICT; only a save after that refusal replaces the newer version.
  let current = detail('review');
  const api = backend(() => current, (_u, init) => {
    const { base } = JSON.parse(String(init!.body));
    if (base !== current.spec.version) return json({ ok: false, code: 'SPEC_CONFLICT', reason: 'moved', version: current.spec.version }, 409);
    return { ok: true, spec: { version: current.spec.version + 1, at: 'x', unchanged: false } };
  });
  open();
  const user = userEvent.setup();
  const spec = await screen.findByRole('region', { name: 'Spec' });
  await user.click(within(spec).getByRole('button', { name: 'Edit' }));
  const box = within(spec).getByRole('textbox', { name: 'Spec text' });
  await user.clear(box);
  await user.type(box, 'mine');
  current = detail('review', { spec: { ...current.spec, version: 3, text: '# worker v3\n', note: null } });
  act(() => FakeEventSource.last!.emit({ id: ID, rev: 2 }));
  expect(await within(spec).findByText(/The spec changed to v3 while you were editing/)).toBeTruthy();
  expect((within(spec).getByRole('textbox', { name: 'Spec text' }) as HTMLTextAreaElement).value).toBe('mine');
  await user.click(within(spec).getByRole('button', { name: 'Save as v4' }));
  expect(await within(spec).findByText(/then save to replace it/)).toBeTruthy();
  await user.click(within(spec).getByRole('button', { name: 'Save as v4' }));
  await waitFor(() => expect(api.calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ text: 'mine', base: 2 }, { text: 'mine', base: 3 }]));
});

// A proposal of three frozen hunks (a.js L4, a.js L30, b.js L8), each region holding its own live hunk.
const Q = [hunk('a.js', 'q-a1', 'one', 4), hunk('a.js', 'q-a2', 'two', 30), hunk('b.js', 'q-b1', 'three', 8)];
const region = (h: FileHunk, over: Partial<Proposal['attribution'] & object>['regions'] extends (infer R)[] | undefined ? Partial<R> : never = {}) => ({
  hunkId: h.id, file: h.file, kind: 'lines' as const, byFile: null, live: 'unchanged' as const, startLine: 1, endLine: 7, edit: null, liveHunkIds: [h.id], ...over,
});
const three = (over: Partial<Proposal> = {}) => proposal('q1', {
  hunks: Q, attribution: { live: 'unchanged', regions: Q.map((h) => region(h)), liveHunks: Q, entangledWith: [] }, ...over,
});

/** A session in review holding `p`, whose verdict and accept writes update it as the backend's normal form would. */
function judging(p: Proposal) {
  let current = detail('review', { proposals: [p] });
  const api = backend(() => current, (u, init) => {
    const body = JSON.parse(String(init!.body));
    const q = current.proposals[0];
    const all = q.hunks.map((h) => h.id);
    const was = q.verdict === 'approved' ? all : q.accepted;
    let next: Proposal;
    if (u.pathname.endsWith('/accepted')) {
      const acc = all.filter((h) => (body.accepted ? [...was, ...body.hunks] : was.filter((x) => !body.hunks.includes(x))).includes(h));
      const approved = acc.length === all.length;
      const verdict = approved ? 'approved' : q.verdict === 'approved' ? null : q.verdict;
      next = { ...q, verdict, state: verdict ?? 'proposed', accepted: approved ? [] : acc };
    } else next = { ...q, verdict: body.verdict, state: body.verdict ?? 'proposed', accepted: body.verdict === 'approved' ? [] : q.accepted };
    current = { ...current, proposals: [next] };
    return { ok: true, proposal: { id: q.id, verdict: next.verdict, accepted: next.accepted } };
  });
  return { api, puts: () => api.calls.filter((c) => c.method === 'PUT').map((c) => [c.url.pathname.split('/').pop(), c.body]) };
}
const qCard = () => screen.getByRole('article', { name: /Title q1/ });
const grid = (file: string) => within(qCard()).getByRole('grid', { name: `Changes in ${file}` });

test('Accept sends the hunk\'s frozen ids and collapses it to one row, focus on its expand button; expanding shows its lines; Un-accept reopens it, focus on Accept', async () => {
  // Invariant: the accept unit is a displayed hunk (its regions' frozen hunk ids go to PUT …/accepted); an accepted hunk
  // collapses to a row that expands (aria-expanded, aria-controls its rowgroup) and un-accepts; keyboard focus moves to
  // the control that replaces the one pressed.
  const { puts } = judging(three());
  open();
  const user = userEvent.setup();
  await card('q1');
  within(qCard()).getByRole('button', { name: 'Accept L4 of a.js' }).focus();
  await user.keyboard('{Enter}');
  const expand = await within(grid('a.js')).findByRole('button', { name: /^✓ Accepted · L4 · \+1 −1$/ });
  await waitFor(() => expect(document.activeElement).toBe(expand));
  expect(puts()).toEqual([['accepted', { hunks: ['q-a1'], accepted: true }]]);
  expect(expand.getAttribute('aria-expanded')).toBe('false');
  expect(document.getElementById(expand.getAttribute('aria-controls')!)?.getAttribute('role')).toBe('rowgroup');
  expect(grid('a.js').textContent).not.toContain('one');
  expect(grid('a.js').textContent).toContain('two');
  expect(within(qCard()).getByText('Partly accepted · 1 of 3')).toBeTruthy();

  await user.click(expand);
  expect(grid('a.js').textContent).toContain('one');
  expect(within(qCard()).getByRole('button', { name: 'Accept L4 of a.js' }).getAttribute('aria-pressed')).toBe('true');
  await user.click(within(qCard()).getByRole('button', { name: 'Collapse L4 of a.js' }));
  expect(grid('a.js').textContent).not.toContain('one');

  await user.click(within(qCard()).getByRole('button', { name: 'Un-accept L4 of a.js' }));
  await waitFor(() => expect(document.activeElement).toBe(within(qCard()).getByRole('button', { name: 'Accept L4 of a.js' })));
  expect(within(qCard()).getByRole('button', { name: 'Accept L4 of a.js' }).getAttribute('aria-pressed')).toBe('false');
  expect(puts().at(-1)).toEqual(['accepted', { hunks: ['q-a1'], accepted: false }]);
  expect(within(qCard()).getByText('No verdict')).toBeTruthy();
});

test('Approve collapses every hunk, an expanded one included; Reject reads Reject rest while hunks are accepted', async () => {
  // Invariant: approval accepts every hunk, so every hunk collapses; with hunks accepted, Reject names what it rejects.
  judging(three({ accepted: ['q-a1'] }));
  open();
  const user = userEvent.setup();
  await card('q1');
  expect(within(qCard()).getByRole('button', { name: 'Reject the rest of q1' }).textContent).toBe('Reject rest');
  await user.click(within(grid('a.js')).getByRole('button', { name: /^✓ Accepted · L4/ }));
  expect(grid('a.js').textContent).toContain('one');
  await user.click(within(qCard()).getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(within(qCard()).getAllByRole('button', { name: /^✓ Accepted/ })).toHaveLength(3));
  expect([grid('a.js').textContent, grid('b.js').textContent].join()).not.toMatch(/one|two|three/);
  expect(within(qCard()).getByRole('button', { name: 'Reject' })).toBeTruthy();
});

test.each<[string, Partial<Proposal>, string]>([
  ['some accepted, no verdict', { accepted: ['q-a1', 'q-b1'] }, 'Partly accepted · 2 of 3'],
  ['some accepted, the rest rejected', { accepted: ['q-a1'], verdict: 'rejected', state: 'rejected' }, '1 of 3 accepted · rest rejected'],
  ['some accepted, staged', { accepted: ['q-a1'], state: 'staged', outcome: { value: 'staged', sha: null } }, 'Staged · 1 of 3 hunks'],
])('the chip of a proposal with %s says how many hunks are accepted', async (_what, over, text) => {
  // Invariant: a partly accepted proposal's chip reads as such, never as plain No verdict, Rejected or Staged.
  backend(() => detail('review', { proposals: [three(over)] }));
  open();
  expect(within(await card('q1')).getByText(text)).toBeTruthy();
});

test.each<[string, string, boolean]>([
  ['an accepted region holds the edit', 'q-a1', false],
  ['the rest holds the edit', 'q-a2', true],
])('Reject rest asks first only when the rest holds the user\'s edit: %s', async (_what, editedId, asks) => {
  // Invariant: rejecting the rest reverts only unaccepted regions, so only an edit there is confirmed before the verdict is written.
  const p = three({ accepted: ['q-a1'], edited: true, attribution: { live: 'edited', regions: Q.map((h) => region(h, h.id === editedId ? { live: 'edited', edit: EDIT } : {})), liveHunks: Q, entangledWith: [] } });
  const { puts } = judging(p);
  open();
  const user = userEvent.setup();
  await card('q1');
  await user.click(within(qCard()).getByRole('button', { name: 'Reject the rest of q1' }));
  if (asks) {
    const dlg = await screen.findByRole('dialog');
    expect(dlg.textContent).toContain('Rejecting reverts the rest of this proposal, including your edit. Accepted hunks are kept.');
    expect(puts()).toEqual([]);
    await user.click(within(dlg).getByRole('button', { name: 'Reject rest' }));
  }
  await waitFor(() => expect(puts()).toEqual([['verdict', { verdict: 'rejected' }]]));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('a hunk an edit joined across an accepted and an unaccepted region says so, stays open, and Accept accepts both', async () => {
  // Invariant: a live hunk is accepted whole: a mixed one shows aria-pressed="mixed" and its note, and pressing Accept
  // sends every region holding it.
  const joined = hunk('a.js', 'j1', 'joined', 20);
  const p = three({ accepted: ['q-a1'], attribution: { live: 'edited', regions: [region(Q[0], { liveHunkIds: ['j1'] }), region(Q[1], { liveHunkIds: ['j1'] }), region(Q[2])], liveHunks: [joined, Q[2]], entangledWith: [] } });
  const { puts } = judging(p);
  open();
  const user = userEvent.setup();
  await card('q1');
  const accept = within(qCard()).getByRole('button', { name: 'Accept L20 of a.js' });
  expect(accept.getAttribute('aria-pressed')).toBe('mixed');
  expect(grid('a.js').textContent).toContain('joined');
  expect(qCard().textContent).toContain('Your edit joined an accepted hunk with this one');
  await user.click(accept);
  await waitFor(() => expect(puts()).toEqual([['accepted', { hunks: ['q-a1', 'q-a2'], accepted: true }]]));
});

test.each<[string, SessionSummary['round']['state'], Partial<Proposal>]>([
  ['a drafting proposal has no Accept', 'drafting', { attribution: null }],
  ['a lost proposal\'s Accept is disabled with the reason', 'review', { lost: true }],
])('%s', async (_what, state, over) => {
  // Invariant: nothing is accepted before review, and no hunk of a lost proposal can be accepted.
  backend(() => detail(state, { proposals: [three(over)] }));
  open();
  const c = await card('q1');
  const accept = within(c).queryByRole('button', { name: 'Accept L4 of a.js' }) as HTMLButtonElement | null;
  if (state === 'drafting') expect(accept).toBeNull();
  else expect([accept?.disabled, accept?.title]).toEqual([true, 'Its lines can’t be found, so no hunk of it can be accepted']);
});

test('a routed line thread on a collapsed hunk expands that hunk to show it; a collapsed hunk counts its threads', async () => {
  // Invariant: a thread= link still lands on its lines inside an accepted hunk; collapsed, the hunk's row counts the line threads ending on it.
  const t = { id: 't7', anchor: { kind: 'lines' as const, file: 'a.js', startLine: 30, endLine: 30, round: 1, linesHash: 'h', drifted: false }, quote: ['two'], status: 'open' as const,
    outdated: null, openedBy: { kind: 'human' as const }, createdAt: 'x', messages: [{ id: 'm1', author: { kind: 'human' as const }, body: 'about two', at: 'x', round: 1 }] };
  backend(() => detail('review', { proposals: [three({ accepted: ['q-a1', 'q-a2'] })], threads: [t] }));
  history.replaceState(null, '', `?session=${ID}&thread=t7`);
  render(<App />);
  await card('q1');
  await waitFor(() => expect(grid('a.js').textContent).toContain('about two'));
  expect(within(grid('a.js')).getByRole('button', { name: 'Collapse L30 of a.js' }).getAttribute('aria-expanded')).toBe('true');
  expect(within(grid('a.js')).getByRole('button', { name: /^✓ Accepted · L4/ })).toBeTruthy();
  await userEvent.setup().click(within(grid('a.js')).getByRole('button', { name: 'Collapse L30 of a.js' }));
  expect(within(grid('a.js')).getByRole('button', { name: '✓ Accepted · L30 · +1 −1 · 1 thread' })).toBeTruthy();
});

test('an expanded accepted hunk stays expanded across a detail refetch', async () => {
  // Invariant: expansion is keyed by the hunk's frozen region ids, which a poll does not change.
  judging(three({ accepted: ['q-a1'] }));
  open();
  const user = userEvent.setup();
  await card('q1');
  await user.click(within(grid('a.js')).getByRole('button', { name: /^✓ Accepted · L4/ }));
  act(() => FakeEventSource.last!.emit({ id: ID, rev: 9 }));
  await waitFor(() => expect(grid('a.js').textContent).toContain('one'));
  await new Promise((r) => setTimeout(r, 50));
  expect(within(qCard()).getByRole('button', { name: 'Collapse L4 of a.js' })).toBeTruthy();
});

test('an accepted hunk whose lines are gone is listed with an Un-accept that frees a lost proposal', async () => {
  // Invariant: every accepted frozen hunk can be un-accepted from the card: one with no displayed live hunk (its region
  // lost) is named from the proposal's frozen hunks, and its Un-accept sends those ids with accepted:false, so a lost
  // proposal's PROPOSAL_LOST blocker can always be cleared.
  const gone = region(Q[0], { live: 'lost', startLine: null, endLine: null, liveHunkIds: [] });
  const { puts } = judging(three({ lost: true, accepted: ['q-a1'], attribution: { live: 'lost', regions: [gone, region(Q[1]), region(Q[2])], liveHunks: [Q[1], Q[2]], entangledWith: [] } }));
  open();
  const user = userEvent.setup();
  await card('q1');
  expect(qCard().textContent).toContain('L4 of a.js');
  await user.click(within(qCard()).getByRole('button', { name: 'Un-accept the accepted hunks of q1 not shown here' }));
  await waitFor(() => expect(puts()).toEqual([['accepted', { hunks: ['q-a1'], accepted: false }]]));
  await waitFor(() => expect(within(qCard()).queryByRole('button', { name: /not shown here/ })).toBeNull());
  expect(document.activeElement).toBe(within(qCard()).getByRole('button', { name: 'Reject' }));
});

test('two live hunks one region holds are two units: each expands alone, under its own id, and Enter moves focus between expand and Collapse', async () => {
  // Invariant: an accept unit's key (expansion, DOM id, focus target) is unique per displayed live hunk even when one
  // region holds several (a file attributed as a whole); expanding with the keyboard focuses Collapse, collapsing
  // focuses the row's expand button.
  const F = hunk('big.js', 'f1', 'frozen', 4);
  const x1 = hunk('big.js', 'x1', 'first', 4);
  const x2 = hunk('big.js', 'x2', 'second', 30);
  backend(() => detail('review', { proposals: [proposal('q1', { hunks: [F], verdict: 'approved', state: 'approved', attribution: { live: 'edited',
    regions: [{ ...region(F), kind: 'file', byFile: 'tooLarge', live: 'edited', startLine: null, endLine: null, liveHunkIds: ['x1', 'x2'] }], liveHunks: [x1, x2], entangledWith: [] } })] }));
  open();
  const user = userEvent.setup();
  await card('q1');
  const rows = within(grid('big.js')).getAllByRole('button', { name: /^✓ Accepted/ });
  expect(rows).toHaveLength(2);
  const ids = rows.map((r) => r.getAttribute('aria-controls'));
  expect(new Set(ids).size).toBe(2);
  rows[0].focus();
  await user.keyboard('{Enter}');
  expect(grid('big.js').textContent).toContain('first');
  expect(grid('big.js').textContent).not.toContain('second');
  const collapse = within(qCard()).getByRole('button', { name: 'Collapse L4 of big.js' });
  await waitFor(() => expect(document.activeElement).toBe(collapse));
  await user.keyboard('{Enter}');
  await waitFor(() => expect(document.activeElement).toBe(within(grid('big.js')).getByRole('button', { name: /^✓ Accepted · L4/ })));
  expect(grid('big.js').textContent).not.toContain('first');
});

test('a mixed hunk has its own Un-accept, which un-accepts every region holding it', async () => {
  // Invariant: a live hunk joined across an accepted and an unaccepted region can be answered either way in one press:
  // Accept sends its regions with accepted:true, Un-accept the same regions with accepted:false.
  const joined = hunk('a.js', 'j1', 'joined', 20);
  const { puts } = judging(three({ accepted: ['q-a1'], attribution: { live: 'edited', regions: [region(Q[0], { liveHunkIds: ['j1'] }), region(Q[1], { liveHunkIds: ['j1'] }), region(Q[2])], liveHunks: [joined, Q[2]], entangledWith: [] } }));
  open();
  const user = userEvent.setup();
  await card('q1');
  await user.click(within(qCard()).getByRole('button', { name: 'Un-accept L20 of a.js' }));
  await waitFor(() => expect(puts()).toEqual([['accepted', { hunks: ['q-a1', 'q-a2'], accepted: false }]]));
  await waitFor(() => expect(within(qCard()).getByRole('button', { name: 'Accept L20 of a.js' }).getAttribute('aria-pressed')).toBe('false'));
  expect(within(qCard()).queryByRole('button', { name: 'Un-accept L20 of a.js' })).toBeNull();
  expect(document.activeElement).toBe(within(qCard()).getByRole('button', { name: 'Accept L20 of a.js' }));
});

test('a partly accepted proposal whose accepted hunk shows lists no hidden accepted hunks, and that hunk has one Un-accept', async () => {
  // Invariant: the "not shown here" row lists only accepted frozen hunks no displayed unit covers, matched by frozen
  // id through the regions (live ids differ here), and never a hunk that is not accepted (q-b1's region holds no live
  // hunk, unaccepted).
  const live = [hunk('a.js', 'live-a1', 'one', 4), hunk('a.js', 'live-a2', 'two', 30)];
  backend(() => detail('review', { proposals: [three({ accepted: ['q-a1'], attribution: { live: 'edited',
    regions: [region(Q[0], { liveHunkIds: ['live-a1'] }), region(Q[1], { liveHunkIds: ['live-a2'] }), region(Q[2], { live: 'edited', liveHunkIds: [] })], liveHunks: live, entangledWith: [] } })] }));
  open();
  await card('q1');
  expect(qCard().textContent).not.toContain('Accepted, but no change of it shows here now');
  expect(within(qCard()).getAllByRole('button', { name: /^Un-accept/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['Un-accept L4 of a.js']);
});

test('an expanded hunk keeps its expansion and focus when an edit removes a sibling live hunk of the same region', async () => {
  // Invariant: an accept unit's key is anchored to its own live hunk, not its position among its region's hunks, so a
  // poll that drops a sibling neither collapses the survivor nor moves focus off its Collapse.
  const F = hunk('big.js', 'f1', 'frozen', 4);
  const x1 = hunk('big.js', 'x1', 'first', 4);
  const x2 = hunk('big.js', 'x2', 'second', 30);
  const of = (live: FileHunk[]) => detail('review', { proposals: [proposal('q1', { hunks: [F], verdict: 'approved', state: 'approved', attribution: { live: 'edited',
    regions: [{ ...region(F), kind: 'file', byFile: 'tooLarge', live: 'edited', startLine: null, endLine: null, liveHunkIds: live.map((h) => h.id) }], liveHunks: live, entangledWith: [] } })] });
  let current = of([x1, x2]);
  backend(() => current);
  open();
  const user = userEvent.setup();
  await card('q1');
  await user.click(within(grid('big.js')).getByRole('button', { name: /^✓ Accepted · L30/ }));
  const collapse = await within(qCard()).findByRole('button', { name: 'Collapse L30 of big.js' });
  await waitFor(() => expect(document.activeElement).toBe(collapse));
  current = of([x2]);
  act(() => FakeEventSource.last!.emit({ id: ID, rev: 9 }));
  await waitFor(() => expect(within(qCard()).queryByRole('button', { name: /^✓ Accepted · L4/ })).toBeNull());
  expect(grid('big.js').textContent).toContain('second');
  expect(document.activeElement).toBe(within(qCard()).getByRole('button', { name: 'Collapse L30 of big.js' }));
});

// Ignore whitespace: a hunk that only re-indents a line (a.js L4) beside one that changes it (a.js L30).
const WS = { ...hunk('a.js', 'w-1', '    x', 4), lines: [{ t: 'del' as const, old: 4, new: null, text: '  x' }, { t: 'add' as const, old: null, new: 4, text: '    x' }] } as FileHunk;
const REAL = hunk('a.js', 'w-2', 'real', 30);
const wsCard = () => proposal('q1', { hunks: [WS, REAL], attribution: { live: 'unchanged', regions: [WS, REAL].map((h) => region(h)), liveHunks: [WS, REAL], entangledWith: [] } });
const rowsWith = (g: HTMLElement, cell: string) => within(g).getAllByRole('row').filter((r) => within(r).queryByLabelText(cell));
const turnOn = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: /^Diff options/ }));
  await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Ignore whitespace' }));
  await user.keyboard('{Escape}');
};

test('Ignore whitespace is off by default: a re-indent shows as a deleted and an added row', async () => {
  // Invariant: the Round pane's options button is plain "Diff options" and nothing is folded until asked.
  judging(wsCard());
  open();
  await card('q1');
  expect(screen.getByRole('button', { name: 'Diff options' })).toBeTruthy();
  expect(rowsWith(grid('a.js'), 'old line 4')[0]).not.toBe(rowsWith(grid('a.js'), 'new line 4')[0]);
  expect(qCard().textContent).not.toContain('Only whitespace changed here');
});

test('turning Ignore whitespace on folds a re-indent to one row with a note, keeps real changes, offers no Context lines, and writes nothing', async () => {
  // Invariant: the mode is display-only: whitespace-only changes are hidden, real ones stay, no PUT goes out and no Accept changes state.
  const { api } = judging(wsCard());
  open();
  const user = userEvent.setup();
  await card('q1');
  const pressed = () => within(qCard()).getAllByRole('button', { name: /^Accept / }).map((b) => b.getAttribute('aria-pressed'));
  const before = pressed();
  await user.click(screen.getByRole('button', { name: 'Diff options' }));
  expect(screen.queryByText('Context lines')).toBeNull();
  await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Ignore whitespace' }));
  await user.keyboard('{Escape}');
  const g = grid('a.js');
  expect(rowsWith(g, 'old line 4')).toHaveLength(1);
  expect(rowsWith(g, 'old line 4')[0]).toBe(rowsWith(g, 'new line 4')[0]);
  expect(qCard().textContent).toContain('Only whitespace changed here');
  expect(rowsWith(g, 'old line 30')[0]).not.toBe(rowsWith(g, 'new line 30')[0]);
  expect(screen.getByRole('button', { name: 'Diff options · ignoring whitespace' })).toBeTruthy();
  expect(pressed()).toEqual(before);
  expect(api.calls.filter((c) => c.method === 'PUT')).toEqual([]);
});

test('Accept on a whitespace-only hunk sends the same frozen id, its collapsed row keeps the raw counts and its Open link the same lines', async () => {
  // Invariant: accept units, counts and the Open link are computed on the hunk as it came, not the folded one.
  installBridge();
  localStorage.setItem('code-together:ignoreWhitespace', '1');
  const { puts } = judging(wsCard());
  open();
  const user = userEvent.setup();
  await card('q1');
  await user.click(within(qCard()).getByRole('button', { name: 'Accept L4 of a.js' }));
  const expand = await within(grid('a.js')).findByRole('button', { name: /^✓ Accepted · L4 · \+1 −1$/ });
  expect(puts()).toEqual([['accepted', { hunks: ['w-1'], accepted: true }]]);
  await user.click(expand);
  expect(within(grid('a.js')).getByRole('link', { name: /^Open L4 / }).getAttribute('href')).toBe('http://cc.internal/#open/file/?project=app&worktree=pair&path=a.js&line=4');
});

const REINDENT: DiffRow[] = [{ kind: 'del', oldN: 2, newN: null, text: '  ten' }, { kind: 'add', oldN: null, newN: 2, text: '    ten' }];

test('RowDiff folds a re-indent only when its caller passes ignoreWhitespace', () => {
  // Invariant: the fold is opt-in per RowDiff caller (the spec panel's own test is in SharedSetting.test.tsx).
  const rows = (ignoring?: boolean) => {
    const v = render(<RowDiff rows={REINDENT} label="r" ignoreWhitespace={ignoring} />);
    const n = within(v.container).getAllByRole('row').length;
    v.unmount();
    return n;
  };
  expect(rows()).toBe(2);
  expect(rows(true)).toBe(1);
});

test('Ignore whitespace folds a re-indent-only proposed → yours edit, and the setting persists across a remount', async () => {
  // Invariant: edit rows honour the setting, and it is remembered in the browser (localStorage), so a fresh page starts with it on.
  const p = { ...edited, attribution: { ...edited.attribution!, regions: [{ ...edited.attribution!.regions[0], edit: REINDENT }] } };
  backend(() => detail('review', { proposals: [p] }));
  open();
  const user = userEvent.setup();
  const rowCount = async () => within(within(await card('p1')).getByRole('grid', { name: 'Proposed → yours in a.js' })).getAllByRole('row').length;
  expect(await rowCount()).toBe(2);
  await turnOn(user);
  expect(await rowCount()).toBe(1);
  cleanup();
  resetDiffPrefs();
  open();
  expect(await rowCount()).toBe(1);
});
