# Protocol

All backend routes are under `/api`. Responses are JSON; a refusal is `{ok: false, code, reason}` with the HTTP status of `HTTP_STATUS[code]` (`src/core/refusals.js`), and an unexpected failure is `500 {ok: false, code: "INTERNAL", reason}`.

- A request that is not GET/HEAD/OPTIONS must send `Content-Type: application/json`, else `415 UNSUPPORTED_MEDIA_TYPE`.
- A query parameter given twice is refused `INVALID_ARGUMENT`; an empty one counts as absent.
- Unknown `/api` paths answer `404` JSON. `GET /health` answers `{ok: true}`.

## Environment

| Variable | Read by | Meaning |
|---|---|---|
| `CONDUCTOR_PLUGIN_DATA_DIR` | `src/core/paths.js` | absolute data dir (cc sets it); else every route refuses `STORE_UNCONFIGURED` |
| `CONDUCTOR_URL` | `src/core/ccFetch.js`, `src/deliver.js` | cc's base URL (cc sets it) |
| `PORT` | `server.js` | listen port; default `DEFAULT_PORT` |
| `CODE_TOGETHER_CC_TIMEOUT_MS` | `src/core/cc.js` | per-call cc timeout; default `DEFAULT_TIMEOUT_MS` |
| `CODE_TOGETHER_CC_RETRY_MS` | `src/core/ccFetch.js` | retry back-off for cc calls; default `DEFAULT_RETRY_MS` |
| `CODE_TOGETHER_GIT_TIMEOUT_MS` | `src/core/exec.js` | per-exec git timeout, capped by `EXEC_MAX_TIMEOUT_MS` |

## cc routes consumed

| Route | For |
|---|---|
| `GET /api/projects/:name/location` | a project's system and main checkout path |
| `GET /api/projects/:p/worktrees` | a worktree's path, branch and base branch |
| `GET /api/instances` | whether the worker is a live session in the worktree |
| `POST /api/exec` | every git read, as an `sh -c` script on the project's system (`src/core/exec.js`) |

## REST

| Route | Query | Answer |
|---|---|---|
| `GET /api/sessions` | `status`: `open` (default: every session not closed) or `all` | `{ok, sessions: SessionSummary[]}`: not closed first, then latest `lastActivityAt` |
| `GET /api/sessions/:id` | | `{ok, session: SessionSummary, spec, views, viewError, proposals, userChanges, unproposed, threads, rounds, submissions}` |
| `GET /api/sessions/:id/rounds/:n` | | `{ok, round: RoundSummary, proposals, userChanges, threads, snapshot, submission}`: a submitted round from its frozen record (History); reads no git |
| `GET /api/sessions/:id/diff` | `view` (required): `round`, `staged`, `whole`; `path`; `commit` (`whole` only) | `{ok, view, commit, readOnly, files}` |
| `GET /api/sessions/:id/file` | `view`, `path` (required), `side` (`old`/`new`, default `new`), `commit`, `start`, `end` | `{ok, path, side, total, lines: [{n, text}]}` |
| `GET /api/sessions/:id/spec/:v` | | `{ok, spec: SpecVersion}` (version `v`) |
| `PUT /api/sessions/:id/spec` | body `{text, base, note?}` | `{ok, spec: {version, at, unchanged}}`: a new version by the human |
| `PUT /api/sessions/:id/proposals/:pid/verdict` | body `{verdict: "approved" \| "rejected" \| null}` | `{ok, proposal: {id, verdict, accepted}}`: the human's verdict (null clears it), in the normal form (below) |
| `PUT /api/sessions/:id/proposals/:pid/accepted` | body `{hunks: [frozen hunk id], accepted: boolean}` | `{ok, proposal: {id, verdict, accepted}}`: the human accepts or un-accepts those hunks of the proposal, in the normal form (below) |
| `POST /api/sessions/:id/threads` | body `{anchor: AnchorInput, body}` | `{ok, thread: Thread, update: Submission \| null}`: a new open thread by the human, `body` its first message; `update`: the Update it composed while the worker works, else null |
| `POST /api/sessions/:id/threads/:tid/messages` | body `{body}` | `{ok, thread: Thread, update: Submission \| null}`: the human's reply; `update` as above |
| `PATCH /api/sessions/:id/threads/:tid` | body `{status: "open" \| "resolved"}` | `{ok, thread: Thread}`: the human resolves or reopens; the present status writes nothing |
| `POST /api/sessions/:id/submissions/preview` | body `{choice: Choice}` | `{ok, recap: Recap}`: composes and sends nothing, and writes nothing (unlike other reads, not even a line-thread follow) |
| `POST /api/sessions/:id/submissions` | body `{choice: Choice, note?}` | `{ok, submission: Submission}`: composes the round, pending (supersedes a pending, failed or held round): the prompt to the worker, or, when `gate` holds it, the notice to the conductor |
| `POST /api/sessions/:id/submissions/:sid/check` | body `{}` | `{ok, submission: Submission}`: submission `sid` may be sent again (Retry, Re-send): pending or failed (not held); a round's round in review and the Round view's fingerprint as frozen at compose; an update's session not closed; writes nothing |
| `POST /api/sessions/:id/submissions/:sid/result` | body `{ok: boolean, code?}` | `{ok, submission: Submission}`: how sending through cc went; `ok: true` settles the round (an update is only recorded `delivered`), or, for a gated submission, holds it (status `held`; the release delivers it) |

