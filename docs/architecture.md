# Architecture

## Components

| Module | Owns |
|---|---|
| `server.js` | `createApp({distDir})`: `/health`, the `/api` router, the built UI (`frontend/dist`) with the CSP header; `start()`: runs the migrations, then listens on `127.0.0.1` |
| `src/routes.js` | the REST routes, the `/events` SSE stream, `POST /mcp`; refusal → HTTP status |
| `src/sessions.js` | the session record: open, list, read (with views), close; the summary (`summaryOf`), whose turn it is (`turnOf`), the change counters (`bump`) |
| `src/views.js` | the three views and the commit drill-down: `buildSessionSnapshot`, `sessionEnv`, `sessionDiff`, `sessionFile` |
| `src/spec.js` | spec validation (`checkSpec`) and the current version (`currentSpec`) |
| `src/mcpTools.js` | the MCP handlers and their json/text views over `createHandle` |
| `src/render.js` | the text format of the MCP tools |
| `src/links.js` | plugin links (`sessionLink`) |
| `src/migrations.js` | the migration step list (`STEPS`) and `migrateSessions` |
| `src/core/` | files copied from code-review (below) |

## Session record

One JSON file per session at `<CONDUCTOR_PLUGIN_DATA_DIR>/sessions/<id>.json`; ids match `s-` plus 10 hex digits.

- Written atomically (temp file + rename) under the session's lock (`store.mutate`); each write bumps `rev` and emits a `change` event, which the SSE stream relays.
- The data dir is created owner-only (`0o700`) on first write.
- A file whose content names another id (`MisfiledSession`) is never read as either session; an unreadable file is logged and skipped, so one bad file hides only itself.
- Sessions are never deleted; closing sets `status: "closed"`, `outcome` and `closedAt`.
- Fields: identity (`id`, `title`, `project`, `worktree`, `branch`, `baseBranch`, `worker`, `conductor`), state (`status`, `outcome`, timestamps, `lastActivityAt`), counters (`rev`, `seq`, `humanSeq`, `agentSeq`), `spec` (versions `{v, text, by, at, round, note}`), `rounds` (`{n, state, …}`), `submissions` and `nextSubmission`. `openSession` in `src/sessions.js` writes the full initial shape.
- `branch` and `baseBranch` are copied from cc's worktree row when the session opens; a worktree with no base branch is refused.
- At most one session that is not closed per worktree: `openSession` checks under the `create` lock.
- The operator log (`<data dir>/logs/cc.log`, JSON lines, rotated at `LOG_MAX_BYTES`) records cc outages and recoveries (`src/core/ccFetch.js`).

## Migrations

`start()` runs `migrateSessions()` before listening: `migrateStore(STEPS)` (`src/core/migrate.js`) applies every step, in order, to every stored session under its lock, and writes only a session a step changed. Steps must self-check so a second run is a no-op. An unreadable file is logged and left untouched; an unconfigured store is a no-op. Add a step to `STEPS` whenever the stored shape changes; application code reads the current shape only.

## Git reads

The plugin never runs git locally and never writes the checkout, the working tree or git (`tests/readOnly.test.js`).

