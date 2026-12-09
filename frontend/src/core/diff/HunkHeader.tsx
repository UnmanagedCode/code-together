// Copied from code-review frontend/src/features/diff/HunkHeader.tsx; adapted: read-only: the header line only (no verdict bar, no collapse); an `extra` slot after the header line; imports point into `core/`
import type { ReactNode } from 'react';
import type { Row } from '@/core/lib/diffRows';

/** A hunk's header row: git's `@@` line, or nothing for a binary or too-large file's single hunk; `extra` sits at its right. */
export function HunkHeader({ row, extra }: { row: Extract<Row, { kind: 'hunk' }>; extra?: ReactNode }) {
  const { hunk } = row;
  return (
    <div className="sticky left-0 flex items-center gap-2 border-y bg-muted/50 px-3 py-1 font-sans">
      {hunk.kind === 'text' && <p className="min-w-0 flex-1 font-mono text-xs text-muted-foreground">{hunk.header}</p>}
      {extra}
    </div>
  );
}
