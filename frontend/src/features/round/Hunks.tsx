import { Fragment, useMemo, type CSSProperties, type ReactNode } from 'react';
import { FilePath } from '@/core/diff/FileDiff';
import { HunkHeader } from '@/core/diff/HunkHeader';
import { InlineRow } from '@/core/diff/InlineRow';
import { useTokenizer } from '@/core/diff/useTokenizer';
import { decorateRows } from '@/core/lib/decorate';
import { buildRows, type Row } from '@/core/lib/diffRows';
import { gutterWidth } from '@/core/lib/gutter';
import { languageFor } from '@/core/lib/highlight';
import { ignoreWhitespace, ignoreWhitespaceLines, isWhitespaceOnly } from '@/core/lib/whitespace';
import { useDiffPrefs } from '@/core/state/diffPrefs';
import type { DiffFile, DiffLine } from '@/core/lib/types';
import { useMediaQuery, WIDE_QUERY } from '@/core/lib/useMediaQuery';
import { cn } from '@/core/lib/utils';
import type { DiffRow, FileHunk, Thread } from '@/lib/types';
import { useLineThreads } from '@/features/threads/LineThreads';
import { AddToPromptButton } from '@/features/prompt/AddToPrompt';
import { buildHunkChip } from '@/lib/chip';
import { useThreads } from '@/state/threads';
import { HunkLink, hunkSpan, type Editor } from './HunkLink';

/** Hunks grouped by file, in the order they come. */
export function byFile(hunks: FileHunk[]): { file: string; fileStatus: FileHunk['fileStatus']; hunks: FileHunk[] }[] {
  const out: { file: string; fileStatus: FileHunk['fileStatus']; hunks: FileHunk[] }[] = [];
  for (const h of hunks) {
    const last = out[out.length - 1];
    if (last?.file === h.file) last.hunks.push(h); else out.push({ file: h.file, fileStatus: h.fileStatus, hunks: [h] });
  }
  return out;
}

const NO_THREADS: Thread[] = [];

/**
 * How one hunk shows, beyond its rows: `collapsed`, a single row (`role="row"` with one gridcell) standing in for its
 * header and lines; else `extra` beside its header line and `note` under it. `id` names its rowgroup (an expand
 * control's `aria-controls`).
 */
export interface HunkDecor { id?: string; collapsed?: ReactNode; extra?: ReactNode; note?: ReactNode }

/**
 * One file's hunks without the unchanged lines between them: a proposal's, or the user's own changes, under a label with
 * the file's path and status. `editor`: the rows are working-tree lines, so each hunk gets an Open link to its lines;
 * `chipPlace`: each hunk header, and the selected lines, can be added to the worker's prompt as that round's (and proposal's) code;
 * `threads`: the file's line threads, each under its last line when that line shows here (only where the rows are
 * working-tree lines); `commentable`: their working-tree lines can be selected to start one; `decor`: how each hunk
 * shows (`HunkDecor`): a collapsed hunk's lines take no selection and show no thread. With Ignore whitespace on, only the
 * rows are folded: `decor` and the Open link still get the hunk as it came, so what is accepted or staged never depends on the mode.
 */
