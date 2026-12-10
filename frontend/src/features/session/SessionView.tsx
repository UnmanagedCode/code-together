import { ArrowLeftIcon, PanelLeftOpenIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ErrorState, Loading } from '@/core/common/States';
import { onLines } from '@/core/lib/ranges';
import { useMediaQuery } from '@/core/lib/useMediaQuery';
import { useWidthObserver } from '@/core/lib/useWidthObserver';
import { messageFor } from '@/core/lib/refusals';
import { navigate, useRoute } from '@/lib/route';
import type { SessionDetail, Thread, ViewName } from '@/lib/types';
import { turnLabel } from '@/features/sessions/turn';
import { useSessionDetail } from '@/state/session';
import { fitSpecWidth, specMaxPx, SPEC_MIN_PX, useSpecPane } from '@/state/specPane';
import { RoundPane } from '@/features/round/RoundPane';
import { HistoryPane } from '@/features/history/HistoryPane';
import { SubmitControls } from '@/features/submit/SubmitControls';
import { ThreadsPane } from '@/features/threads/ThreadsPane';
import { UpdatesBanner } from '@/features/threads/UpdatesBanner';
import { ThreadsProvider } from '@/state/threads';
import { SpecResizeHandle } from './SpecResizeHandle';
import { SpecPanel, type SpecDraft, type SpecView } from './SpecPanel';
import { ViewPane, type FileView } from './ViewPane';

type Tab = ViewName | 'threads' | 'history';

/** At this width and up the spec is a pinned panel (or the full window, see `full`); below it, the first tab. */
const DESKTOP_QUERY = '(min-width: 64rem)';
/** On a short viewport the page scrolls as a whole: panes scrolling on their own would be left no height under the header. */
const SHORT_SCROLLS_PAGE = '[@media(max-height:30rem)]:h-auto';
const TABS: { value: Tab; label: string; short: string }[] = [
  { value: 'round', label: 'Round', short: 'Round' },
  { value: 'staged', label: 'Staged', short: 'Staged' },
  { value: 'whole', label: 'Whole worktree', short: 'Whole' },
  { value: 'threads', label: 'Threads', short: 'Threads' },
  { value: 'history', label: 'History', short: 'History' },
];

