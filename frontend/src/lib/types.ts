import type { DiffFile, FileEntry, Hunk } from '@/core/lib/types';

/** One of a session's live views: Round (index → working tree), Staged (HEAD → index), Whole worktree (merge base → working tree). */
export type ViewName = 'round' | 'staged' | 'whole';
export type Turn = 'worker' | 'human' | 'sending' | 'done';

export type Author = { kind: 'human' } | { kind: 'session'; sessionId: string; role: 'conductor' | 'worker' };

/** A session as every list and detail carries it (the backend's `summaryOf`). */
export interface SessionSummary {
  id: string; title: string; project: string; worktree: string; branch: string; baseBranch: string;
  worker: string; conductor: string; status: 'active' | 'finishing' | 'closed'; outcome: 'landed' | 'abandoned' | null;
  round: { n: number; state: 'drafting' | 'review' | 'submitted' }; specVersion: number; turn: Turn;
  lastSubmission: { id: string; round: number; status: string; code: string | null } | null;
  createdAt: string; lastActivityAt: string; link: string;
}

export interface ViewListing { files: FileEntry[]; hunks: number }
export interface Commit { sha: string; short: string; subject: string }

/** A row of the backend's line diff (`lineDiff`): spec versions and proposed → yours edits. */
export interface DiffRow { kind: 'ctx' | 'add' | 'del'; oldN: number | null; newN: number | null; text: string }

/** A spec version with its diff from the one before (null for v1). */
export interface SpecVersion { version: number; text: string; by: Author; at: string; note: string | null; diff: DiffRow[] | null }

/** A hunk with its file's path and status beside it. */
export type FileHunk = Hunk & { file: string; fileStatus: FileEntry['status'] };

export type Live = 'unchanged' | 'edited' | 'lost';
/** Why a region's file is attributed as a whole: the file is too large, or the round's files together are past the read's limit. */
export type ByFile = 'tooLarge' | 'readLimit';
/**
 * Where one proposed hunk's lines are in the working tree now; `edit` holds an edited lines region's proposed → yours rows.
 * `byFile`: why its file is attributed as a whole (no proposed → yours comparison, `edit` null), else null.
 */
export interface Region { hunkId: string; file: string; kind: 'lines' | 'file'; byFile: ByFile | null; live: Live; startLine: number | null; endLine: number | null; edit: DiffRow[] | null }

/** A proposal of the current round, with its state, flags and (in review) its live attribution. */
export interface Proposal {
  id: string; round: number; title: string; why: string; specRef: string | null; proposedBy: Author; createdAt: string;
  hunks: FileHunk[]; verdict: 'approved' | 'rejected' | null;
  state: 'proposed' | 'approved' | 'rejected' | 'staged' | 'committed'; edited: boolean; lost: boolean; entangled: boolean;
  attribution: { live: Live; regions: Region[]; liveHunks: FileHunk[]; entangledWith: string[] } | null;
}

export interface SessionDetail {
  ok: true;
  session: SessionSummary;
  spec: SpecVersion;
  views: { round: ViewListing; staged: ViewListing; whole: ViewListing & { commits: Commit[] } } | null;
  viewError: { code: string; reason: string } | null;
  proposals: Proposal[];
  /** In review: the user's changes outside every proposal. */
  userChanges: FileHunk[];
  /** While drafting: live hunks no proposal lists. */
  unproposed: FileHunk[];
}

export interface DiffResponse { ok: true; view: ViewName; commit: { sha: string; subject: string } | null; readOnly: boolean; files: DiffFile[] }
export interface FileLines { ok: true; path: string; side: 'old' | 'new'; total: number; lines: { n: number; text: string }[] }
