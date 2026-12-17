import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { DiffOptions } from '@/core/diff/DiffOptions';
import { Empty, ErrorState, Loading } from '@/core/common/States';
import { ThreadCard } from '@/core/threads/ThreadCard';
import { navigate, type Route } from '@/lib/route';
import type { RoundHistory, RoundSummary, SessionDetail, ViewName } from '@/lib/types';
import { LooseHunks } from '@/features/round/RoundPane';
import { ProposalCard } from '@/features/round/ProposalCard';
import { useRoundHistory } from '@/state/session';
import { useThreads } from '@/state/threads';

const STATE: Record<RoundSummary['state'], string> = { drafting: 'Drafting', review: 'In review', submitted: 'Submitted' };
const VIEW_LABEL: Record<ViewName, string> = { round: 'Round', staged: 'Staged', whole: 'Whole worktree' };
const noop = () => {};

/** What the user chose for a round, in words. */
function choiceText(r: RoundSummary): string | null {
  if (!r.choice) return null;
  const what = r.choice.mode === 'commit' ? (r.choice.message ? `Commit: “${r.choice.message}”` : 'Commit') : 'Continue';
  return r.choice.finish ? `Finish · ${what}` : what;
}

/** Where a round's commit came from when the round didn't choose Commit: a Continue round's staged work lands in a later round's Commit. */
function landedText(r: RoundSummary, rounds: RoundSummary[]): string | null {
  if (!r.commit || r.choice?.mode === 'commit') return null;
  const by = rounds.find((o) => o.n > r.n && o.choice?.mode === 'commit' && o.commit?.sha === r.commit!.sha);
  return by ? `committed in round ${by.n} · ` : 'committed later · ';
}

function tallyText(t: NonNullable<RoundSummary['tally']>): string {
  return [
    t.approved + t.rejected + t.noVerdict + t.partial === 0 ? 'No proposals' : `${t.approved} approved · ${t.rejected} rejected`, t.partial ? `${t.partial} partly accepted` : '',
    t.noVerdict ? `${t.noVerdict} without a verdict` : '',
    t.edited ? `${t.edited} with your edit` : '', t.userChanges ? `${t.userChanges} of your changes` : '',
  ].filter(Boolean).join(' · ');
}

/** A submitted round as its record froze it: the proposal cards, the user's changes, its other threads, the views and the prompt sent. */
function RoundRecord({ detail, data }: { detail: SessionDetail; data: RoundHistory }) {
  const { threads } = useThreads();
  const onProposals = new Set(data.proposals.map((p) => p.id));
  // The round's threads not shown on one of its cards.
  const others = threads.filter((t) => data.threads.includes(t.id) && !(t.anchor.kind === 'proposal' && onProposals.has(t.anchor.proposalId)));
  return (
    <div className="flex flex-col gap-3">
      {data.proposals.map((p) => (
        <ProposalCard key={p.id} proposal={p} session={detail.session} review={false} busy={false} onVerdict={noop} past={{ threads: data.threads }} />
      ))}
      {data.userChanges.length > 0 && (
        <section aria-label={`Your changes outside any proposal in round ${data.round.n}`} className="flex flex-col gap-2">
          <h4 className="text-sm font-semibold">Your changes outside any proposal</h4>
          <LooseHunks hunks={data.userChanges} detail={detail} editable={false} />
        </section>
      )}
      {others.length > 0 && (
        <section aria-label={`Threads of round ${data.round.n}`} className="flex flex-col gap-2">
          <h4 className="text-sm font-semibold">Threads</h4>
          {others.map((t) => <ThreadCard key={t.id} thread={t} showLocation />)}
        </section>
      )}
      <section aria-label={`Views when round ${data.round.n} was submitted`} className="flex flex-col gap-1 text-sm">
        <h4 className="font-semibold">When submitted</h4>
        <p className="text-xs text-muted-foreground">HEAD <span className="font-mono">{data.snapshot.headSha.slice(0, 7)}</span> · base <span className="font-mono">{data.snapshot.mergeBase.slice(0, 7)}</span></p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {(Object.keys(VIEW_LABEL) as ViewName[]).map((v) => {
            const files = data.snapshot.views[v];
            const add = files.reduce((n, f) => n + f.additions, 0);
            const del = files.reduce((n, f) => n + f.deletions, 0);
            return (
              <div key={v} className="contents">
                <dt className="text-muted-foreground">{VIEW_LABEL[v]}</dt>
                <dd className="min-w-0">
                  {files.length ? `${files.length} ${files.length === 1 ? 'file' : 'files'} · +${add} −${del}` : 'no changes'}
                  {files.length > 0 && <span className="block truncate font-mono text-xs text-muted-foreground" title={files.map((f) => f.path).join('\n')}>{files.map((f) => f.path).join(', ')}</span>}
                </dd>
              </div>
            );
          })}
        </dl>
      </section>
      {data.submission && (
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold">The prompt sent</summary>
          <pre aria-label={`Prompt of round ${data.round.n}`} className="mt-1 max-h-80 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs break-words whitespace-pre-wrap">{data.submission.prompt}</pre>
        </details>
      )}
    </div>
  );
}

