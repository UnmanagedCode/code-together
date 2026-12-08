// Copied from code-review frontend/src/features/threads/ReplyBox.tsx; adapted: drafts keyed by session; posts through `useThreads`; no spinner; imports point into `core/`
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { clearDraft, useDraft } from '@/core/state/drafts';
import { useThreads } from '@/state/threads';
import { useBusy } from './useBusy';

/** `actions`: the thread's status controls, rendered in Reply's row before it. The unsent text lives in the draft store. */
export function ReplyBox({ threadId, actions: controls }: { threadId: string; actions?: ReactNode }) {
  const threads = useThreads();
  const key = `reply:${threads.session.id}:${threadId}`;
  const [body, setBody] = useDraft(key, '');
  const [busy, run] = useBusy();
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await run(() => threads.reply(threadId, body))) clearDraft(key);
      }}
    >
      <Textarea aria-label="Reply" rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Reply…" />
      <div role="group" aria-label="Thread actions" className="flex flex-wrap items-start justify-end gap-2">
        {controls}
        <Button type="submit" size="sm" disabled={busy || !body.trim()}>Reply</Button>
      </div>
    </form>
  );
}
