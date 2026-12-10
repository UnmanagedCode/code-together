import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { App } from '@/App';
import { focusOnArrival } from '@/core/threads/ThreadCard';
import type { DiffFile, FileEntry } from '@/core/lib/types';
import { FakeEventSource, installFakeEventSource } from '@/core/test/fakeEventSource';
import { stubFetch } from '@/core/test/stubFetch';
import { installBridge } from '@/core/test/fakeBridge';
import type { FileHunk, Proposal, SessionDetail, SessionSummary, Thread } from '@/lib/types';

const ID = 's-0123456789';
const WORKER = { kind: 'session', sessionId: 'w1', role: 'worker' } as const;
const summary = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: ID, title: 'Validate the port', project: 'app', worktree: 'pair', branch: 'pair', baseBranch: 'main', worker: 'w1', conductor: 'c1',
  status: 'active', outcome: null, round: { n: 2, state: 'review' }, specVersion: 2, turn: 'human', lastSubmission: null,
  counts: { threads: { open: 0, resolved: 0, outdated: 0 } }, createdAt: 'x', lastActivityAt: 'x', link: `http://cc.internal/#plugin/code-together/?session=${ID}`, ...over,
});
const entry = (p: string): FileEntry => ({ path: p, oldPath: null, status: 'modified', binary: false, tooLarge: false, additions: 3, deletions: 0, hunkIds: ['h1'], sig: `sig-${p}` });
/** A file whose working-tree lines 1–3 are all added: `one`, `two`, `three`. */
const fileDiff = (p: string): DiffFile => ({
  ...entry(p), lineCount: { old: 0, new: 3 },
  hunks: [{ id: 'h1', kind: 'text', header: '@@ -0,0 +1,3 @@', oldStart: 0, oldLines: 0, newStart: 1, newLines: 3, lines: ['one', 'two', 'three'].map((text, i) => ({ t: 'add' as const, old: null, new: i + 1, text })) }],
});
const fileHunk = (p: string): FileHunk => ({ ...fileDiff(p).hunks[0], file: p, fileStatus: 'modified' });
const msg = (body: string, author: Thread['messages'][number]['author'] = { kind: 'human' }, round = 1) => ({ id: `m${body.length}`, author, body, at: 'x', round });
const linesThread = (id: string, startLine: number, endLine: number, over: Partial<Thread> = {}): Thread => ({
  id, anchor: { kind: 'lines', file: 'a.js', round: 1, startLine, endLine, linesHash: 'h', drifted: false }, quote: ['two'],
  status: 'open', outdated: null, openedBy: { kind: 'human' }, createdAt: 'x', messages: [msg(`about ${id}`)], ...over,
});
const proposal = (id: string, over: Partial<Proposal> = {}): Proposal => ({
  id, round: 2, title: `Title ${id}`, why: 'why', specRef: null, proposedBy: WORKER, createdAt: 'x', hunks: [fileHunk('a.js')], verdict: null, accepted: [],
  state: 'proposed', edited: false, lost: false, entangled: false, commented: false, outcome: null, attribution: null, ...over,
});
const detail = (over: Partial<SessionDetail> = {}): SessionDetail => ({
  ok: true, session: summary(),
  spec: { version: 2, text: '# Port\n\n- range 1..65535\n', by: WORKER, at: 'x', note: null, diff: null },
  views: { round: { files: [entry('a.js')], hunks: 1 }, staged: { files: [entry('b.js')], hunks: 1 }, whole: { files: [entry('a.js')], hunks: 1, commits: [] } },
  viewError: null, proposals: [], userChanges: [], unproposed: [], threads: [], rounds: [], submissions: [], ...over,
});

