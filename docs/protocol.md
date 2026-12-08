# Protocol

All backend routes are under `/api`. Responses are JSON; a refusal is `{ok: false, code, reason}` with the HTTP status of `HTTP_STATUS[code]` (`src/core/refusals.js`), and an unexpected failure is `500 {ok: false, code: "INTERNAL", reason}`.

- A request that is not GET/HEAD/OPTIONS must send `Content-Type: application/json`, else `415 UNSUPPORTED_MEDIA_TYPE`.
- A query parameter given twice is refused `INVALID_ARGUMENT`; an empty one counts as absent.
- Unknown `/api` paths answer `404` JSON. `GET /health` answers `{ok: true}`.

## Environment

| Variable | Read by | Meaning |
|---|---|---|
| `CONDUCTOR_PLUGIN_DATA_DIR` | `src/core/paths.js` | absolute data dir (cc sets it); else every route refuses `STORE_UNCONFIGURED` |
| `CONDUCTOR_URL` | `src/core/ccFetch.js` | cc's base URL (cc sets it) |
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
| `GET /api/sessions/:id` | | `{ok, session: SessionSummary, spec, views, viewError}` |
| `GET /api/sessions/:id/diff` | `view` (required): `round`, `staged`, `whole`; `path`; `commit` (`whole` only) | `{ok, view, commit, readOnly, files}` |
| `GET /api/sessions/:id/file` | `view`, `path` (required), `side` (`old`/`new`, default `new`), `commit`, `start`, `end` | `{ok, path, side, total, lines: [{n, text}]}` |
| `GET /api/events` | | `text/event-stream` (below) |
| `POST /api/mcp` | | cc's MCP envelope (below) |

- **SessionSummary:** the `SessionSummary` definition in `conductor.plugin.json` (`outputSchema` of `open_session`). `link` is the session's plugin link (below).
- **Session detail:**
  - `spec`: `{version, text, by: {kind: "session", sessionId, role}, at, diff: null}`, the current version.
  - `views`: `{round, staged, whole}`, each `{files: FileEntry[], hunks}`; `whole` adds `commits: [{sha, short, subject}]` for merge-base..HEAD, newest first, at most `MAX_SESSION_COMMITS` (`src/core/git.js`). `null` with a `viewError`.
  - `viewError`: `{code, reason}` when the checkout cannot be read now; the codes are `UNREADABLE` (`src/views.js`).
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
| `get_session` | `session` | the session detail without `ok` | `SESSION_UNKNOWN` |
| `close_session` (conductor) | `session`, `outcome` (`landed`/`abandoned`) | `{session}` | `CALLER_UNKNOWN`, `NOT_CONDUCTOR`, `INVALID_ARGUMENT`, `SESSION_UNKNOWN`, `SESSION_CLOSED` |

A title longer than `MAX_TITLE_CHARS` (`src/sessions.js`) is clipped.

## UI routes and links

- The page's route is its query string: `session`, `view` (`round`, `staged`, `whole`; default `round`), `file`, `commit` (7–40 hex). `frontend/src/lib/route.ts` serialises them in that key order; cc's navigation arrives as `popstate`.
- **Plugin link:** `http://cc.internal/#plugin/code-together/?session=<id>[&view=…&file=…]`, built by `sessionLink` (`src/links.js`) in the same key order; `tests/links.test.js` pins the two together. cc's transcript turns it into an in-app link.
- **Open in editor:** `http://cc.internal/#open/file/?project=<p>&worktree=<wt>&path=<repo-relative>[&line=<a>[&endLine=<b>]]`, built with `URLSearchParams` by `openFileLink` (`frontend/src/lib/openLink.ts`). Rendered only when `window.ccBridge` exists; `endLine` only with `line`.
