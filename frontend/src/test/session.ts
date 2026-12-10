import { act, render } from '@testing-library/react';
import { createElement } from 'react';
import { vi } from 'vitest';
import { App } from '@/App';
import { installFakeEventSource } from '@/core/test/fakeEventSource';
import { stubFetch } from '@/core/test/stubFetch';
import type { FileHunk, Proposal, Recap, SessionDetail, SessionSummary } from '@/lib/types';

/** Fixtures for tests that open one session through the App: its summary, detail, proposals, recap and backend. */
export const ID = 's-0123456789';

export const summary = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: ID, title: 'Validate the port', project: 'app', worktree: 'pair', branch: 'pair', baseBranch: 'main', worker: 'w1', conductor: 'c1',
  status: 'active', outcome: null, round: { n: 1, state: 'review' }, specVersion: 1, turn: 'human', lastSubmission: null,
  counts: { threads: { open: 0, resolved: 0, outdated: 0 } },
  createdAt: '2026-01-01T00:00:00.000Z', lastActivityAt: '2026-01-01T00:00:00.000Z', link: `http://cc.internal/#plugin/code-together/?session=${ID}`, ...over,
});

export const hunk = (file: string, id: string, text: string, at = 10): FileHunk => ({
  id, kind: 'text', header: `@@ -${at} +${at} @@`, oldStart: at, oldLines: 1, newStart: at, newLines: 1, file, fileStatus: 'modified',
  lines: [{ t: 'del', old: at, new: null, text: 'old' }, { t: 'add', old: null, new: at, text }],
});

export const proposal = (id: string, over: Partial<Proposal> = {}): Proposal => {
  const h = hunk('a.js', `h-${id}`, `draft ${id}`);
  return {
    id, round: 1, title: `Title ${id}`, why: `Because ${id}`, specRef: null, proposedBy: { kind: 'session', sessionId: 'w1', role: 'worker' },
    createdAt: '2026-01-01T00:00:00.000Z', hunks: [h], verdict: null, accepted: [], state: 'proposed', edited: false, lost: false, entangled: false, commented: false, outcome: null,
    attribution: { live: 'unchanged', regions: [{ hunkId: h.id, file: 'a.js', kind: 'lines', byFile: null, live: 'unchanged', startLine: 7, endLine: 13, edit: null, liveHunkIds: [h.id] }], liveHunks: [h], entangledWith: [] },
    ...over,
  };
};

export const detail = (over: Partial<SessionDetail> = {}, session: Partial<SessionSummary> = {}): SessionDetail => ({
  ok: true, session: summary(session),
  spec: { version: 1, text: '# Port\n', by: { kind: 'human' }, at: 'x', note: null, diff: null },
  views: { round: { files: [], hunks: 0 }, staged: { files: [], hunks: 0 }, whole: { files: [], hunks: 0, commits: [] } },
  viewError: null, proposals: [proposal('p1')], userChanges: [], unproposed: [], threads: [], rounds: [], submissions: [], ...over,
});

export const recap = (over: Partial<Recap> = {}): Recap => ({
  round: 1, counts: { approved: 2, approvedEdited: 1, rejected: 1, noVerdict: 1, partial: 0, lost: 0, userChanges: 2 },
  userChanges: [{ file: 'c.js', place: 'L20' }, { file: 'new.txt', place: '(new file)' }],
  threads: 3, openThreads: [], spec: { from: 1, to: 2 }, holds: { spec: null, threads: [] }, staged: 0, canCommit: true, blockers: [],
  prompt: {
    session: { id: ID, project: 'app', worktree: 'pair', worker: 'w1' }, round: 1,
    proposals: [{ id: 'p1', title: 'Title p1', verdict: 'approved', edited: false, lost: false, regions: [{ file: 'a.js', startLine: 7, endLine: 13, accepted: false, edited: false }] }],
    userChanges: [], spec: null, threads: [],
  },
  noteId: 't1', ...over,
});

/** The backend of one session; `extra` routes come first (a RegExp on "METHOD path?query"). */
export function backend(d: () => SessionDetail, extra: [RegExp, unknown][] = []) {
  installFakeEventSource();
  return stubFetch([
    ...extra,
    [/^GET api\/sessions\?status=open$/, () => ({ ok: true, sessions: [d().session] })],
    [new RegExp(`^GET api/sessions/${ID}$`), () => d()],
  ]);
}

/** Opens the session page at `search` (after `?session=…&`). */
export function openSession(search = '') {
  history.replaceState(null, '', `?session=${ID}${search ? `&${search}` : ''}`);
  return render(createElement(App));
}

/** A viewport whose `min-width` media queries match while `wide`; `set` changes it and tells the listeners. */
export function viewport(wide: boolean) {
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (q: string) => ({
    media: q, get matches() { return q.includes('min-width') ? wide : false; },
    addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f),
  }));
  return { set: (v: boolean) => act(() => { wide = v; listeners.forEach((f) => f()); }) };
}
