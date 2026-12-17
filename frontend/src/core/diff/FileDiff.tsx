// Copied from code-review frontend/src/features/diff/FileDiff.tsx; adapted: takes its `FileDiffState` and its line `threads` as props; line threads and new-side selection (`commentable`) through `useLineThreads`, threads on the working-tree side only, outdated ones listed above the lines; exports `FilePath` (with a `className`); `hunkExtra` fills each hunk header's `extra`; `chipPlace` turns on Add to prompt for selected lines; no file threads, verdicts, collapse, jump nav, viewed marks, tombstones, citations or line targets; imports point into `core/`
import { ArrowLeftIcon } from 'lucide-react';
import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { decorateRows } from '@/core/lib/decorate';
import type { Row } from '@/core/lib/diffRows';
import { gutterWidth } from '@/core/lib/gutter';
import { languageFor } from '@/core/lib/highlight';
import { splitRows, type SplitRow as SplitRowT } from '@/core/lib/splitRows';
import type { DiffFile, Hunk } from '@/core/lib/types';
import { cn } from '@/core/lib/utils';
import { useMediaQuery, WIDE_QUERY } from '@/core/lib/useMediaQuery';
import { TOUCH_QUERY } from '@/core/lib/textEntry';
import { lineOn } from '@/core/lib/selection';
import { pairLine } from '@/core/lib/splitRows';
import type { Thread } from '@/lib/types';
import { useRoute } from '@/lib/route';
import type { ChipPlace } from '@/lib/chip';
import { useLineThreads } from '@/features/threads/LineThreads';
import { ThreadCard } from '@/core/threads/ThreadCard';
import { useDiffPrefs } from '@/core/state/diffPrefs';
import type { FileDiffState } from '@/core/state/fileDiff';
import { Empty, ErrorState, Loading } from '@/core/common/States';
import { DiffOptions } from './DiffOptions';
import { GapRow } from './GapRow';
import { HunkHeader } from './HunkHeader';
import { InlineRow } from './InlineRow';
import { SplitRow } from './SplitRow';
import { useDiffView, type DiffView } from './useDiffView';
import { useTokenizer } from './useTokenizer';
import { ViewToggle } from './ViewToggle';

export const CHUNK_ROWS = 1500;

/**
 * The line-comment cue, one line between the sticky header and the grid (the header has no room for it). Absent on touch
 * (`(hover: none)`), where the wording would be wrong; the caller shows it only where line commenting works.
 */
function CommentHint() {
  const touch = useMediaQuery(TOUCH_QUERY);
  if (touch) return null;
  return <p data-comment-hint="" className="truncate px-3 py-1 text-xs text-muted-foreground">Click or drag line numbers to comment</p>;
}

/**
 * The path in one text box, so a selection copies it as one string (separate flex children would copy with a newline between them).
 * It overflows from the left (`dir="rtl"` + `truncate`), so the directory gives way first and the base name last; the inner `<bdi dir="ltr">` keeps the trailing `/` in place.
 */
export function FilePath({ path, className = 'text-sm' }: { path: string; className?: string }) {
  const cut = path.lastIndexOf('/') + 1;
  const dir = path.slice(0, cut);
  const base = path.slice(cut);
  return (
    <p className={cn('min-w-0 truncate text-left font-mono', className)} dir="rtl" title={path}>
      <bdi dir="ltr">
        {dir && <span data-path-dir className="text-muted-foreground">{dir}</span>}
        <span data-path-base className="font-medium">{base}</span>
      </bdi>
    </p>
  );
}

function FileHeader({ file, onBack, extra, view, options }: { file: DiffFile; onBack?: () => void; extra?: ReactNode; view?: { chosen: DiffView; choose: (v: DiffView) => void }; options: boolean }) {
  return (
    <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b bg-background px-3 py-2">
      {onBack && <Button variant="ghost" size="icon-sm" aria-label="Back to files" onClick={onBack}><ArrowLeftIcon /></Button>}
      <div className="min-w-0 flex-1 basis-24">
        <FilePath path={file.path} />
        {file.oldPath && <p className="truncate font-mono text-xs text-muted-foreground">renamed from {file.oldPath}</p>}
      </div>
      <span className="text-xs text-muted-foreground">{file.status}</span>
      <span className="text-xs"><span className="text-success">+{file.additions}</span> <span className="text-destructive">−{file.deletions}</span></span>
      {extra}
      {view && <ViewToggle view={view.chosen} onChange={view.choose} />}
      {options && <DiffOptions />}
    </div>
  );
}

/**
 * One file's diff: header, hunks with expandable context, inline or split. `extra` sits in the header (e.g. an Open in
 * editor link). `threads`: the file's line threads, shown under their last line (their context opened when collapsed),
 * the outdated ones (no line to sit on) listed above the lines;
 * `commentable`: its working-tree lines can be selected to start one; `chipPlace`: they can also be added to the worker's prompt; `hunkExtra(hunk)`: what sits at the right of each text hunk's header.
 */
