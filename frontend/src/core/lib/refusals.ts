// Copied from code-review frontend/src/lib/refusals.ts; adapted: BACKEND holds code-together's codes the UI can meet (JOINED_HUNKS and HUNK_UNKNOWN among them); UNREACHABLE names code-together; no STALE_DIFF; BRIDGE_CODES is cc's current sendPrompt set, as the backend's (src/core/submissions.js)
/** Wording for backend refusal codes (`HTTP_STATUS` in src/core/refusals.js) the UI can meet and cc bridge codes: the one place UI copy for them lives. */
const BACKEND: Record<string, string> = {
  STORE_UNCONFIGURED: "Session store isn't configured: CONDUCTOR_PLUGIN_DATA_DIR must be an absolute path (cc sets it)",
  CONDUCTOR_UNAVAILABLE: "Can't reach code-conductor, so the session's worktree can't be found",
  PROJECT_UNKNOWN: 'Project unknown',
  CHECKOUT_UNKNOWN: 'That worktree no longer exists',
  CHECKOUT_GONE: 'The worktree was removed, so its changes can’t be read',
  SYSTEM_UNREACHABLE: 'The project’s system is unreachable, so its worktree can’t be read right now',
  GIT_TIMEOUT: 'Git on the project’s system took too long to answer',
  GIT_UNAVAILABLE: 'Git can’t run on the project’s system',
  TEMP_UNUSABLE: 'The project’s system has no usable temp directory (check TMPDIR there)',
  BASE_UNKNOWN: 'The base branch is missing or shares no history with the worktree',
  INDEX_UNREADABLE: 'The worktree’s git index is not a regular file, or its split index can’t be read',
  DIFF_TOO_LARGE: 'The changes are too large to show',
  SESSION_UNKNOWN: 'Session not found',
  FILE_NOT_IN_VIEW: 'That file is no longer in this view',
  COMMIT_NOT_IN_SESSION: 'That commit is not on this session’s branch',
  BINARY_FILE: 'Binary files have no lines to show',
  SESSION_CLOSED: 'This session is closed',
  SPEC_CONFLICT: 'The spec changed while you were editing',
  BODY_TOO_LARGE: 'The text is too long',
  PROPOSAL_UNKNOWN: 'That proposal is no longer in this round',
  ROUND_NOT_IN_REVIEW: 'This round is not in review: verdicts and submitting wait until the worker readies it',
  PROPOSAL_LOST: 'This proposal’s lines can’t be found after your edits, so it can’t be approved and no hunk of it can be accepted',
  HUNK_UNKNOWN: 'That hunk is no longer part of this proposal',
  THREAD_UNKNOWN: 'That thread no longer exists',
  ROUND_UNKNOWN: 'That round has not been submitted',
  ENTANGLED_VERDICTS: 'Proposals your edits joined need the same verdict',
  JOINED_HUNKS: 'Your edit joined an accepted hunk with one that is not: accept or un-accept them together',
  FINISH_NEEDS_COMMIT: 'Finishing lands the worktree: what is approved or staged must be committed',
  SUBMISSION_UNKNOWN: 'That submission no longer exists',
  SUBMISSION_NOT_PENDING: 'That submission was already recorded',
  ROUND_MOVED: 'The round changed after its prompt was composed, so it was not sent again',
  INVALID_ARGUMENT: 'The request was invalid',
  UNSUPPORTED_MEDIA_TYPE: 'Unexpected backend error',
  INTERNAL: 'Unexpected backend error',
};
const WITH_REASON = new Set(['INVALID_ARGUMENT', 'UNSUPPORTED_MEDIA_TYPE', 'INTERNAL']);

export const UNREACHABLE = "Can't reach the code-together backend";

export function messageFor(code: string | undefined, reason?: string): string {
  if (!code) return UNREACHABLE;
  const base = BACKEND[code] ?? `Unexpected refusal ${code}`;
  return reason && (WITH_REASON.has(code) || !(code in BACKEND)) ? `${base}: ${reason}` : base;
}

/** Errors from `api()` → text for a toast or ErrorState. */
export function errorText(e: unknown): string {
  if (e && typeof e === 'object' && 'code' in e && 'reason' in e) return messageFor((e as { code?: string }).code, (e as { reason: string }).reason);
  return UNREACHABLE;
}

/** cc bridge codes for a failed `sendPrompt` (cc docs/plugins/runtime.md); the backend records exactly these. */
export const BRIDGE_CODES = ['INVALID_ARGUMENT', 'SESSION_UNKNOWN', 'SESSION_NOT_LIVE', 'SESSION_NOT_READY', 'VIEW_ONLY', 'SEND_FAILED', 'LOOKUP_FAILED', 'REQUEST_FAILED', 'HOST_ERROR'] as const;
const BRIDGE: Record<(typeof BRIDGE_CODES)[number], string> = {
  INVALID_ARGUMENT: 'cc refused the prompt as invalid',
  SESSION_UNKNOWN: 'That session no longer exists',
  SESSION_NOT_LIVE: "The session isn't running",
  SESSION_NOT_READY: 'The session is busy or switching models — retry shortly',
  VIEW_ONLY: 'cc is read-only here, so it sent nothing',
  SEND_FAILED: 'cc could not deliver the prompt to the session',
  LOOKUP_FAILED: "cc couldn't look the session up",
  REQUEST_FAILED: "cc's request failed",
  HOST_ERROR: 'cc hit an unexpected error',
};
export const isBridgeCode = (c: string): c is (typeof BRIDGE_CODES)[number] => (BRIDGE_CODES as readonly string[]).includes(c);
export const bridgeMessage = (code: string): string => (isBridgeCode(code) ? BRIDGE[code] : `cc answered with an unrecognised code (${code})`);
