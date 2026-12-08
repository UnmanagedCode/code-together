// Copied from code-review frontend/src/lib/refusals.ts; adapted: BACKEND holds code-together's codes the UI can meet; UNREACHABLE names code-together; no STALE_DIFF or bridge codes (nothing sends prompts)
/** Wording for backend refusal codes (`HTTP_STATUS` in src/core/refusals.js) the UI can meet: the one place UI copy for them lives. */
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
  ROUND_NOT_IN_REVIEW: 'This round is not in review: verdicts wait until the worker readies it',
  PROPOSAL_LOST: 'This proposal’s lines can’t be found after your edits, so it can’t be approved',
  THREAD_UNKNOWN: 'That thread no longer exists',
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
