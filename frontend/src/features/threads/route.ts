import { getBridge } from '@/core/lib/bridge';
import { HOLDING_ANCHORS } from '@/lib/prompt';
import type { SessionSummary, ThreadAnchor } from '@/lib/types';

/** Where a new comment goes in the session's state, as the backend routes it (src/updates.js, src/submit.js). */
export type CommentRoute =
  | 'worker-now' | 'conductor-now' | 'next-submission-unsent' | 'unsendable'
  | 'next-submission' | 'next-submission-held' | 'after-sending' | 'after-sending-held' | 'with-release';

/**
 * The route of a comment on an anchor of `anchorKind`: while the worker works it is sent at once (with the cc bridge)
 * to the worker (code lines) or the conductor (the holding anchors); otherwise it rides the next submission, holding
 * it for the conductor where the anchor holds. Null for a closed session.
 */
export function commentRoute(s: SessionSummary, anchorKind: ThreadAnchor['kind'], hasBridge: boolean): CommentRoute | null {
  if (s.status === 'closed') return null;
  const holds = HOLDING_ANCHORS.includes(anchorKind);
  if (s.status === 'finishing' || s.round.state === 'drafting') {
    if (hasBridge) return holds ? 'conductor-now' : 'worker-now';
    return s.status === 'finishing' ? 'unsendable' : 'next-submission-unsent';
  }
  if (s.turn === 'conductor') return 'with-release';
  if (s.turn === 'sending') return holds ? 'after-sending-held' : 'after-sending';
  return holds ? 'next-submission-held' : 'next-submission';
}

const COPY: Record<CommentRoute, (s: SessionSummary) => string> = {
  'worker-now': () => 'Goes to the worker now.',
  'conductor-now': () => 'Goes to the conductor now; it reaches the worker once the conductor releases it.',
  'next-submission-unsent': () => 'Can’t be sent from outside cc; it rides your next submission.',
  unsendable: () => 'Can’t be sent from outside cc, and the session is finishing: open it in cc to send it.',
  'next-submission': () => 'Rides your next submission.',
  'next-submission-held': () => 'Rides your next submission and holds it for the conductor.',
  'after-sending': () => 'Rides your next submission, not the one being sent.',
  'after-sending-held': () => 'Rides your next submission, not the one being sent, and holds it for the conductor.',
  'with-release': (s) => `Rides round ${s.round.n} to the worker when the conductor releases it.`,
};

/** The hint under a comment box: where a comment on `anchorKind` goes now; undefined for a closed session. */
export function commentHint(s: SessionSummary, anchorKind: ThreadAnchor['kind']): string | undefined {
  const route = commentRoute(s, anchorKind, !!getBridge());
  return route ? COPY[route](s) : undefined;
}
