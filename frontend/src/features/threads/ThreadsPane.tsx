import { MessageSquarePlusIcon } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Empty } from '@/core/common/States';
import { Composer } from '@/core/threads/Composer';
import { focusOnArrival, ThreadCard } from '@/core/threads/ThreadCard';
import { navigate } from '@/lib/route';
import type { SessionDetail, Thread } from '@/lib/types';
import { useThreads } from '@/state/threads';
import { commentHint } from './route';

type Filter = Thread['status'];
const FILTERS: { value: Filter; label: string; empty: string }[] = [
  { value: 'open', label: 'Open', empty: 'No open threads' },
  { value: 'resolved', label: 'Resolved', empty: 'No resolved threads' },
];

/**
 * Where a thread's card can take the user, only where that place shows it: a line thread to its file in Whole
 * worktree, else (in review, when Round shows line threads) to Round; a spec thread to the spec (`onSpec`); a proposal
 * thread to its card in Round while the round has it. An outdated line thread goes only to its file in Whole
 * worktree, where it is listed apart from the lines. Else, like a session thread, it has no place to go. The card the
 * jump lands on takes focus.
 */
function jumpFor(t: Thread, detail: SessionDetail, onSpec: (t: Thread) => void): (() => void) | undefined {
  const a = t.anchor;
  const go = (fn: () => void) => () => { fn(); focusOnArrival(t.id); };
  const s = detail.session;
  const review = s.round.state === 'review' && s.status !== 'closed'; // as RoundPane: line threads show in review only
  const listed = (v: 'round' | 'whole') => a.kind === 'lines' && !!detail.views?.[v].files.some((f) => f.path === a.file);
  if (a.kind === 'lines' && listed('whole')) return go(() => navigate({ view: 'whole', file: a.file, commit: undefined, thread: t.id }));
  if (a.kind === 'lines' && !t.outdated && review && listed('round')) return go(() => navigate({ view: 'round', file: undefined, commit: undefined, thread: t.id }));
  if (a.kind === 'spec') return go(() => { navigate({ thread: t.id }); onSpec(t); });
  if (a.kind === 'proposal' && detail.proposals.some((p) => p.id === a.proposalId)) return go(() => navigate({ view: 'round', file: undefined, commit: undefined, thread: t.id }));
  return undefined;
}

/** The Threads tab: every thread of the session, open or resolved, each with its place; a new comment on the session. */
export function ThreadsPane({ detail, onSpec }: { detail: SessionDetail; onSpec: (t: Thread) => void }) {
  const { threads, writable, session } = useThreads();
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
      {composing && <Composer anchor={{ kind: 'session' }} label="The session" onClose={() => setComposing(false)} hint={commentHint(session, 'session')} />}
      {shown.length ? (
        <section aria-label={`${FILTERS.find((f) => f.value === filter)!.label} threads`} className="flex flex-col gap-3">
          {shown.map((t) => <ThreadCard key={t.id} thread={t} showLocation onJump={jumpFor(t, detail, onSpec)} takesFocus={false} />)}
        </section>
      ) : <Empty title={FILTERS.find((f) => f.value === filter)!.empty} />}
    </div>
  );
}
