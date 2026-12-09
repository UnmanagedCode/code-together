import { Fragment, useMemo, type CSSProperties } from 'react';
import { Gutter } from '@/core/diff/Gutter';
import type { Row } from '@/core/lib/diffRows';
import { contains } from '@/core/lib/selection';
import { cn } from '@/core/lib/utils';
import { useLineThreads } from '@/features/threads/LineThreads';
import type { SpecVersion, Thread } from '@/lib/types';

/** The spec's lines as the backend counts them (a final newline ends the last line, it doesn't start one). */
export function specLines(text: string): string[] {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * One spec version as numbered source lines. On the current version (`threads` given) its live spec threads show under
 * their last line and, with `commentable`, lines can be selected to start one; a past version is read-only.
 */
export function SpecSource({ spec, threads, commentable }: { spec: SpecVersion; threads: Thread[]; commentable: boolean }) {
  const rows = useMemo<Row[]>(() => specLines(spec.text).map((text, i) => ({
    kind: 'line', key: `s${i + 1}`, hunkId: null, line: { t: 'ctx', old: null, new: i + 1, text },
  })), [spec.text]);
  const lt = useLineThreads({
    rows, threads, enabled: commentable, resetKey: `spec:${spec.version}`, what: `Spec v${spec.version}`,
    anchorFor: (s) => ({ kind: 'spec', version: spec.version, startLine: s.start, endLine: s.end }),
  });
  const gutterW = `${String(rows.length).length + 2}ch`;
  return (
    <div ref={lt.grid} role="grid" aria-label={`Spec v${spec.version} source`} aria-multiselectable={commentable || undefined} style={{ '--gutter-w': gutterW } as CSSProperties} className="overflow-hidden rounded-md border font-mono text-xs leading-5 pointer-coarse:leading-7">
      <div role="rowgroup">
        {rows.map((r) => {
          if (r.kind !== 'line') return null;
          const n = r.line.new!;
          const selected = contains(lt.selection, 'new', n);
          return (
            <Fragment key={r.key}>
              <div role="row" aria-selected={commentable ? selected : undefined} className={cn('flex w-full', selected && 'bg-info/20')}>
                <Gutter side="new" n={n} lines={lt.lines} compact />
                <div role="gridcell" className="min-w-0 flex-1 pr-3 pl-2 whitespace-pre-wrap wrap-anywhere">{r.line.text}</div>
              </div>
              {lt.below(n)}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