/** One session's backend: `d()` on every read; thread writes answer ok and run `onWrite` first. */
function backend(d: () => SessionDetail, onWrite: (method: string, path: string, body: unknown) => void = () => {}) {
  installFakeEventSource();
  return stubFetch([
    [/^GET api\/sessions\?status=open$/, () => ({ ok: true, sessions: [d().session] })],
    [new RegExp(`^GET api/sessions/${ID}$`), () => d()],
    [new RegExp(`^GET api/sessions/${ID}/spec/1$`), { ok: true, spec: { version: 1, text: '# Port v1\n', by: WORKER, at: 'x', note: null, diff: null } }],
    [new RegExp(`^GET api/sessions/${ID}/diff\\?`), (u: URL) => ({ ok: true, view: u.searchParams.get('view'), commit: null, readOnly: false, files: [fileDiff(u.searchParams.get('path')!)] })],
    [new RegExp(`^(POST|PATCH) api/sessions/${ID}/threads`), (u: URL, init?: RequestInit) => {
      onWrite(init!.method!, u.pathname, JSON.parse(String(init!.body)));
      return { ok: true, thread: linesThread('t9', 1, 1) };
    }],
  ]);
}
const open = (query = '') => { history.replaceState(null, '', `?session=${ID}${query}`); render(<App />); };
const writes = (api: ReturnType<typeof backend>) => api.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.url.pathname, c.body]);
const cell = (grid: HTMLElement, n: number) => within(grid).getByRole('gridcell', { name: new RegExp(`^new line ${n}\\b`) });

test('selecting working-tree lines in Whole worktree posts a lines thread on exactly them, and the thread then shows under its last line', async () => {
  // Invariant: a selection of new-side lines asks for `{kind:'lines', file, startLine, endLine}` of exactly the selected
  // range; a line thread renders under the row of its last line, with its range on the gutter.
  let current = detail();
  const api = backend(() => current, () => { current = detail({ threads: [linesThread('t1', 2, 3)] }); });
  open('&view=whole&file=a.js');
  const user = userEvent.setup();
  const grid = await screen.findByRole('grid', { name: 'Changes in a.js' });
  cell(grid, 2).focus();
  await user.keyboard('{Enter}{Shift>}{ArrowDown}{/Shift}');
  const bar = await screen.findByRole('toolbar', { name: 'Selection' });
  expect(bar.textContent).toContain('a.js · L2–L3');
  await user.click(within(bar).getByRole('button', { name: 'Comment' }));
  const form = await screen.findByRole('form', { name: 'Comment on a.js · L2–L3' });
  await user.type(within(form).getByRole('textbox', { name: 'Message' }), 'why <b>three</b>?');
  await user.click(within(form).getByRole('button', { name: 'Post' }));
  await waitFor(() => expect(writes(api)).toEqual([['POST', `/api/sessions/${ID}/threads`, { anchor: { kind: 'lines', file: 'a.js', startLine: 2, endLine: 3 }, body: 'why <b>three</b>?' }]]));
  const thread = await screen.findByRole('article', { name: 'Thread t1' });
  // Under line 3: the row before the card is line 3's.
  expect(thread.closest('[role=rowgroup]')).toBe(cell(grid, 3).closest('[role=rowgroup]'));
  expect(cell(grid, 3).getAttribute('aria-label')).toContain('in thread L2–L3');
  expect(screen.queryByRole('form', { name: /Comment on/ })).toBeNull();
});

test('only working-tree lines take a thread: Staged has no selectable line', async () => {
  // Invariant: line threads anchor to the working tree, so a view of the index offers no selection (nor its hint).
  backend(() => detail());
  open('&view=staged&file=b.js');
  const grid = await screen.findByRole('grid', { name: 'Changes in b.js' });
  await within(grid).findAllByRole('gridcell', { name: /^new line 1/ });
  expect(grid.querySelectorAll('[data-cell]').length).toBe(0);
  expect(grid.getAttribute('aria-multiselectable')).toBeNull();
});

