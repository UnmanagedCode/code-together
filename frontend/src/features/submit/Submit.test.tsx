import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, expect, test, vi } from 'vitest';
import { installBridge } from '@/core/test/fakeBridge';
import { FakeEventSource } from '@/core/test/fakeEventSource';
import { json } from '@/core/test/stubFetch';
import { parseRoute } from '@/lib/route';
import type { Blocker, Recap, SessionDetail, Submission } from '@/lib/types';
import { backend, detail, ID, openSession, recap } from '@/test/session';

const toasts = { success: vi.spyOn(toast, 'success') };
beforeEach(() => { toasts.success.mockClear(); });

/** A round that goes straight to the worker. */
const SUB: Submission = {
  id: 's1', kind: 'round', round: 1, recipient: 'w1', text: 'ROUND PROMPT', gate: null, prompt: 'ROUND PROMPT', heldAt: null, status: 'pending', code: null, composedAt: 'x', deliveredAt: null, choice: { mode: 'commit', message: 'First try', finish: false },
};
/** The same round held for the conductor: `text` is the notice it is sent. */
const HELD: Submission = { ...SUB, recipient: 'c1', text: 'ROUND NOTICE', gate: { spec: null, note: { id: 't1', body: 'thanks' }, threads: [] } };

/** A session in review whose preview answers `rc`, whose compose answers `composed`, and whose re-send check answers `check`. */
function net(rc: Partial<Recap> = {}, d: () => SessionDetail = () => detail(), composed: unknown = { ok: true, submission: SUB }, check: unknown = { ok: true, submission: SUB }) {
  return backend(d, [
    [new RegExp(`^POST api/sessions/${ID}/submissions/preview$`), { ok: true, recap: recap(rc) }],
    [new RegExp(`^POST api/sessions/${ID}/submissions/s1/check$`), check],
    [new RegExp(`^POST api/sessions/${ID}/submissions/s1/result$`), (_u: URL, init?: RequestInit) => ({ ok: true, submission: { ...SUB, status: JSON.parse(String(init?.body)).ok ? 'delivered' : 'failed' } })],
    [new RegExp(`^POST api/sessions/${ID}/submissions$`), composed],
  ]);
}
const previews = (n: ReturnType<typeof net>) => n.calls.filter((c) => c.url.pathname.endsWith('/preview')).map((c) => c.body);
const composes = (n: ReturnType<typeof net>) => n.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/submissions')).map((c) => c.body);
const results = (n: ReturnType<typeof net>) => n.calls.filter((c) => c.url.pathname.endsWith('/result')).map((c) => c.body);
const dialog = () => screen.findByRole('dialog');
const button = (name: string) => screen.findByRole('button', { name });
const recapReady = async () => within(await dialog()).findByLabelText('Round recap');

test.each([
  ['drafting', true, { round: { n: 1, state: 'drafting' as const }, turn: 'worker' as const }],
  ['review', false, {}],
])('in %s, Submit round and Finish session disabled = %s', async (_state, disabled, session) => {
  // Invariant: a round is submitted from review only.
  net({}, () => detail({}, session));
  openSession();
  expect(((await button('Submit round')) as HTMLButtonElement).disabled).toBe(disabled);
  const finish = (await button('Finish session')) as HTMLButtonElement;
  expect(finish.disabled).toBe(disabled);
  expect(document.getElementById(finish.getAttribute('aria-describedby')!)?.textContent).toBe('Lands the worktree after this round');
});

