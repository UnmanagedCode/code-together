import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, ErrorState, Loading } from '@/core/common/States';
import { navigate, toSearch } from '@/lib/route';
import { useSessions } from '@/state/session';
import { ago, turnLabel } from './turn';

/** Every pairing session, open ones first; "Show closed" adds the closed ones. A row opens its session. */
export function SessionList() {
  const [showClosed, setShowClosed] = useState(false);
  const list = useSessions(showClosed);
  const rows = list.data?.sessions;
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-4">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="flex-1 text-lg font-semibold">Code Together</h1>
        <Button variant="outline" size="sm" aria-pressed={showClosed} onClick={() => setShowClosed(!showClosed)}>Show closed</Button>
      </header>
      {list.error ? <ErrorState error={list.error} onRetry={() => list.reload()} />
        : !rows ? <Loading label="Loading sessions" />
          : !rows.length ? <Empty title="No pairing sessions. Ask the conductor to pair on a change." />
            : (
              <ul aria-label="Sessions" className="flex flex-col gap-2">
                {rows.map((s) => {
                  const chip = turnLabel(s);
                  return (
                    <li key={s.id}>
                      <a
                        href={toSearch({ session: s.id })}
                        onClick={(e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); navigate({ session: s.id }); } }}
                        className="flex flex-col gap-1 rounded-md border bg-card p-3 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="min-w-0 flex-1 truncate font-medium" title={s.title}>{s.title}</span>
                          <Badge variant={chip.variant}>{chip.text}</Badge>
                        </span>
                        <span className="flex min-w-0 gap-x-3 text-xs text-muted-foreground">
                          <span className="min-w-0 truncate font-mono" title={`${s.project}/${s.worktree}`}>{s.project}/{s.worktree}</span>
                          <span className="shrink-0">Round {s.round.n}</span>
                          <span className="shrink-0">{ago(s.lastActivityAt)}</span>
                        </span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
    </main>
  );
}