test('a thread card posts a reply and resolves; a resolved one reopens', async () => {
  // Invariant: Reply posts the human's body to …/threads/:tid/messages; Resolve and Reopen PATCH the status.
  let current = detail({ threads: [linesThread('t1', 2, 2)] });
  const api = backend(() => current, (method, _p, body) => {
    if (method === 'PATCH') current = detail({ threads: [linesThread('t1', 2, 2, { status: (body as { status: Thread['status'] }).status })] });
  });
  open('&view=whole&file=a.js');
  const user = userEvent.setup();
  const card = await screen.findByRole('article', { name: 'Thread t1' });
  await user.type(within(card).getByRole('textbox', { name: 'Reply' }), 'agreed');
  await user.click(within(card).getByRole('button', { name: 'Reply' }));
  await user.click(within(card).getByRole('button', { name: 'Resolve' }));
  await user.click(await within(screen.getByRole('article', { name: 'Thread t1' })).findByRole('button', { name: 'Reopen' }));
  await waitFor(() => expect(writes(api)).toEqual([
    ['POST', `/api/sessions/${ID}/threads/t1/messages`, { body: 'agreed' }],
    ['PATCH', `/api/sessions/${ID}/threads/t1`, { status: 'resolved' }],
    ['PATCH', `/api/sessions/${ID}/threads/t1`, { status: 'open' }],
  ]));
});

const outdated = (id: string, file = 'a.js', over: Partial<Thread> = {}): Thread => {
  const t = linesThread(id, 2, 2, { outdated: { round: 2, seq: 7, at: 'x' }, ...over });
  return { ...t, anchor: { ...t.anchor, file } as Thread['anchor'] };
};

test('an outdated thread is never placed on a line: it is listed in Threads, says since when, and quotes its last lines as text', async () => {
  // Invariant: an outdated thread keeps its place in the session (listed, replyable) but has no row in any diff; its
  // quote and bodies are text, never markup; with its file in no view it has no place to jump to.
  const gone = outdated('t2', 'gone.js', { quote: ['<img src=x onerror=alert(1)>'], messages: [msg('<script>bad()</script>')] });
  backend(() => detail({ threads: [gone, outdated('t3')] }));
  open('&view=whole&file=a.js');
  const grid = await screen.findByRole('grid', { name: 'Changes in a.js' });
  expect(within(grid).queryByRole('article')).toBeNull();
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: /Threads/ }));
  const card = await screen.findByRole('article', { name: 'Thread t2' });
  expect(card.textContent).toContain('Outdated since round 2');
  expect(within(card).getByLabelText('Lines thread t2 was on').textContent).toBe('<img src=x onerror=alert(1)>');
  expect(card.querySelector('img, script')).toBeNull();
  expect(within(card).queryByRole('button', { name: /gone\.js/ })).toBeNull();
  expect(within(card).getByRole('textbox', { name: 'Reply' })).toBeTruthy();
});

test('an outdated thread whose file a view still lists jumps to that file, where it is listed apart from the lines, focused', async () => {
  // Invariant: an outdated line thread's place is its file in Whole worktree while Whole lists it: the jump opens the
  // file with the thread routed, the card listed outside the diff's rows ("Outdated threads"), ringed and focused.
  backend(() => detail({ threads: [outdated('t3')] }));
  open('&view=threads');
  const user = userEvent.setup();
  const place = within(await screen.findByRole('article', { name: 'Thread t3' })).getByRole('button', { name: 'a.js · L2' });
  place.focus();
  await user.keyboard('{Enter}');
  expect(Object.fromEntries(new URLSearchParams(location.search))).toMatchObject({ view: 'whole', file: 'a.js', thread: 't3' });
  const listed = await screen.findByRole('region', { name: 'Outdated threads on a.js' });
  const card = within(listed).getByRole('article', { name: 'Thread t3' });
  expect(within(screen.getByRole('grid', { name: 'Changes in a.js' })).queryByRole('article')).toBeNull();
  expect(card.className).toContain('ring-2');
  await waitFor(() => expect(document.activeElement).toBe(card));
});

