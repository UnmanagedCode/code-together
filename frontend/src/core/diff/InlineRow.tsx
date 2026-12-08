// Copied from code-review frontend/src/features/diff/InlineRow.tsx; adapted: read-only: no selection, target or thread marks; imports point into `core/`
import type { MarkedSeg } from '@/core/lib/segments';
import type { DiffLine } from '@/core/lib/types';
import { cn } from '@/core/lib/utils';
import { CodeLine, EMPHASIS } from './CodeLine';
import { Gutter } from './Gutter';

/**
 * One unified-diff line: old and new gutters, the ± marker and the text, highlighted once `segs` are known. The text scrolls
 * sideways in its block, or with `wrap` (a narrow screen) wraps inside the row, with narrower gutters, so no code is clipped.
 */
export function InlineRow({ line, segs, wrap = false }: { line: DiffLine; segs?: MarkedSeg[]; wrap?: boolean }) {
  return (
    <div role="row" className={cn('flex', wrap ? 'w-full' : 'w-max min-w-full', line.t === 'add' && 'bg-success/10', line.t === 'del' && 'bg-destructive/10')}>
      <Gutter side="old" n={line.old} compact={wrap} />
      <Gutter side="new" n={line.new} compact={wrap} />
      <div role="gridcell" aria-hidden className="w-4 shrink-0 text-center text-muted-foreground select-none">{marker(line)}</div>
      <div role="gridcell" className={cn('pr-3', wrap ? 'min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere' : 'whitespace-pre')}>{segs ? <CodeLine segs={segs} emphasisClass={EMPHASIS[line.t]} /> : line.text}</div>
    </div>
  );
}

export const marker = (line: DiffLine | null) => (!line ? '' : line.t === 'add' ? '+' : line.t === 'del' ? '−' : ' ');
