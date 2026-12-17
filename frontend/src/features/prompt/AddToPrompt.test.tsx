import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { toast } from 'sonner';
import { SET_CHIP_TIMEOUT_MS, type CcBridge } from '@/core/lib/bridge';
import { installBridge } from '@/core/test/fakeBridge';
import { resetResources } from '@/core/state/resource';
import { backend, detail, hunk, openSession, proposal, viewport } from '@/test/session';

const toasts = { success: vi.spyOn(toast, 'success'), error: vi.spyOn(toast, 'error'), warning: vi.spyOn(toast, 'warning') };
beforeEach(() => { Object.values(toasts).forEach((t) => t.mockClear()); viewport(true); });
afterEach(() => { cleanup(); resetResources(); delete window.ccBridge; vi.useRealTimers(); });

const review = () => backend(() => detail({ proposals: [proposal('p1')], userChanges: [hunk('c.js', 'u1', 'mine', 20)] }));
const grid = () => screen.findByRole('grid', { name: 'Changes in a.js' });
const cell = (g: HTMLElement, n: number) => within(g).getByRole('gridcell', { name: new RegExp(`^new line ${n}\\b`) });
/** Selects line 10 of the proposal's hunk with the keyboard, which shows the selection toolbar. */
async function keyboardSelect() {
  const g = await grid();
  cell(g, 10).focus();
  await userEvent.setup().keyboard('{Enter}');
  return screen.findByRole('toolbar', { name: 'Selection' });
}
/** Presses and releases a mouse on line 10's gutter, which opens the composer. */
async function mouseSelect() {
  const g = await grid();
  fireEvent.pointerDown(cell(g, 10), { button: 0, pointerType: 'mouse' });
  act(() => { window.dispatchEvent(new Event('pointerup')); });
  return screen.findByRole('form', { name: /Comment on a\.js/ });
}
const ADD = { name: 'Add to prompt' };

test('outside cc, and in a cc whose bridge has no setChip, there is no Add to prompt anywhere', async () => {
  // Invariant: the control is offered only where cc can take the chip; otherwise toolbar, composer and hunk header are unchanged.
  review();
  openSession();
  expect(within(await keyboardSelect()).queryByRole('button', ADD)).toBeNull();
  expect(screen.queryByRole('button', { name: /^Add .* to prompt$/ })).toBeNull();
  cleanup();
  window.ccBridge = { session: undefined } as unknown as CcBridge;
  openSession();
  expect(within(await keyboardSelect()).queryByRole('button', ADD)).toBeNull();
  expect(screen.queryByRole('button', { name: /^Add .* to prompt$/ })).toBeNull();
});

test('inside cc the toolbar, the mouse composer and the hunk header each add their code to the worker\'s prompt as a chip', async () => {
  // Invariant: each placement sends one chip to the worker's cc session (not the conductor's), titled by file and lines, naming the round and proposal.
  const bridge = installBridge();
  review();
  openSession();
  const user = userEvent.setup();

  await user.click(within(await keyboardSelect()).getByRole('button', ADD));
  await waitFor(() => expect(bridge.setChip).toHaveBeenCalledTimes(1));
  const [sid, chip] = bridge.setChip.mock.calls[0];
  expect(sid).toBe('w1');
  expect(chip.title).toBe('a.js:10');
  expect(chip.data.split('\n')[1]).toBe('Code Together s-0123456789 · round 1 · proposal p1');
  expect(chip.data).toContain('draft p1');
  await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Added to the worker's prompt"));

  cleanup();
  openSession();
  const form = await mouseSelect();
  await user.click(within(form).getByRole('button', ADD));
  await waitFor(() => expect(bridge.setChip).toHaveBeenCalledTimes(2));
  expect(bridge.setChip.mock.calls[1][1].title).toBe('a.js:10');

  cleanup();
  openSession();
  const card = await screen.findByRole('article', { name: /Title p1/ });
  await user.click(within(card).getByRole('button', { name: 'Add L10 of a.js to prompt' }));
  await waitFor(() => expect(bridge.setChip).toHaveBeenCalledTimes(3));
  const hunkChip = bridge.setChip.mock.calls[2][1];
  expect(hunkChip.title).toBe('a.js:10');
  expect(hunkChip.data).toContain('```diff\n@@ -10 +10 @@\n-old\n+draft p1\n```');

  // The user's own changes outside any proposal name the round only.
  const mine = await screen.findByRole('region', { name: 'Your changes outside any proposal' });
  await user.click(within(mine).getByRole('button', { name: 'Add L20 of c.js to prompt' }));
  await waitFor(() => expect(bridge.setChip).toHaveBeenCalledTimes(4));
  expect(bridge.setChip.mock.calls[3][1].data.split('\n')[1]).toBe('Code Together s-0123456789 · round 1');
});