test('jumping to a thread from the Threads tab moves keyboard focus to its card; a deep link on load does not take focus', async () => {
  // Invariant: a user's jump lands focus on the target card (the place button unmounts with the tab), for a line
  // thread and for a spec thread alike; a link opened cold rings and scrolls to the card but leaves focus alone.
  const spec: Thread = { ...linesThread('t4', 1, 1), anchor: { kind: 'spec', version: 2, startLine: 1, endLine: 1, linesHash: 'h', drifted: false }, quote: ['# Port'] };
  backend(() => detail({ threads: [linesThread('t1', 2, 2), spec] }));
  open('&view=whole&file=a.js&thread=t1');
  const deep = await within(await screen.findByRole('grid', { name: 'Changes in a.js' })).findByRole('article', { name: 'Thread t1' });
  expect(deep.className).toContain('ring-2');
  expect(document.activeElement).toBe(document.body);
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: /Threads/ }));
  within(await screen.findByRole('region', { name: 'Open threads' })).getByRole('button', { name: 'a.js · L2' }).focus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(document.activeElement).toBe(within(screen.getByRole('grid', { name: 'Changes in a.js' })).getByRole('article', { name: 'Thread t1' })));
  await user.click(screen.getByRole('tab', { name: /Threads/ }));
  within(await screen.findByRole('region', { name: 'Open threads' })).getByRole('button', { name: 'Spec v2 · L1' }).focus();
  await user.keyboard('{Enter}');
  const specCard = await within(screen.getByRole('grid', { name: 'Spec v2 source' })).findByRole('article', { name: 'Thread t4' });
  await waitFor(() => expect(document.activeElement).toBe(specCard));
});

test('an outdated spec thread jumps to the spec, where it is listed', async () => {
  // Invariant: the spec is always reachable, so an outdated spec thread's place opens the current spec with the
  // thread listed apart from its lines, focused.
  const old: Thread = { ...linesThread('t5', 1, 1), anchor: { kind: 'spec', version: 1, startLine: 1, endLine: 1, linesHash: 'h', drifted: false }, quote: ['# Old'], outdated: { round: 1, seq: 3, at: 'x' } };
  backend(() => detail({ threads: [old] }));
  open('&view=threads');
  const user = userEvent.setup();
  within(await screen.findByRole('region', { name: 'Open threads' })).getByRole('button', { name: 'Spec v1 · L1' }).focus();
  await user.keyboard('{Enter}');
  const listed = within(screen.getByRole('region', { name: 'Spec' })).getByRole('region', { name: 'Spec threads' });
  await waitFor(() => expect(document.activeElement).toBe(within(listed).getByRole('article', { name: 'Thread t5' })));
});

