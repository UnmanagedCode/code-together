// Copied from code-review src/refusals.js; adapted: HTTP_STATUS is code-together's refusal table (UPDATE_HELD, JOINED_HUNKS, SESSION_FINISHING, ROUND_SUBMITTING and ROUND_HELD among its own codes)
// Single source for refusal codes and their HTTP status. Services return
// `{ok:false, code, reason}`; low-level helpers throw `Refusal`, which `attempt` turns into the same shape.
export const HTTP_STATUS = {
  INVALID_ARGUMENT: 400, BAD_REF: 400, CALLER_UNKNOWN: 400, HUNK_TWICE: 400, PROPOSAL_EMPTY: 400,
  NOT_CONDUCTOR: 403, NOT_SESSION_WORKER: 403, NOT_SESSION_AGENT: 403,
  PROJECT_UNKNOWN: 404, CHECKOUT_UNKNOWN: 404, WORKER_UNKNOWN: 404, SESSION_UNKNOWN: 404, ROUND_UNKNOWN: 404, PROPOSAL_UNKNOWN: 404,
  THREAD_UNKNOWN: 404, HUNK_UNKNOWN: 404, FILE_NOT_IN_VIEW: 404, SUBMISSION_UNKNOWN: 404, COMMIT_NOT_IN_SESSION: 404,
  SESSION_EXISTS: 409, SESSION_CLOSED: 409, CHECKOUT_GONE: 409, BASE_UNKNOWN: 409, INDEX_UNREADABLE: 409, SPEC_CONFLICT: 409, ROUND_NOT_DRAFTING: 409,
  ROUND_NOT_IN_REVIEW: 409, UNPROPOSED_HUNKS: 409, STALE_PROPOSALS: 409, PROPOSAL_LOST: 409, ENTANGLED_VERDICTS: 409, JOINED_HUNKS: 409,
  NOT_APPROVED: 409, NOT_AS_APPROVED: 409, STILL_UNSTAGED: 409, NOTHING_STAGED: 409, FINISH_NEEDS_COMMIT: 409, ROUND_MOVED: 409, SUBMISSION_NOT_PENDING: 409, ROUND_NOT_HELD: 409, UPDATE_HELD: 409, BINARY_FILE: 409,
  SESSION_FINISHING: 409, ROUND_SUBMITTING: 409, ROUND_HELD: 409,
  DIFF_TOO_LARGE: 413, BODY_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  CONDUCTOR_UNAVAILABLE: 502, DELIVERY_FAILED: 502, SYSTEM_UNREACHABLE: 502, GIT_UNAVAILABLE: 502, TEMP_UNUSABLE: 502,
  STORE_UNCONFIGURED: 503,
  GIT_TIMEOUT: 504,
};

export class Refusal extends Error {
  constructor(code, reason) {
    super(reason);
    this.code = code;
  }
}

export const refuse = (code, reason) => ({ ok: false, code, reason });
export const isRefusal = (x) => x?.ok === false && typeof x.code === 'string';

/** Runs `fn`; a thrown `Refusal` becomes a refusal object, anything else propagates. */
export async function attempt(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Refusal) return refuse(e.code, e.message);
    throw e;
  }
}
