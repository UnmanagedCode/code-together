import { CheckIcon, ChevronDownIcon, ChevronUpIcon, MessageSquarePlusIcon, Undo2Icon, XIcon } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FilePath } from '@/core/diff/FileDiff';
import { Composer } from '@/core/threads/Composer';
import { Markdown } from '@/core/threads/Markdown';
import { ThreadCard } from '@/core/threads/ThreadCard';
import { onLines } from '@/core/lib/ranges';
import { openFileLink } from '@/lib/openLink';
import { useRoute } from '@/lib/route';
import type { ByFile, FileHunk, Proposal, SessionSummary, Thread } from '@/lib/types';
import { useThreads } from '@/state/threads';
import { useDiffPrefs } from '@/core/state/diffPrefs';
import { byFile, Hunks, RowDiff, type HunkDecor } from './Hunks';
import { hunkSpan } from './HunkLink';
import { acceptUnits, lineCounts, onHunk, type HunkAccept } from './accepts';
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
    const status = new Map(p.hunks.map((h) => [h.id, h.fileStatus]));
    return p.attribution.regions.map((r) => {
      const deleted = status.get(r.hunkId) === 'deleted' && r.live === 'unchanged';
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

type Chip = { text: string; variant: 'secondary' | 'success' | 'destructive' | 'info' | 'warning' };

/** The state chip: before review just "Proposed"; a partly accepted proposal says how many of its hunks are accepted. */
function chipOf(p: Proposal, review: boolean, past: boolean): Chip {
  if (p.state === 'proposed' && !review && !past) return { text: 'Proposed', variant: 'secondary' };
  const n = p.accepted.length;
  if (!n) return STATE[p.state];
  const of = `${n} of ${p.hunks.length}`;
  if (p.state === 'proposed') return { text: `Partly accepted · ${of}`, variant: 'success' };
  if (p.state === 'rejected') return { text: `${of} accepted · rest rejected`, variant: 'warning' };
  return { ...STATE[p.state], text: `${STATE[p.state].text} · ${of} hunks` };
}

/** Where a hunk is, for labels: "L10–14 of a.js", or the file alone for a hunk with no lines. */
const hunkWhere = (h: FileHunk) => {
  const span = hunkSpan(h);
  return span ? `${lineRange(span.line, span.endLine)} of ${h.file}` : h.file;
};

/**
 * One proposal: what (title, state), where (its regions, with Open in editor), why (markdown), the changes (live in
 * review: the worker's draft with the user's edits), the user's edit as proposed → yours, and the verdict buttons (in
 * review; pressing the current verdict again clears it). Rejecting an edited proposal asks first: it reverts the edit too.
 * In review each hunk has an Accept toggle (`onAccept`, answering whether the write landed): an accepted hunk (every
 * hunk of an approved proposal) collapses to one row, re-expandable, with Un-accept; focus follows each toggle to the
 * control that replaces it; with hunks accepted, Reject reads Reject rest. Its threads follow, with a Comment button for
 * a new one; `linesOf(file)`: the line threads its live changes show (in review, where the lines can also be selected to
 * start one; a collapsed hunk counts its own, and a routed thread on its lines expands it). `past`: a submitted round's
 * card in History, as its record froze it — its threads are the record's (`past.threads`), with what the worker did
 * since as the state chip; its accepted hunks collapse and expand, read-only.
 */
export function ProposalCard({ proposal: p, session, review, busy, onVerdict, onAccept, linesOf, past }: {
  proposal: Proposal; session: SessionSummary; review: boolean; busy: boolean; onVerdict: (v: Verdict) => void;
  onAccept?: (hunks: string[], accepted: boolean) => Promise<boolean>; linesOf?: (file: string) => Thread[];
  past?: { threads: string[] };
}) {
  const [confirm, setConfirm] = useState(false);
  const [composing, setComposing] = useState(false);
  // Accepted hunks the user expanded, by accept key (`acceptUnits`); the rest of the accepted ones show collapsed.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  // The control to focus once it renders (after an accept lands and the detail refetches): `${what}:${key}`.
  const [focusTo, setFocusTo] = useState<string | null>(null);
  const article = useRef<HTMLElement>(null);
  const uid = useId();
  const { threads, writable } = useThreads();
  const { ignoreWhitespace } = useDiffPrefs();
  const routed = useRoute().thread;
  const mine = threads.filter((t) => t.anchor.kind === 'proposal' && t.anchor.proposalId === p.id && (!past || past.threads.includes(t.id)));
  const chip = chipOf(p, review, !!past);
  const sha = p.state === 'committed' && p.outcome?.sha ? ` ${p.outcome.sha.slice(0, 7)}` : '';
  const shown: FileHunk[] = p.attribution ? p.attribution.liveHunks : p.hunks;
  const accepting = review && !!p.attribution && !!onAccept;
  const units = useMemo(() => acceptUnits(p), [p]);
  const collapsed = (a: HunkAccept | null | undefined) => a?.state === 'accepted' && !expanded.has(a.key);
  const hidden = new Set(shown.filter((h) => collapsed(units.get(h.id))).map((h) => h.id));
  // An edit row shows while one of the hunks its region holds is open (or it holds none).
  const edits = (p.attribution?.regions ?? []).filter((r) => r.edit && (!r.liveHunkIds.length || r.liveHunkIds.some((id) => !hidden.has(id))));
  // Edited files attributed as a whole: the card says why there is no proposed → yours comparison.
  const uncompared = [...new Map((p.attribution?.regions ?? []).filter((r) => r.byFile && r.live === 'edited').map((r) => [r.file, r.byFile!])).entries()];
  const partly = p.accepted.length > 0;
  // With hunks accepted, rejecting reverts only the rest: it asks first when the rest holds the user's edit.
  const acceptedIds = new Set(p.accepted);
  const restEdited = (p.attribution?.regions ?? []).some((r) => !acceptedIds.has(r.hunkId) && r.live === 'edited');
  // Accepted frozen hunks no displayed live hunk stands for (their lines lost, or no change left there): listed, so
  // they can still be un-accepted.
  const covered = new Set([...units.values()].flatMap((a) => a.hunkIds));
  const unshown = p.hunks.filter((h) => acceptedIds.has(h.id) && !covered.has(h.id));
  const asks = partly ? restEdited : p.edited;

  // A routed line thread ending on an accepted hunk's lines expands that hunk once, so its card can land there.
  const routedThread = routed ? threads.find((t) => t.id === routed) : undefined;
  const routedEnd = routedThread && onLines(routedThread) && routedThread.anchor.kind === 'lines' ? routedThread.anchor : null;
  const routedHunk = routedEnd ? shown.find((h) => h.file === routedEnd.file && onHunk(h, routedEnd.endLine) && units.get(h.id)?.state === 'accepted') : undefined;
  const routedKey = routedHunk && units.get(routedHunk.id)?.key;
  useEffect(() => {
    if (routedKey) setExpanded((s) => (s.has(routedKey) ? s : new Set([...s, routedKey])));
  }, [routedKey]);
  useEffect(() => {
    if (!focusTo) return;
    const el = [...(article.current?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])].find((x) => x.dataset.focus === focusTo);
    if (el) { el.focus(); setFocusTo(null); }
  });

  const toggleOpen = (key: string, open: boolean) => setExpanded((s) => {
    const next = new Set(s);
    if (open) next.add(key); else next.delete(key);
    return next;
  });
  // Expanding or collapsing by hand moves focus to the control that replaces the one pressed.
  const flip = (key: string, open: boolean) => { toggleOpen(key, open); setFocusTo(`${open ? 'collapse' : 'expand'}:${key}`); };
  const accept = async (a: HunkAccept, on: boolean) => {
    if (busy || !onAccept) return;
    if (on) toggleOpen(a.key, false);
    if (await onAccept(a.hunkIds, on)) setFocusTo(`${on ? 'expand' : 'accept'}:${a.key}`);
  };
  const unacceptUnshown = async () => {
    if (busy || !onAccept) return;
    if (await onAccept(unshown.map((h) => h.id), false)) setFocusTo('verdict:rejected');
  };
  // While a verdict is being written the buttons stay focusable (aria-disabled) and presses are ignored: a disabled
  // button would drop keyboard focus to the page.
  const press = (v: Exclude<Verdict, null>) => {
    if (busy) return undefined;
    if (p.verdict === v) return onVerdict(null);
    if (v === 'rejected' && asks) return setConfirm(true);
    if (v === 'approved') setExpanded(new Set());
    return onVerdict(v);
  };

  /** How hunk `h` shows: collapsed to its row once accepted, else with its Accept toggle (and Collapse once accepted). */
  const decor = (h: FileHunk): HunkDecor | undefined => {
    const a = units.get(h.id);
    if (!a || (!accepting && a.state !== 'accepted')) return undefined;
    const id = `${uid}-${a.key}`;
    const where = hunkWhere(h);
    if (collapsed(a)) {
      const { add, del } = lineCounts(h);
      const span = hunkSpan(h);
      const n = h.kind === 'text' ? (linesOf?.(h.file) ?? []).filter((t) => onLines(t) && onHunk(h, t.anchor.endLine)).length : 0;
      const rest = [span && lineRange(span.line, span.endLine), `+${add} −${del}`, a.edited && 'your edit', n > 0 && `${n} thread${n === 1 ? '' : 's'}`].filter(Boolean) as string[];
      return {
        id,
        collapsed: (
          <div role="row" className="flex">
            <div role="gridcell" className="flex min-w-0 flex-1 flex-wrap items-center gap-2 bg-success/10 px-3 py-1 font-sans">
              <button type="button" data-focus={`expand:${a.key}`} aria-expanded={false} aria-controls={id}
                className="flex min-w-0 flex-1 items-center gap-1 rounded-sm text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => flip(a.key, true)}>
                <ChevronDownIcon className="size-3.5 shrink-0" />
                {/* Each part stays on one line, a separator with the part after it. */}
                <span className="min-w-0"><span className="whitespace-nowrap"><span className="text-success-text">✓</span> Accepted</span>
                  {rest.map((t) => <span key={t}> <span className="whitespace-nowrap">· {t}</span></span>)}</span>
              </button>
              {accepting && (
                <Button size="sm" className="h-6 gap-1 px-2 text-xs" variant="ghost" aria-label={`Un-accept ${where}`} aria-disabled={busy || undefined} onClick={() => accept(a, false)}>
                  <Undo2Icon />Un-accept
                </Button>
              )}
            </div>
          </div>
        ),
      };
    }
    const extra: ReactNode = (
      <>
        {accepting && (
          <Button size="sm" className="h-6 gap-1 px-2 text-xs" variant={a.state === 'accepted' ? 'default' : 'outline'} data-focus={`accept:${a.key}`} aria-label={`Accept ${where}`}
            aria-pressed={a.state === 'accepted' ? true : a.state === 'mixed' ? 'mixed' : false} aria-disabled={busy || undefined}
            disabled={p.lost && a.state !== 'accepted'} title={p.lost ? 'Its lines can’t be found, so no hunk of it can be accepted' : undefined}
            onClick={() => accept(a, a.state !== 'accepted')}>
            <CheckIcon />Accept
          </Button>
        )}
        {accepting && a.state === 'mixed' && (
          <Button size="sm" className="h-6 gap-1 px-2 text-xs" variant="ghost" aria-label={`Un-accept ${where}`} aria-disabled={busy || undefined} onClick={() => accept(a, false)}>
            <Undo2Icon />Un-accept
          </Button>
        )}
        {a.state === 'accepted' && (
          <Button size="sm" className="h-6 gap-1 px-2 text-xs" variant="ghost" data-focus={`collapse:${a.key}`} aria-expanded aria-controls={id} aria-label={`Collapse ${where}`} onClick={() => flip(a.key, false)}>
            <ChevronUpIcon />Collapse
          </Button>
        )}
      </>
    );
    const note = a.state === 'mixed' ? <p className="px-3 py-1 font-sans text-xs text-muted-foreground">Your edit joined an accepted hunk with this one: accept or un-accept them together.</p> : undefined;
    return { id, extra, note };
  };

  const titleId = `proposal-${p.id}`;
  return (
    <article ref={article} aria-labelledby={titleId} className="flex flex-col gap-2 rounded-lg border bg-card p-3">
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
      {accepting && unshown.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="min-w-0 wrap-anywhere">Accepted, but no change of it shows here now: {unshown.map(hunkWhere).join(', ')}.</span>
          <Button size="sm" className="h-6 gap-1 px-2 text-xs" variant="outline" aria-label={`Un-accept the accepted hunks of ${p.id} not shown here`} aria-disabled={busy || undefined} onClick={unacceptUnshown}>
            <Undo2Icon />Un-accept
          </Button>
        </div>
      )}
      {shown.length ? byFile(shown).map((g) => (
        <Hunks key={g.file} file={g.file} hunks={g.hunks} editor={review ? { project: session.project, worktree: session.worktree } : undefined} threads={linesOf?.(g.file)}
          commentable={!!linesOf && writable} decor={p.attribution ? decor : undefined}
          chipPlace={review ? { round: p.round, proposal: p.id } : undefined} />
      ))
        : <p className="text-sm text-muted-foreground">{past ? 'No changes were left here when the round was submitted.' : 'No changes left here in the working tree.'}</p>}
      {edits.map((r) => (
        <section key={r.hunkId} aria-label={`Your edit in ${r.file}`} className="flex flex-col gap-1">
          <h4 className="text-xs font-medium text-muted-foreground">Your edit in {r.file} (proposed → yours)</h4>
          <RowDiff rows={r.edit!} label={`Proposed → yours in ${r.file}`} ignoreWhitespace={ignoreWhitespace} />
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
          <Button size="sm" variant={p.verdict === 'rejected' ? 'destructive' : 'outline'} data-focus="verdict:rejected" aria-pressed={p.verdict === 'rejected'} aria-disabled={busy || undefined}
            aria-label={partly ? `Reject the rest of ${p.id}` : undefined} onClick={() => press('rejected')}>
            <XIcon />{partly ? 'Reject rest' : 'Reject'}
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
            <DialogTitle>{partly ? `Reject the rest of ${p.id}?` : `Reject ${p.id}?`}</DialogTitle>
            <DialogDescription>{partly ? 'Rejecting reverts the rest of this proposal, including your edit. Accepted hunks are kept.' : 'Rejecting reverts this region, including your edit.'}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(false)}>Cancel</Button>
            <Button variant="destructive" onClick={() => { setConfirm(false); onVerdict('rejected'); }}>{partly ? 'Reject rest' : 'Reject'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}
