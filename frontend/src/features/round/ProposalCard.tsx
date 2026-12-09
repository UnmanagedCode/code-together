import { CheckIcon, MessageSquarePlusIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FilePath } from '@/core/diff/FileDiff';
import { Composer } from '@/core/threads/Composer';
import { Markdown } from '@/core/threads/Markdown';
import { ThreadCard } from '@/core/threads/ThreadCard';
import { openFileLink } from '@/lib/openLink';
import type { ByFile, FileHunk, Proposal, SessionSummary, Thread } from '@/lib/types';
import { useThreads } from '@/state/threads';
import { byFile, Hunks, RowDiff } from './Hunks';
import { commentHint } from '@/features/threads/route';

export type Verdict = 'approved' | 'rejected' | null;

const STATE: Record<Proposal['state'], { text: string; variant: 'secondary' | 'success' | 'destructive' | 'info' }> = {
  proposed: { text: 'No verdict', variant: 'secondary' },
  approved: { text: 'Approved', variant: 'success' },
  rejected: { text: 'Rejected', variant: 'destructive' },
  staged: { text: 'Staged', variant: 'info' },
  committed: { text: 'Committed', variant: 'info' },
};

// Why a file attributed as a whole has no proposed → yours comparison, by its region's `byFile`.
const WHY_UNCOMPARED: Record<ByFile, string> = { tooLarge: 'the file is too large', readLimit: 'this round’s files are too large to read together' };
const lineRange = (a: number, b: number) => (b > a ? `L${a}–${b}` : `L${a}`);

interface Place { key: string; file: string; text: string; link: string | null }

/**
 * Where the proposal is: each region now (in review) or when its round was submitted (`past`), else each hunk's
 * proposed new-side lines; a live region with an Open in editor link.
 */
function places(p: Proposal, session: SessionSummary, past: boolean): Place[] {
  const open = (path: string, line?: number, endLine?: number) => (past ? null : openFileLink({ project: session.project, worktree: session.worktree, path, line, endLine }));
  if (p.attribution) {
    return p.attribution.regions.map((r) => {
      const deleted = p.hunks.find((h) => h.id === r.hunkId)?.fileStatus === 'deleted' && r.live === 'unchanged';
      if (r.startLine === null || r.endLine === null) return { key: r.hunkId, file: r.file, text: r.live === 'lost' ? 'lines not found' : 'whole file', link: deleted ? null : open(r.file) };
      if (r.endLine < r.startLine) return { key: r.hunkId, file: r.file, text: `emptied, at L${r.startLine}`, link: open(r.file, Math.max(1, r.endLine)) };
      return { key: r.hunkId, file: r.file, text: lineRange(r.startLine, r.endLine), link: open(r.file, r.startLine, r.endLine) };
    });
  }
  return p.hunks.map((h) => {
    if (h.kind !== 'text' || h.newLines === 0) return { key: h.id, file: h.file, text: h.fileStatus === 'deleted' ? 'deleted' : 'whole file', link: null };
    return { key: h.id, file: h.file, text: lineRange(h.newStart, h.newStart + h.newLines - 1), link: null };
  });
}

/**
 * One proposal: what (title, state), where (its regions, with Open in editor), why (markdown), the changes (live in
 * review: the worker's draft with the user's edits), the user's edit as proposed → yours, and the verdict buttons (in
 * review; pressing the current verdict again clears it). Rejecting an edited proposal asks first: it reverts the edit too.
 * Its threads follow, with a Comment button for a new one; `linesOf(file)`: the line threads its live changes show (in
 * review, where the lines can also be selected to start one). `past`: a submitted round's card in History, as its record
 * froze it — its threads are the record's (`past.threads`), with what the worker did since as the state chip.
 */