test('the Threads tab splits open from resolved, jumps a line thread to its file, and comments on the session', async () => {
  // Invariant: the tab lists every thread by status with its place; a line thread's place opens Whole worktree on its
  // file with the thread routed (ringed); the session composer posts `{kind:'session'}`.
  const resolved = { ...linesThread('t3', 1, 1), status: 'resolved' as const, anchor: { kind: 'session' as const } };
  const api = backend(() => detail({ session: summary({ counts: { threads: { open: 1, resolved: 1, outdated: 0 } } }), threads: [linesThread('t1', 2, 2), resolved] }));
  open('&view=threads');
  const user = userEvent.setup();
  expect((await screen.findByRole('tab', { name: /Threads/ })).textContent).toBe('Threads1');
  const openList = await screen.findByRole('region', { name: 'Open threads' });
  expect(within(openList).getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual(['Thread t1']);
  await user.click(screen.getByRole('button', { name: /Resolved/ }));
  expect(within(screen.getByRole('region', { name: 'Resolved threads' })).getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual(['Thread t3']);
  await user.click(screen.getByRole('button', { name: 'Comment on the session' }));
  const form = screen.getByRole('form', { name: 'Comment on The session' });
  await user.type(within(form).getByRole('textbox', { name: 'Message' }), 'overall');
  await user.click(within(form).getByRole('button', { name: 'Post' }));
  await waitFor(() => expect(writes(api)).toEqual([['POST', `/api/sessions/${ID}/threads`, { anchor: { kind: 'session' }, body: 'overall' }]]));
  await user.click(screen.getByRole('button', { name: /Open/ }));
  await user.click(within(screen.getByRole('article', { name: 'Thread t1' })).getByRole('button', { name: 'a.js · L2' }));
  expect(new URLSearchParams(location.search).get('view')).toBe('whole');
  expect(new URLSearchParams(location.search).get('file')).toBe('a.js');
  expect(new URLSearchParams(location.search).get('thread')).toBe('t1');
  const grid = await screen.findByRole('grid', { name: 'Changes in a.js' });
  expect(within(grid).getByRole('article', { name: 'Thread t1' }).className).toContain('ring-2');
});

test('the spec source takes a spec thread on its current version only, and shows it on its line', async () => {
  // Invariant: selected spec lines ask for `{kind:'spec', version: current, startLine, endLine}`; a past version's
  // source selects nothing; a live spec thread sits under its line, an outdated one is listed apart.
  const specThread: Thread = { ...linesThread('t4', 1, 1), anchor: { kind: 'spec', version: 2, startLine: 1, endLine: 1, linesHash: 'h', drifted: false }, quote: ['# Port'] };
  const old: Thread = { ...specThread, id: 't5', outdated: { round: 1, seq: 3, at: 'x' } };
  const api = backend(() => detail({ threads: [specThread, old] }));
  open();
  const user = userEvent.setup();
  const spec = await screen.findByRole('region', { name: 'Spec' });
  expect(within(within(spec).getByRole('region', { name: 'Spec threads' })).getAllByRole('article').length).toBe(2);
  await user.click(within(spec).getByRole('button', { name: 'Source' }));
  const grid = within(spec).getByRole('grid', { name: 'Spec v2 source' });
  expect(within(grid).getByRole('article', { name: 'Thread t4' })).toBeTruthy();
  expect(within(within(spec).getByRole('region', { name: 'Spec threads' })).getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual(['Thread t5']);
  cell(grid, 3).focus();
  await user.keyboard('{Enter}c');
  const form = await within(spec).findByRole('form', { name: 'Comment on Spec v2 · L3' });
  await user.type(within(form).getByRole('textbox', { name: 'Message' }), 'which range?');
  await user.click(within(form).getByRole('button', { name: 'Post' }));
  await waitFor(() => expect(writes(api)).toEqual([['POST', `/api/sessions/${ID}/threads`, { anchor: { kind: 'spec', version: 2, startLine: 3, endLine: 3 }, body: 'which range?' }]]));
  await user.selectOptions(within(spec).getByRole('combobox', { name: 'Spec version' }), '1');
  const past = await within(spec).findByRole('grid', { name: 'Spec v1 source' });
  expect(past.querySelectorAll('[data-cell]').length).toBe(0);
  expect(within(spec).queryByRole('region', { name: 'Spec threads' })).toBeNull();
});

test('a proposal card comments on the proposal, lists its threads, and in review its live lines take line threads', async () => {
  // Invariant: Comment on a proposal posts `{kind:'proposal', proposalId}`; the card lists the proposal's threads and
  // flags `commented`; in review its working-tree lines are selectable, while drafting they are not.
  const onP1: Thread = { ...linesThread('t6', 1, 1), anchor: { kind: 'proposal', proposalId: 'p1' } };
  let current = detail({ proposals: [proposal('p1', { commented: true, attribution: { live: 'unchanged', regions: [], liveHunks: [fileHunk('a.js')], entangledWith: [] } })], threads: [onP1] });
  const api = backend(() => current);
  open();
  const user = userEvent.setup();
  const card = await screen.findByRole('article', { name: /Title p1/ });
  expect(within(card).getByText('commented')).toBeTruthy();
  expect(within(within(card).getByRole('region', { name: 'Threads on p1' })).getByRole('article', { name: 'Thread t6' })).toBeTruthy();
  expect(within(card).getByRole('grid', { name: 'Changes in a.js' }).querySelectorAll('[data-cell]').length).toBe(3);
  await user.click(within(card).getByRole('button', { name: 'Comment on p1' }));
  const form = within(card).getByRole('form', { name: 'Comment on Proposal p1' });
  await user.type(within(form).getByRole('textbox', { name: 'Message' }), 'split this');
  await user.click(within(form).getByRole('button', { name: 'Post' }));
  await waitFor(() => expect(writes(api)).toEqual([['POST', `/api/sessions/${ID}/threads`, { anchor: { kind: 'proposal', proposalId: 'p1' }, body: 'split this' }]]));
  current = detail({ session: summary({ round: { n: 2, state: 'drafting' }, turn: 'worker' }), proposals: [proposal('p1')] });
  act(() => FakeEventSource.last!.emit({ id: ID, rev: 2 }));
  await waitFor(() => expect(screen.getByRole('article', { name: /Title p1/ }).textContent).not.toContain('commented'));
  expect(within(screen.getByRole('article', { name: /Title p1/ })).getByRole('grid', { name: 'Changes in a.js' }).querySelectorAll('[data-cell]').length).toBe(0);
});

test('a closed session shows its threads read-only: no reply, resolve, comment or selectable line', async () => {
  // Invariant: once the session is closed no UI offers a thread write.
  backend(() => detail({ session: summary({ status: 'closed', outcome: 'abandoned' } as Partial<SessionSummary>), threads: [linesThread('t1', 2, 2)], proposals: [proposal('p1')] }));
  open('&view=whole&file=a.js');
  const card = await screen.findByRole('article', { name: 'Thread t1' });
  expect(within(card).queryByRole('textbox')).toBeNull();
  expect(within(card).queryByRole('button', { name: /Resolve|Reopen/ })).toBeNull();
  expect(screen.getByRole('grid', { name: 'Changes in a.js' }).querySelectorAll('[data-cell]').length).toBe(0);
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: /Round/ }));
  expect(within(await screen.findByRole('article', { name: /Title p1/ })).queryByRole('button', { name: /Comment/ })).toBeNull();
  await user.click(screen.getByRole('tab', { name: /Threads/ }));
  expect(screen.queryByRole('button', { name: 'Comment on the session' })).toBeNull();
});

