// Copied from code-review frontend/src/lib/types.ts; adapted: the diff shapes only (no verdicts, threads or review types); DiffFile is code-together's file entry
export type Side = 'old' | 'new';
export interface Citation { raw: string; path: string; startLine: number; endLine: number }
export interface DiffLine { t: 'ctx' | 'add' | 'del'; old: number | null; new: number | null; text: string; noEol?: boolean }
export interface TextHunk {
  id: string; kind: 'text'; header: string; oldStart: number; oldLines: number; newStart: number; newLines: number;
  lines: DiffLine[];
}
export interface FileHunk { id: string; kind: 'file'; lines: [] }
export type Hunk = TextHunk | FileHunk;
/** A file as a view lists it: identity, counts, hunk ids and `sig` (it moves whenever the file's diff does). */
export interface FileEntry {
  path: string; oldPath: string | null; status: 'added' | 'modified' | 'deleted' | 'renamed'; binary: boolean; tooLarge: boolean;
  additions: number; deletions: number; hunkIds: string[]; sig: string;
}
/** A file in a diff response: its entry with the hunks, and its line count per side (one-file responses only). */
export type DiffFile = FileEntry & {
  hunks: Hunk[];
  /** Line count per side; null when the side does not exist or the file is binary/too large. */
  lineCount: { old: number | null; new: number | null } | null;
};
