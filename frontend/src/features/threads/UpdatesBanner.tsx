import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { getBridge } from '@/core/lib/bridge';
import { useInFlightAmong } from '@/core/state/submit';
import { placeLabel } from '@/core/threads/ThreadCard';
import type { SessionDetail, Submission } from '@/lib/types';
import { useUpdateDelivery } from '@/state/updates';

const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

/** Where an update's comment sits, for a sentence: `Spec v1 · L1`, `Proposal p1`, `the session`. */
function placeOf(detail: SessionDetail, u: Submission): string {
  const t = detail.threads.find((x) => x.id === u.threads?.[0]);
  if (!t) return 'a thread';
  return t.anchor.kind === 'session' ? 'the session' : placeLabel(t);
}

/**
 * The session's updates (comments written while the worker works) that need the user to know: the ones held for the
 * conductor, and the ones not delivered (failed, or pending and not on their way from this page) with Re-send, which
 * sends them oldest first. Outside cc (no bridge) nothing can be sent, so there is no not-delivered banner: those
 * comments ride the next submission, as their hint says.
 */
export function UpdatesBanner({ detail, onRecorded }: { detail: SessionDetail; onRecorded: () => void }) {
  const updates = detail.session.status === 'closed' ? [] : detail.submissions.filter((x) => x.kind === 'update');
  const held = updates.filter((x) => x.status === 'held');
  const open = getBridge() ? updates.filter((x) => x.status === 'pending' || x.status === 'failed') : [];
  const going = useInFlightAmong(open.map((x) => x.id));
  const stuck = open.filter((x) => !going.includes(x.id));
  const delivery = useUpdateDelivery(detail.session.id, onRecorded);
  const failed = stuck.filter((x) => x.status === 'failed');
  const codes = [...new Set(failed.map((x) => x.code ?? 'unknown'))].join(', ');
  const n = stuck.length;
  const places = held.map((u) => placeOf(detail, u)).join(', ');
  return (
    <>
      {held.length > 0 && (
        <Alert variant="info" aria-label="Comments held for the conductor" className="basis-full">
          <AlertDescription>
            <p>Your {plural(held.length, 'comment')} on {places} {plural(held.length, 'waits', 'wait')} for the conductor: it settles {plural(held.length, 'it', 'them')} with you, then sends {plural(held.length, 'it', 'them')} to the worker.</p>
          </AlertDescription>
        </Alert>
      )}
      {n > 0 && (
        <Alert variant="warning" aria-label="Comments not delivered" className="basis-full">
          <AlertDescription>
            <p>{failed.length ? `${n} ${plural(n, 'comment')} ${plural(n, 'wasn’t', 'weren’t')} delivered (${codes})` : `${n} ${plural(n, 'comment')} ${plural(n, 'isn’t', 'aren’t')} recorded as delivered`}</p>
            {failed.length < n && <p id="update-resend-warning">{plural(n - failed.length, 'It', 'Some')} may already have reached the worker or the conductor, so re-sending could deliver {plural(n - failed.length, 'it', 'them')} twice.</p>}
            <Button size="sm" variant="outline" aria-describedby={failed.length < n ? 'update-resend-warning' : undefined} onClick={() => void delivery.resend(stuck)}>Re-send</Button>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}