- A reply (REST or MCP `reply`) and a status change answer the Thread where its lines are now: the session's line threads are followed first and the follow is stored with the write. When the checkout can't be read then (a read refusal, e.g. `CHECKOUT_GONE`) the write still succeeds and answers the stored place.
| `GET /api/events` | | `text/event-stream` (below) |
| `POST /api/mcp` | | cc's MCP envelope (below) |

- **SessionSummary:** the `SessionSummary` definition in `conductor.plugin.json` (`outputSchema` of `open_session`). `turn` is `worker`, `human`, `sending` (the last round submission is pending or failed), `conductor` (it is held) or `done`; updates never change it. `lastSubmission` is the last round submission. `link` is the session's plugin link (below). `counts.threads`: `{open, resolved, outdated}`; `open` and `resolved` count by status (together every thread), `outdated` those of either that lost their place.
- **Session detail** (`getSession`, `src/detail.js`):
  - `spec`: the current SpecVersion.
  - `views`: `{round, staged, whole}`, each `{files: FileEntry[], hunks}`; `whole` adds `commits: [{sha, short, subject}]` for merge-base..HEAD, newest first, at most `MAX_SESSION_COMMITS` (`src/core/git.js`). `null` with a `viewError`.
  - `viewError`: `{code, reason}` when the checkout cannot be read now; the codes are `UNREADABLE` (`src/views.js`).
  - `proposals`: the current round's Proposals, in file → line order of their first hunk.
  - `userChanges`: FileHunks; in review, the live Round hunks in no proposal (else `[]`).
  - `unproposed`: FileHunks; while drafting, the live Round hunks no proposal lists (else `[]`).
  - `threads`: every Thread of the session, in id order, line threads already followed to where the working tree has their lines now.
  - `rounds`: RoundSummaries, oldest first. `submissions`: Submissions, oldest first.
  - Differs from the MCP `get_session` json on purpose: REST carries `proposals`, `userChanges` and `unproposed` in full at the top level, and its `views.round` has no `unproposed` / `userChanges` id lists; MCP drops the three and names those hunks by id in `views.round` (`get_round` has the proposals).
