// Copied from code-review frontend/src/features/threads/ReplyBox.tsx; adapted: drafts keyed by session; posts through `useThreads`; no spinner; an optional `hint` under the textarea, its description; imports point into `core/`
import { useId, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { clearDraft, useDraft } from '@/core/state/drafts';
import { useThreads } from '@/state/threads';
import { useBusy } from './useBusy';

/**
 * `actions`: the thread's status controls, rendered in Reply's row before it. The unsent text lives in the draft store.
 * `hint`: where the reply goes, under the textarea and as its description.
 */
export function ReplyBox({ threadId, actions: controls, hint }: { threadId: string; actions?: ReactNode; hint?: string }) {
  const threads = useThreads();
  const hintId = useId();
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
      <Textarea aria-label="Reply" aria-describedby={hint ? hintId : undefined} rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Reply…" />
      {hint && <p id={hintId} className="text-xs text-muted-foreground">{hint}</p>}
      <div role="group" aria-label="Thread actions" className="flex flex-wrap items-start justify-end gap-2">
        {controls}
        <Button type="submit" size="sm" disabled={busy || !body.trim()}>Reply</Button>
      </div>
    </form>
  );
}