test('a cold link to a thread in the Threads tab rings it and scrolls to it, without taking focus', async () => {
  // Invariant: `thread=` rings and scrolls to its card in whichever view the link names, Threads included
  // (`sessionLink(id, {view: 'threads', thread})`); only a jump moves focus.
  const scrolled: Element[] = [];
  const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this); });
  backend(() => detail({ threads: [linesThread('t1', 2, 2), linesThread('t2', 3, 3)] }));
  open('&view=threads&thread=t2');
  const card = await screen.findByRole('article', { name: 'Thread t2' });
  expect([card.className.includes('ring-2'), screen.getByRole('article', { name: 'Thread t1' }).className.includes('ring-2')]).toEqual([true, false]);
  await waitFor(() => expect(scrolled).toContain(card));
  expect(document.activeElement).toBe(document.body);
  spy.mockRestore();
});

test('a jump\'s focus belongs to the route it made: another route to the same thread id does not take focus', async () => {
  // Invariant: a pending arrival is tied to the URL its jump produced; a card that never showed for it leaves nothing
  // behind, so a later route to the same `t<n>` (another session, or another place) is a cold one.
  history.replaceState(null, '', '?session=s-ffffffffff&view=round&thread=t1');
  focusOnArrival('t1');
  backend(() => detail({ threads: [linesThread('t1', 2, 2)] }));
  open('&view=whole&file=a.js&thread=t1');
  const card = await within(await screen.findByRole('grid', { name: 'Changes in a.js' })).findByRole('article', { name: 'Thread t1' });
  expect(card.className).toContain('ring-2');
  expect(document.activeElement).toBe(document.body);
});

