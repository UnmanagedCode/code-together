// Copied from code-review frontend/src/features/threads/ThreadCard.tsx; adapted: code-together's anchors (lines, spec, proposal, session) and statuses (open, resolved); an outdated badge with the quoted lines it last sat on; no kinds, dispositions, compare, group, guide, jump nav, unread marks or proposed resolutions; the place's jump is the caller's (`onJump`), and a jump moves focus to the card it lands on (`focusOnArrival`, `takesFocus`); the landing scroll is re-applied while the layout settles (`keepInView`); writes through `useThreads`; the reply box says where a reply goes (`commentHint`); imports point into `core/`
import { useEffect, useRef } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { lineSpan } from '@/core/lib/ranges';
import { cn } from '@/core/lib/utils';
import { useRoute } from '@/lib/route';
import type { Thread } from '@/lib/types';
import { useThreads } from '@/state/threads';
import { ResolveControls } from '@/features/threads/ResolveControls';
import { commentHint } from '@/features/threads/route';
import { AuthorBadge } from './AuthorBadge';
import { Markdown } from './Markdown';
import { ReplyBox } from './ReplyBox';

/** Where a thread sits, in words: `a.js · L3–L5`, `Spec v2 · L5`, `Proposal p3` or `The session`. */
export function placeLabel(t: Thread): string {
  const a = t.anchor;
  if (a.kind === 'lines') return `${a.file} · ${lineSpan(a.startLine, a.endLine)}`;
  if (a.kind === 'spec') return `Spec v${a.version} · ${lineSpan(a.startLine, a.endLine)}`;
  if (a.kind === 'proposal') return `Proposal ${a.proposalId}`;
  return 'The session';
}

// The thread a user's jump is heading for, and the URL the jump made: while the route stays there, the jump is in
// flight. Its card takes keyboard focus once when it shows (the jump's button may be gone by then), and copies that do
// not take focus leave the scroll to it. Any other route (a link opened cold, another place, history) is not that
// arrival: it leaves focus where it is and drops the pending one.
let arriving: { threadId: string; search: string; landed: boolean } | null = null;
/** Call right after navigating to a thread's place: its card, once it shows at this URL, takes focus. */
export const focusOnArrival = (threadId: string) => { arriving = { threadId, search: location.search, landed: false }; };
const arrivalFor = (threadId: string) => {
  if (arriving && arriving.search !== location.search) arriving = null;
  return arriving?.threadId === threadId ? arriving : null;
};

/** How long after a card lands its scroll is re-applied as the layout around it settles. */
const SETTLE_MS = 2000;
const USER_ACTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Re-applies `land` whenever anything holding `el` resizes (context revealed or rows added above it, a panel
 * switching), until the user scrolls, touches, presses a pointer or a key, or SETTLE_MS pass. Answers the cleanup.
 */
function keepInView(el: HTMLElement, land: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  const ro = new ResizeObserver(() => land());
  for (let a: HTMLElement | null = el.parentElement; a; a = a.parentElement) ro.observe(a);
  const stop = () => {
    ro.disconnect();
    clearTimeout(timer);
    USER_ACTS.forEach((e) => window.removeEventListener(e, stop, true));
  };
  const timer = setTimeout(stop, SETTLE_MS);
  USER_ACTS.forEach((e) => window.addEventListener(e, stop, { capture: true, passive: true }));
  return stop;
}

/** The lines a thread sits on (or last sat on), as text: never markup. */
function Quote({ lines, label }: { lines: string[]; label: string }) {
  return (
    <pre aria-label={label} className="max-h-40 overflow-auto rounded-md border bg-muted/40 px-2 py-1 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
      {lines.join('\n')}
    </pre>
  );
}

/**
 * One thread: its status, its place (`showLocation`: as a button to `onJump` there, with its lines quoted), its messages
 * and, while the session is open, the reply box and Resolve / Reopen. An outdated thread says so and quotes the lines
 * it last sat on. The routed thread (`thread=` in the route) is ringed and scrolled into view, and focused when a jump
 * led there (`focusOnArrival`); the scroll is kept while the layout settles. `takesFocus={false}`: a copy the jump
 * leaves from, or one about to give way to the place it lands on, rings but leaves the focus and, during a jump, the
 * scroll to that place.
 */
export function ThreadCard({ thread, showLocation = false, onJump, takesFocus = true }: { thread: Thread; showLocation?: boolean; onJump?: () => void; takesFocus?: boolean }) {
  const { writable, session } = useThreads();
  const route = useRoute();
  const ref = useRef<HTMLElement>(null);
  const focused = route.thread === thread.id;
  useEffect(() => {
    const el = ref.current;
    if (!focused || !el || el.closest('[hidden]')) return undefined;
    const jump = arrivalFor(thread.id);
    if (jump && !takesFocus) return undefined;
    const land = () => el.scrollIntoView?.({ block: 'center' });
    land();
    if (jump && !jump.landed) {
      jump.landed = true;
      el.focus({ preventScroll: true });
    }
    return keepInView(el, land);
  }, [focused, thread.id, takesFocus]);
  const place = placeLabel(thread);
  const a = thread.anchor;
  return (
    <article
      ref={ref}
      tabIndex={-1}
      aria-label={`Thread ${thread.id}`}
      data-thread={thread.id}
      className={cn('flex min-w-0 flex-col gap-2 rounded-md border bg-card p-3 font-sans text-sm text-card-foreground focus:outline-none', focused && 'ring-2 ring-ring')}
    >
      <header className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge variant={thread.status === 'open' ? 'warning' : 'secondary'}>{thread.status}</Badge>
        {thread.outdated && <Badge variant="destructive">outdated</Badge>}
        {(a.kind === 'lines' || a.kind === 'spec') && a.drifted && !thread.outdated && <Badge variant="info" title="Found again by its surrounding lines after its own lines changed">re-anchored</Badge>}
        {showLocation && onJump ? (
          <Button variant="link" size="sm" className="h-auto max-w-full min-w-0 shrink justify-start p-0 font-mono text-xs" title={place} onClick={onJump}>
            <span className="truncate">{place}</span>
          </Button>
        ) : <span className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={place}>{place}</span>}
      </header>
      {thread.outdated && thread.quote && (
        <>
          <p className="text-xs text-muted-foreground">Outdated since round {thread.outdated.round}: its lines can’t be found any more. It was on:</p>
          <Quote lines={thread.quote} label={`Lines thread ${thread.id} was on`} />
        </>
      )}
      {!thread.outdated && showLocation && thread.quote && <Quote lines={thread.quote} label={`Lines of thread ${thread.id}`} />}
      <ol className="flex min-w-0 flex-col gap-2">
        {thread.messages.map((m) => (
          <li key={m.id} className="flex min-w-0 flex-col gap-1">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <AuthorBadge author={m.author} />
              <span className="text-xs text-muted-foreground">round {m.round}</span>
            </span>
            <div className="min-w-0 wrap-anywhere"><Markdown body={m.body} /></div>
          </li>
        ))}
      </ol>
      {writable && <ReplyBox threadId={thread.id} actions={<ResolveControls thread={thread} />} hint={commentHint(session, a.kind)} />}
    </article>
  );
}