export function ProposalCard({ proposal: p, session, review, busy, onVerdict, linesOf, past }: {
  proposal: Proposal; session: SessionSummary; review: boolean; busy: boolean; onVerdict: (v: Verdict) => void; linesOf?: (file: string) => Thread[];
  past?: { threads: string[] };
}) {
  const [confirm, setConfirm] = useState(false);
  const [composing, setComposing] = useState(false);
  const { threads, writable } = useThreads();
  const mine = threads.filter((t) => t.anchor.kind === 'proposal' && t.anchor.proposalId === p.id && (!past || past.threads.includes(t.id)));
  // Before review there is nothing to judge yet: a proposal is just that.
  const chip = p.state === 'proposed' && !review && !past ? { text: 'Proposed', variant: 'secondary' as const } : STATE[p.state];
  const sha = p.state === 'committed' && p.outcome?.sha ? ` ${p.outcome.sha.slice(0, 7)}` : '';
  const shown: FileHunk[] = p.attribution ? p.attribution.liveHunks : p.hunks;
  const edits = (p.attribution?.regions ?? []).filter((r) => r.edit);
  // Edited files attributed as a whole: the card says why there is no proposed → yours comparison.
  const uncompared = [...new Map((p.attribution?.regions ?? []).filter((r) => r.byFile && r.live === 'edited').map((r) => [r.file, r.byFile!])).entries()];
  // While a verdict is being written the buttons stay focusable (aria-disabled) and presses are ignored: a disabled
  // button would drop keyboard focus to the page.
  const press = (v: Exclude<Verdict, null>) => {
    if (busy) return undefined;
    if (p.verdict === v) return onVerdict(null);
    if (v === 'rejected' && p.edited) return setConfirm(true);
    return onVerdict(v);
  };
  const titleId = `proposal-${p.id}`;
  return (
    <article aria-labelledby={titleId} className="flex flex-col gap-2 rounded-lg border bg-card p-3">
      <header className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="font-mono">{p.id}</Badge>
        <h3 id={titleId} className="min-w-0 flex-1 basis-40 font-semibold wrap-anywhere">{p.title}</h3>
        <Badge variant={chip.variant}>{chip.text}{sha}{p.edited ? ' · your edit' : ''}</Badge>
        {p.commented && <Badge variant="warning">commented</Badge>}
      </header>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Where</dt>
        <dd className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
          {places(p, session, !!past).map((pl) => (
            <span key={pl.key} className="flex min-w-0 max-w-full flex-wrap items-center gap-x-1">
              <FilePath path={pl.file} className="text-xs" />
              <span className="shrink-0 text-xs text-muted-foreground">{pl.text}</span>
              {pl.link && <a href={pl.link} className="shrink-0 text-xs text-primary underline-offset-2 hover:underline">Open in editor</a>}
            </span>
          ))}
        </dd>
        {p.specRef && <><dt className="text-muted-foreground">Spec</dt><dd className="min-w-0 wrap-anywhere">{p.specRef}</dd></>}
        <dt className="text-muted-foreground">Why</dt>
        <dd className="min-w-0 wrap-anywhere"><Markdown body={p.why} /></dd>
      </dl>
      {p.lost && (
        <Alert variant="destructive"><AlertDescription>{past ? 'Its lines couldn’t be found after your edits when the round was submitted.'
          : 'Can’t find this proposal’s lines after your edits. You can reject it, or leave it without a verdict for the worker to look again.'}</AlertDescription></Alert>
      )}
      {p.entangled && p.attribution && (
        <Alert><AlertDescription>Your edit joined this with {p.attribution.entangledWith.join(', ')}{past ? '.' : ': give them the same verdict.'}</AlertDescription></Alert>
      )}
      {shown.length ? byFile(shown).map((g) => <Hunks key={g.file} file={g.file} hunks={g.hunks} editor={review ? { project: session.project, worktree: session.worktree } : undefined} threads={linesOf?.(g.file)} commentable={!!linesOf && writable} />)
        : <p className="text-sm text-muted-foreground">{past ? 'No changes were left here when the round was submitted.' : 'No changes left here in the working tree.'}</p>}
      {edits.map((r) => (
        <section key={r.hunkId} aria-label={`Your edit in ${r.file}`} className="flex flex-col gap-1">
          <h4 className="text-xs font-medium text-muted-foreground">Your edit in {r.file} (proposed → yours)</h4>
          <RowDiff rows={r.edit!} label={`Proposed → yours in ${r.file}`} />
        </section>
      ))}
      {uncompared.map(([file, why]) => (
        <p key={file} className="text-xs text-muted-foreground wrap-anywhere">Your edit in {file} can’t be compared with the proposal: {WHY_UNCOMPARED[why]}.</p>
      ))}
      {mine.length > 0 && (
        <section aria-label={`Threads on ${p.id}`} className="flex flex-col gap-2">
          {mine.map((t) => <ThreadCard key={t.id} thread={t} />)}
        </section>
      )}
      {composing && <Composer anchor={{ kind: 'proposal', proposalId: p.id }} label={`Proposal ${p.id}`} onClose={() => setComposing(false)} hint={commentHint(session, 'proposal')} />}
      <div className="flex flex-wrap gap-2">
      {review && (
        <div className="flex flex-wrap gap-2" role="group" aria-label={`Verdict on ${p.id}`}>
          <Button size="sm" variant={p.verdict === 'approved' ? 'default' : 'outline'} aria-pressed={p.verdict === 'approved'} aria-disabled={busy || undefined} disabled={p.lost && p.verdict !== 'approved'}
            title={p.lost ? 'Its lines can’t be found, so it can’t be approved' : undefined} onClick={() => press('approved')}>
            <CheckIcon />Approve
          </Button>
          <Button size="sm" variant={p.verdict === 'rejected' ? 'destructive' : 'outline'} aria-pressed={p.verdict === 'rejected'} aria-disabled={busy || undefined} onClick={() => press('rejected')}>
            <XIcon />Reject
          </Button>
        </div>
      )}
      {writable && !composing && !past && (
        <Button size="sm" variant="ghost" className="ml-auto" aria-label={`Comment on ${p.id}`} onClick={() => setComposing(true)}><MessageSquarePlusIcon />Comment</Button>
      )}
      </div>
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject {p.id}?</DialogTitle>
            <DialogDescription>Rejecting reverts this region, including your edit.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(false)}>Cancel</Button>
            <Button variant="destructive" onClick={() => { setConfirm(false); onVerdict('rejected'); }}>Reject</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}