test('the Threads tab offers a jump only to a place that shows the thread', async () => {
  // Invariant: a proposal thread jumps only while its proposal is in the Round tab; a live line thread whose file only
  // Round lists jumps only in review (a drafting Round shows no line threads); an outdated one only to Whole.
  const onProposal = (id: string, proposalId: string): Thread => ({ ...linesThread(id, 1, 1), anchor: { kind: 'proposal', proposalId }, quote: null });
  const roundOnly = (id: string, over: Partial<Thread> = {}): Thread => {
    const t = linesThread(id, 2, 2, over);
    return { ...t, anchor: { ...t.anchor, file: 'r.js' } as Thread['anchor'] };
  };
  const threads = [onProposal('t1', 'p1'), onProposal('t2', 'p7'), roundOnly('t3'), roundOnly('t4', { outdated: { round: 2, seq: 7, at: 'x' } })];
  const views = { round: { files: [entry('r.js')], hunks: 1 }, staged: { files: [], hunks: 0 }, whole: { files: [], hunks: 0, commits: [] } };
  let current = detail({ views, proposals: [proposal('p1')], threads });
  backend(() => current);
  open('&view=threads');
  const placeOf = (id: string) => within(screen.getByRole('article', { name: `Thread ${id}` })).queryByRole('button', { name: /Proposal|r\.js/ });
  await screen.findByRole('article', { name: 'Thread t1' });
  expect(['t1', 't2', 't3', 't4'].map((id) => !!placeOf(id))).toEqual([true, false, true, false]);
  current = detail({ session: summary({ round: { n: 2, state: 'drafting' }, turn: 'worker' }), views, proposals: [proposal('p1')], threads });
  act(() => FakeEventSource.last!.emit({ id: ID, rev: 2 }));
  await waitFor(() => expect(placeOf('t3')).toBeNull());
  expect(!!placeOf('t1')).toBe(true);
});

/** A ResizeObserver whose callbacks the test fires (`resize()`), and the elements each scrollIntoView ran on. */
function layoutSpies() {
  type Cb = (entries: unknown[]) => void;
  const observers = new Set<{ cb: Cb; observed: Set<Element> }>();
  vi.stubGlobal('ResizeObserver', class {
    o: { cb: Cb; observed: Set<Element> };
    constructor(cb: Cb) { this.o = { cb, observed: new Set() }; observers.add(this.o); }
    observe(el: Element) { this.o.observed.add(el); }
    unobserve(el: Element) { this.o.observed.delete(el); }
    disconnect() { observers.delete(this.o); }
  });
  const scrolled: Element[] = [];
  const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this); });
  return { scrolled, resize: () => act(() => observers.forEach((o) => o.observed.size && o.cb([...o.observed].map((target) => ({ target, contentRect: { width: 800, height: 600 }, borderBoxSize: [{ inlineSize: 800, blockSize: 600 }] }))))), restore: () => spy.mockRestore() };
}

test('a routed card scrolls into view again when the layout around it changes after it lands, until the user acts', async () => {
  // Invariant: the landing scroll survives the diff settling (context revealed, rows extended above the card): a resize
  // of anything holding the card re-applies it; once the user scrolls, presses a key or a pointer, it stops.
  const spies = layoutSpies();
  backend(() => detail({ threads: [linesThread('t1', 2, 2)] }));
  open('&view=whole&file=a.js&thread=t1');
  const card = await within(await screen.findByRole('grid', { name: 'Changes in a.js' })).findByRole('article', { name: 'Thread t1' });
  await waitFor(() => expect(spies.scrolled).toContain(card));
  const landed = spies.scrolled.filter((e) => e === card).length;
  spies.resize();
  expect(spies.scrolled.filter((e) => e === card).length).toBe(landed + 1);
  act(() => { window.dispatchEvent(new Event('wheel')); });
  spies.resize();
  expect(spies.scrolled.filter((e) => e === card).length).toBe(landed + 1);
  spies.restore();
});

test('during a jump only the card it lands on scrolls: the Threads-tab copy it left from stays put', async () => {
  // Invariant: on a desktop a live spec thread's jump turns Source on, so the spec takes the full window and the Threads
  // tab stays mounted behind it, hidden; the page must scroll to the focused spec card, not to the copy the user just
  // left (it still rings). A cold link scrolls every copy (tested above).
  const spec: Thread = { ...linesThread('t4', 1, 1), anchor: { kind: 'spec', version: 2, startLine: 1, endLine: 1, linesHash: 'h', drifted: false }, quote: ['# Port'] };
  const spies = layoutSpies();
  backend(() => detail({ threads: [spec] }));
  open('&view=threads');
  const user = userEvent.setup();
  const paneCard = within(await screen.findByRole('region', { name: 'Open threads' })).getByRole('article', { name: 'Thread t4' });
  within(paneCard).getByRole('button', { name: 'Spec v2 · L1' }).focus();
  await user.keyboard('{Enter}');
  const specCard = await within(screen.getByRole('grid', { name: 'Spec v2 source' })).findByRole('article', { name: 'Thread t4' });
  await waitFor(() => expect(document.activeElement).toBe(specCard));
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(paneCard.isConnected).toBe(true);
  spies.resize();
  expect([spies.scrolled.includes(specCard), spies.scrolled.includes(paneCard)]).toEqual([true, false]);
  expect(paneCard.className).toContain('ring-2');
  spies.restore();
});