export function Hunks({ file, hunks, editor, threads = NO_THREADS, commentable = false, decor, chipPlace }: {
  file: string; hunks: FileHunk[]; editor?: Editor; threads?: Thread[]; commentable?: boolean; decor?: (h: FileHunk) => HunkDecor | undefined;
  chipPlace?: { round: number; proposal?: string };
}) {
  const { session } = useThreads();
  const tokenize = useTokenizer(true);
  const wrap = !useMediaQuery(WIDE_QUERY);
  const { ignoreWhitespace: ignoring } = useDiffPrefs();
  const folded = useMemo(() => (ignoring ? (ignoreWhitespace(hunks) as FileHunk[]) : hunks), [hunks, ignoring]);
  const original = useMemo(() => new Map(hunks.map((h) => [h.id, h])), [hunks]);
  const rows = useMemo(() => buildRows({ hunks: folded, expansions: {}, texts: {}, total: null }).filter((r) => r.kind !== 'gap'), [folded]);
  const decos = useMemo(() => decorateRows(rows, languageFor(file), tokenize, { side: 'new', ignoreWhitespace: ignoring }), [rows, file, tokenize, ignoring]);
  const gutterW = gutterWidth({ hunks, lineCount: null } as unknown as DiffFile, wrap);
  // One block per hunk, scrolling sideways as one (a narrow screen wraps instead).
  const blocks: Row[][] = [];
  for (const r of rows) if (r.kind === 'hunk' || !blocks.length) blocks.push([r]); else blocks[blocks.length - 1].push(r);
  const rawOf = (r: Row) => { const h = (r as Extract<Row, { kind: 'hunk' }>).hunk as FileHunk; return original.get(h.id) ?? h; };
  const shown = blocks.map((block) => ({ block, decor: block[0].kind === 'hunk' ? decor?.(rawOf(block[0])) : undefined }));
  const collapsedKey = shown.map((x) => (x.decor?.collapsed ? '1' : '0')).join('');
  const openRows = useMemo(() => shown.filter((x) => !x.decor?.collapsed).flatMap((x) => x.block), [rows, collapsedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const enabled = commentable && hunks.some((h) => h.kind === 'text' && h.fileStatus !== 'deleted');
  const lt = useLineThreads({
    rows: openRows, threads, enabled, resetKey: file, what: file, chip: chipPlace && { path: file, ...chipPlace },
    anchorFor: (s) => ({ kind: 'lines', file, startLine: s.start, endLine: s.end }),
  });
  const threaded = enabled || lt.placed.length > 0;
  return (
    <div className="overflow-hidden rounded-md border">
      <div data-file-label={file} className="flex min-w-0 items-center gap-2 border-b bg-muted/30 px-3 py-1">
        <div className="min-w-0 flex-1"><FilePath path={file} className="text-xs" /></div>
        <span className="shrink-0 text-xs text-muted-foreground">{hunks[0].fileStatus}</span>
      </div>
      <div ref={lt.grid} role="grid" aria-label={`Changes in ${file}`} aria-multiselectable={enabled || undefined} style={gutterW ? { '--gutter-w': gutterW } as CSSProperties : undefined} className="font-mono text-xs leading-5 pointer-coarse:leading-7">
        {shown.map(({ block, decor: d }) => (
          <div key={block[0].key} id={d?.id} role="rowgroup" className={cn(!wrap && 'overflow-x-auto')}>
            {d?.collapsed ?? block.map((r) => {
              if (r.kind === 'hunk') {
                const h = r.hunk as FileHunk;
                const link = editor && <HunkLink editor={editor} file={file} status={h.fileStatus} hunk={rawOf(r)} />;
                const place = chipPlace && { path: file, ...chipPlace };
                const span = hunkSpan(rawOf(r));
                const chip = place && h.fileStatus !== 'deleted' && (
                  <AddToPromptButton variant="link" label={span ? `L${span.line}${span.endLine > span.line ? `–${span.endLine}` : ''} of ${file}` : file}
                    build={() => buildHunkChip({ session, place, hunk: rawOf(r) })} />
                );
                const linked = editor && <>{link}{chip}</>;
                const extra = d?.extra ? <>{linked}{d.extra}</> : linked;
                return (
                  <Fragment key={r.key}>
                    {h.kind === 'text' ? <HunkHeader row={r} extra={extra} />
                      : (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1 font-sans text-muted-foreground">
                          <p className="min-w-0 flex-1 basis-48 wrap-anywhere">{h.fileStatus} file · no lines to show (binary, too large, or a mode or name change)</p>
                          {extra && <div className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1">{extra}</div>}
                        </div>
                      )}
                    {isWhitespaceOnly(h) && <p className="px-3 py-1 font-sans text-xs text-muted-foreground">Only whitespace changed here</p>}
                    {d?.note}
                  </Fragment>
                );
              }
              if (r.kind !== 'line') return null;
              return (
                <Fragment key={r.key}>
                  <InlineRow line={r.line} segs={decos.get(r.line)} wrap={wrap} lines={threaded ? lt.lines : undefined} />
                  {threaded && lt.below(r.line.new)}
                </Fragment>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

const asLine = (r: DiffRow): DiffLine => ({ t: r.kind, old: r.oldN, new: r.newN, text: r.text });

/** Rows of the backend's line diff (spec versions, proposed → yours), with each side's line numbers; `wrap` (prose) always wraps. */
export function RowDiff({ rows, label, wrap: prose = false, ignoreWhitespace: ignoring = false }: { rows: DiffRow[]; label: string; wrap?: boolean; ignoreWhitespace?: boolean }) {
  const wrap = !useMediaQuery(WIDE_QUERY) || prose;
  const lines = useMemo(() => { const l = rows.map(asLine); return ignoring ? ignoreWhitespaceLines(l) : l; }, [rows, ignoring]);
  return (
    <div role="grid" aria-label={label} className="overflow-x-auto rounded-md border font-mono text-xs leading-5">
      {lines.map((l, i) => <InlineRow key={i} line={l} wrap={wrap} />)}
    </div>
  );
}
