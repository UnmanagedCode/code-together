import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { App } from '@/App';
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
    createdAt: '2026-01-01T00:00:00.000Z', hunks: [h], verdict: null, state: 'proposed', edited: false, lost: false, entangled: false, commented: false, outcome: null,
    attribution: { live: 'unchanged', regions: [{ hunkId: h.id, file: 'a.js', kind: 'lines', byFile: null, live: 'unchanged', startLine: 7, endLine: 13, edit: null }], liveHunks: [h], entangledWith: [] },
    ...over,
  };
};
const edited = proposal('p1', {
  edited: true,
  attribution: { live: 'edited', regions: [{ hunkId: 'h-p1', file: 'a.js', kind: 'lines', byFile: null, live: 'edited', startLine: 7, endLine: 13, edit: EDIT }], liveHunks: [hunk('a.js', 'live1', 'TEN')], entangledWith: [] },
});
const lost = proposal('p2', { lost: true, attribution: { live: 'lost', regions: [{ hunkId: 'h-p2', file: 'b.js', kind: 'lines', byFile: null, live: 'lost', startLine: null, endLine: null, edit: null }], liveHunks: [], entangledWith: [] } });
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
    attribution: { live: 'edited', regions: [{ hunkId: `h-${id}`, file, kind: 'file', byFile, live: 'edited', startLine: null, endLine: null, edit: null }], liveHunks: [hunk(file, `h-${id}`, 'ten'), hunk(file, `u-${id}`, 'mine', 5000)], entangledWith: [] },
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
