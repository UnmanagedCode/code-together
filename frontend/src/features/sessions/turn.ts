import type { SessionSummary } from '@/lib/types';

/** The chip that says whose move it is. */
export function turnLabel(s: SessionSummary): { text: string; variant: 'info' | 'secondary' | 'warning' | 'outline' } {
  if (s.status === 'closed') return { text: s.outcome === 'landed' ? 'Closed · landed' : 'Closed · abandoned', variant: 'outline' };
  if (s.status === 'finishing') return { text: 'Finishing', variant: 'warning' };
  if (s.turn === 'human') return { text: 'Your turn', variant: 'info' };
  if (s.turn === 'conductor') return { text: 'Waiting for the conductor', variant: 'warning' };
  if (s.turn === 'sending') return { text: 'Sending', variant: 'warning' };
  return { text: 'Worker drafting', variant: 'secondary' };
}

/** `lastActivityAt` relative to `now`, coarse. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}