test('a finishing session offers neither Submit round nor Finish session', async () => {
  // Invariant: once the last round is submitted there is nothing more to submit.
  net({}, () => detail({}, { status: 'finishing', round: { n: 1, state: 'submitted' }, turn: 'worker' }));
  openSession();
  await screen.findByRole('heading', { name: 'Validate the port' });
  expect(screen.queryByRole('button', { name: 'Submit round' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Finish session' })).toBeNull();
});

test('normal mode: the recap, Commit with a message, a note, and the held round\'s notice sent through the bridge to the conductor', async () => {
  // Invariant: Submit composes {choice: {mode, message, finish: false}, note}, sends the composed text to its recipient, and records delivery;
  // a note holds the round, so the dialog says so as soon as it is typed and the notice goes to the conductor.
  const bridge = installBridge();
  const n = net({}, undefined, { ok: true, submission: HELD });
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Submit round'));
  const dlg = await dialog();
  expect(within(dlg).getByRole('heading', { name: 'Submit round 1' })).toBeTruthy();
  // Focus is on the dialog itself, not a field (a focused textarea opens a phone's keyboard over the recap).
  await waitFor(() => expect(document.activeElement).toBe(dlg));
  expect((await recapReady()).textContent).toBe(
    '2 approved (1 with your edit) · 1 rejected · 1 without a verdict · 2 of your changes outside proposals3 threads with new comments · spec changed v1 → v2');
  expect(within(dlg).getByRole('radio', { name: 'Continue — keep it staged' }).getAttribute('aria-checked')).toBe('true');
  expect(within(dlg).queryByLabelText('Message (optional)')).toBeNull();
  await user.click(within(dlg).getByRole('radio', { name: 'Commit' }));
  await user.type(within(dlg).getByLabelText('Message (optional)'), 'Validate the port');
  expect(dlg.textContent).toContain('It goes straight to the worker.');
  await user.type(within(dlg).getByLabelText('Note (optional)'), 'thanks');
  expect(dlg.textContent).toContain('It waits for the conductor (your note), who settles it with you, then sends it to the worker.');
  await user.click(within(dlg).getByRole('button', { name: 'Prompt preview' }));
  // The preview is what would be sent, rendered from the recap's prompt input: it follows the input without asking again.
  const shown = within(dlg).getByLabelText('Prompt preview').textContent;
  expect(shown).toContain('Commit: commit the staged set with this message: "Validate the port". Then mark_committed with the sha.');
  expect(shown).toContain('Note from the user [t1] (reply on that thread): thanks');
  expect(previews(n)).toEqual([{ choice: { mode: 'continue', message: null, finish: false } }, { choice: { mode: 'commit', message: null, finish: false } }]);
  await user.click(within(dlg).getByRole('button', { name: 'Submit round' }));
  await waitFor(() => expect(results(n)).toEqual([{ ok: true }]));
  expect(composes(n)).toEqual([{ choice: { mode: 'commit', message: 'Validate the port', finish: false }, note: 'thanks' }]);
  expect(bridge.sendPrompt).toHaveBeenCalledWith('c1', 'ROUND NOTICE');
  await waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Sent to the conductor'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('a round with nothing to settle goes straight to the worker: the dialog says so, the bridge sends to the worker, the toast names it', async () => {
  // Invariant: with no gate, the submission's recipient is the worker and nothing mentions the conductor's release.
  const bridge = installBridge();
  const n = net();
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Submit round'));
  const dlg = await dialog();
  await recapReady();
  expect(dlg.textContent).toContain('It goes straight to the worker.');
  expect(within(dlg).queryByText(/once the conductor releases it/)).toBeNull();
  await user.click(within(dlg).getByRole('button', { name: 'Submit round' }));
  await waitFor(() => expect(results(n)).toEqual([{ ok: true }]));
  expect(bridge.sendPrompt).toHaveBeenCalledWith('w1', 'ROUND PROMPT');
  await waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Sent to the worker'));
});

test('what the recap says holds the round shows before any note: the spec change and the new comments, and the preview says when the worker gets it', async () => {
  // Invariant: the dialog's description follows the shared `gateOf`, so it names every reason the backend will hold the round for.
  installBridge();
  net({ holds: { spec: { from: 1, to: 2 }, threads: [{ id: 't4', place: 'on p1', line: 'why?' }, { id: 't5', place: 'the spec#L2', line: 'q' }] } });
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Finish session'));
  const dlg = await dialog();
  await recapReady();
  expect(dlg.textContent).toContain('It waits for the conductor (your spec change v1 → v2 · 2 new comments), who settles it with you, then sends it to the worker. Then the conductor lands the worktree.');
  await user.click(within(dlg).getByRole('button', { name: 'Prompt preview' }));
  expect(within(dlg).getByText('The worker gets this once the conductor releases it, with the spec and threads as they are then.')).toBeTruthy();
});

test('normal mode: Commit is disabled while nothing is approved or staged, and an empty message leaves it to the worker', async () => {
  // Invariant: Commit needs something to commit (`canCommit`); Continue is asked for until the recap says so.
  installBridge();
  const n = net({ canCommit: false, counts: { approved: 0, approvedEdited: 0, rejected: 2, noVerdict: 0, partial: 0, lost: 0, userChanges: 0 }, threads: 0, spec: null });
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Submit round'));
  const dlg = await dialog();
  expect((await recapReady()).textContent).toBe('2 rejected');
  const commit = within(dlg).getByRole('radio', { name: 'Commit' }) as HTMLButtonElement;
  expect(commit.disabled).toBe(true);
  expect(document.getElementById(commit.getAttribute('aria-describedby')!)?.textContent).toBe('Nothing is approved or staged to commit.');
  await user.click(within(dlg).getByRole('button', { name: 'Submit round' }));
  await waitFor(() => expect(composes(n)).toEqual([{ choice: { mode: 'continue', message: null, finish: false } }]));
});

test('finish mode: Finish session opens the dialog through the route with Commit forced, and lists the changes that stay uncommitted', async () => {
  // Invariant: finishing with anything approved or staged commits it (the backend's FINISH_NEEDS_COMMIT never needs to fire).
  installBridge();
  const n = net();
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Finish session'));
  expect(parseRoute(location.search).finish).toBe('1');
  const dlg = await dialog();
  expect(within(dlg).getByRole('heading', { name: 'Finish the session after round 1' })).toBeTruthy();
  await recapReady();
  expect(within(dlg).queryByRole('radio')).toBeNull();
  expect(dlg.textContent).toContain('Finishing lands the worktree: what is staged is committed.');
  const mine = within(dlg).getByRole('region', { name: 'Your changes outside proposals' });
  expect(mine.textContent).toContain('c.js');
  expect(mine.textContent).toContain('Stay uncommitted; the conductor asks you before landing.');
  await user.type(within(dlg).getByLabelText('Message (optional)'), 'Land it');
  await user.click(within(dlg).getByRole('button', { name: 'Finish session' }));
  await waitFor(() => expect(results(n)).toEqual([{ ok: true }]));
  expect(composes(n)).toEqual([{ choice: { mode: 'commit', message: 'Land it', finish: true } }]);
  await waitFor(() => expect(parseRoute(location.search).finish).toBeUndefined());
});

const OPEN: Recap['openThreads'] = [
  { id: 't2', place: 'a.js#L12', outdated: false, status: 'open', line: 'why this?' },
  { id: 't5', place: 'on the session', outdated: true, status: 'open', line: 'answer this before landing' },
];

test('finish mode lists the session\'s open threads and still lets you finish', async () => {
  // Invariant: open threads warn and never block Finish.
  installBridge();
  const n = net({ openThreads: OPEN });
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Finish session'));
  const dlg = await dialog();
  await recapReady();
  const open = within(dlg).getByRole('region', { name: 'Open threads' });
  expect(within(open).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['t2a.js#L12why this?', 't5on the sessionanswer this before landing']);
  const finish = within(dlg).getByRole('button', { name: 'Finish session' }) as HTMLButtonElement;
  expect(finish.disabled).toBe(false);
  await user.click(finish);
  await waitFor(() => expect(composes(n)).toEqual([{ choice: { mode: 'commit', message: null, finish: true } }]));
});

test.each([
  ['Submit round', 'threads open', OPEN],
  ['Finish session', 'no thread open', []],
])('%s with %s shows no Open threads list', async (action, _what, openThreads) => {
  // Invariant: the warning is for Finish only, and only when something is open.
  net({ openThreads });
  openSession();
  const user = userEvent.setup();
  await user.click(await button(action));
  const dlg = await dialog();
  await recapReady();
  expect(within(dlg).queryByRole('region', { name: 'Open threads' })).toBeNull();
});

const EMPTY = { approved: 0, approvedEdited: 0, rejected: 0, noVerdict: 0, partial: 0, lost: 0, userChanges: 0 };

test('an empty round with staged work: the recap says no proposals, Commit is enabled, and Commit composes {mode: commit}', async () => {
  // Invariant: Commit is reachable from an empty round whose Staged view holds work.
  installBridge();
  const n = net({ counts: EMPTY, userChanges: [], threads: 0, spec: null, staged: 1, canCommit: true });
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Submit round'));
  const dlg = await dialog();
  expect((await recapReady()).textContent).toContain('No proposals');
  const commit = within(dlg).getByRole('radio', { name: 'Commit' }) as HTMLButtonElement;
  expect(commit.disabled).toBe(false);
  await user.click(commit);
  await user.click(within(dlg).getByRole('button', { name: 'Submit round' }));
  await waitFor(() => expect(composes(n)).toEqual([{ choice: { mode: 'commit', message: null, finish: false } }]));
});

test('Finish on an empty round with nothing staged: Nothing to commit, composes finish with continue', async () => {
  // Invariant: Finish is reachable from an empty round with nothing to commit.
  installBridge();
  const n = net({ counts: EMPTY, userChanges: [], threads: 0, spec: null, staged: 0, canCommit: false });
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Finish session'));
  const dlg = await dialog();
  expect((await recapReady()).textContent).toContain('No proposals');
  expect(dlg.textContent).toContain('Nothing to commit.');
  await user.click(within(dlg).getByRole('button', { name: 'Finish session' }));
  await waitFor(() => expect(composes(n)).toEqual([{ choice: { mode: 'continue', message: null, finish: true } }]));
});

test('finish mode with nothing to commit says so and asks for Continue', async () => {
  installBridge();
  const n = net({ canCommit: false, userChanges: [] });
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Finish session'));
  const dlg = await dialog();
  await recapReady();
  expect(dlg.textContent).toContain('Nothing to commit.');
  expect(within(dlg).queryByLabelText('Message (optional)')).toBeNull();
  await user.click(within(dlg).getByRole('button', { name: 'Finish session' }));
  await waitFor(() => expect(composes(n)).toEqual([{ choice: { mode: 'continue', message: null, finish: true } }]));
});

test('a finish link opens the dialog in finish mode; Cancel closes it and the route forgets finish', async () => {
  // Invariant: `finish=1` is the dialog's route state: a cold link opens it, closing it drops the key.
  net();
  openSession('finish=1');
  const dlg = await dialog();
  expect(within(dlg).getByRole('heading', { name: /^Finish the session after round 1$/ })).toBeTruthy();
  await userEvent.setup().click(within(dlg).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(parseRoute(location.search)).toEqual({ session: ID });
});

test('a finish link outside review opens nothing and is dropped', async () => {
  net({}, () => detail({}, { round: { n: 1, state: 'drafting' }, turn: 'worker' }));
  openSession('finish=1');
  await screen.findByRole('heading', { name: 'Validate the port' });
  await waitFor(() => expect(parseRoute(location.search).finish).toBeUndefined());
  expect(screen.queryByRole('dialog')).toBeNull();
});

test.each<[string, Blocker, string]>([
  ['ENTANGLED_VERDICTS', { code: 'ENTANGLED_VERDICTS', reason: 'r', groups: [['p1', 'p3']] }, 'Your edits joined p1 and p3: give each group the same verdict.'],
  ['PROPOSAL_LOST', { code: 'PROPOSAL_LOST', reason: 'r', proposals: ['p2'] }, 'p2: its lines can’t be found after your edits. Un-accept its hunks, and reject it or clear its verdict.'],
  ['JOINED_HUNKS', { code: 'JOINED_HUNKS', reason: 'r', proposals: ['p3'] }, 'p3: your edit joined an accepted hunk with one that isn’t. Accept or un-accept them together.'],
])('a %s blocker is shown inline and disables submitting', async (_code, blocker, text) => {
  // Invariant: the dialog never composes what the backend would refuse for the round's verdicts.
  const n = net({ blockers: [blocker] });
  openSession();
  await userEvent.setup().click(await button('Submit round'));
  const dlg = await dialog();
  await recapReady();
  expect(within(dlg).getByRole('alert').textContent).toContain(text);
  expect((within(dlg).getByRole('button', { name: 'Submit round' }) as HTMLButtonElement).disabled).toBe(true);
  expect(composes(n)).toEqual([]);
});

test('a compose refusal stays in the dialog with its message', async () => {
  // Invariant: a refused compose (the round moved underneath) leaves the dialog open, saying why, and sends nothing.
  const bridge = installBridge();
  net({}, undefined, json({ ok: false, code: 'FINISH_NEEDS_COMMIT', reason: 'r' }, 409));
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Submit round'));
  const dlg = await dialog();
  await recapReady();
  await user.click(within(dlg).getByRole('button', { name: 'Submit round' }));
  expect((await within(dlg).findByRole('alert')).textContent).toContain('Finishing lands the worktree');
  expect(bridge.sendPrompt).not.toHaveBeenCalled();
});

/** The session's round 1, reopened by the worker while the user had the recap open (`reopened()`), then readied again (`readied()`). */
function reopening() {
  let reopened = false;
  const round = { n: 1, openedAt: 'x', readyAt: null, submittedAt: null, specVersion: null, choice: null, commit: null, tally: null, reopens: [{ at: 'a1', reason: 'rename five' }] };
  const d = () => (reopened
    ? detail({ rounds: [{ ...round, state: 'drafting' }] }, { round: { n: 1, state: 'drafting' }, turn: 'worker' })
    : detail({ rounds: [{ ...round, state: 'review', readyAt: 'x' }] }));
  const n = net({}, d);
  let rev = 1;
  const flip = (to: boolean) => { reopened = to; act(() => FakeEventSource.last!.emit({ id: ID, rev: ++rev })); };
  return { n, reopened: () => flip(true), readied: () => flip(false) };
}

test('the worker reopening the round closes an open recap as Cancel does, and the note typed returns with the next Submit', async () => {
  // Invariant: nothing is left to submit once the round is drafting, and the user's drafts (session-keyed) survive the reopen.
  const r = reopening();
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Submit round'));
  await recapReady();
  await user.type(within(await dialog()).getByLabelText('Note (optional)'), 'keep this');
  r.reopened();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(((await button('Submit round')) as HTMLButtonElement).disabled).toBe(true);
  r.readied();
  await waitFor(async () => expect(((await button('Submit round')) as HTMLButtonElement).disabled).toBe(false));
  await user.click(await button('Submit round'));
  expect((within(await dialog()).getByLabelText('Note (optional)') as HTMLTextAreaElement).value).toBe('keep this');
  expect(composes(r.n)).toEqual([]);
});

test('a compose the reopen beat is refused ROUND_NOT_IN_REVIEW with its message, and keeps the note', async () => {
  // Invariant: a lost race sends nothing and loses nothing the user wrote; drafts clear only on a successful compose.
  const bridge = installBridge();
  net({}, undefined, json({ ok: false, code: 'ROUND_NOT_IN_REVIEW', reason: 'round 1 is drafting' }, 409));
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Submit round'));
  const dlg = await dialog();
  await recapReady();
  await user.type(within(dlg).getByLabelText('Note (optional)'), 'keep this');
  await user.click(within(dlg).getByRole('button', { name: 'Submit round' }));
  await within(dlg).findByRole('alert');
  expect(bridge.sendPrompt).not.toHaveBeenCalled();
  await user.click(within(dlg).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await user.click(await button('Submit round'));
  expect((within(await dialog()).getByLabelText('Note (optional)') as HTMLTextAreaElement).value).toBe('keep this');
});

test('a failed send is recorded and offers Retry on the same submission; without a bridge the prompt is handed over', async () => {
  // Invariant: a bridge refusal is recorded as failed and Retry re-sends the composed submission, not a new one.
  const bridge = installBridge();
  bridge.sendPrompt.mockResolvedValueOnce({ ok: false, code: 'SESSION_NOT_LIVE' });
  const n = net();
  const view = openSession();
  const user = userEvent.setup();
  await user.click(await button('Submit round'));
  await recapReady();
  await user.click(within(await dialog()).getByRole('button', { name: 'Submit round' }));
  const fallback = await screen.findByRole('dialog', { name: 'Submit round' });
  expect(results(n)).toEqual([{ ok: false, code: 'SESSION_NOT_LIVE' }]);
  await user.click(within(fallback).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(results(n)).toEqual([{ ok: false, code: 'SESSION_NOT_LIVE' }, { ok: true }]));
  expect(composes(n)).toHaveLength(1);
  view.unmount();
  delete window.ccBridge;
  openSession();
  await user.click(await button('Submit round'));
  await recapReady();
  await user.click(within(await dialog()).getByRole('button', { name: 'Submit round' }));
  const manual = await screen.findByRole('dialog', { name: 'Submit round' });
  expect((within(manual).getByLabelText('Prompt') as HTMLTextAreaElement).value).toBe('ROUND PROMPT');
  await user.click(within(manual).getByRole('button', { name: 'Mark as sent' }));
  await waitFor(() => expect(results(n).at(-1)).toEqual({ ok: true }));
});

test('the header offers Re-send for a submission not recorded as delivered, with the double-delivery warning', async () => {
  // Invariant: a pending submission left by a reload can be re-sent as itself.
  const bridge = installBridge();
  net({}, () => detail({ submissions: [SUB] }, { lastSubmission: { id: 's1', round: 1, status: 'pending', code: null } }));
  openSession();
  const resend = await button('Re-send');
  expect(document.getElementById(resend.getAttribute('aria-describedby')!)?.textContent).toBe('It may already have reached the worker, so re-sending could deliver it twice.');
  await userEvent.setup().click(resend);
  await waitFor(() => expect(bridge.sendPrompt).toHaveBeenCalledWith('w1', 'ROUND PROMPT'));
});

test('the Re-send warning names the held submission\'s recipient, the conductor', async () => {
  installBridge();
  net({}, () => detail({ submissions: [{ ...HELD, status: 'pending' }] }, { lastSubmission: { id: 's1', round: 1, status: 'pending', code: null } }));
  openSession();
  const resend = await button('Re-send');
  expect(document.getElementById(resend.getAttribute('aria-describedby')!)?.textContent).toContain('already have reached the conductor');
});

test('a round held for the conductor shows a banner with what it waits on and no Re-send; Submit stays enabled', async () => {
  // Invariant: a held round is the conductor's move: nothing to re-send, and submitting again is how the user replaces it.
  installBridge();
  const held = { ...HELD, status: 'held' as const, gate: { spec: { from: 1, to: 2 }, note: { id: 't1', body: 'thanks' }, threads: [{ id: 't4', place: 'on p1', line: 'why?' }] } };
  net({}, () => detail({ submissions: [held] }, { turn: 'conductor', lastSubmission: { id: 's1', round: 1, status: 'held', code: null } }));
  openSession();
  const banner = await screen.findByLabelText('Held for the conductor');
  expect(banner.textContent).toContain('Round 1 is waiting for the conductor: your spec change v1 → v2 · your note · 1 new comment.');
  expect(banner.textContent).toContain('Submitting again replaces it.');
  expect(screen.queryByRole('button', { name: 'Re-send' })).toBeNull();
  expect(((await button('Submit round')) as HTMLButtonElement).disabled).toBe(false);
});

test('a retried send the round has moved under is not sent: the recap reopens, saying so, from that submission\'s choice', async () => {
  // Invariant: Retry asks POST …/check first; on ROUND_MOVED nothing goes out and the user re-composes from a fresh recap
  // (the old submission is superseded only by that new compose).
  const bridge = installBridge();
  bridge.sendPrompt.mockResolvedValueOnce({ ok: false, code: 'SEND_FAILED' });
  const n = net({}, undefined, undefined, json({ ok: false, code: 'ROUND_MOVED', reason: 'moved' }, 409));
  openSession();
  const user = userEvent.setup();
  await user.click(await button('Submit round'));
  await recapReady();
  await user.click(within(await dialog()).getByRole('button', { name: 'Submit round' }));
  const fallback = await screen.findByRole('dialog', { name: 'Submit round' });
  await user.click(within(fallback).getByRole('button', { name: 'Retry' }));
  const dlg = await screen.findByRole('dialog', { name: /^Submit round 1/ });
  expect(dlg.textContent).toContain('Round 1 changed after its prompt was composed, so it wasn’t sent again.');
  expect(within(dlg).getByRole('radio', { name: 'Commit' }).getAttribute('aria-checked')).toBe('true');
  expect((within(dlg).getByLabelText('Message (optional)') as HTMLTextAreaElement).value).toBe('First try');
  expect(bridge.sendPrompt).toHaveBeenCalledTimes(1);
  expect(composes(n)).toHaveLength(1);
  await recapReady();
  await user.click(within(dlg).getByRole('button', { name: 'Submit round' }));
  await waitFor(() => expect(composes(n)).toHaveLength(2));
  expect(composes(n)[1]).toEqual({ choice: { mode: 'commit', message: 'First try', finish: false } });
});

test('Re-send of a finish the round has moved under reopens the recap in finish mode', async () => {
  // Invariant: a re-composed finish stays a finish: the refused re-send routes to finish=1.
  const bridge = installBridge();
  const finishing = { ...SUB, choice: { mode: 'commit' as const, message: null, finish: true } };
  net({}, () => detail({ submissions: [finishing] }, { lastSubmission: { id: 's1', round: 1, status: 'failed', code: 'SEND_FAILED' } }), undefined,
    json({ ok: false, code: 'ROUND_MOVED', reason: 'moved' }, 409));
  openSession();
  await userEvent.setup().click(await button('Re-send'));
  expect(await screen.findByRole('heading', { name: 'Finish the session after round 1' })).toBeTruthy();
  expect(parseRoute(location.search).finish).toBe('1');
  expect(bridge.sendPrompt).not.toHaveBeenCalled();
});

test('a closed session shows no held banner: nothing is left to submit again', async () => {
  installBridge();
  const held = { ...HELD, status: 'held' as const, gate: { spec: null, note: { id: 't1', body: 'x' }, threads: [] } };
  net({}, () => detail({ submissions: [held] }, { status: 'closed', outcome: 'abandoned', turn: 'done', lastSubmission: { id: 's1', round: 1, status: 'held', code: null } }));
  openSession();
  await screen.findByRole('heading', { name: 'Validate the port' });
  expect(screen.queryByLabelText('Held for the conductor')).toBeNull();
});

test('the recap counts a partly accepted proposal on its own, with how many of its hunks are accepted', async () => {
  // Invariant: a partly accepted proposal is neither approved nor without a verdict in the recap: it reads as partly
  // accepted, its accepted hunks of its hunks taken from the prompt input the worker will get.
  const base = recap();
  const regions = (...accepted: boolean[]) => accepted.map((a, i) => ({ file: 'a.js', startLine: i * 10 + 1, endLine: i * 10 + 3, accepted: a, edited: false }));
  net({
    counts: { approved: 1, approvedEdited: 0, rejected: 0, noVerdict: 0, partial: 1, lost: 0, userChanges: 0 }, threads: 0, spec: null, userChanges: [],
    prompt: { ...base.prompt, proposals: [
      { id: 'p1', title: 'One', verdict: 'approved', edited: false, lost: false, regions: regions(false) },
      { id: 'p2', title: 'Three', verdict: 'rejected', edited: false, lost: false, regions: regions(true, false, true) },
    ] },
  });
  openSession();
  await userEvent.setup().click(await button('Submit round'));
  await dialog();
  expect((await recapReady()).textContent).toBe('1 approved · 1 partly accepted (2 of 3 hunks)');
});
