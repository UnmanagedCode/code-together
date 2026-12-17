import { useMemo, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { AddToPromptButton } from '@/features/prompt/AddToPrompt';
import { buildSelectionChip, selectedLines, type ChipPlace } from '@/lib/chip';
import type { LineThreading } from '@/core/diff/Gutter';
import { useLineSelection } from '@/core/diff/useLineSelection';
import type { Row } from '@/core/lib/diffRows';
import { lineSpan, onLines, rangeMarks } from '@/core/lib/ranges';
import type { Selection } from '@/core/lib/selection';
import { Composer } from '@/core/threads/Composer';
import { ThreadCard } from '@/core/threads/ThreadCard';
import { useRoute } from '@/lib/route';
import { useThreads } from '@/state/threads';
import { commentHint } from './route';
import type { LinesThread, Thread, ThreadAnchorInput } from '@/lib/types';

const byId = (a: Thread, b: Thread) => a.id.localeCompare(b.id, undefined, { numeric: true });

/**
 * Line threads in one grid of new-side (working-tree or spec) lines: the selection, the threads' rails, and what renders
 * under a row: the cards of the threads ending on that line, then the selection's toolbar or composer when the
 * selection ends there. `threads`: this grid's line threads (outdated ones have no place and are left out);
 * `enabled`: lines can be selected; `anchorFor`: the anchor a selection asks for; `what`: the composer's label prefix;
 * `chip`: where the lines are, which gives the toolbar and the composer an Add to prompt for the selected lines.
 */
export function useLineThreads({ rows, threads, enabled, resetKey, anchorFor, what, chip }: {
  rows: Row[]; threads: Thread[]; enabled: boolean; resetKey: string; anchorFor: (s: Selection) => ThreadAnchorInput; what: string; chip?: ChipPlace;
}) {
  const route = useRoute();
  const { session } = useThreads();
  const sel = useLineSelection(rows, enabled, resetKey);
  const placed = useMemo(() => threads.filter(onLines), [threads]);
  const marks = useMemo(() => rangeMarks(placed, route.thread), [placed, route.thread]);
  const byEnd = useMemo(() => {
    const m = new Map<number, LinesThread[]>();
    for (const t of placed) m.set(t.anchor.endLine, [...(m.get(t.anchor.endLine) ?? []), t].sort(byId));
    return m;
  }, [placed]);
  const lines: LineThreading = { sel, marks };
  const label = (s: Selection) => `${what} · ${lineSpan(s.start, s.end)}`;

  const addToPrompt = (s: Selection) => chip && (
    <AddToPromptButton variant="toolbar" build={() => buildSelectionChip({ session, place: chip, sel: s, lines: selectedLines(rows, s) })} />
  );

  /** What renders under the row whose new-side line is `n` (null: none). */
  const below = (n: number | null): ReactNode => {
    const here = n == null ? [] : byEnd.get(n) ?? [];
    const s = sel.selection;
    const ends = !!s && n != null && s.end === n && !sel.dragging;
    if (!here.length && !ends) return null;
    return (
      <>
        {here.length > 0 && (
          <div className="sticky left-0 flex min-w-0 flex-col gap-2 px-3 py-2 font-sans text-sm">
            {here.map((t) => <ThreadCard key={t.id} thread={t} />)}
          </div>
        )}
        {ends && (
          <div className="sticky left-0 min-w-0 px-3 py-2 font-sans text-sm">
            {sel.composing ? <Composer anchor={anchorFor(s)} label={label(s)} onClose={sel.clear} hint={commentHint(session, anchorFor(s).kind)} actions={addToPrompt(s)} /> : (
              <div role="toolbar" aria-label="Selection" className="flex flex-wrap items-center gap-2 rounded-md border bg-card px-3 py-1.5">
                <span className="min-w-0 truncate">{label(s)}</span>
                <Button size="sm" onClick={sel.openComposer}>Comment</Button>
                {addToPrompt(s)}
                <Button size="sm" variant="ghost" onClick={sel.clear}>Clear</Button>
              </div>
            )}
          </div>
        )}
      </>
    );
  };
  return { lines, grid: sel.grid, selection: sel.selection, below, placed };
}