- **SpecVersion:** `{version, text, by: Author, at, note, diff}`; `diff` is DiffRows from the version before, null for v1. **Author:** `{kind: "human"}` or `{kind: "session", sessionId, role: "worker" | "conductor"}`.
- **DiffRow** (`lineDiff`, `src/lineDiff.js`): `{kind: "ctx" | "add" | "del", oldN, newN, text}`, 1-based line numbers, null on the side a row lacks.
- **FileHunk:** a hunk (as in **diff** below) plus `file` (its path) and `fileStatus` (its file's status).
- **Proposal:** `{id: "p<n>", round, title, why, specRef, proposedBy: Author, createdAt, hunks: FileHunk[], verdict, accepted, state, edited, lost, entangled, commented, outcome, attribution}`.
  - `outcome`: null, or `{value: "staged" | "committed", sha}` as the worker reported it (`sha` the full commit sha once committed).
  - `commented`: a thread on the proposal is open.
  - `hunks`: as `propose` froze them, re-read at `ready_round` (same ids).
  - `verdict`: `"approved"`, `"rejected"` or null. `accepted`: the frozen hunk ids the human accepted one by one, in `hunks` order (`normalizeVerdict`, `src/proposals.js`). **Normal form:** `approved` ⇒ `accepted` empty (every hunk is accepted); accepting the last hunk makes it `approved`; un-accepting a hunk of an approved proposal clears the verdict and accepts the others; `rejected` and null keep `accepted` (rejected with hunks accepted: the rest is rejected). A proposal is **partly accepted** when `accepted` is non-empty; a region is approved when its proposal is, or its `hunkId` is accepted (`regionJudge`). `state`: `committed`/`staged` (from the worker's later outcome), else the verdict, else `"proposed"`.
  - `edited`, `lost`, `entangled`: from `attribution` (false without one).
  - `attribution`: null outside review or without a snapshot; else `{live, regions, liveHunks: FileHunk[], entangledWith: [id]}`, `live` `"unchanged"`, `"edited"` or `"lost"`.
  - **Region:** `{hunkId, file, kind: "lines" | "file", byFile, live, startLine, endLine, edit, liveHunkIds}`; `liveHunkIds`: the ids of the live hunks it holds (`attribute`, `src/attribution.js`); `kind` is `file` for a file-level hunk, a deleted file, or a file attributed as a whole; `byFile` is why for the last, else null: `"tooLarge"` (the file is over `MAX_FILE_BYTES` or `MAX_ATTRIBUTED_LINES`, or past `MAX_LOCATE_STEPS` of locating work, each per file) or `"readLimit"` (the read's byte total over the round's files, a third of `MAX_DIFF_BYTES`, was spent before it); such a region follows its hunk id, holds every hunk of its file, and reads `edited` once any live hunk of that file is not a frozen proposal hunk; `startLine`/`endLine` where it is now (null when lost or for a `file` region; `endLine = startLine − 1` for an emptied one); `edit`: DiffRows proposed → yours of an edited `lines` region, numbered as file lines (proposed as readied, yours as now), else null.
- **Choice:** `{mode: "continue" | "commit", message: string | null, finish: boolean}`. `message` (commit mode only; blank → null, the worker writes it) at most `MAX_COMMIT_MESSAGE_CHARS` (`src/submit.js`). `note`: a string; a non-blank one, held to `MAX_BODY_CHARS`, becomes a human session thread at compose.
- **Recap** (`previewSubmission`, `src/submit.js`): `{round, counts: {approved, approvedEdited, rejected, noVerdict, partial, lost, userChanges}, userChanges: [{file, place}], threads, openThreads: [{id, place, outdated, status, line}], spec: {from, to} | null, holds: {spec, threads}, staged, canCommit, blockers: [{code, reason, proposals? | groups?}], prompt, noteId}`. `rejected` and `noVerdict` leave out partly accepted proposals, which `partial` counts. `place`: `L<a>-L<b>` spans, `(new file)`, `(deleted)` or `(file-level change)`. `threads`: how many threads the worker will answer: the round's threads with the human's message newest, and the threads of the round's gated updates `ready_round` superseded (`supersededHeldThreads`), whoever wrote their newest message. `openThreads`: every open thread of the session, outdated ones included, as `threadRow`s (`src/threadRows.js`); Finish lists them. `spec`: the spec versions written in this round after v1 (by the human or the conductor). `holds`: what holds the submission for the conductor, `gateOf`'s input (`src/prompt.js`): `spec` is `{from, to}` over the versions written by the human (`by.kind === "human"`) in this round after v1, else null; `threads` is `[{id, place, line}]` over the threads with the human's message newest, written in this round (`round === n`), anchored on the spec, a proposal or the session (`HOLDING_ANCHORS`, `src/prompt.js`). `staged`: Staged's file count. `canCommit`: anything approved or partly accepted, or Staged non-empty (an empty round has zero counts, so Staged alone). `blockers`, in order, what compose would refuse: `PROPOSAL_LOST` (`proposals`: approved or partly accepted but lost), `ENTANGLED_VERDICTS` (`groups`: entangled proposals one live hunk of which their regions judge differently, by `regionJudge`), `JOINED_HUNKS` (`proposals`: a live hunk of one proposal held by an accepted region and one that is not), `FINISH_NEEDS_COMMIT` (finish with `continue` while `canCommit`). `prompt`: `renderPrompt`'s input (`src/prompt.js`) without `choice` and `note`: `{session: {id, project, worktree, worker}, round, proposals: [{id, title, verdict, accepted, edited, lost, regions: [{file, startLine, endLine, accepted, edited}]}], userChanges, spec, threads: [{id, place, outdated, status, line}]}`; rendered with the choice (its message trimmed, commit mode only) and the note (`{id: noteId, body}` trimmed, null when blank) it is exactly the text compose writes. `noteId`: the id the note's thread will take.
- **Submission:** `{id: "s<n>", kind: "round" | "update", round, recipient, text, status: "pending" | "held" | "delivered" | "failed" | "superseded", code, composedAt, deliveredAt, gate, prompt, heldAt, choice, threads?}`. `kind`: a submitted round, or an Update (below). `choice`: the Choice a round was composed with; null for an update. `threads`: an update's thread id (one), absent for a round. `recipient` and `text`: what the page sends through the bridge: the worker and the worker prompt, or, when `gate` is set, the conductor and the notice (`renderNotice`). `gate`: null when the round goes to the worker at once, else `{spec: {from, to} | null, note: {id, body} | null, threads: [{id, place, line}]}` (`gateOf`). `prompt`: the worker's prompt, rendered at compose and again at release. `heldAt`: when the notice was recorded as delivered. Flows: no gate, `pending`/`failed` → `delivered` (settles the round); gated, `pending`/`failed` → `held` (the round stays in review) → `delivered` when `release_round` sends it; a new round compose supersedes pending, failed and held rounds; an update supersedes nothing; `ready_round` supersedes pending, failed and held updates. `code`: the cc bridge code of a failed send — `BRIDGE_CODES` (`src/core/submissions.js`).
- **Update** (`composeUpdate`, `src/updates.js`): composed under the session lock in the same write as a human message (a reply or a new thread's first message) while the worker works (`workerWorks`: the session `active` with its current round `drafting`, or `finishing`); never for an agent's message. One message, one update: `frozen` `{threads: [tid], messages: [mid], specVersion, choice: null}`; `round` the current round's number. Routing by the thread's anchor: `lines` → `recipient` the worker, `gate` null, `text` = `prompt` = `renderUpdate` (`src/prompt.js`), sent by the page and recorded `delivered`; `spec`, `proposal`, `session` (`HOLDING_ANCHORS`) → `recipient` the conductor, `gate` `{spec: null, note: null, threads: [{id, place, line}]}`, `text` the notice (`renderUpdateNotice`), held once recorded, delivered by `release_round`. `ready_round` supersedes every live update: from then on the comments ride the user's next submission, whose prompt also lists the threads of the round's updates superseded while gated, its result recorded or not (`supersededHeldThreads`).
- **Compose** freezes onto the submission the verdicts and accepted hunks (`frozen.accepted`), the round's **record** (per proposal `{verdict, accepted, live, edited, entangledWith, regions, liveHunks}`, the user's changes, and the ids of the round's threads, the note's included), the choice, the spec version and the snapshot (`headSha`, `mergeBase`, each view's files). A delivered result copies them onto the round, adopts the frozen verdicts and accepted hunks onto the proposals, marks the round `submitted`, and opens round n+1 `drafting` — or, with `finish`, sets the session `finishing` and opens none. A failed result bumps the turn back to the human. For a gated submission a delivered result only holds it; `release_round` (`src/release.js`) then renders the prompt again from the frozen input with the spec and threads as they are, sends it, updates the frozen spec version and thread ids, and settles the round as above.
- **RoundSummary:** `{n, state, openedAt, readyAt, submittedAt, specVersion, choice, commit: {sha, subject} | null, tally, reopens}`; `tally` (submitted rounds) `{approved, rejected, noVerdict, partial, edited, userChanges}` (`rejected` and `noVerdict` without the partly accepted), from the record. `reopens`: `[{at, reason}]`, each `reopen_round` of the round, oldest first (the stored carry is not shown); a submitted round's can't change, since only a round in review is reopened.
- **Round history** (`roundHistory`, `src/detail.js`): `proposals` are Proposals with `attribution` from the record (as frozen) and `outcome` now; `userChanges` FileHunks as frozen; `threads` the record's thread ids; `snapshot` `{headSha, mergeBase, views: {round, staged, whole}}`, each view `[{path, status, additions, deletions, hunkIds}]`; `submission` the delivered round submission.
- **AnchorInput** (what a new thread asks for; each kind takes only its own keys, `endLine` defaults to `startLine`):
  - `{kind: "lines", file, startLine, endLine?}`: working-tree lines of a file listed, not deleted, by Round or Whole worktree (the views whose new side is the working tree);
  - `{kind: "spec", version, startLine, endLine?}`: lines of the spec; `version` must be the current one;
  - `{kind: "proposal", proposalId}`; `{kind: "session"}`.
- **Thread:** `{id: "t<n>", anchor, quote, status: "open" | "resolved", outdated, openedBy: Author, createdAt, messages: [{id: "m<seq>", author: Author, body, at, round}]}`.
  - `anchor`: `{kind: "lines", file, startLine, endLine, round, linesHash, drifted}` (`round`: the round it was opened in), `{kind: "spec", startLine, endLine, version, linesHash, drifted}` (`version`: the spec version its lines were last found in), `{kind: "proposal", proposalId}` or `{kind: "session"}`. `drifted`: found again by its context blocks after its own lines changed.
  - `quote`: the lines the thread sits on (or last sat on), as text; null for proposal and session threads.
  - `outdated`: null, or `{round, seq, at}` when its lines could not be found; it then keeps its last place and quote, and is never followed again.
  - `body`: markdown, at most `MAX_BODY_CHARS` (`src/threads.js`); the UI renders it without raw HTML.
- **FileEntry:** `{path, oldPath, status (added|modified|deleted|renamed), binary, tooLarge, additions, deletions, hunkIds, sig}`. `sig` changes whenever the file's diff does; the UI refetches an open file when it moves. MCP json output drops `sig`.
- **diff:** `files` are FileEntries with `hunks` (`{id, kind: "text", header, oldStart, oldLines, newStart, newLines, lines: [{t: ctx|add|del, old, new, text, noEol?}]}`, or `{id, kind: "file", lines: []}` for a binary or too-large file). With `path`: that one file, plus `lineCount: {old, new}` (null on a side that does not exist or for a binary file); without: every file, `lineCount: null`.
  - `commit`: a full sha or a prefix of at least 7 hex digits of a commit in merge-base..HEAD; the answer's `commit` is `{sha, subject}`, else `null`. Its diff is the commit against its parent (the empty tree for a root commit).
  - `readOnly`: true for `staged` and for a commit.
- **file:** `start`..`end` (1-based, inclusive; default the whole side) of one side of a listed file. Round's and Whole's new side is the working tree; Staged's new side and Round's old side are the index; Staged's old side is HEAD; Whole's old side is the merge base.

### Refusals of the read routes

| Code | When |
|---|---|
| `SESSION_UNKNOWN` (404) | no such session |
| `INVALID_ARGUMENT` (400) | bad `status`, `view`, `side`, range, a `commit` outside `whole`, a missing `path` |
| `FILE_NOT_IN_VIEW` (404) | `path` is not listed in the view (or not on that side) |
| `COMMIT_NOT_IN_SESSION` (404) | `commit` is not in merge-base..HEAD |
| `BINARY_FILE` (409) | `file` on a binary or too-large file |
| `CHECKOUT_GONE` (409), `BASE_UNKNOWN` (409), `INDEX_UNREADABLE` (409: the index is not a regular file, or a split index cannot be made whole), `DIFF_TOO_LARGE` (413), `TEMP_UNUSABLE` / `SYSTEM_UNREACHABLE` / `GIT_UNAVAILABLE` (502), `GIT_TIMEOUT` (504) | the checkout cannot be read now (a `viewError` in the detail) |
| `CONDUCTOR_UNAVAILABLE` (502) | cc did not answer |
| `STORE_UNCONFIGURED` (503) | `CONDUCTOR_PLUGIN_DATA_DIR` is not an absolute path |

### Refusals of the write routes

| Code | When |
|---|---|
| `INVALID_ARGUMENT` (400) | a blank spec, `base` not an integer, a `note` not a string, a `verdict` other than the three, no `verdict`, `hunks` not a non-empty array of strings or longer than the proposal's own hunks, `accepted` not a boolean, a spec version out of range; an anchor of no known kind, with a key its kind does not take or lacking one it needs, a line range outside the file (or spec) or with `startLine > endLine`; a blank or non-string message `body`; a `status` other than `open`/`resolved` |
| `BODY_TOO_LARGE` (413) | a spec over `MAX_SPEC_CHARS` or a note over `MAX_SPEC_NOTE_CHARS` (`src/spec.js`); a message body over `MAX_BODY_CHARS` (`src/threads.js`); any request body (the MCP envelope included) over `MAX_BODY_BYTES` (`src/routes.js`) |
| `SPEC_CONFLICT` (409) | `base` is not the current version, or a spec anchor's `version` is not; `version` in the body names the current one |
| `FILE_NOT_IN_VIEW` (404) | a lines anchor's file is not a working-tree file of Round or Whole worktree (absent, or deleted) |
| `BINARY_FILE` (409) | a lines anchor on a binary or too-large file |
| `THREAD_UNKNOWN` (404) | no such thread |
| `SESSION_CLOSED` (409) | the session is closed |
| `PROPOSAL_UNKNOWN` (404) | no such proposal (a verdict, or a proposal anchor) |
| `ROUND_NOT_IN_REVIEW` (409) | the proposal is not of the current round, or that round is not in review |
| `PROPOSAL_LOST` (409) | approving a proposal whose lines can't be found, or accepting a hunk of it; composing while an approved or partly accepted one is lost (`proposals`) |
| `HUNK_UNKNOWN` (404) | accepting or un-accepting hunk ids not the proposal's (`hunks`) |
| `ROUND_NOT_IN_REVIEW` (409) | preview or compose outside review |
| `ENTANGLED_VERDICTS` (409) | composing with entangled proposals whose regions judge a live hunk they share differently (`groups`) |
| `JOINED_HUNKS` (409) | composing while one live hunk is held by an accepted region of a proposal and one that is not (`proposals`) |
| `FINISH_NEEDS_COMMIT` (409) | composing a finish with `continue` while anything is approved or staged |
| `BODY_TOO_LARGE` (413) | a commit message over `MAX_COMMIT_MESSAGE_CHARS`, a note over `MAX_BODY_CHARS` |
| `SUBMISSION_UNKNOWN` (404) | no such submission |
| `ROUND_MOVED` (409) | `check`: the Round view changed since the submission was composed (a re-send would carry changes its frozen record does not show); `choice` in the body is the one it was composed with. The UI composes afresh. A delivery result is never refused for it |
| `SUBMISSION_NOT_PENDING` (409) | a result or a `check` for a submission neither pending nor failed (held, delivered or superseded) |
| `ROUND_NOT_HELD` (409) | `release_round` when nothing is held: the last round submission is not gated and unsettled, or its round is no longer in review, and no update is held while the worker works (the reason says when the round is in review and the comments ride the user's submission) |
| `SESSION_FINISHING` (409) | `reopen_round` on a finishing session: the user submitted its last round |
| `ROUND_HELD` (409) | `reopen_round` while the round's live submission is gated for the conductor's `release_round`, whatever its status (pending, failed or held) |
| `ROUND_SUBMITTING` (409) | `reopen_round` while the round's ungated submission is pending or failed (a failed send may still have arrived: the user re-sends it) |
| `UPDATE_HELD` (409) | `close_session` with `landed` while an update is held for the conductor (held, or gated and pending or failed); the reason names `release_round`. `abandoned` closes regardless |
| `DELIVERY_FAILED` (502) | `release_round`: cc did not take the prompt; `details.cause` is cc's refusal code, `HTTP_<status>`, or `CONDUCTOR_UNAVAILABLE` (no answer: it may have arrived). Nothing is written: the round (or the updates) stays held |
| `INVALID_ARGUMENT` (400) | a malformed `choice`, a message with `continue`, a non-string `note`; a result without boolean `ok`, or a failure without a known bridge code |
| `ROUND_UNKNOWN` (404) | `rounds/:n` of a round not submitted |
| the read refusals above | approving, a lines anchor, preview, compose and `check` read the checkout |

## Event stream

`GET /api/events`: one `event: session` per session write, `data: {"id": "<session id>", "rev": <n>}`; a `: heartbeat` comment every `HEARTBEAT_MS` (`src/routes.js`). The UI refetches the list on any event and an open session on its own id.

## MCP

`POST /api/mcp` takes cc's envelope `{tool, arguments, caller: {sessionId, project}, format}`.

- `format: "json"` answers `{structured}`, validated against the tool's `outputSchema`; `"text"` (the default) answers `{text}`.
- A refusal answers `{error: reason, code}` plus `details` when it carries more fields; an unknown tool is `{error, code: "TOOL_UNKNOWN"}`; an unexpected failure `{error}`. All with HTTP 200.
- No `tool`, or another `format`, is HTTP 400 and runs nothing.
- `caller` is **unauthenticated** input: the backend listens on loopback, and any local process can send any `sessionId` and `project`. The tools treat a caller whose `project` is cc's conductor project (`.conduct`) as the conductor; that is a role check on what the request claims, not authorization.

| Tool | Arguments | json `structured` | Refusals |
|---|---|---|---|
| `open_session` (conductor) | `project`, `worktree`, `worker`, `spec` (required), `title` | `{session}` | `CALLER_UNKNOWN`, `NOT_CONDUCTOR`, `INVALID_ARGUMENT`, `BODY_TOO_LARGE` (spec over `MAX_SPEC_CHARS`, `src/spec.js`), `PROJECT_UNKNOWN`, `CHECKOUT_UNKNOWN` (also when cc names no base branch), `WORKER_UNKNOWN` (not a live session in that project/worktree), `SESSION_EXISTS` (`details.id`: the open one), `CONDUCTOR_UNAVAILABLE` |
| `get_session` | `session` | the session detail without `ok`, `proposals`, `userChanges`, `unproposed` and `threads`, and without `sig`; `views.round` adds `unproposed` and `userChanges` as hunk ids | `SESSION_UNKNOWN` |
| `update_spec` (conductor) | `session`, `spec`, `base` (required), `note` | `{spec: {version, at, unchanged}}` | `CALLER_UNKNOWN`, `NOT_CONDUCTOR`, `SESSION_CLOSED`, `INVALID_ARGUMENT`, `BODY_TOO_LARGE`, `SPEC_CONFLICT` (`details.version`) |
| `propose` (worker) | `session`, `proposals` (required): `[{title, why, hunks: [hunk id], spec?}]` | `{round: {n, state}, proposals: [{id, title, hunks, kept}], unproposed: [hunk id]}` | `CALLER_UNKNOWN`, `NOT_SESSION_WORKER`, `SESSION_CLOSED`, `ROUND_NOT_DRAFTING`, `INVALID_ARGUMENT`, `PROPOSAL_EMPTY`, `BODY_TOO_LARGE` (a `why` over `MAX_WHY_CHARS`, `src/proposals.js`), `HUNK_TWICE` / `HUNK_UNKNOWN` (`details.hunks`), the read refusals |
| `ready_round` (worker) | `session` | `{round: {n, state}, link}` | `CALLER_UNKNOWN`, `NOT_SESSION_WORKER`, `SESSION_CLOSED`, `ROUND_NOT_DRAFTING`, `STALE_PROPOSALS` (`details.proposals: [{id, hunks}]`), `UNPROPOSED_HUNKS` (`details.hunks: [{id, file, header}]`), the read refusals |
| `reopen_round` (worker) | `session`, `reason` (required; trimmed, clipped to `MAX_REOPEN_REASON_CHARS`, `src/reopen.js`) | `{round: {n, state}, reopen: {at, reason}, unproposed: [hunk id], threads: [{id, place, outdated, status, line}]}`: `unproposed` the live hunks no proposal lists (the user's own changes and the hunks they edited); `threads` the round's threads whose newest message is the human's, as `threadRow`s | `CALLER_UNKNOWN`, `NOT_SESSION_WORKER`, `INVALID_ARGUMENT` (a blank or missing `reason`), `SESSION_CLOSED`, `SESSION_FINISHING`, `ROUND_NOT_IN_REVIEW` (the round is drafting), `ROUND_HELD`, `ROUND_SUBMITTING`, the read refusals; checked in that order |
| `get_round` | `session`, `round` (default: the last submitted round while the current one drafts, else the current one) | `{round: {n, state, choice, specVersion}, spec: {version, change: {from, to, diff} or null}, proposals: [{id, title, why, specRef, state, edited, lost, entangledWith, commented, accepted, threads: [thread id], hunks: [{id, file, header, accepted}], regions: [{file, startLine, endLine, byFile, live, edit, accepted}], patch, acceptedPatch, restPatch}], userChanges, unproposed, threads: Thread[]}`; a submitted round's `regions`, `edited`, `entangledWith`, `accepted` and `userChanges` are its record's; `patch`, `acceptedPatch` and `restPatch` (string or null) are in features.md "Patches"; `userChanges` and `unproposed` are `[{id, file, header, lines}]`, `lines` unified-diff text (`" "`, `"+"`, `"-"` prefixed), `header` null for a file-level hunk; `threads` are the round's: every open one, and every one with a message written in that round; `spec.version` is the current version, `spec.change` the versions this round wrote after v1, by any author (`specChange`, as the prompt's Spec line): `from` the version before the first, `to` the last, `diff` the line-diff rows between them; null when the round wrote none | `SESSION_UNKNOWN`, `INVALID_ARGUMENT`, `ROUND_UNKNOWN`, the read refusals |
| `reply` (worker or conductor) | `session`, `thread`, `body` (required) | `{thread: Thread}` | `CALLER_UNKNOWN`, `NOT_SESSION_AGENT`, `SESSION_UNKNOWN`, `SESSION_CLOSED`, `INVALID_ARGUMENT`, `BODY_TOO_LARGE`, `THREAD_UNKNOWN` |
| `mark_staged` (worker) | `session`, `proposals` (required): `[proposal id]` | `{proposals: [{id, state}]}`; a proposal already staged or committed stays so | `CALLER_UNKNOWN`, `NOT_SESSION_WORKER`, `SESSION_CLOSED`, `INVALID_ARGUMENT`, `PROPOSAL_UNKNOWN` / `NOT_APPROVED` (approved or partly accepted in the last submitted round's record only) (`details.proposals`), `NOT_AS_APPROVED` (`details.proposals: [{id, regions: [{file, approved}]}]`: an approved `lines` region whose working-tree lines differ from the ones its record approved; `approved` is those lines), `STILL_UNSTAGED` (`details.proposals: [{id, hunks}]`: hunks held by its approved regions still in Round; a partly accepted proposal's rest may stay), the read refusals |
| `mark_committed` (worker) | `session`, `sha` (required: 7–40 hex) | `{commit: {sha, subject}, proposals: [proposal id]}`: every staged proposal committed in `sha` (`proposals` names them); every submitted round owning one of them, and the last submitted round when it chose Commit, records the commit | `CALLER_UNKNOWN`, `NOT_SESSION_WORKER`, `SESSION_CLOSED`, `INVALID_ARGUMENT`, `NOTHING_STAGED`, `COMMIT_NOT_IN_SESSION` (not in merge-base..HEAD), the read refusals |
| `release_round` (conductor) | `session` (required) | `{round, worker, prompt}`: the prompt the worker received (a held round's, or the held updates') | `CALLER_UNKNOWN`, `NOT_CONDUCTOR`, `SESSION_UNKNOWN`, `SESSION_CLOSED`, `ROUND_NOT_HELD`, `ROUND_MOVED` (the Round view, a proposal's verdict or its accepted hunks changed since compose), `DELIVERY_FAILED` |
| `close_session` (conductor) | `session`, `outcome` (`landed`/`abandoned`) | `{session}` | `CALLER_UNKNOWN`, `NOT_CONDUCTOR`, `INVALID_ARGUMENT`, `SESSION_UNKNOWN`, `SESSION_CLOSED`, `UPDATE_HELD` (`landed` only) |

- A title longer than `MAX_TITLE_CHARS` (`src/sessions.js`) is clipped; a proposal title longer than `MAX_PROPOSAL_TITLE_CHARS` and a spec reference longer than `MAX_SPEC_REF_CHARS` (`src/proposals.js`) are clipped.
- `propose` replaces the round's whole list; an entry listing exactly the hunk set of one it replaces keeps that id (`kept: true`), others take the next `p<n>`.
- `ready_round` re-reads each proposal's hunks from the live Round view, records its regions on the working tree, moves the round to `review` and hands the turn to the human. With no proposals and nothing live in Round it readies an empty round (the worker has nothing left; the user commits or finishes from it); a live hunk in no proposal still refuses `UNPROPOSED_HUNKS`. On a round with reopens it then judges every proposal by the latest reopen's carry (`applyCarry`, `src/carry.js`): a hunk whose content (file and changed lines, no occurrence index) the user had judged comes back judged (a file-level hunk only when its id hashes its blobs: never one of a `tooLarge` file); a proposal of only judged hunks with one rejected comes back `rejected` (its approved hunks accepted), one with an unjudged hunk without a verdict.
- `reopen_round` moves the current round from `review` back to `drafting`: every proposal of it loses its verdict, accepted hunks and regions, `readyAt` goes null, and the round's `reopens` gains `{at, seq, by, reason, carry}`. The turn is the worker's again. The worker then proposes the whole list again and calls `ready_round`.
- `mark_staged` refuses in the order `PROPOSAL_UNKNOWN`, `NOT_APPROVED`, `NOT_AS_APPROVED`, `STILL_UNSTAGED`. The last two together mean the index holds each approved `lines` region (a partly accepted proposal's accepted ones) as the record approved it. What is not checked: `docs/architecture.md`, "The worker's turn".
- `release_round` accepts a pending or failed gated submission as well as a held one: the conductor holding the notice proves it arrived. The send is never retried (`DELIVER_TIMEOUT_MS`, `src/deliver.js`); the prompt's thread list is the threads listed at compose plus any round thread whose newest message is the human's, the note's thread excluded. With no held round, it sends the held updates (held, or gated and pending or failed) while the worker works: one `renderUpdate` prompt over their threads in the order written, each row as the thread is now, with `spec` the versions written after the oldest update's `frozen.specVersion`; on success every one of them goes `delivered` (`deliveredAt`, `prompt`); a failure writes nothing.
- "The read refusals": the checkout cannot be read (`CHECKOUT_GONE`, `BASE_UNKNOWN`, `INDEX_UNREADABLE`, `DIFF_TOO_LARGE`, `TEMP_UNUSABLE`, `SYSTEM_UNREACHABLE`, `GIT_UNAVAILABLE`, `GIT_TIMEOUT`, `CONDUCTOR_UNAVAILABLE`).

## UI routes and links

- The page's route is its query string: `session`, `view` (`round`, `staged`, `whole`, `threads`, `history`; default `round`), `file`, `commit` (7–40 hex), `thread` (`t<n>`: the thread to ring and scroll to), `round` (a positive integer: the History round expanded), `finish` (`1`: the submit dialog in finish mode). `frontend/src/lib/route.ts` serialises them in that key order; cc's navigation arrives as `popstate`.
- **cc bridge:** Submit sends with `window.ccBridge.sendPrompt(recipient, text)` (the worker, or the conductor for a held round); a failure code outside `BRIDGE_CODES` is shown but not recorded.
  - **Add to prompt** calls `setChip(worker, {title, data})` (absent in an older cc: no button) within `SET_CHIP_TIMEOUT_MS` (`core/lib/bridge.ts`), once at a time. `title`: `<basename>:<start>[-<end>]` (at most `CC_CHIP_TITLE_MAX`). `data`: `[<path>[:range]](<open link>)`, then `Code Together <session id> · round <n> · proposal <id>` (the parts the source has), a blank line, the code in a backtick fence (language from the path; `diff` for a hunk), and `[truncated: first <k> of <m> lines shown]` when cut at `MAX_CHIP_CODE_CHARS`. The open link is the Open in editor link (`project`, `worktree`, repo-relative `path`, `line`, `endLine`). cc's codes `SESSION_NOT_LIVE`, `VIEW_ONLY`, `REQUEST_FAILED`, `HOST_ERROR`, `INVALID_ARGUMENT` each map to a message (`chipRefusal`, `state/addToPrompt.ts`); a rejection or malformed answer is `HOST_ERROR`; a timeout is its own warning.
- **cc MCP:** `POST $CONDUCTOR_URL/mcp/tools/send_prompt` (cc's anonymous REST alias, body `{sessionId, text}`) — release only: no page is needed, the answer is synchronous, and the conductor stays the worker's owner.
- **Plugin link:** `http://cc.internal/#plugin/code-together/?session=<id>[&view=…&file=…&thread=…]`, built by `sessionLink` (`src/links.js`) in the same key order; `tests/links.test.js` pins the two together. cc's transcript turns it into an in-app link.
- **Open in editor:** `http://cc.internal/#open/file/?project=<p>&worktree=<wt>&path=<repo-relative>[&line=<a>[&endLine=<b>]]`, built with `URLSearchParams` by `openFileLink` (`frontend/src/lib/openLink.ts`). Rendered only when `window.ccBridge` exists; `endLine` only with `line`.