- Every git command runs through cc's `POST /api/exec` on the project's system (`src/core/exec.js`, `src/core/git.js`), with git's location and trace variables unset first, so an inherited `GIT_DIR`, `GIT_INDEX_FILE`, alternate or `GIT_TRACE*` target never redirects a read or turns it into a write.
- Every git command also runs with `BASE_ARGS` (`src/core/git.js`): fsmonitor off (no daemon writing into `.git`), `core.splitIndex=false` (a private index write never creates a `sharedindex.*` in the real git dir) and `core.hooksPath=/dev/null` (no hook runs, e.g. `post-index-change` when the private index is written). Clean/smudge filter drivers still run on working-tree paths.
- The checkout is found from cc's data alone (`lookupCheckout`: `/api/projects/:name/location`, `/api/projects/:p/worktrees`); a worktree cc no longer lists is `CHECKOUT_GONE`.
- **Snapshot** (`buildSessionSnapshot`): two exec calls whatever the views hold.
  1. *Scan:* computes the merge base of the base branch and HEAD (none: `BASE_UNKNOWN`), copies the index into a private temp dir (`ct-index-…` under the system's `TMPDIR`; a split index is made whole there first, in a shadow git dir holding copies of `HEAD` and the `sharedindex.*` files, because git freshens the mtime of the shared index of every split index it reads; only regular files are copied and no link is followed: a FIFO or symlink among the `sharedindex.*` files is skipped, and an index that is not a regular file, or a split index (a `sharedindex.*` entry beside it, or a `link` extension in it) that the regular shared index files cannot make whole, none at all included, refuses `INDEX_UNREADABLE`), and writes the staged (HEAD → index), unstaged (index → working tree) and whole (merge base → working tree) diffs, the untracked list and the commits of merge-base..HEAD.
  2. *Finish:* in the private index, restages the paths the index dropped (deleted in the whole diff, not deleted in the unstaged one) that the working tree still has, whether untracked or ignored (they show once in Whole, against the merge base; a `git rm` path stays deleted), diffs untracked files against nothing, reads prefetched working-tree files, and removes the private dir on exit.
- Untracked files past `MAX_UNTRACKED_FILES`, files past `MAX_FILE_BYTES` and an output past `MAX_DIFF_BYTES` (`src/core/git.js`) are listed as too large, or refused `DIFF_TOO_LARGE`.
- **Sides:** old and index sides are read as blobs by the ids in each file's `--full-index` header; a working-tree side is read from the file.
- **Commits:** a drill-down diffs the commit against its parent (the empty tree for a root) and reads both sides as blobs.
- A request builds at most one snapshot (`sessionEnv` memoises it); nothing is cached across requests.
- Git timeout: `CODE_TOGETHER_GIT_TIMEOUT_MS` (capped by `EXEC_MAX_TIMEOUT_MS`); cc call timeout `CODE_TOGETHER_CC_TIMEOUT_MS`; cc retry back-off `CODE_TOGETHER_CC_RETRY_MS` (`src/core/cc.js`, `src/core/ccFetch.js`).

## Frontend

```
frontend/src/
  App.tsx, main.tsx          the list or the session, by route; the Toaster follows the theme
  features/sessions/         SessionList, turn chip wording
  features/session/          SessionView (header, spec panel/tab, tabs), ViewPane, FileList, CommitList, SpecPanel
  lib/                       route.ts, endpoints.ts (one function per route), openLink.ts, types.ts
  state/session.ts           useSessions, useSessionDetail (SSE + polling), useCommitFiles
  core/                      copied from code-review (below)
  components/ui/             shadcn-style primitives
```

- Data goes through the core resource cache (`core/state/resource.ts`): one entry per key, shared by every hook, invalidated by SSE events a spec `matches`.
- A file's diff is cached by session, view, commit and path, and refetched when its `sig` in the view's listing moves (`core/state/diffResource.ts`); unchanged context is fetched on demand through `/file` (`core/state/fileDiff.ts`).
- The UI makes relative requests only (`api/...`): a root-relative URL would reach cc, not the plugin.

## The copied core

`src/core/` and `frontend/src/core/` hold files copied from the code-review plugin. Each starts with `// Copied from code-review <path>; adapted: <what changed | none>` (CSS uses `/* … */`). Files outside these folders are code-together's own.

- Change a core file only to adapt it, and update its `adapted:` list in the same edit.
- A frontend copy whose `@/…` imports now resolve inside `core/` says so in its header: `imports point into core/`.
- `frontend/src/core/lib/refusals.ts` is the copy that holds the UI's wording for refusal codes.
- The UI shell outside `core/` (`index.html`, `public/theme-init.js`, `vite.config.ts`, `vitest.config.ts`, `tsconfig.json`, `components/ui/`) also comes from code-review, without headers (`components/ui/` imports `@/core/lib/utils`); `theme-init.js` must stay in `public/` to be served as-is.

## Tests

- `npm test`: `tsc -p frontend`, then `node --test "tests/*.test.js"`, then `vitest run --config frontend/vitest.config.ts`.
- Backend tests run against temp git repos (`tests/_git.js`), a temp store (`tests/_store.js`) and a fake cc (`tests/_fakeCc.js`: location, worktrees, instances, and `/api/exec` running commands locally). `tests/_world.js` builds the standard world: project `app`, worktree `pair` on branch `pair` from `main`, worker session `w1` there and conductor `c1`.
- `tests/_schema.js` validates MCP json output against the manifest's `outputSchema`.
- UI tests stub `fetch` (`core/test/stubFetch.ts`), the EventSource (`core/test/fakeEventSource.ts`) and the cc bridge (`core/test/fakeBridge.ts`); `core/test/setup.ts` resets module state after each test.
- `frontend/src/App.test.tsx` also holds source-text guards: no raw-markup escape hatch, prismjs only behind `core/lib/highlight/prism.ts`, `localStorage` only in `core/lib/storage.ts`, no root-relative fetch, colours only from tokens, no theme toggle.

## Visual harness

`harness/playwright/` drives the built UI through the shared code-playwright browser (`resolve.mjs` finds it under `$CC_PROJECTS_ROOT/.plugins/code-playwright`).

- `seed.mjs` builds `tests/_world.js` with a dirty `pair` worktree (two branch commits, a staged change, unstaged edits, an untracked file), boots `server.js` with `bootServer` against the temp store, the fake cc and `PROJECTS_ROOT: ''`, and opens one session over MCP. A second session (`LONG`) has max-length unbroken project, worktree, branch, title and commit-subject names.
- `snap.mjs` screenshots the list, every tab, the phone Spec tab, a file, the commit drill-down and the embedded Open in editor link, in light and dark at 1280×800 and 390×844, into `harness/playwright/out/` (gitignored). It then loads the `LONG` session and the list at 1280×800, 1024×768, 900×700, 390×844, 320×568 and 390×200 (`long-*.png`) and fails on page overflow, a header text overlapping the round chip or past the edge, a tab list past the edge, or a short viewport whose page cannot scroll. Any console error or failed response other than cc's two host files also fails the run.
- Run: `npm run prepare && CC_PROJECTS_ROOT=<projects root> node harness/playwright/snap.mjs`.
