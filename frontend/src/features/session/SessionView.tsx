import { ArrowLeftIcon } from 'lucide-react';
import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ErrorState, Loading } from '@/core/common/States';
import { useMediaQuery } from '@/core/lib/useMediaQuery';
import { messageFor } from '@/lib/refusals';
import { navigate, useRoute } from '@/lib/route';
import type { SessionDetail, ViewName } from '@/lib/types';
import { turnLabel } from '@/features/sessions/turn';
import { useSessionDetail } from '@/state/session';
import { SpecPanel } from './SpecPanel';
import { ViewPane } from './ViewPane';

/** At this width and up the spec is a pinned panel; below it, the first tab. */
const DESKTOP_QUERY = '(min-width: 64rem)';
const TABS: { value: ViewName; label: string; short: string }[] = [
  { value: 'round', label: 'Round', short: 'Round' },
  { value: 'staged', label: 'Staged', short: 'Staged' },
  { value: 'whole', label: 'Whole worktree', short: 'Whole' },
];

function Header({ detail }: { detail: SessionDetail }) {
  const s = detail.session;
  const chip = turnLabel(s);
  const roundChip = `Round ${s.round.n} · ${chip.text}`;
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-background px-3 py-2">
      <Button variant="ghost" size="icon-sm" aria-label="All sessions" onClick={() => navigate({ session: undefined, view: undefined, file: undefined, commit: undefined })}><ArrowLeftIcon /></Button>
      <div className="flex min-w-0 flex-1 flex-col">
        <h1 className="text-xs font-semibold text-muted-foreground">Code Together</h1>
        <h2 className="truncate font-semibold">{s.title}</h2>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="font-mono">{s.project}/{s.worktree}</span>
          <span className="font-mono">{s.branch} ← {s.baseBranch}</span>
          {/* On a phone the chip joins this line, so the title keeps the width. */}
          <Badge variant={chip.variant} className="md:hidden">{roundChip}</Badge>
        </p>
      </div>
      <Badge variant={chip.variant} className="max-md:hidden">{roundChip}</Badge>
    </header>
  );
}

function ViewError({ error }: { error: NonNullable<SessionDetail['viewError']> }) {
  return (
    <Alert variant="destructive" className="m-3 w-auto">
      <AlertTitle>Can’t read the worktree</AlertTitle>
      <AlertDescription>{messageFor(error.code, error.reason)}</AlertDescription>
    </Alert>
  );
}

/** A session: header, the spec (pinned panel or first tab) and the Round / Staged / Whole worktree views. */
export function SessionView({ id }: { id: string }) {
  const route = useRoute();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const res = useSessionDetail(id);
  // Below desktop width the spec is a tab of its own; it is page state, not route state.
  const [specTab, setSpecTab] = useState(false);
  const detail = res.data;
  if (!detail) return res.error ? <ErrorState error={res.error} onRetry={() => res.reload()} /> : <Loading label="Loading session" />;

  const view: ViewName = route.view ?? 'round';
  const showSpec = !desktop && specTab;
  const tab = showSpec ? 'spec' : view;
  const choose = (v: string) => {
    if (v === 'spec') { setSpecTab(true); return; }
    setSpecTab(false);
    if (v !== view) navigate({ view: v as ViewName, file: undefined, commit: undefined });
  };
  const centre = showSpec ? <div className="min-h-0 flex-1 overflow-auto"><SpecPanel spec={detail.spec} /></div>
    : detail.viewError ? <ViewError error={detail.viewError} />
      : <ViewPane detail={detail} view={view} route={route} />;
  return (
    <div className="flex h-dvh flex-col">
      <Header detail={detail} />
      <div className="flex min-h-0 flex-1">
        {desktop && <aside className="w-[clamp(18rem,28vw,32rem)] shrink-0 overflow-auto border-r"><SpecPanel spec={detail.spec} /></aside>}
        <div className="flex min-w-0 flex-1 flex-col">
          <Tabs value={tab} onValueChange={choose} className="border-b px-3 py-1.5">
            <TabsList>
              {!desktop && <TabsTrigger value="spec">Spec</TabsTrigger>}
              {TABS.map((t) => (
                <TabsTrigger key={t.value} value={t.value}>
                  {t.label === t.short ? t.label : <><span className="max-md:hidden">{t.label}</span><span className="md:hidden">{t.short}</span></>}
                  {detail.views && <span className="ml-1 text-xs text-muted-foreground">{detail.views[t.value].files.length}</span>}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          {centre}
        </div>
      </div>
    </div>
  );
}
