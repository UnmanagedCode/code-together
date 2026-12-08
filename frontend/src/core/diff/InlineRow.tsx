// Copied from code-review frontend/src/features/diff/InlineRow.tsx; adapted: selection and rails are optional (`lines`); no target wash; imports point into `core/`
import type { MarkedSeg } from '@/core/lib/segments';
import { contains } from '@/core/lib/selection';
import type { DiffLine } from '@/core/lib/types';
import { cn } from '@/core/lib/utils';
import { CodeLine, EMPHASIS } from './CodeLine';
import { Gutter, type LineThreading } from './Gutter';

/**
 * One unified-diff line: old and new gutters, the ± marker and the text, highlighted once `segs` are known. The text scrolls
 * sideways in its block, or with `wrap` (a narrow screen) wraps inside the row, with narrower gutters, so no code is clipped.
 * `lines` makes its new-side number selectable and shows its threads' rails.
 */
export function InlineRow({ line, segs, wrap = false, lines }: { line: DiffLine; segs?: MarkedSeg[]; wrap?: boolean; lines?: LineThreading }) {
  const selected = !!lines && contains(lines.sel.selection, 'new', line.new);
  return (
    <div role="row" aria-selected={lines ? selected : undefined} className={cn('flex', wrap ? 'w-full' : 'w-max min-w-full', line.t === 'add' && 'bg-success/10', line.t === 'del' && 'bg-destructive/10', selected && 'bg-info/20')}>
      <Gutter side="old" n={line.old} lines={lines} compact={wrap} />
      <Gutter side="new" n={line.new} lines={lines} compact={wrap} />
      <div role="gridcell" aria-hidden className="w-4 shrink-0 text-center text-muted-foreground select-none">{marker(line)}</div>
      <div role="gridcell" className={cn('pr-3', wrap ? 'min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere' : 'whitespace-pre')}>{segs ? <CodeLine segs={segs} emphasisClass={EMPHASIS[line.t]} /> : line.text}</div>
    </div>
  );
}

export const marker = (line: DiffLine | null) => (!line ? '' : line.t === 'add' ? '+' : line.t === 'del' ? '−' : ' ');
