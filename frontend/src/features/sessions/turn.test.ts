import { expect, test } from 'vitest';
import type { SessionSummary } from '@/lib/types';
import { turnLabel } from './turn';

const summary = (over: Partial<SessionSummary>) => ({ status: 'active', outcome: null, turn: 'worker', ...over }) as SessionSummary;

test('a round held for the conductor reads Waiting for the conductor, a warning; the user\'s and the worker\'s turns keep their chips', () => {
  // Invariant: whose move it is shows on the chip, the conductor's included.
  expect(turnLabel(summary({ turn: 'conductor' }))).toEqual({ text: 'Waiting for the conductor', variant: 'warning' });
  expect(turnLabel(summary({ turn: 'human' })).text).toBe('Your turn');
  expect(turnLabel(summary({ turn: 'worker' })).text).toBe('Worker drafting');
});
