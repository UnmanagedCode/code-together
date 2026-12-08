// Copied from code-review frontend/src/features/diff/SplitRow.tsx; adapted: selection and rails are optional (`lines`); no target wash; imports point into `core/`
import type { MarkedSeg } from '@/core/lib/segments';
import { contains } from '@/core/lib/selection';
import { pairLine, type SplitRow as Pair } from '@/core/lib/splitRows';
import type { DiffLine, Side } from '@/core/lib/types';
import { cn } from '@/core/lib/utils';
import { CodeLine, EMPHASIS } from './CodeLine';
import { Gutter, type LineThreading } from './Gutter';
import { marker } from './InlineRow';

type PairRow = Extract<Pair, { kind: 'pair' }>;

/**
 * One side-by-side row: old gutter, marker, old text | new gutter, marker, new text, as six direct grid cells so both
 * halves share one height. Long lines wrap. Each half is tinted on its own by add/del (or the selection); an empty half
 * is muted. `lines` makes the new half's number selectable and shows its threads' rails.
 */
export function SplitRow({ pair, decos, lines }: { pair: PairRow; decos: ReadonlyMap<DiffLine, MarkedSeg[]>; lines?: LineThreading }) {
  const half = (side: Side, line: DiffLine | null) => {
    const selected = !!lines && contains(lines.sel.selection, side, pairLine(pair, side));
    const tint = selected ? 'bg-info/20' : !line ? 'bg-muted/50' : line.t === 'add' ? 'bg-success/10' : line.t === 'del' ? 'bg-destructive/10' : undefined;
    return { side, n: pairLine(pair, side), line, tint };
  };
  const halves = [half('old', pair.left), half('new', pair.right)] as const;
  return (
    <div role="row" aria-selected={lines ? contains(lines.sel.selection, 'new', pairLine(pair, 'new')) : undefined} className="grid grid-cols-[var(--gutter-w,3rem)_1rem_minmax(0,1fr)_var(--gutter-w,3rem)_1rem_minmax(0,1fr)]">
      {halves.map((h, i) => [
        <Gutter key={`g${i}`} side={h.side} n={h.n} lines={lines} className={h.tint} />,
        <div key={`m${i}`} role="gridcell" aria-hidden className={cn('text-center text-muted-foreground select-none', h.tint)}>{marker(h.line)}</div>,
        <div key={`t${i}`} role="gridcell" aria-hidden={h.line ? undefined : true} className={cn('min-w-0 pr-3 whitespace-pre-wrap wrap-anywhere', i === 0 && 'border-r', h.tint)}>{h.line && <Text line={h.line} segs={decos.get(h.line)} />}</div>,
      ])}
    </div>
  );
}

const Text = ({ line, segs }: { line: DiffLine; segs: MarkedSeg[] | undefined }) => (segs ? <CodeLine segs={segs} emphasisClass={EMPHASIS[line.t]} /> : line.text);
