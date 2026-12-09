import { expect, test } from 'vitest';
import { installBridge } from '@/core/test/fakeBridge';
import { stubFetch } from '@/core/test/stubFetch';
import type { BridgeResult } from '@/core/lib/bridge';
import type { Submission } from '@/lib/types';
import { deliverUpdate, resendUpdates } from './updates';

// Invariant 2 on the page: a session's updates go one at a time, in id order, each only after the one before is
// recorded; none goes twice; a failure stops the rest until Re-send, which sends the oldest first.
const ID = 's-0123456789';
const update = (n: number, over: Partial<Submission> = {}): Submission => ({
  id: `s${n}`, kind: 'update', round: 2, recipient: 'w1', text: `UPDATE ${n}`, status: 'pending', code: null, composedAt: 'x', deliveredAt: null,
  gate: null, prompt: `UPDATE ${n}`, heldAt: null, choice: null, threads: [`t${n}`], ...over,
});
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A backend recording results and checks into `log`. */
function backend(log: string[]) {
  return stubFetch([
    [new RegExp(`^POST api/sessions/${ID}/submissions/(s\\d+)/result$`), (u: URL, init?: RequestInit) => {
      const sid = u.pathname.split('/').at(-2)!;
      const { ok } = JSON.parse(String(init!.body));
      log.push(`${ok ? 'result' : 'failed'} ${sid}`);
      return { ok: true, submission: update(Number(sid.slice(1)), { status: ok ? 'delivered' : 'failed' }) };
    }],
    [new RegExp(`^POST api/sessions/${ID}/submissions/(s\\d+)/check$`), (u: URL) => {
      const sid = u.pathname.split('/').at(-2)!;
      log.push(`check ${sid}`);
      return { ok: true, submission: update(Number(sid.slice(1))) };
    }],
  ]);
}

test('three updates go strictly one after another: each send only after the one before is recorded, in id order, none twice', async () => {
  const log: string[] = [];
  backend(log);
  const bridge = installBridge();
  const waiting: ((r: BridgeResult) => void)[] = [];
  bridge.sendPrompt.mockImplementation((_sid, text) => { log.push(`send ${text}`); return new Promise((r) => waiting.push(r)); });
  const done = Promise.all([1, 2, 3].map((n) => deliverUpdate(ID, update(n), () => {})));
  await tick();
  expect(log).toEqual(['send UPDATE 1']);
  for (let i = 0; i < 3; i++) {
    await tick();
    waiting[i]({ ok: true });
    await new Promise((r) => setTimeout(r, 5));
  }
  await done;
  expect(log).toEqual(['send UPDATE 1', 'result s1', 'send UPDATE 2', 'result s2', 'send UPDATE 3', 'result s3']);
  expect(bridge.sendPrompt.mock.calls.map((c) => c[0])).toEqual(['w1', 'w1', 'w1']);
});

test('a failure stops the chain; Re-send delivers the failed update, then the waiting ones, in order', async () => {
  const log: string[] = [];
  backend(log);
  const bridge = installBridge();
  bridge.sendPrompt.mockImplementation(async (_sid, text) => { log.push(`send ${text}`); return text === 'UPDATE 1' ? { ok: false, code: 'SEND_FAILED' } : { ok: true }; });
  await Promise.all([1, 2, 3].map((n) => deliverUpdate(ID, update(n), () => {})));
  expect(log).toEqual(['send UPDATE 1', 'failed s1']);
  bridge.sendPrompt.mockImplementation(async (_sid, text) => { log.push(`send ${text}`); return { ok: true }; });
  log.length = 0;
  await resendUpdates(ID, [update(3), update(1, { status: 'failed', code: 'SEND_FAILED' }), update(2)], () => {});
  expect(log.filter((l) => l.startsWith('check'))).toEqual(['check s1', 'check s2', 'check s3']);
  expect(log.filter((l) => !l.startsWith('check'))).toEqual(['send UPDATE 1', 'result s1', 'send UPDATE 2', 'result s2', 'send UPDATE 3', 'result s3']);
});

test('without a bridge an update stays pending: nothing is sent or recorded', async () => {
  const log: string[] = [];
  const api = backend(log);
  await deliverUpdate(ID, update(1), () => {});
  expect(api.calls).toEqual([]);
});

test('Re-send pressed twice (or while its check runs) sends each update once', async () => {
  // Invariant 2: never twice — the ids are taken before the first await, so a second Re-send finds them on their way.
  const log: string[] = [];
  backend(log);
  const bridge = installBridge();
  bridge.sendPrompt.mockImplementation(async (_sid, text) => { log.push(`send ${text}`); return { ok: true }; });
  const stuck = [update(1, { status: 'failed', code: 'SEND_FAILED' }), update(2)];
  await Promise.all([resendUpdates(ID, stuck, () => {}), resendUpdates(ID, stuck, () => {})]);
  expect(bridge.sendPrompt.mock.calls.map((c) => c[1])).toEqual(['UPDATE 1', 'UPDATE 2']);
});

test('updates queued while one is sending go out in id order, whatever order they were queued in', async () => {
  // Invariant 2: per-recipient order follows the update ids (message seq), not the order the comment POSTs answered.
  const log: string[] = [];
  backend(log);
  const bridge = installBridge();
  const waiting: ((r: BridgeResult) => void)[] = [];
  bridge.sendPrompt.mockImplementation((_sid, text) => { log.push(`send ${text}`); return new Promise((r) => waiting.push(r)); });
  const first = deliverUpdate(ID, update(1), () => {});
  await tick();
  const later = [deliverUpdate(ID, update(3), () => {}), deliverUpdate(ID, update(2), () => {})];
  for (let i = 0; i < 3; i++) {
    await tick();
    waiting[i]({ ok: true });
    await new Promise((r) => setTimeout(r, 5));
  }
  await Promise.all([first, ...later]);
  expect(log.filter((l) => l.startsWith('send'))).toEqual(['send UPDATE 1', 'send UPDATE 2', 'send UPDATE 3']);
});
