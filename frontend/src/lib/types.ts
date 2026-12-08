import type { DiffFile, FileEntry } from '@/core/lib/types';

/** One of a session's live views: Round (index → working tree), Staged (HEAD → index), Whole worktree (merge base → working tree). */
export type ViewName = 'round' | 'staged' | 'whole';
export type Turn = 'worker' | 'human' | 'sending' | 'done';

export interface Author { kind: 'session'; sessionId: string; role: 'conductor' | 'worker' }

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

export interface SessionDetail {
  ok: true;
  session: SessionSummary;
  spec: { version: number; text: string; by: Author; at: string; diff: null };
  views: { round: ViewListing; staged: ViewListing; whole: ViewListing & { commits: Commit[] } } | null;
  viewError: { code: string; reason: string } | null;
}

export interface DiffResponse { ok: true; view: ViewName; commit: { sha: string; subject: string } | null; readOnly: boolean; files: DiffFile[] }
export interface FileLines { ok: true; path: string; side: 'old' | 'new'; total: number; lines: { n: number; text: string }[] }
