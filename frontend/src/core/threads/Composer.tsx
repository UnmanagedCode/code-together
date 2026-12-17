// Copied from code-review frontend/src/features/threads/Composer.tsx; adapted: comment only (no kinds or severities); drafts keyed by session and anchor; posts through `useThreads`; no spinner; an optional `hint` under the textarea, its description; an optional `actions` slot before Cancel; imports point into `core/`
import { useId, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { clearDraft, useDraft } from '@/core/state/drafts';
import type { ThreadAnchorInput } from '@/lib/types';
import { useThreads } from '@/state/threads';
import { useBusy } from './useBusy';

/** The longest message body the backend takes (`MAX_BODY_CHARS`, src/threads.js). */
export const MAX_BODY_CHARS = 20_000;

/**
 * A new thread's form. The unsent draft lives in the draft store, keyed by session and anchor; Cancel and Post clear it.
 * `hint`: where the comment goes, under the textarea and as its description; `actions`: extra buttons before Cancel.
 */
export function Composer({ anchor, label, onClose, hint, actions }: { anchor: ThreadAnchorInput; label: string; onClose: () => void; hint?: string; actions?: ReactNode }) {
  const threads = useThreads();
  const hintId = useId();
  const key = `new:${threads.session.id}:${JSON.stringify(anchor)}`;
  const [body, setBody] = useDraft(key, '');
  const close = () => { clearDraft(key); onClose(); };
  const [busy, run] = useBusy();
  const tooLong = body.length > MAX_BODY_CHARS;
  const blocked = busy || !body.trim() || tooLong;
  return (
    <form
      aria-label={`Comment on ${label}`}
      className="flex min-w-0 flex-col gap-2 rounded-md border bg-card p-3 font-sans"
      onSubmit={async (e) => {
        e.preventDefault();
        if (blocked) return;
        if (await run(() => threads.create(anchor, body))) close();
      }}
    >
      <p className="truncate text-xs text-muted-foreground" title={label}>{label}</p>
      <Textarea aria-label="Message" aria-describedby={hint ? hintId : undefined} autoFocus rows={3} value={body} onChange={(e) => setBody(e.target.value)} />
      {hint && <p id={hintId} className="text-xs text-muted-foreground">{hint}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className={tooLong ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>{body.length} / {MAX_BODY_CHARS}</span>
        {actions}
        <Button type="button" variant="ghost" size="sm" onClick={close}>Cancel</Button>
        <Button type="submit" size="sm" disabled={blocked}>Post</Button>
      </div>
    </form>
  );
}
