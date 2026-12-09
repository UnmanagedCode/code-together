import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Empty } from '@/core/common/States';
import { errorText } from '@/core/lib/refusals';
import * as ep from '@/lib/endpoints';
import { openFileLink } from '@/lib/openLink';
import type { FileHunk, SessionDetail, Thread } from '@/lib/types';
import { useThreads } from '@/state/threads';
import { byFile, changedSpan, Hunks } from './Hunks';
import { ProposalCard, type Verdict } from './ProposalCard';

/**
 * Hunks outside the proposals, each file with its path (and, with `editable`, Open in editor on a file the working tree
 * has); `linesOf(file)`: the line threads they show, their lines then selectable to start one.
 */
export function LooseHunks({ hunks, detail, editable, linesOf }: { hunks: FileHunk[]; detail: SessionDetail; editable: boolean; linesOf?: (file: string) => Thread[] }) {
  const { writable } = useThreads();
  const s = detail.session;
  return byFile(hunks).map((g) => {
    const spans = g.hunks.map(changedSpan).filter((x) => x !== null);
    const link = !editable || g.fileStatus === 'deleted' ? null : openFileLink({
      project: s.project, worktree: s.worktree, path: g.file,
      ...(spans.length ? { line: Math.min(...spans.map((x) => x.line)), endLine: Math.max(...spans.map((x) => x.endLine)) } : {}),
    });
    const header = (
      <div className="flex min-w-0 items-center gap-2 border-b bg-muted/30 px-3 py-1">
        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={g.file}>{g.file}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{g.fileStatus}</span>
        {link && <a href={link} className="shrink-0 text-xs text-primary underline-offset-2 hover:underline">Open in editor</a>}
      </div>
    );
    return <Hunks key={g.file} file={g.file} hunks={g.hunks} header={header} threads={linesOf?.(g.file)} commentable={!!linesOf && writable} />;
  });
}

/**
 * The Round tab: while the worker drafts, a banner and its proposals as they arrive, then what no proposal lists yet;
 * in review, the proposals to judge (edits in the user's own editor show here as they poll in), then the user's own
 * changes outside every proposal. In review those changes are the working tree's lines: they show their line threads
 * and take new ones; a drafting round's are the worker's work in progress and take none.
 */
export function RoundPane({ detail, onChanged }: { detail: SessionDetail; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const s = detail.session;
  const review = s.round.state === 'review' && s.status !== 'closed';
  const { threads } = useThreads();
  const staged = detail.views?.staged.files.length;
  const linesOf = review ? (file: string) => threads.filter((t) => t.anchor.kind === 'lines' && t.anchor.file === file) : undefined;
  const verdict = async (pid: string, v: Verdict) => {
    setBusy(pid);
    try {
      await ep.putVerdict(s.id, pid, v);
      onChanged();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
      {s.round.state === 'drafting' && s.status === 'active' && (
        <Alert>
          <AlertTitle>Worker is drafting round {s.round.n}</AlertTitle>
          <AlertDescription>Leave the files alone until it is ready.</AlertDescription>
        </Alert>
      )}
      {review && <p className="text-sm text-muted-foreground">Edit the files in your own editor; changes show here within seconds.</p>}
      {detail.proposals.length > 0 && (
        <section aria-label="Proposals" className="flex flex-col gap-3">
          {detail.proposals.map((p) => (
            <ProposalCard key={p.id} proposal={p} session={s} review={review} busy={busy === p.id} onVerdict={(v) => verdict(p.id, v)} linesOf={linesOf} />
          ))}
        </section>
      )}
      {review && !detail.proposals.length && (
        <section aria-labelledby="nothing-to-review" className="flex flex-col gap-1">
          <h3 id="nothing-to-review" className="text-sm font-semibold">Nothing left to review</h3>
          <p className="text-sm text-muted-foreground">
            The worker has nothing more to propose.
            {staged === undefined ? '' : staged > 0
              ? ' Submit round to commit what is staged, or Finish session to commit it and land the worktree. To ask for more, submit with a note.'
              : ' Finish session to land the worktree, or Submit round with a note asking for more.'}
          </p>
        </section>
      )}
      {detail.userChanges.length > 0 && (
        <section aria-labelledby="user-changes" className="flex flex-col gap-2">
          <h3 id="user-changes" className="text-sm font-semibold">Your changes outside any proposal</h3>
          <p className="text-sm text-muted-foreground">The worker keeps these and proposes them next round.</p>
          <LooseHunks hunks={detail.userChanges} detail={detail} editable linesOf={linesOf} />
        </section>
      )}
      {detail.unproposed.length > 0 && (
        <section aria-labelledby="unproposed" className="flex flex-col gap-2">
          <h3 id="unproposed" className="text-sm font-semibold">Not proposed</h3>
          <LooseHunks hunks={detail.unproposed} detail={detail} editable={false} />
        </section>
      )}
      {!review && !detail.proposals.length && !detail.unproposed.length && !detail.userChanges.length && <Empty title="No changes in this round yet" />}
    </div>
  );
}