function RoundBody({ detail, n }: { detail: SessionDetail; n: number }) {
  const res = useRoundHistory(detail.session.id, n);
  if (!res.data) return res.error ? <ErrorState error={res.error} onRetry={() => res.reload()} /> : <Loading label={`Loading round ${n}`} />;
  return <RoundRecord detail={detail} data={res.data} />;
}

/**
 * The History tab: every round, newest first, with its state, choice, commit, spec version, tally and the worker's
 * reopens (each with its reason). A submitted round
 * expands (the route's `round`) into what its frozen record holds — nothing is re-read from git.
 */
export function HistoryPane({ detail, route }: { detail: SessionDetail; route: Route }) {
  const rounds = [...detail.rounds].reverse();
  const open = route.round ? Number(route.round) : null;
  if (!rounds.some((r) => r.state === 'submitted')) return <div className="min-h-0 flex-1 overflow-auto"><Empty title="No submitted rounds yet" /></div>;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
      <div className="flex justify-end"><DiffOptions context={false} /></div>
      {rounds.map((r) => {
        const expanded = open === r.n && r.state === 'submitted';
        const id = `history-round-${r.n}`;
        const choice = choiceText(r);
        const head = (
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold">Round {r.n}</span>
            <Badge variant={r.state === 'submitted' ? 'secondary' : 'outline'}>{STATE[r.state]}</Badge>
            {choice && <span className="min-w-0 text-sm wrap-anywhere">{choice}</span>}
            {r.commit && <span className="min-w-0 text-sm wrap-anywhere">{landedText(r, detail.rounds)}<span className="font-mono">{r.commit.sha.slice(0, 7)}</span> {r.commit.subject}</span>}
            {r.specVersion !== null && <span className="text-xs text-muted-foreground">spec v{r.specVersion}</span>}
            {r.tally && <span className="basis-full text-xs text-muted-foreground">{tallyText(r.tally)}</span>}
          </span>
        );
        return (
          <section key={r.n} aria-labelledby={`${id}-head`} className="flex flex-col gap-2 rounded-lg border p-3">
            {r.state === 'submitted' ? (
              <button type="button" id={`${id}-head`} aria-expanded={expanded} aria-controls={id} className="flex min-w-0 items-start gap-2 text-left"
                onClick={() => navigate({ round: expanded ? undefined : String(r.n) })}>
                {expanded ? <ChevronDownIcon className="mt-0.5 size-4 shrink-0" /> : <ChevronRightIcon className="mt-0.5 size-4 shrink-0" />}
                {head}
              </button>
            ) : <div id={`${id}-head`} className="flex min-w-0 items-start gap-2 pl-6">{head}</div>}
            {r.reopens.map((x) => <p key={x.at} className="pl-6 text-xs whitespace-pre-wrap text-muted-foreground wrap-anywhere">Reopened: {x.reason}</p>)}
            {expanded && <div id={id}><RoundBody detail={detail} n={r.n} /></div>}
          </section>
        );
      })}
    </div>
  );
}
