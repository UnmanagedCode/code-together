import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { DiffOptions } from '@/core/diff/DiffOptions';
import { Empty } from '@/core/common/States';
import { errorText } from '@/core/lib/refusals';
import * as ep from '@/lib/endpoints';
import type { FileHunk, SessionDetail, Thread } from '@/lib/types';
import { useThreads } from '@/state/threads';
import { byFile, Hunks } from './Hunks';
import { ProposalCard, type Verdict } from './ProposalCard';

/**
 * Hunks outside the proposals, each file under its label; with `editable`, each hunk opens its lines in the editor;
 * `linesOf(file)`: the line threads they show, their lines then selectable to start one; `chipPlace`: they can be added to
 * the worker's prompt.
 */
export function LooseHunks({ hunks, detail, editable, linesOf, chipPlace }: { hunks: FileHunk[]; detail: SessionDetail; editable: boolean; linesOf?: (file: string) => Thread[]; chipPlace?: { round: number } }) {
  const { writable } = useThreads();
  const { project, worktree } = detail.session;
  return byFile(hunks).map((g) => (
    <Hunks key={g.file} file={g.file} hunks={g.hunks} editor={editable ? { project, worktree } : undefined} threads={linesOf?.(g.file)} commentable={!!linesOf && writable} chipPlace={chipPlace} />
  ));
}

/**
 * The Round tab: while the worker drafts, a banner and its proposals as they arrive, then what no proposal lists yet;
 * in review, the proposals to judge, whole or hunk by hunk (edits in the user's own editor show here as they poll in), then the user's own
 * changes outside every proposal. In review those changes are the working tree's lines: they show their line threads
 * and take new ones; a drafting round's are the worker's work in progress and take none.
 */
export function RoundPane({ detail, onChanged }: { detail: SessionDetail; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const s = detail.session;
  const review = s.round.state === 'review' && s.status !== 'closed';
  const { threads } = useThreads();
  const staged = detail.views?.staged.files.length;
  // The current round's latest reopen: the worker took it back from review to change it.
  const reopen = detail.rounds.at(-1)?.reopens.at(-1);
  const linesOf = review ? (file: string) => threads.filter((t) => t.anchor.kind === 'lines' && t.anchor.file === file) : undefined;
  // One write on proposal `pid` at a time; answers whether it landed (a refusal is a toast).
  const write = async (pid: string, put: () => Promise<unknown>) => {
    setBusy(pid);
    try {
      await put();
      onChanged();
      return true;
    } catch (e) {
      toast.error(errorText(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const verdict = (pid: string, v: Verdict) => write(pid, () => ep.putVerdict(s.id, pid, v));
  const accept = (pid: string, hunks: string[], accepted: boolean) => write(pid, () => ep.putAccepted(s.id, pid, { hunks, accepted }));
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
      {s.round.state === 'drafting' && s.status === 'active' && (reopen ? (
        <Alert>
          <AlertTitle>Worker reopened round {s.round.n}</AlertTitle>
          <AlertDescription>
            <p className="whitespace-pre-wrap break-words">{reopen.reason}</p>
            <p>Leave the files alone until it is ready; your verdicts on changes that come back unchanged return then.</p>
          </AlertDescription>
        </Alert>
      ) : (
        <Alert>
          <AlertTitle>Worker is drafting round {s.round.n}</AlertTitle>
          <AlertDescription>Leave the files alone until it is ready.</AlertDescription>
        </Alert>
      ))}
      <div className="flex items-center gap-2">
        {review && <p className="min-w-0 flex-1 text-sm text-muted-foreground">Edit the files in your own editor; changes show here within seconds.</p>}
        <div className="ml-auto shrink-0"><DiffOptions context={false} /></div>
      </div>
      {detail.proposals.length > 0 && (
        <section aria-label="Proposals" className="flex flex-col gap-3">
          {detail.proposals.map((p) => (
            <ProposalCard key={p.id} proposal={p} session={s} review={review} busy={busy === p.id} onVerdict={(v) => verdict(p.id, v)}
              onAccept={(hunks, accepted) => accept(p.id, hunks, accepted)} linesOf={linesOf} />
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
          <LooseHunks hunks={detail.userChanges} detail={detail} editable linesOf={linesOf} chipPlace={{ round: detail.session.round.n }} />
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
