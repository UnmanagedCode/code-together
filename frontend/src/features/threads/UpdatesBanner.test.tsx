import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { installBridge } from '@/core/test/fakeBridge';
import { backend, detail, ID, openSession } from '@/test/session';
import type { Submission, Thread } from '@/lib/types';

// The banners of updates (comments written while the worker works): one for those held for the conductor, one with
// Re-send for those not delivered; a round submission never shows here.
const sub = (n: number, over: Partial<Submission>): Submission => ({
  id: `s${n}`, kind: 'update', round: 2, recipient: 'w1', text: `UPDATE ${n}`, status: 'pending', code: null, composedAt: 'x', deliveredAt: null,
  gate: null, prompt: `UPDATE ${n}`, heldAt: null, choice: null, threads: ['t1'], ...over,
});
const sessionThread: Thread = {
  id: 't1', anchor: { kind: 'session' }, quote: null, status: 'open', outdated: null, openedBy: { kind: 'human' }, createdAt: 'x',
  messages: [{ id: 'm1', author: { kind: 'human' }, body: 'q', at: 'x', round: 2 }],
};
const drafting = { round: { n: 2, state: 'drafting' as const }, turn: 'worker' as const };

test('a held update shows the held banner, named for what it is', async () => {
  const gate = { spec: null, note: null, threads: [{ id: 't1', place: 'on the session', line: 'q' }] };
  backend(() => detail({ threads: [sessionThread], submissions: [sub(3, { status: 'held', recipient: 'c1', gate, heldAt: 'x' })] }, drafting));
  openSession();
  const banner = await screen.findByRole('alert', { name: 'Comments held for the conductor' });
  expect(banner.textContent).toContain('the session');
  expect(screen.queryByRole('alert', { name: 'Comments not delivered' })).toBeNull();
});

test('a failed update shows Re-send, which checks it and sends it through the bridge', async () => {
  const failed = sub(3, { status: 'failed', code: 'SEND_FAILED' });
  const api = backend(() => detail({ threads: [sessionThread], submissions: [failed] }, drafting), [
    [new RegExp(`^POST api/sessions/${ID}/submissions/s3/check$`), { ok: true, submission: failed }],
    [new RegExp(`^POST api/sessions/${ID}/submissions/s3/result$`), { ok: true, submission: { ...failed, status: 'delivered' } }],
  ]);
  const bridge = installBridge();
  openSession();
  const banner = await screen.findByRole('alert', { name: 'Comments not delivered' });
  await userEvent.setup().click(within(banner).getByRole('button', { name: 'Re-send' }));
  await waitFor(() => expect(api.count(`POST api/sessions/${ID}/submissions/s3/result`)).toBe(1));
  expect(api.count(`POST api/sessions/${ID}/submissions/s3/check`)).toBe(1);
  expect(bridge.sendPrompt).toHaveBeenCalledWith('w1', 'UPDATE 3');
});

test('round submissions never show in the update banners', async () => {
  backend(() => detail({ submissions: [sub(1, { kind: 'round', status: 'failed', code: 'SEND_FAILED', choice: { mode: 'continue', message: null, finish: false } })] }, {
    lastSubmission: { id: 's1', round: 1, status: 'failed', code: 'SEND_FAILED' }, turn: 'sending',
  }));
  openSession();
  await screen.findByRole('heading', { name: 'Validate the port' });
  expect(screen.queryByRole('alert', { name: 'Comments not delivered' })).toBeNull();
  expect(screen.queryByRole('alert', { name: 'Comments held for the conductor' })).toBeNull();
});

test('outside cc (no bridge) a pending update shows no not-delivered banner and no Re-send: it rides the next submission', async () => {
  // Invariant: the banner never offers a Re-send that cannot send, and never contradicts the hint ("Can’t be sent from
  // outside cc; it rides your next submission").
  backend(() => detail({ threads: [sessionThread], submissions: [sub(3, {})] }, drafting));
  openSession();
  await screen.findByRole('heading', { name: 'Validate the port' });
  await screen.findByRole('tab', { name: /Threads/ });
  expect(screen.queryByRole('alert', { name: 'Comments not delivered' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Re-send' })).toBeNull();
});
