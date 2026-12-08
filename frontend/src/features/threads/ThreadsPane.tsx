import { MessageSquarePlusIcon } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Empty } from '@/core/common/States';
import { Composer } from '@/core/threads/Composer';
import { focusOnArrival, ThreadCard } from '@/core/threads/ThreadCard';
import { navigate } from '@/lib/route';
import type { SessionDetail, Thread } from '@/lib/types';
import { useThreads } from '@/state/threads';

type Filter = Thread['status'];
const FILTERS: { value: Filter; label: string; empty: string }[] = [
  { value: 'open', label: 'Open', empty: 'No open threads' },
  { value: 'resolved', label: 'Resolved', empty: 'No resolved threads' },
];

/**
 * Where a thread's card can take the user: a line thread to its file in Whole worktree (or the Round tab when only
 * Round lists it), a spec thread to the spec (`onSpec`), a proposal thread to its card in Round. An outdated line
 * thread goes to its file in Whole worktree, where it is listed apart from the lines, while Whole lists the file; else,
 * like a session thread, it has no place to go. The card the jump lands on takes focus.
 */
function jumpFor(t: Thread, detail: SessionDetail, onSpec: () => void): (() => void) | undefined {
  const a = t.anchor;
  const go = (fn: () => void) => () => { focusOnArrival(t.id); fn(); };
  const listed = (v: 'round' | 'whole') => a.kind === 'lines' && !!detail.views?.[v].files.some((f) => f.path === a.file);
  if (a.kind === 'lines' && listed('whole')) return go(() => navigate({ view: 'whole', file: a.file, commit: undefined, thread: t.id }));
  if (a.kind === 'lines' && !t.outdated && listed('round')) return go(() => navigate({ view: 'round', file: undefined, commit: undefined, thread: t.id }));
  if (a.kind === 'spec') return go(() => { navigate({ thread: t.id }); onSpec(); });
  if (a.kind === 'proposal') return go(() => navigate({ view: 'round', file: undefined, commit: undefined, thread: t.id }));
  return undefined;
}

/** The Threads tab: every thread of the session, open or resolved, each with its place; a new comment on the session. */
export function ThreadsPane({ detail, onSpec }: { detail: SessionDetail; onSpec: () => void }) {
  const { threads, writable } = useThreads();
  const [filter, setFilter] = useState<Filter>('open');
  const [composing, setComposing] = useState(false);
  const shown = threads.filter((t) => t.status === filter);
  const count = (f: Filter) => threads.filter((t) => t.status === f).length;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Show threads" className="flex gap-1">
          {FILTERS.map((f) => (
            <Button key={f.value} size="sm" variant={filter === f.value ? 'secondary' : 'ghost'} aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>
              {f.label} <span className="text-xs text-muted-foreground">{count(f.value)}</span>
            </Button>
          ))}
        </div>
        {writable && !composing && (
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => setComposing(true)}><MessageSquarePlusIcon />Comment on the session</Button>
        )}
      </div>
      {composing && <Composer anchor={{ kind: 'session' }} label="The session" onClose={() => setComposing(false)} />}
      {shown.length ? (
        <section aria-label={`${FILTERS.find((f) => f.value === filter)!.label} threads`} className="flex flex-col gap-3">
          {shown.map((t) => <ThreadCard key={t.id} thread={t} showLocation onJump={jumpFor(t, detail, onSpec)} routable={false} />)}
        </section>
      ) : <Empty title={FILTERS.find((f) => f.value === filter)!.empty} />}
    </div>
  );
}
