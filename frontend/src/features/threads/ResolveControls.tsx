import { Button } from '@/components/ui/button';
import { useBusy } from '@/core/threads/useBusy';
import type { Thread } from '@/lib/types';
import { useThreads } from '@/state/threads';

/** The human's status control: Resolve an open thread, Reopen a resolved one. Inside the reply form, so `type="button"`. */
export function ResolveControls({ thread }: { thread: Thread }) {
  const { setStatus } = useThreads();
  const [busy, run] = useBusy();
  const next = thread.status === 'open' ? 'resolved' : 'open';
  return (
    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => run(() => setStatus(thread.id, next))}>
      {thread.status === 'open' ? 'Resolve' : 'Reopen'}
    </Button>
  );
}