export function FileDiff({ diff, onBack, extra, hunkExtra, threads = [], commentable = false, chipPlace }: { diff: FileDiffState; onBack?: () => void; extra?: ReactNode; hunkExtra?: (hunk: Hunk) => ReactNode; threads?: Thread[]; commentable?: boolean; chipPlace?: Omit<ChipPlace, 'path'> }) {
  const { file, rows, side, loading, switching, error, expand, reveal, reload } = diff;
  const prefs = useDiffPrefs();
  const textFile = !!file && !file.binary && !file.tooLarge;
  const [limit, setLimit] = useState(CHUNK_ROWS);
  const diffView = useDiffView();
  const wide = useMediaQuery(WIDE_QUERY);
  const tokenize = useTokenizer(true);
  const lang = file ? languageFor(file.path) : null;
  const decos = useMemo(() => decorateRows(rows, lang, tokenize, { side, ignoreWhitespace: prefs.ignoreWhitespace }), [rows, lang, tokenize, side, prefs.ignoreWhitespace]);
  useEffect(() => { setLimit(CHUNK_ROWS); }, [file?.path]);
  const path = file?.path ?? '';
  const enabled = commentable && textFile && file.status !== 'deleted';
  const lt = useLineThreads({
    rows, threads, enabled, resetKey: path, what: path, chip: chipPlace && { path, ...chipPlace },
    anchorFor: (s) => ({ kind: 'lines', file: path, startLine: s.start, endLine: s.end }),
  });
  // Open the context hiding any line of a thread's range or of the selection.
  const revealKey = `${path}|${lt.placed.map((t) => `${t.id}:${t.anchor.startLine}-${t.anchor.endLine}`).join()}|${diff.total}|${prefs.context}|${prefs.ignoreWhitespace}`;
  useEffect(() => {
    if (!file || side !== 'new') return;
    const wanted = lt.placed.map((t) => ({ side: 'new' as const, start: t.anchor.startLine, end: t.anchor.endLine }));
    if (lt.selection) wanted.push({ side: 'new', start: lt.selection.start, end: lt.selection.end });
    reveal(wanted);
  }, [revealKey]);
  // The routed thread beyond the rendered rows widens them.
  const routed = useRoute().thread;
  const outdated = useMemo(() => threads.filter((t) => t.outdated), [threads]);
  const routedEnd = lt.placed.find((t) => t.id === routed)?.anchor.endLine;
  useEffect(() => {
    if (routedEnd == null) return;
    const idx = rows.findIndex((r) => lineOn(r, 'new') === routedEnd);
    if (idx >= limit) setLimit(idx + 200);
  }, [rows, routedEnd]);

  if (loading && !file) return <Loading label="Loading diff" rows={8} />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!file) return <Empty title="That file isn’t in this view" />;

  const split = diffView.view === 'split';
  // A narrow screen wraps long lines (as split does) rather than scrolling each hunk sideways, which clips the code off-screen.
  const wrap = !wide;
  const gutterW = textFile ? gutterWidth(file, wrap) : undefined;
  const shown = rows.slice(0, limit);
  const items: (Row | SplitRowT)[] = split ? splitRows(shown) : shown;
  const blocks: (Row | SplitRowT)[][] = [];
  for (const r of items) {
    if (r.kind === 'hunk' || !blocks.length) blocks.push([r]);
    else blocks[blocks.length - 1].push(r);
  }
  const lastGap = [...rows].reverse().find((r) => r.kind === 'gap');

  const render = (r: Row | SplitRowT, bi: number) => {
    if (r.kind === 'hunk') return <HunkHeader key={r.key} row={r} extra={hunkExtra?.(r.hunk)} />;
    if (r.kind === 'gap') {
      return <GapRow key={r.key} row={r} first={r.gapKey === 'pre'} last={r === lastGap && r.gapKey.startsWith('after:') && bi === blocks.length - 1} onExpand={(how) => expand(r.gapKey, how)} />;
    }
    if (r.kind === 'pair') {
      return (
        <Fragment key={r.key}>
          <SplitRow pair={r} decos={decos} lines={lt.lines} />
          {lt.below(pairLine(r, 'new'))}
        </Fragment>
      );
    }
    return (
      <Fragment key={r.key}>
        <InlineRow line={r.line} segs={decos.get(r.line)} wrap={wrap} lines={lt.lines} />
        {lt.below(r.line.new)}
      </Fragment>
    );
  };

  return (
    <div ref={diffView.paneRef} aria-busy={switching || undefined} inert={switching || undefined} className={cn('flex min-w-0 flex-col', switching && 'opacity-60')}>
      <FileHeader file={file} onBack={onBack} extra={extra} view={textFile && diffView.available ? diffView : undefined} options={textFile} />
      {!textFile && <p className="p-3 text-sm text-muted-foreground">{file.binary ? 'Binary file changed' : 'Too large to diff'}</p>}
      {outdated.length > 0 && (
        <section aria-label={`Outdated threads on ${file.path}`} className="flex min-w-0 flex-col gap-2 border-b px-3 py-2 font-sans text-sm">
          {outdated.map((t) => <ThreadCard key={t.id} thread={t} />)}
        </section>
      )}
      {enabled && <CommentHint />}
      {textFile && (
        <div ref={lt.grid} role="grid" aria-label={`Changes in ${file.path}`} aria-multiselectable={enabled || undefined} style={gutterW ? { '--gutter-w': gutterW } as CSSProperties : undefined} className="font-mono text-xs leading-5 pointer-coarse:leading-7">
          {blocks.map((block, bi) => (
            <div key={block[0].key} role="rowgroup" className={cn(!split && !wrap && 'overflow-x-auto', '[contain-intrinsic-size:auto_400px] [content-visibility:auto]')}>
              {block.map((r) => render(r, bi))}
            </div>
          ))}
          {rows.length > limit && (
            <div className="p-3">
              <Button variant="outline" size="sm" onClick={() => setLimit(limit + CHUNK_ROWS)}>Show next {CHUNK_ROWS} lines ({rows.length - limit} left)</Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
