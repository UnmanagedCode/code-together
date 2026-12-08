// Copied from code-review frontend/src/lib/ranges.ts; adapted: code-together's anchor kinds: rails for `lines` and `spec` anchors only, always on the new side (they have no side), outdated ones excluded; no thread kinds, file or group anchors, so no `onFile`/`anchorLabel`; `lineSpan` takes no route `formatLines`
import type { LinesThread, Thread } from '@/lib/types';

/** `L3` or `L3–L5`. */
export const lineSpan = (start: number, end: number): string => (start === end ? `L${start}` : `L${start}–L${end}`);

/** A thread on lines (working-tree or spec lines) that still has its place: the only kind with rails and a row. */
export const onLines = (t: Thread): t is LinesThread => (t.anchor.kind === 'lines' || t.anchor.kind === 'spec') && !t.outdated;

/** Rail lanes per gutter; deeper overlaps share the last one. */
export const MAX_LANES = 3;

/** One thread's range rail on one line: its lane, whether the line starts or ends the range, and its accessible label. */
export interface RangeMark { threadId: string; lane: number; first: boolean; last: boolean; active: boolean; label: string }

interface Laned { t: LinesThread; lane: number }
const NONE: RangeMark[] = [];

/**
 * The single decision of which lines carry a thread's range rail: every line of each placed line thread's anchor, on
 * the new side. Lanes are assigned over the whole list (not the visible rows), so expanding a gap never moves a rail;
 * ranges that overlap or touch never share a lane.
 */
export function rangeMarks(threads: Thread[], activeId?: string): (n: number) => RangeMark[] {
  const laned: Laned[] = [];
  const list = threads.filter(onLines).sort((a, b) =>
    a.anchor.startLine - b.anchor.startLine || b.anchor.endLine - a.anchor.endLine || a.id.localeCompare(b.id, undefined, { numeric: true }));
  const lastEnd: number[] = [];
  for (const t of list) {
    let lane = lastEnd.findIndex((end) => end < t.anchor.startLine - 1);
    if (lane < 0) lane = Math.min(lastEnd.length, MAX_LANES - 1);
    lastEnd[lane] = Math.max(lastEnd[lane] ?? 0, t.anchor.endLine);
    laned.push({ t, lane });
  }
  return (n) => {
    const hits = laned.filter(({ t }) => n >= t.anchor.startLine && n <= t.anchor.endLine);
    if (!hits.length) return NONE;
    return hits.map(({ t, lane }) => ({
      threadId: t.id, lane, first: n === t.anchor.startLine, last: n === t.anchor.endLine,
      active: t.id === activeId, label: `thread ${lineSpan(t.anchor.startLine, t.anchor.endLine)}`,
    }));
  };
}

/** The suffix a gutter cell's accessible name gets from the ranges it sits in. */
export const markNote = (marks: RangeMark[]): string => (marks.length ? ` · in ${marks.map((m) => m.label).join(', ')}` : '');
