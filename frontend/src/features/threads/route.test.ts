import { expect, test } from 'vitest';
import { summary } from '@/test/session';
import type { SessionSummary, ThreadAnchor } from '@/lib/types';
import { commentRoute } from './route';

// Invariant (a): every comment box can say where its comment goes; the route follows the backend's routing — sent at
// once while the worker works (worker for code lines, conductor for the holding anchors), else riding the next submission.
const LINES: ThreadAnchor['kind'][] = ['lines'];
const HOLDING: ThreadAnchor['kind'][] = ['spec', 'proposal', 'session'];
const drafting: Partial<SessionSummary> = { round: { n: 2, state: 'drafting' }, turn: 'worker' };
const finishing: Partial<SessionSummary> = { status: 'finishing', round: { n: 2, state: 'submitted' }, turn: 'done' };
const review: Partial<SessionSummary> = { round: { n: 2, state: 'review' }, turn: 'human' };
const sending: Partial<SessionSummary> = { ...review, turn: 'sending' };
const held: Partial<SessionSummary> = { ...review, turn: 'conductor' };

const ROWS: [string, Partial<SessionSummary>, boolean, string, string][] = [
  ['worker drafting, bridge', drafting, true, 'worker-now', 'conductor-now'],
  ['finishing, bridge', finishing, true, 'worker-now', 'conductor-now'],
  ['worker drafting, no bridge', drafting, false, 'next-submission-unsent', 'next-submission-unsent'],
  ['finishing, no bridge', finishing, false, 'unsendable', 'unsendable'],
  ['review', review, true, 'next-submission', 'next-submission-held'],
  ['sending', sending, true, 'after-sending', 'after-sending-held'],
  ['held round', held, true, 'with-release', 'with-release'],
];

for (const [what, over, bridge, lines, holding] of ROWS) {
  test(`${what}: lines → ${lines}, spec/proposal/session → ${holding}`, () => {
    for (const k of LINES) expect(commentRoute(summary(over), k, bridge)).toBe(lines);
    for (const k of HOLDING) expect(commentRoute(summary(over), k, bridge)).toBe(holding);
  });
}

test('a closed session has no route', () => {
  expect(commentRoute(summary({ status: 'closed', turn: 'done' }), 'lines', true)).toBeNull();
});
