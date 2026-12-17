import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { canSetChip, setChipWithin, type CcBridge } from './bridge';

const chip = { title: 't', data: 'd' };
const bridge = (setChip: unknown) => ({ setChip }) as unknown as CcBridge;
beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); delete window.ccBridge; });

test('setChipWithin passes cc\'s answer through, ok or a refusal code', async () => {
  // Invariant: the caller sees exactly cc's result, and the chip reaches cc for the right session.
  const setChip = vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, code: 'VIEW_ONLY' });
  expect(await setChipWithin(bridge(setChip), 'w1', chip, 1000)).toEqual({ ok: true });
  expect(await setChipWithin(bridge(setChip), 'w1', chip, 1000)).toEqual({ ok: false, code: 'VIEW_ONLY' });
  expect(setChip).toHaveBeenCalledWith('w1', chip);
});

test('a rejection or a malformed answer is HOST_ERROR, never a rejection', async () => {
  // Invariant: setChipWithin never rejects; anything but `{ok: boolean}` reads as a host failure.
  const refusal = { ok: false, code: 'HOST_ERROR' };
  expect(await setChipWithin(bridge(() => Promise.reject(new Error('x'))), 'w1', chip, 1000)).toEqual(refusal);
  expect(await setChipWithin(bridge(() => { throw new Error('sync'); }), 'w1', chip, 1000)).toEqual(refusal);
  expect(await setChipWithin(bridge(async () => 'nope'), 'w1', chip, 1000)).toEqual(refusal);
  expect(await setChipWithin(bridge(async () => undefined), 'w1', chip, 1000)).toEqual(refusal);
});

test('a call that never answers times out at our deadline', async () => {
  // Invariant: a frame that loses cc's reply still gets an answer, `timedOut`, after exactly the given wait.
  const p = setChipWithin(bridge(() => new Promise(() => {})), 'w1', chip, 15_000);
  let out: unknown;
  void p.then((r) => { out = r; });
  await vi.advanceTimersByTimeAsync(14_999);
  expect(out).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(out).toEqual({ timedOut: true });
});

test('canSetChip follows the bridge on each call: absent, without setChip, with it', () => {
  // Invariant: Add to prompt is offered only where cc's bridge has setChip, read live rather than cached.
  expect(canSetChip()).toBe(false);
  window.ccBridge = { session: null } as unknown as CcBridge;
  expect(canSetChip()).toBe(false);
  window.ccBridge = bridge(async () => ({ ok: true }));
  expect(canSetChip()).toBe(true);
});
