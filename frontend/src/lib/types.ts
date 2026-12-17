import type { DiffFile, FileEntry, Hunk } from '@/core/lib/types';

/** One of a session's live views: Round (index → working tree), Staged (HEAD → index), Whole worktree (merge base → working tree). */
export type ViewName = 'round' | 'staged' | 'whole';
export type Turn = 'worker' | 'human' | 'sending' | 'conductor' | 'done';

export type Author = { kind: 'human' } | { kind: 'session'; sessionId: string; role: 'conductor' | 'worker' };

/** A session as every list and detail carries it (the backend's `summaryOf`). */
export interface SessionSummary {
  id: string; title: string; project: string; worktree: string; branch: string; baseBranch: string;
  worker: string; conductor: string; status: 'active' | 'finishing' | 'closed'; outcome: 'landed' | 'abandoned' | null;
  round: { n: number; state: 'drafting' | 'review' | 'submitted' }; specVersion: number; turn: Turn;
  lastSubmission: { id: string; round: number; status: string; code: string | null } | null;
  counts: { threads: { open: number; resolved: number; outdated: number } };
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
 * `liveHunkIds`: the live hunks it holds (an accept accepts the hunks of the regions holding them).
 */
export interface Region {
  hunkId: string; file: string; kind: 'lines' | 'file'; byFile: ByFile | null; live: Live; startLine: number | null; endLine: number | null; edit: DiffRow[] | null;
  liveHunkIds: string[];
}

/** A proposal of the current round, with its state, flags and (in review) its live attribution. */
export interface Proposal {
  id: string; round: number; title: string; why: string; specRef: string | null; proposedBy: Author; createdAt: string;
  hunks: FileHunk[]; verdict: 'approved' | 'rejected' | null;
  /** Its frozen hunks (region `hunkId`s) accepted one by one: partly accepted; empty when approved whole or not at all. */
  accepted: string[];
  state: 'proposed' | 'approved' | 'rejected' | 'staged' | 'committed'; edited: boolean; lost: boolean; entangled: boolean;
  /** A thread on it is open. */
  commented: boolean;
  /** What the worker reported doing with it (`mark_staged`, `mark_committed`); null until then. */
  outcome: { value: 'staged' | 'committed'; sha: string | null } | null;
  /** Live in review; a submitted round's (History) as its record froze it; else null. */
  attribution: { live: Live; regions: Region[]; liveHunks: FileHunk[]; entangledWith: string[] } | null;
}

/** What the user chose for a submitted round: keep the staged set or commit it (`message` null: the worker writes it), and whether it is the last. */
export interface Choice { mode: 'continue' | 'commit'; message: string | null; finish: boolean }

/** What holds a submission for the conductor (the backend's `gateOf`): the user's spec change, the note, and the threads with a new comment. */
export interface Gate {
  spec: { from: number; to: number } | null;
  note: { id: string; body: string } | null;
  threads: { id: string; place: string; line: string }[];
}
/** What a recap says would hold a submission, before the note is typed. */
export interface Holds { spec: { from: number; to: number } | null; threads: Gate['threads'] }

/**
 * A composed round, or an update (one comment the user wrote while the worker works), and how its delivery went: `text`
 * is what the page sends `recipient` (the worker, or the conductor when `gate` holds it), `prompt` what the worker receives.
 */
export interface Submission {
  id: string; kind: 'round' | 'update'; round: number; recipient: string; text: string; status: 'pending' | 'held' | 'delivered' | 'failed' | 'superseded'; code: string | null;
  composedAt: string; deliveredAt: string | null;
  gate: Gate | null; prompt: string; heldAt: string | null;
  /** What a round was composed with: a re-compose starts from it. Null for an update. */
  choice: Choice | null;
  /** An update's thread (the one its message is on). */
  threads?: string[];
}

/** A round as the detail lists it; `tally` once it is submitted. */
export interface RoundSummary {
  n: number; state: 'drafting' | 'review' | 'submitted'; openedAt: string; readyAt: string | null; submittedAt: string | null;
  specVersion: number | null; choice: Choice | null; commit: { sha: string; subject: string } | null;
  tally: { approved: number; rejected: number; noVerdict: number; partial: number; edited: number; userChanges: number } | null;
  /** Each time the worker reopened the round from review (`reopen_round`), oldest first. */
  reopens: { at: string; reason: string }[];
}

/**
 * What blocks a submission (the backend refuses it with this code): `proposals` lost but approved or partly accepted, or
 * (JOINED_HUNKS) one of whose live hunks joins an accepted and an unaccepted hunk; `groups` of entangled proposals
 * with different verdicts on a shared hunk.
 */
export interface Blocker { code: 'PROPOSAL_LOST' | 'ENTANGLED_VERDICTS' | 'JOINED_HUNKS' | 'FINISH_NEEDS_COMMIT'; reason: string; proposals?: string[]; groups?: string[][] }

/** A proposal as the recap's prompt input lists it (renderPrompt's): an `accepted` region is staged alone. */
export interface PromptProposal {
  id: string; title: string; verdict: Proposal['verdict']; edited: boolean; lost: boolean;
  regions: { file: string; startLine: number | null; endLine: number | null; accepted: boolean; edited: boolean }[];
}

/** The recap behind Submit round and Finish session (`POST …/submissions/preview`). */
export interface Recap {
  round: number;
  /** `partial`: proposals with hunks accepted one by one, counted under no other verdict. */
  counts: { approved: number; approvedEdited: number; rejected: number; noVerdict: number; partial: number; lost: number; userChanges: number };
  /** The user's changes outside every proposal, one per file: its changed lines or what the file is. */
  userChanges: { file: string; place: string }[];
  /** Threads whose newest message is the user's: the worker answers them. */
  threads: number;
  /** Every open thread of the session: Finish lists them. */
  openThreads: { id: string; place: string; outdated: boolean; status: string; line: string }[];
  spec: { from: number; to: number } | null;
  /** What would hold the submission for the conductor (see `gateOf`). */
  holds: Holds;
  /** Files in Staged. */
  staged: number;
  /** Something is approved or staged: Commit is possible (and finishing must commit). */
  canCommit: boolean;
  blockers: Blocker[];
  /** The backend renderPrompt's input without `choice` and `note` (`lib/prompt.ts` renders it). */
  prompt: Record<string, unknown> & { proposals: PromptProposal[] };
  /** The id the note's thread will take. */
  noteId: string;
}

/** A submitted round as History shows it, from its frozen record. */
export interface RoundHistory {
  ok: true;
  round: RoundSummary;
  proposals: Proposal[];
  userChanges: FileHunk[];
  /** Ids of the round's threads when it was submitted. */
  threads: string[];
  snapshot: { headSha: string; mergeBase: string; views: Record<ViewName, { path: string; status: FileEntry['status']; additions: number; deletions: number; hunkIds: string[] }[]> };
  submission: Submission | null;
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
  /** Every thread of the session, line threads where the working tree has their lines now. */
  threads: Thread[];
  rounds: RoundSummary[];
  submissions: Submission[];
}

/** Where a thread sits: working-tree lines of a file, lines of a spec version, a proposal, or the session. */
export type ThreadAnchor =
  | { kind: 'lines'; file: string; startLine: number; endLine: number; round: number; linesHash: string; drifted: boolean }
  | { kind: 'spec'; startLine: number; endLine: number; version: number; linesHash: string; drifted: boolean }
  | { kind: 'proposal'; proposalId: string }
  | { kind: 'session' };
/** The anchor a new thread asks for (`POST …/threads`). */
export type ThreadAnchorInput =
  | { kind: 'lines'; file: string; startLine: number; endLine: number }
  | { kind: 'spec'; version: number; startLine: number; endLine: number }
  | { kind: 'proposal'; proposalId: string }
  | { kind: 'session' };
export interface Message { id: string; author: Author; body: string; at: string; round: number }
/**
 * A thread. `quote`: the lines a lines or spec thread last sat on. `outdated`: set once its lines could no longer be
 * found (it keeps its last place and is never followed again); its status is the human's alone.
 */
export interface Thread {
  id: string; anchor: ThreadAnchor; quote: string[] | null; status: 'open' | 'resolved';
  outdated: { round: number; seq: number; at: string } | null; openedBy: Author; createdAt: string; messages: Message[];
}
export type LinesThread = Thread & { anchor: Extract<ThreadAnchor, { kind: 'lines' | 'spec' }> };

export interface DiffResponse { ok: true; view: ViewName; commit: { sha: string; subject: string } | null; readOnly: boolean; files: DiffFile[] }
export interface FileLines { ok: true; path: string; side: 'old' | 'new'; total: number; lines: { n: number; text: string }[] }
