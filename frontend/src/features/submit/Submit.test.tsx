import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { installBridge } from '@/core/test/fakeBridge';
import { json } from '@/core/test/stubFetch';
import { parseRoute } from '@/lib/route';
import type { Blocker, Recap, SessionDetail, Submission } from '@/lib/types';
import { backend, detail, ID, openSession, recap } from '@/test/session';

const SUB: Submission = { id: 's1', round: 1, recipient: 'c1', text: 'ROUND PROMPT', status: 'pending', code: null, composedAt: 'x', deliveredAt: null };

/** A session in review whose preview answers `rc` (with the input it was asked for echoed in `text`) and whose compose answers `composed`. */
function net(rc: Partial<Recap> = {}, d: () => SessionDetail = () => detail(), composed: unknown = { ok: true, submission: SUB }) {
  return backend(d, [
    [new RegExp(`^POST api/sessions/${ID}/submissions/preview$`), (_u: URL, init?: RequestInit) => ({ ok: true, recap: recap({ ...rc, text: `PREVIEW ${String(init?.body)}` }) })],
    [new RegExp(`^POST api/sessions/${ID}/submissions/s1/result$`), (_u: URL, init?: RequestInit) => ({ ok: true, submission: { ...SUB, status: JSON.parse(String(init?.body)).ok ? 'delivered' : 'failed' } })],
    [new RegExp(`^POST api/sessions/${ID}/submissions$`), composed],
  ]);
}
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

test('normal mode: the recap, Commit with a message, a note, and the round sent through the bridge to the conductor', async () => {
  // Invariant: Submit composes {choice: {mode, message, finish: false}, note}, sends the composed text to its recipient, and records delivery.
  const bridge = installBridge();
  const n = net();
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
  await user.type(within(dlg).getByLabelText('Note to the worker (optional)'), 'thanks');
  await user.click(within(dlg).getByRole('button', { name: 'Prompt preview' }));
  // The preview is what would be sent: it follows the input.
  await waitFor(() => expect(within(dlg).getByLabelText('Prompt preview').textContent).toContain('"message":"Validate the port"'));
  await user.click(within(dlg).getByRole('button', { name: 'Submit round' }));
  await waitFor(() => expect(results(n)).toEqual([{ ok: true }]));
  expect(composes(n)).toEqual([{ choice: { mode: 'commit', message: 'Validate the port', finish: false }, note: 'thanks' }]);
  expect(bridge.sendPrompt).toHaveBeenCalledWith('c1', 'ROUND PROMPT');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('normal mode: Commit is disabled while nothing is approved or staged, and an empty message leaves it to the worker', async () => {
  // Invariant: Commit needs something to commit (`canCommit`); Continue is asked for until the recap says so.
  installBridge();
  const n = net({ canCommit: false, counts: { approved: 0, approvedEdited: 0, rejected: 2, noVerdict: 0, lost: 0, userChanges: 0 }, threads: 0, spec: null });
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
  ['PROPOSAL_LOST', { code: 'PROPOSAL_LOST', reason: 'r', proposals: ['p2'] }, 'p2: its lines can’t be found after your edits. Reject it or clear its verdict.'],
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
  expect(document.getElementById(resend.getAttribute('aria-describedby')!)?.textContent).toContain('re-sending could deliver it twice');
  await userEvent.setup().click(resend);
  await waitFor(() => expect(bridge.sendPrompt).toHaveBeenCalledWith('c1', 'ROUND PROMPT'));
});
