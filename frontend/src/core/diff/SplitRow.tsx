// Copied from code-review frontend/src/features/diff/SplitRow.tsx; adapted: read-only: no selection, target or thread marks; imports point into `core/`
import type { MarkedSeg } from '@/core/lib/segments';
import { pairLine, type SplitRow as Pair } from '@/core/lib/splitRows';
import type { DiffLine, Side } from '@/core/lib/types';
import { cn } from '@/core/lib/utils';
import { CodeLine, EMPHASIS } from './CodeLine';
import { Gutter } from './Gutter';
import { marker } from './InlineRow';

type PairRow = Extract<Pair, { kind: 'pair' }>;

/**
 * One side-by-side row: old gutter, marker, old text | new gutter, marker, new text, as six direct grid cells so both
 * halves share one height. Long lines wrap. Each half is tinted on its own by add/del; an empty half is muted.
 */
export function SplitRow({ pair, decos }: { pair: PairRow; decos: ReadonlyMap<DiffLine, MarkedSeg[]> }) {
  const half = (side: Side, line: DiffLine | null) => {
    const tint = !line ? 'bg-muted/50' : line.t === 'add' ? 'bg-success/10' : line.t === 'del' ? 'bg-destructive/10' : undefined;
    return { side, n: pairLine(pair, side), line, tint };
  };
  const halves = [half('old', pair.left), half('new', pair.right)] as const;
  return (
    <div role="row" className="grid grid-cols-[var(--gutter-w,3rem)_1rem_minmax(0,1fr)_var(--gutter-w,3rem)_1rem_minmax(0,1fr)]">
      {halves.map((h, i) => [
        <Gutter key={`g${i}`} side={h.side} n={h.n} className={h.tint} />,
        <div key={`m${i}`} role="gridcell" aria-hidden className={cn('text-center text-muted-foreground select-none', h.tint)}>{marker(h.line)}</div>,
        <div key={`t${i}`} role="gridcell" aria-hidden={h.line ? undefined : true} className={cn('min-w-0 pr-3 whitespace-pre-wrap wrap-anywhere', i === 0 && 'border-r', h.tint)}>{h.line && <Text line={h.line} segs={decos.get(h.line)} />}</div>,
      ])}
    </div>
  );
}

const Text = ({ line, segs }: { line: DiffLine; segs: MarkedSeg[] | undefined }) => (segs ? <CodeLine segs={segs} emphasisClass={EMPHASIS[line.t]} /> : line.text);