test('the spec\'s lines and a proposal\'s own comment form do not offer Add to prompt', async () => {
  // Invariant: the spec is the conductor's, so its selection cannot hand lines to the worker; only code lines can.
  installBridge();
  review();
  openSession();
  const user = userEvent.setup();
  const pane = await screen.findByRole('region', { name: 'Spec' });
  await user.click(within(pane).getByRole('button', { name: 'Source' }));
  cell(await within(pane).findByRole('grid', { name: /Spec v1 source/ }), 1).focus();
  await user.keyboard('{Enter}');
  const bar = await screen.findByRole('toolbar', { name: 'Selection' });
  expect(within(bar).getByRole('button', { name: 'Comment' })).toBeTruthy();
  expect(within(bar).queryByRole('button', ADD)).toBeNull();
  await user.click(within(pane).getByRole('button', { name: 'Source' }));
  const card = await screen.findByRole('article', { name: /Title p1/ });
  await user.click(within(card).getByRole('button', { name: 'Comment on p1' }));
  expect(within(await screen.findByRole('form', { name: /Comment on/ })).queryByRole('button', ADD)).toBeNull();
});

test('a refusal from cc is an error toast naming the reason, and the selection stays', async () => {
  // Invariant: a refused chip is never silent, and the human can retry or still comment.
  const bridge = installBridge();
  bridge.setChip.mockResolvedValue({ ok: false, code: 'SESSION_NOT_LIVE' });
  review();
  openSession();
  const bar = await keyboardSelect();
  await userEvent.setup().click(within(bar).getByRole('button', ADD));
  await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("The worker's session isn't running, so it didn't take the context."));
  expect(screen.getByRole('toolbar', { name: 'Selection' })).toBeTruthy();
});

test('a call cc never answers warns after the deadline that the chip may or may not be there', async () => {
  // Invariant: a lost reply ends in a visible outcome at SET_CHIP_TIMEOUT_MS, not a button stuck busy.
  const bridge = installBridge();
  bridge.setChip.mockImplementation(() => new Promise(() => {}));
  review();
  openSession();
  const bar = await keyboardSelect();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fireEvent.click(within(bar).getByRole('button', ADD));
  await act(async () => { await vi.advanceTimersByTimeAsync(SET_CHIP_TIMEOUT_MS); });
  expect(toasts.warning).toHaveBeenCalledWith(expect.stringContaining('may or may not have been added'));
});

test('a double click sends one chip', async () => {
  // Invariant: while a call is in flight the button does not start another.
  const bridge = installBridge();
  let finish!: () => void;
  bridge.setChip.mockImplementation(() => new Promise((r) => { finish = () => r({ ok: true }); }));
  review();
  openSession();
  const btn = within(await keyboardSelect()).getByRole('button', ADD);
  fireEvent.click(btn);
  fireEvent.click(btn);
  await waitFor(() => expect(btn.getAttribute('aria-disabled')).toBe('true'));
  expect(bridge.setChip).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
});
