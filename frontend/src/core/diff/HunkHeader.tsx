// Copied from code-review frontend/src/features/diff/HunkHeader.tsx; adapted: read-only: the header line only (no verdict bar, no collapse); imports point into `core/`
import type { Row } from '@/core/lib/diffRows';

/** A hunk's header row: git's `@@` line, or nothing for a binary or too-large file's single hunk. */
export function HunkHeader({ row }: { row: Extract<Row, { kind: 'hunk' }> }) {
  const { hunk } = row;
  return (
    <div className="sticky left-0 border-y bg-muted/50 px-3 py-1 font-sans">
      {hunk.kind === 'text' && <p className="font-mono text-xs text-muted-foreground">{hunk.header}</p>}
    </div>
  );
}
