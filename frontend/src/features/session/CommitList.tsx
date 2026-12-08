import type { Commit } from '@/lib/types';
import { cn } from '@/core/lib/utils';
import { navigate } from '@/lib/route';

/** Whole worktree's scope: all changes (merge base → working tree), or one commit of the branch, read-only. */
export function CommitList({ commits, selected }: { commits: Commit[]; selected: string | undefined }) {
  const item = (key: string, current: boolean, onClick: () => void, body: React.ReactNode) => (
    <li key={key}>
      <button
        type="button" aria-current={current || undefined} onClick={onClick}
        className={cn('flex w-full items-baseline gap-2 px-3 py-1 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', current && 'bg-accent')}
      >{body}</button>
    </li>
  );
  return (
    <nav aria-label="Commits" className="border-b py-1">
      <h3 className="px-3 pt-1 text-xs font-semibold text-muted-foreground">Commits</h3>
      <ul className="flex flex-col">
        {item('all', !selected, () => navigate({ commit: undefined, file: undefined }), <span>All changes · base → working tree</span>)}
        {commits.map((c) => item(c.sha, !!selected && c.sha.startsWith(selected), () => navigate({ commit: c.sha, file: undefined }), (
          <>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">{c.short}</span>
            <span className="min-w-0 flex-1 truncate">{c.subject}</span>
          </>
        )))}
      </ul>
    </nav>
  );
}
