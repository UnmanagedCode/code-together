import { ChevronDownIcon, ChevronRightIcon, Loader2Icon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { errorText } from '@/core/lib/refusals';
import { clearDraft, useDraft } from '@/core/state/drafts';
import type { useSubmission } from '@/core/state/submit';
import type { SubmitInput } from '@/lib/endpoints';
import { heldFor, holdReasons, promptText } from '@/lib/prompt';
import type { Blocker, Choice, Gate, Recap } from '@/lib/types';
import { useRecap } from '@/state/recap';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The hunks the recap's partly accepted proposals accept, and how many hunks they have. */
function partialHunks(r: Recap): { accepted: number; of: number } {
  const ps = r.prompt.proposals.filter((p) => p.verdict !== 'approved' && p.regions.some((g) => g.accepted));
  return { accepted: ps.reduce((n, p) => n + p.regions.filter((g) => g.accepted).length, 0), of: ps.reduce((n, p) => n + p.regions.length, 0) };
}

/** The recap's two lines: verdicts and the user's changes; then threads to answer and the spec change. Empty parts are left out. */
export function recapLines(r: Recap): string[] {
  const c = r.counts;
  const part = partialHunks(r);
  const first = [
    c.approved + c.rejected + c.noVerdict + c.partial === 0 ? 'No proposals' : '',
    c.approved ? `${c.approved} approved${c.approvedEdited ? ` (${c.approvedEdited} with your edit)` : ''}` : '',
    c.partial ? `${c.partial} partly accepted (${part.accepted} of ${part.of} hunks)` : '',
    c.rejected ? `${c.rejected} rejected` : '',
    c.noVerdict ? `${c.noVerdict} without a verdict` : '',
    c.lost ? `${c.lost} lost` : '',
    c.userChanges ? `${plural(c.userChanges, 'of your changes', 'of your changes')} outside proposals` : '',
  ].filter(Boolean);
  const second = [
    r.threads ? `${plural(r.threads, 'thread')} with new comments` : '',
    r.spec ? `spec changed v${r.spec.from} → v${r.spec.to}` : '',
  ].filter(Boolean);
  return [first.join(' · '), second.join(' · ')].filter(Boolean);
}

/** What a blocker asks of the user, from its structured details. */
function blockerText(b: Blocker): { title: string; body: string } {
  if (b.code === 'PROPOSAL_LOST') {
    return { title: 'Approved but lost', body: `${(b.proposals ?? []).join(', ')}: its lines can’t be found after your edits. Un-accept its hunks, and reject it or clear its verdict.` };
  }
  if (b.code === 'ENTANGLED_VERDICTS') return { title: 'Joined proposals need one verdict', body: `Your edits joined ${(b.groups ?? []).map((g) => g.join(' and ')).join('; ')}: give each group the same verdict.` };
  if (b.code === 'JOINED_HUNKS') {
    return { title: 'Joined hunks need one answer', body: `${(b.proposals ?? []).join(', ')}: your edit joined an accepted hunk with one that isn’t. Accept or un-accept them together.` };
  }
  return { title: 'Finishing must commit', body: 'Finishing lands the worktree: choose Commit.' };
}

/** What happens to the round once sent: straight to the worker, or held for the conductor (and, finishing, landed by it). */
function describe(gate: Gate | null, finish: boolean): string {
  if (!gate) return finish ? 'It goes straight to the worker; when the worker is done, the conductor lands the worktree.' : 'It goes straight to the worker.';
  const held = `It waits for the conductor (${holdReasons(gate).join(' · ')}), who settles it with you, then sends it to the worker.`;
  return finish ? `${held} Then the conductor lands the worktree.` : held;
}

/**
 * The dialog behind Submit round and (`finish`) Finish session: the recap, Continue vs Commit (with an optional commit
 * message), a note, what blocks the submission, and the prompt preview. In finish mode Commit is forced
 * while anything is approved or staged, and the session's open threads are listed (they never block finishing). `changeKey` (`recapKey`) moves when the session detail changed what the recap
 * shows, so it stays live. Opened by a refused re-send (`moved`), it says so and starts from that submission's choice.
 */
export function SubmitDialog({ sub, sessionId, round, finish, changeKey, onClose }: {
  sub: ReturnType<typeof useSubmission<SubmitInput>>; sessionId: string; round: number; finish: boolean; changeKey: string; onClose: () => void;
}) {
  const noteKey = `submit-note:${sessionId}`;
  const messageKey = `submit-message:${sessionId}`;
  const [note, setNote] = useDraft(noteKey, '');
  const [message, setMessage] = useDraft(messageKey, '');
  const [picked, setPicked] = useState<Choice['mode']>('continue');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [refusal, setRefusal] = useState<unknown>(undefined);
  const { phase } = sub.state;
  const open = phase === 'recap' || ((phase === 'composing' || phase === 'sending') && !!sub.state.viaRecap);
  const busy = phase === 'composing' || phase === 'sending';
  const moved = sub.state.phase === 'recap' ? sub.state.moved : undefined;
  useEffect(() => {
    if (!moved) return;
    if (moved.choice) setPicked(moved.choice.mode);
    if (moved.choice?.message) setMessage(moved.choice.message);
  }, [moved]); // eslint-disable-line react-hooks/exhaustive-deps

  // Commit needs something approved or staged; finishing with something to commit must commit. Until the first recap
  // answers, Continue is asked for (the recap's own `canCommit` does not depend on the choice).
  const [known, setKnown] = useState<Recap | undefined>(undefined);
  const canCommit = known ? known.canCommit : null;
  const mode: Choice['mode'] = !canCommit ? 'continue' : finish ? 'commit' : picked;
  const input: SubmitInput = { choice: { mode, message: mode === 'commit' && message.trim() ? message : null, finish }, ...(note.trim() && { note }) };
  const { recap, error, loading } = useRecap(sessionId, open, mode, finish, changeKey);
  if (recap !== known) setKnown(recap);
  useEffect(() => { if (!open) { setPreviewOpen(false); setRefusal(undefined); } }, [open]);

  const blockers = recap?.blockers ?? [];
  const gate = recap ? heldFor(recap, note) : null;
  const send = async () => {
    setRefusal(undefined);
    const e = await sub.send(input);
    if (e === undefined) { clearDraft(noteKey); clearDraft(messageKey); } else setRefusal(e);
  };
  const close = () => { if (!busy) onClose(); };
  const title = finish ? `Finish the session after round ${recap?.round ?? round}` : `Submit round ${recap?.round ?? round}`;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      {/* Focus lands on the dialog, not its first field: a focused textarea would open a phone's keyboard over the recap. */}
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl [&>*]:min-w-0" onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); }}>
        {/* Clear of the close button in the corner. */}
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
          <DialogDescription>{describe(gate, finish)}</DialogDescription>
        </DialogHeader>
        {moved && (
          <Alert variant="info"><AlertDescription>Round {moved.round} changed after its prompt was composed, so it wasn’t sent again. Check the recap, then send it afresh.</AlertDescription></Alert>
        )}
        {error !== undefined && <Alert variant="destructive"><AlertDescription>{errorText(error)}</AlertDescription></Alert>}
        {recap ? (
          <div aria-label="Round recap" className="flex flex-col gap-0.5 rounded-md border bg-muted/40 px-3 py-2 text-sm">
            {recapLines(recap).map((l) => <p key={l} className="wrap-anywhere">{l}</p>)}
          </div>
        ) : loading && <Skeleton className="h-12" />}
        {blockers.map((b) => {
          const t = blockerText(b);
          return <Alert key={b.code} variant="destructive"><AlertTitle>{t.title}</AlertTitle><AlertDescription className="wrap-anywhere">{t.body}</AlertDescription></Alert>;
        })}
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">When the worker has staged what you approved:</legend>
          {finish ? (
            <p className="text-sm text-muted-foreground">{canCommit === false ? 'Nothing to commit.' : 'Finishing lands the worktree: what is staged is committed.'}</p>
          ) : (
            <RadioGroup value={mode} onValueChange={(v) => setPicked(v as Choice['mode'])} className="gap-2">
              <Label className="font-normal"><RadioGroupItem value="continue" />Continue — keep it staged</Label>
              <Label className="font-normal"><RadioGroupItem value="commit" disabled={!canCommit} aria-describedby={canCommit === false ? 'commit-why' : undefined} />Commit</Label>
              {canCommit === false && <p id="commit-why" className="pl-6 text-xs text-muted-foreground">Nothing is approved or staged to commit.</p>}
            </RadioGroup>
          )}
          {mode === 'commit' && (
            <div className="flex flex-col gap-1.5 pl-6">
              <Label htmlFor="commit-message">Message (optional)</Label>
              <Textarea id="commit-message" rows={2} className="max-h-40 overflow-y-auto" value={message} onChange={(e) => setMessage(e.target.value)} aria-describedby="commit-message-hint" />
              <p id="commit-message-hint" className="text-xs text-muted-foreground">Empty: the worker writes it</p>
            </div>
          )}
        </fieldset>
        {finish && recap && recap.userChanges.length > 0 && (
          <section aria-labelledby="finish-user-changes" className="flex flex-col gap-1 text-sm">
            <h3 id="finish-user-changes" className="font-medium">Your changes outside proposals</h3>
            <ul className="flex flex-col gap-0.5">
              {recap.userChanges.map((u) => (
                <li key={u.file} className="flex min-w-0 gap-2"><span className="min-w-0 truncate font-mono text-xs" title={u.file}>{u.file}</span><span className="shrink-0 text-xs text-muted-foreground">{u.place}</span></li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">Stay uncommitted; the conductor asks you before landing.</p>
          </section>
        )}
        {finish && recap && recap.openThreads.length > 0 && (
          <section aria-labelledby="finish-open-threads" className="flex flex-col gap-1 text-sm">
            <h3 id="finish-open-threads" className="font-medium">Open threads</h3>
            <ul className="flex flex-col gap-0.5">
              {recap.openThreads.map((t) => (
                <li key={t.id} className="flex min-w-0 gap-2">
                  <span className="shrink-0 font-mono text-xs">{t.id}</span>
                  <span className="max-w-1/2 shrink-0 truncate text-xs text-muted-foreground" title={t.place}>{t.place}</span>
                  <span className="min-w-0 truncate text-xs" title={t.line}>{t.line}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">Resolve the settled ones in Threads before you finish; the conductor asks you about any still open before landing.</p>
          </section>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="submit-note">Note (optional)</Label>
          <Textarea id="submit-note" rows={3} className="max-h-40 overflow-y-auto" value={note} onChange={(e) => setNote(e.target.value)} aria-describedby="submit-note-hint" />
          <p id="submit-note-hint" className="text-xs text-muted-foreground">Kept in the session as a thread. A note goes to the conductor first.</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <button type="button" aria-expanded={previewOpen} aria-controls="submit-preview" onClick={() => setPreviewOpen((v) => !v)} className="flex w-fit items-start gap-1 text-left text-sm font-medium">
            {previewOpen ? <ChevronDownIcon className="mt-0.5 size-4 shrink-0" /> : <ChevronRightIcon className="mt-0.5 size-4 shrink-0" />}
            Prompt preview
          </button>
          {gate && <p className="text-xs text-muted-foreground">The worker gets this once the conductor releases it, with the spec and threads as they are then.</p>}
          {previewOpen && (
            <div id="submit-preview">
              {recap ? <pre aria-label="Prompt preview" className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs break-words whitespace-pre-wrap">{promptText(recap, input.choice, note)}</pre> : <Skeleton className="h-24" />}
            </div>
          )}
        </div>
        {refusal !== undefined && <Alert variant="destructive"><AlertDescription className="wrap-anywhere">{errorText(refusal)}</AlertDescription></Alert>}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
          <Button disabled={busy || !recap || blockers.length > 0} onClick={send}>
            {busy && <Loader2Icon className="animate-spin" />}{finish ? 'Finish session' : 'Submit round'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
