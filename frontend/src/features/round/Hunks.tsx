import { useMemo, type CSSProperties, type ReactNode } from 'react';
import { HunkHeader } from '@/core/diff/HunkHeader';
import { InlineRow } from '@/core/diff/InlineRow';
import { useTokenizer } from '@/core/diff/useTokenizer';
import { decorateRows } from '@/core/lib/decorate';
import { buildRows, type Row } from '@/core/lib/diffRows';
import { gutterWidth } from '@/core/lib/gutter';
import { languageFor } from '@/core/lib/highlight';
import type { DiffFile, DiffLine } from '@/core/lib/types';
import { useMediaQuery, WIDE_QUERY } from '@/core/lib/useMediaQuery';
import { cn } from '@/core/lib/utils';
import type { DiffRow, FileHunk } from '@/lib/types';

/** Hunks grouped by file, in the order they come. */
export function byFile(hunks: FileHunk[]): { file: string; fileStatus: FileHunk['fileStatus']; hunks: FileHunk[] }[] {
  const out: { file: string; fileStatus: FileHunk['fileStatus']; hunks: FileHunk[] }[] = [];
  for (const h of hunks) {
    const last = out[out.length - 1];
    if (last?.file === h.file) last.hunks.push(h); else out.push({ file: h.file, fileStatus: h.fileStatus, hunks: [h] });
  }
  return out;
}

/** The first and last new-side lines a text hunk changes (or covers, for a pure deletion), for an Open in editor link. */
export function changedSpan(h: FileHunk): { line: number; endLine: number } | null {
  if (h.kind !== 'text') return null;
  const at = h.lines.filter((l) => l.t === 'add').map((l) => l.new!);
  if (at.length) return { line: Math.min(...at), endLine: Math.max(...at) };
  const line = Math.max(1, h.newStart);
  return { line, endLine: line };
}

/** One file's hunks, read-only and without the unchanged lines between them: a proposal's, or the user's own changes. */
export function Hunks({ file, hunks, header }: { file: string; hunks: FileHunk[]; header?: ReactNode }) {
  const tokenize = useTokenizer(true);
  const wrap = !useMediaQuery(WIDE_QUERY);
  const rows = useMemo(() => buildRows({ hunks, expansions: {}, texts: {}, total: null }).filter((r) => r.kind !== 'gap'), [hunks]);
  const decos = useMemo(() => decorateRows(rows, languageFor(file), tokenize, { side: 'new', ignoreWhitespace: false }), [rows, file, tokenize]);
  const gutterW = gutterWidth({ hunks, lineCount: null } as unknown as DiffFile, wrap);
  // One block per hunk, scrolling sideways as one (a narrow screen wraps instead).
  const blocks: Row[][] = [];
  for (const r of rows) if (r.kind === 'hunk' || !blocks.length) blocks.push([r]); else blocks[blocks.length - 1].push(r);
  return (
    <div className="overflow-hidden rounded-md border">
      {header}
      <div role="grid" aria-label={`Changes in ${file}`} style={gutterW ? { '--gutter-w': gutterW } as CSSProperties : undefined} className="font-mono text-xs leading-5">
        {blocks.map((block) => (
          <div key={block[0].key} role="rowgroup" className={cn(!wrap && 'overflow-x-auto')}>
            {block.map((r) => {
              if (r.kind === 'hunk') {
                return r.hunk.kind === 'text' ? <HunkHeader key={r.key} row={r} />
                  : <p key={r.key} className="px-3 py-1 font-sans text-muted-foreground">{(r.hunk as FileHunk).fileStatus} file · no lines to show (binary, too large, or a mode or name change)</p>;
              }
              return r.kind === 'line' ? <InlineRow key={r.key} line={r.line} segs={decos.get(r.line)} wrap={wrap} /> : null;
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

const asLine = (r: DiffRow): DiffLine => ({ t: r.kind, old: r.oldN, new: r.newN, text: r.text });

/** Rows of the backend's line diff (spec versions, proposed → yours), with each side's line numbers; `wrap` (prose) always wraps. */
export function RowDiff({ rows, label, wrap: prose = false }: { rows: DiffRow[]; label: string; wrap?: boolean }) {
  const wrap = !useMediaQuery(WIDE_QUERY) || prose;
  return (
    <div role="grid" aria-label={label} className="overflow-x-auto rounded-md border font-mono text-xs leading-5">
      {rows.map((r, i) => <InlineRow key={i} line={asLine(r)} wrap={wrap} />)}
    </div>
  );
}