function Header({ detail, onRecorded }: { detail: SessionDetail; onRecorded: () => void }) {
  const s = detail.session;
  const chip = turnLabel(s);
  const roundChip = `Round ${s.round.n} · ${chip.text}`;
  const place = `${s.project}/${s.worktree}`;
  const branches = `${s.branch} ← ${s.baseBranch}`;
  return (
    <header className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b bg-background px-3 py-2">
      <Button variant="ghost" size="icon-sm" className="mt-1" aria-label="All sessions" onClick={() => navigate({ session: undefined, view: undefined, file: undefined, commit: undefined })}><ArrowLeftIcon /></Button>
      <div className="flex min-w-0 flex-1 flex-col">
        <h1 className="text-xs font-semibold text-muted-foreground">Code Together</h1>
        <h2 className="truncate font-semibold" title={s.title}>{s.title}</h2>
        {/* Names can be long and unbroken: each one truncates in its own span (full text in its tooltip). */}
        <p className="flex min-w-0 gap-x-3 text-xs text-muted-foreground">
          <span className="min-w-0 truncate font-mono" title={place}>{place}</span>
          <span className="min-w-0 truncate font-mono" title={branches}>{branches}</span>
        </p>
        {/* On a phone the chip gets a line of its own, so the title keeps the width. */}
        <Badge variant={chip.variant} className="mt-1 md:hidden">{roundChip}</Badge>
      </div>
      <Badge variant={chip.variant} className="mt-1 max-md:hidden">{roundChip}</Badge>
      <SubmitControls detail={detail} onRecorded={onRecorded} />
      <UpdatesBanner detail={detail} onRecorded={onRecorded} />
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

/** A session: header (with Submit round and Finish session, and the banners of comments written while the worker works), the spec (pinned panel, resizable and collapsible to a rail, full window while Source, Changes since or Edit is on, or first tab), the Round / Staged / Whole worktree views, and the Threads and History tabs. */
export function SessionView({ id }: { id: string }) {
  const route = useRoute();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const res = useSessionDetail(id);
  // Below desktop width the spec is a tab of its own; it is page state, not route state.
  const [specTab, setSpecTab] = useState(false);
  // The spec panel moves between the aside and the Spec tab (and unmounts behind another tab): its unsaved edit lives here.
  const [specDraft, setSpecDraft] = useState<SpecDraft | null>(null);
  // Its view mode lives here for the same reason, and because it decides the layout.
  const [specView, setSpecView] = useState<SpecView>('rendered');
  // Reviewing (Source, Changes since) or editing the spec takes the full window on a desktop, unless the user put it side by side;
  // that choice ends once no such mode is on.
  const wide = specView !== 'rendered' || specDraft !== null;
  const [sideBySide, setSideBySide] = useState(false);
  useEffect(() => { if (!wide) setSideBySide(false); }, [wide]);
  // Each file view's collapsed folders are page state: they outlive refetches, an open file, a commit drill-down and tab switches.
  const [collapsed, setCollapsed] = useState<Record<FileView, ReadonlySet<string>>>(() => ({ staged: new Set(), whole: new Set() }));
  // The pinned panel's width and collapsed state are remembered in this browser; `rowW` is the width they are fitted to.
  const pane = useSpecPane();
  const asideId = useId();
  const asideRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<'rail' | 'hide' | null>(null);
  const [rowW, setRowW] = useState(0);
  const rowRef = useWidthObserver(setRowW);
  // A toggle by the user moves focus to the button that undoes it, since the one pressed is gone from view.
  const toggle = (c: boolean) => { focusAfter.current = c ? 'rail' : 'hide'; pane.setCollapsed(c); };
  useEffect(() => {
    const to = focusAfter.current;
    focusAfter.current = null;
    if (to === 'rail') railRef.current?.focus();
    else if (to === 'hide') Array.from(asideRef.current?.querySelectorAll<HTMLElement>('button[aria-controls]') ?? []).find((b) => b.getAttribute('aria-controls') === asideId)?.focus();
  }, [pane.collapsed]);
  const detail = res.data;
  // A jump to a spec thread with no line to sit on is listed in the pane: show the pane, once per jump. (A live one opens the full window.)
  // The pane shows in the very commit the jump arrives in (`paneCollapsed` below), so the card's landing finds it unhidden;
  // the effect remembers the expansion.
  const routedOutdatedSpec = !!detail?.threads.some((t) => t.id === route.thread && t.anchor.kind === 'spec' && !onLines(t));
  const [landing, setLanding] = useState(0);
  const [jumped, setJumped] = useState<string | null>(null);
  const jumping = desktop && routedOutdatedSpec && jumped !== route.thread;
  const paneCollapsed = pane.collapsed && !jumping;
  useEffect(() => {
    if (jumping) { pane.setCollapsed(false); setJumped(route.thread ?? null); }
    else if (!routedOutdatedSpec) setJumped(null);
  }, [jumping, routedOutdatedSpec]);
  if (!detail) return res.error ? <ErrorState error={res.error} onRetry={() => res.reload()} /> : <Loading label="Loading session" />;

  const view: Tab = route.view ?? 'round';
  const showSpec = !desktop && specTab;
  const tab = showSpec ? 'spec' : view;
  const choose = (v: string) => {
    if (v === 'spec') { setSpecTab(true); return; }
    setSpecTab(false);
    if (v !== view) navigate({ view: v as Tab, file: undefined, commit: undefined, thread: undefined, round: undefined });
  };
  const reload = () => res.reload();
  // A spec thread's place: the spec panel on a desktop, else the Spec tab.
  // A jump to an outdated spec thread (listed in the pane) shows the pane and has its card land again, whatever the route was.
  const toSpec = (t: Thread) => {
    if (!desktop) setSpecTab(true);
    else if (!onLines(t)) { pane.setCollapsed(false); setLanding((n) => n + 1); }
  };
  const full = desktop && wide && !sideBySide;
  const spec = (
    <SpecPanel
      sessionId={id} spec={detail.spec} editable={detail.session.status !== 'closed'} draft={specDraft} onDraft={setSpecDraft}
      view={specView} onView={setSpecView} layout={desktop && wide ? { full, onFull: (f) => { setSideBySide(!f); if (!f) pane.setCollapsed(false); } } : undefined}
      landing={landing} pane={desktop && !full ? { controls: asideId, onCollapse: () => toggle(true) } : undefined} onChanged={reload}
    />
  );
  const centre = showSpec ? <div className="min-h-0 flex-1 overflow-auto">{spec}</div>
    : view === 'threads' ? <ThreadsPane detail={detail} onSpec={toSpec} />
    : view === 'history' ? <HistoryPane detail={detail} route={route} />
    : detail.viewError ? <ViewError error={detail.viewError} />
      : view === 'round' ? <RoundPane detail={detail} onChanged={reload} />
        : <ViewPane detail={detail} view={view} route={route} collapsed={collapsed[view]} onCollapsedChange={(next) => setCollapsed((c) => ({ ...c, [view]: next }))} />;
  // Round counts its proposals, Threads its open threads, History its submitted rounds, the other tabs their files.
  const count = (v: Tab) => (v === 'round' ? detail.proposals.length : v === 'threads' ? detail.session.counts.threads.open
    : v === 'history' ? detail.rounds.filter((r) => r.state === 'submitted').length : detail.views?.[v].files.length);
  return (
    <ThreadsProvider session={detail.session} threads={detail.threads} onChanged={reload}>
    <div className={`flex h-dvh flex-col ${SHORT_SCROLLS_PAGE}`}>
      <Header detail={detail} onRecorded={reload} />
      <div ref={rowRef} className="flex min-h-0 flex-1">
        {desktop && !full && paneCollapsed && (
          <div className="flex w-9 shrink-0 border-r">
            <button
              ref={railRef} type="button" aria-label="Show spec panel" aria-expanded={false} aria-controls={asideId} onClick={() => toggle(false)}
              className="flex h-full w-full flex-col items-center gap-2 pt-3 text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PanelLeftOpenIcon className="size-4" aria-hidden />
              <span aria-hidden className="text-xs font-semibold [writing-mode:vertical-rl]">Spec</span>
            </button>
          </div>
        )}
        {/* One element in every layout (split, full window, collapsed): a remount would reset the panel's picked version and an open composer. */}
        {desktop && (
          <aside
            id={asideId} ref={asideRef} hidden={paneCollapsed && !full}
            className={full ? 'min-w-0 flex-1 overflow-auto' : 'shrink-0 overflow-auto'}
            style={full ? undefined : { width: fitSpecWidth(pane.width, rowW) }}
          >{spec}</aside>
        )}
        {desktop && !full && !paneCollapsed && (
          <SpecResizeHandle
            value={fitSpecWidth(pane.width, rowW)} min={SPEC_MIN_PX} max={specMaxPx(rowW)} controls={asideId}
            preview={(px) => { if (asideRef.current) asideRef.current.style.width = `${px}px`; }} commit={pane.setWidth}
          />
        )}
        {/* Hidden, not unmounted, behind the full-window spec: the views keep their state. */}
        <div hidden={full} className="flex min-w-0 flex-1 flex-col">
          <Tabs value={tab} onValueChange={choose} className="border-b px-3 py-1.5">
            {/* Wraps rather than scrolls on a narrow screen: a tab scrolled out of the list would be out of sight. */}
            <TabsList className="h-auto flex-wrap">
              {!desktop && <TabsTrigger value="spec" className="h-auto flex-none max-[22rem]:px-1.5">Spec</TabsTrigger>}
              {TABS.map((t) => (
                <TabsTrigger key={t.value} value={t.value} className="h-auto flex-none max-[22rem]:px-1.5">
                  {t.label === t.short ? t.label : <><span className="max-md:hidden">{t.label}</span><span className="md:hidden">{t.short}</span></>}
                  {count(t.value) !== undefined && <span className="ml-1 text-xs text-muted-foreground">{count(t.value)}</span>}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          {centre}
        </div>
      </div>
    </div>
    </ThreadsProvider>
  );
}
