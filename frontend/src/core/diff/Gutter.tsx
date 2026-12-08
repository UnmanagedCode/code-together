// Copied from code-review frontend/src/features/diff/Gutter.tsx; adapted: read-only: no selection, thread rails or comment cue; imports point into `core/`
import type { Side } from '@/core/lib/types';
import { cn } from '@/core/lib/utils';

/** One line-number cell. Width: the stock gutter, or the file's `--gutter-w` (`lib/gutter.ts`); `compact` is the wrapped, narrow layout's. */
export function Gutter({ side, n, className, compact = false }: { side: Side; n: number | null; className?: string; compact?: boolean }) {
  const width = compact ? 'w-[var(--gutter-w,2.25rem)]' : 'w-[var(--gutter-w,3rem)]';
  if (n == null) return <div role="gridcell" aria-hidden className={cn(width, 'shrink-0', className)} />;
  return <div role="gridcell" aria-label={`${side} line ${n}`} className={cn(width, 'relative shrink-0 px-1 text-right text-muted-foreground select-none', className)}>{n}</div>;
}