const sessionThread = (id: string): Thread => ({
  id, anchor: { kind: 'session' }, quote: null, status: 'open', outdated: null, openedBy: { kind: 'human' }, createdAt: 'x', messages: [msg('a question', { kind: 'human' }, 2)],
});
/** The text an element's `aria-describedby` points at ('' for none). */
const description = (el: HTMLElement) => (el.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();

for (const [what, over] of [
  ['while the worker drafts', { round: { n: 2, state: 'drafting' }, turn: 'worker' }],
  ['in review', { round: { n: 2, state: 'review' }, turn: 'human' }],
  ['while a round is held', { round: { n: 2, state: 'review' }, turn: 'conductor' }],
] as const) {
  test(`the reply box and the session composer say where a comment goes ${what}`, async () => {
    // Invariant (a): every comment box carries where its comment goes as its accessible description.
    backend(() => detail({ session: summary(over), threads: [sessionThread('t1')] }));
    open('&view=threads');
    const card = await screen.findByRole('article', { name: 'Thread t1' });
    expect(description(within(card).getByRole('textbox', { name: 'Reply' }))).not.toBe('');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Comment on the session' }));
    const form = await screen.findByRole('form', { name: 'Comment on The session' });
    expect(description(within(form).getByRole('textbox', { name: 'Message' }))).not.toBe('');
  });
}

test('a reply while the worker drafts is sent through the bridge to the update\'s recipient, then recorded delivered', async () => {
  // Invariant: the page delivers the update the backend composed with the message, and records the result.
  const bridge = installBridge();
  const update = {
    id: 's4', kind: 'update', round: 2, recipient: 'c1', text: 'NOTICE TEXT', status: 'pending', code: null, composedAt: 'x', deliveredAt: null,
    gate: { spec: null, note: null, threads: [{ id: 't1', place: 'on the session', line: 'more' }] }, prompt: 'UPDATE', heldAt: null, choice: null, threads: ['t1'],
  };
  installFakeEventSource();
  const d = () => detail({ session: summary({ round: { n: 2, state: 'drafting' }, turn: 'worker' }), threads: [sessionThread('t1')] });
  const api = stubFetch([
    [/^GET api\/sessions\?status=open$/, () => ({ ok: true, sessions: [d().session] })],
    [new RegExp(`^GET api/sessions/${ID}$`), () => d()],
    [new RegExp(`^POST api/sessions/${ID}/threads/t1/messages$`), { ok: true, thread: sessionThread('t1'), update }],
    [new RegExp(`^POST api/sessions/${ID}/submissions/s4/result$`), { ok: true, submission: { ...update, status: 'held' } }],
  ]);
  open('&view=threads');
  const card = await screen.findByRole('article', { name: 'Thread t1' });
  const user = userEvent.setup();
  await user.type(within(card).getByRole('textbox', { name: 'Reply' }), 'more');
  await user.click(within(card).getByRole('button', { name: 'Reply' }));
  await waitFor(() => expect(writes(api).at(-1)).toEqual(['POST', `/api/sessions/${ID}/submissions/s4/result`, { ok: true }]));
  expect(bridge.sendPrompt).toHaveBeenCalledWith('c1', 'NOTICE TEXT');
  expect(writes(api).map((w) => w[1])).toEqual([`/api/sessions/${ID}/threads/t1/messages`, `/api/sessions/${ID}/submissions/s4/result`]);
});
