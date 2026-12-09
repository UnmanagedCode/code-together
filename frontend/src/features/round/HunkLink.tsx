import { openFileLink } from '@/lib/openLink';
import type { Hunk } from '@/core/lib/types';

/** Where the session's files live, for building an open link. */
export interface Editor { project: string; worktree: string }

/**
 * The working-tree lines to open for a hunk, always on the new side (the link opens the working tree, which has no old
 * lines): its added lines' first to last; for a deletion-only hunk the context line before the first removal through
 * the one after the last (just one at a file's start or end). Null when the hunk has no new-side line (not text, or the
 * file is emptied): open the file with no line.
 */
export function hunkSpan(h: Hunk): { line: number; endLine: number } | null {
  if (h.kind !== 'text') return null;
  const added = h.lines.filter((l) => l.t === 'add').map((l) => l.new!);
  if (added.length) return { line: Math.min(...added), endLine: Math.max(...added) };
  const first = h.lines.findIndex((l) => l.t === 'del');
  if (first < 0) return null;
  const last = h.lines.length - 1 - [...h.lines].reverse().findIndex((l) => l.t === 'del');
  const before = h.lines.slice(0, first).reverse().find((l) => l.new !== null)?.new ?? null;
  const after = h.lines.slice(last + 1).find((l) => l.new !== null)?.new ?? null;
  if (before === null && after === null) return null;
  return { line: before ?? after!, endLine: after ?? before! };
}

const CLASS = 'shrink-0 font-sans text-xs text-primary underline-offset-2 hover:underline';

/**
 * A hunk's jump to its lines in the user's editor, "Open L6–16"; a hunk with no lines opens its file. Nothing for a
 * deleted file (nothing to open) or without the cc bridge.
 */
export function HunkLink({ editor, file, status, hunk }: { editor: Editor; file: string; status: string; hunk: Hunk }) {
  if (status === 'deleted') return null;
  const span = hunkSpan(hunk);
  const href = openFileLink({ ...editor, path: file, ...(span ?? {}) });
  if (!href) return null;
  if (!span) return <a href={href} aria-label={`Open ${file} in editor`} className={CLASS}>Open in editor</a>;
  const text = `Open L${span.line}${span.endLine > span.line ? `–${span.endLine}` : ''}`;
  return <a href={href} aria-label={`${text} of ${file} in editor`} className={CLASS}>{text}</a>;
}
