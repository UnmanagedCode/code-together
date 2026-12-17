import { ChevronDownIcon, FlagIcon, Loader2Icon, SendIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { SubmissionDialog } from '@/core/submit/SubmissionDialog';
import { useInFlight, useSubmission } from '@/core/state/submit';
import * as ep from '@/lib/endpoints';
import { navigate, useRoute } from '@/lib/route';
import { holdReasons } from '@/lib/prompt';
import type { SessionDetail, Submission } from '@/lib/types';
import { recapKey } from '@/state/recap';
import { SubmitDialog } from './SubmitDialog';

const FINISH_HINT = 'Lands the worktree after this round';
const recipientLabel = (x: Submission) => (x.gate ? 'the conductor' : 'the worker');
const DONE: readonly string[] = ['delivered', 'failed', 'timedOut', 'manual'];

/**
 * The header's Submit round (primary) and Finish session (secondary, set apart), a menu on a phone; both enabled only
 * while the round is in review. Finish session opens the submit dialog in finish mode through the route (`finish=1`), so
 * a link can open it too. Below them, the re-send banner for a submission not recorded as delivered,
 and the banner for a round held for the conductor.
 */
export function SubmitControls({ detail, onRecorded }: { detail: SessionDetail; onRecorded: () => void }) {
  const s = detail.session;
  const route = useRoute();
  const sub = useSubmission<ep.SubmitInput>({
    sessionId: s.id, compose: (input) => ep.compose(s.id, input), recipientLabel, onRecorded, check: (x) => ep.checkResend(s.id, x.id),
  });
  const review = s.round.state === 'review' && s.status === 'active';
  const { phase } = sub.state;
  const busy = phase === 'composing' || phase === 'sending';
  const finish = route.finish === '1';
  // What the last send was for, so the delivery fallback keeps its title once the route forgets `finish`.
  const sentFinish = useRef(false);

  useEffect(() => {
    if (!finish) return;
    // A finish link outside review has nothing to open: it is dropped.
    if (!review) navigate({ finish: undefined }, { replace: true });
    else if (phase === 'idle') { sentFinish.current = true; sub.review(); }
  }, [finish, review]); // eslint-disable-line react-hooks/exhaustive-deps
  // A refused re-send of a finish reopens the recap in finish mode.
  const moved = sub.state.phase === 'recap' ? sub.state.moved : undefined;
  useEffect(() => {
    if (!moved) return;
    sentFinish.current = !!moved.choice?.finish;
    if (moved.choice?.finish && !finish) navigate({ finish: '1' });
  }, [moved]); // eslint-disable-line react-hooks/exhaustive-deps
  // Once the recap is done with (sent, or handed to the fallback), the route forgets `finish`; Cancel forgets it in `close`.
  useEffect(() => {
    if (finish && DONE.includes(phase)) navigate({ finish: undefined }, { replace: true });
  }, [finish, phase]);

  const submit = () => { sentFinish.current = false; sub.review(); };
  const finishSession = () => { sentFinish.current = true; navigate({ finish: '1' }); };
  const close = () => { sub.close(); if (finish) navigate({ finish: undefined }, { replace: true }); };
  const why = review ? undefined : 'Available once the worker’s round is ready for review';
  // The worker reopened the round under an open recap: nothing is left to submit, so it closes as Cancel does (the drafts stay).
  useEffect(() => {
    if (!review && phase === 'recap') close();
  }, [review]); // eslint-disable-line react-hooks/exhaustive-deps

  const last = s.lastSubmission;
  const delivering = useInFlight(last?.id);
  const pending = last && (last.status === 'failed' || last.status === 'pending') && phase === 'idle' && !delivering
    ? detail.submissions.find((x) => x.id === last.id) : undefined;
  const held = s.status === 'active' && last?.status === 'held' && (phase === 'idle' || phase === 'delivered') ? detail.submissions.find((x) => x.id === last.id) : undefined;

  return (
    <>
      {s.status === 'active' && (
        <>
          <div className="flex items-center gap-2 max-md:hidden">
            <Button size="sm" disabled={!review || busy} title={why} onClick={submit}>{busy ? <Loader2Icon className="animate-spin" /> : <SendIcon />}Submit round</Button>
            <span aria-hidden className="h-6 border-l" />
            <Button size="sm" variant="outline" disabled={!review || busy} title={why ?? FINISH_HINT} aria-describedby="finish-hint" onClick={finishSession}><FlagIcon />Finish session</Button>
            <span id="finish-hint" className="sr-only">{FINISH_HINT}</span>
          </div>
          <div className="md:hidden">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" disabled={!review || busy} title={why}>{busy ? <Loader2Icon className="animate-spin" /> : <SendIcon />}Submit<ChevronDownIcon /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={submit}><SendIcon />Submit round</DropdownMenuItem>
                <DropdownMenuItem onSelect={finishSession} aria-describedby="finish-hint-menu" className="flex-col items-start gap-0">
                  <span className="flex items-center gap-2"><FlagIcon />Finish session</span>
                  <span id="finish-hint-menu" className="text-xs text-muted-foreground">{FINISH_HINT}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </>
      )}
      {pending && (
        <Alert variant="warning" className="basis-full">
          <AlertDescription>
            <p>{last!.status === 'failed' ? `Round ${last!.round} wasn’t delivered (${last!.code ?? 'unknown'})` : `Round ${last!.round} isn’t recorded as delivered`}</p>
            {last!.status === 'pending' && <p id="resend-warning">It may already have reached {recipientLabel(pending)}, so re-sending could deliver it twice.</p>}
            <Button size="sm" variant="outline" onClick={() => sub.resend(pending)} aria-describedby={last!.status === 'pending' ? 'resend-warning' : undefined}>Re-send</Button>
          </AlertDescription>
        </Alert>
      )}
      {held?.gate && (
        <Alert variant="info" aria-label="Held for the conductor" className="basis-full">
          <AlertDescription>
            <p>Round {held.round} is waiting for the conductor: {holdReasons(held.gate).join(' · ')}.</p>
            <p>The conductor settles it with you, then sends it to the worker. Submitting again replaces it.</p>
          </AlertDescription>
        </Alert>
      )}
      <SubmitDialog sub={sub} sessionId={s.id} round={s.round.n} finish={finish} changeKey={recapKey(detail)} onClose={close} />
      <SubmissionDialog sub={sub} title={finish || sentFinish.current ? 'Finish session' : 'Submit round'} />
    </>
  );
}
