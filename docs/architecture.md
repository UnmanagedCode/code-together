# Architecture

## Components

| Module | Owns |
|---|---|
| `server.js` | `createApp({distDir})`: `/health`, the `/api` router, the built UI (`frontend/dist`) with the CSP header; `start()`: runs the migrations, then listens on `127.0.0.1` |
| `src/routes.js` | the REST routes, the `/events` SSE stream, `POST /mcp`; refusal → HTTP status |
| `src/actors.js` | who acts: the MCP caller's roles (`needCaller`, `needConductor`, `needWorker`, `needAgent`), the human author (`HUMAN`), `needNotClosed`, the change counters (`bump`) |
| `src/sessions.js` | the session record: open, list, close; the summary (`summaryOf`) and whose turn it is (`turnOf`) |
| `src/detail.js` | the read models over one snapshot: the session detail (`getSession`) and a round (`getRound`) |
| `src/views.js` | the three views and the commit drill-down: `buildSessionSnapshot`, `sessionEnv`, the read and write paths (`viewSession`, `inSession`), `sessionDiff`, `sessionFile` |
| `src/spec.js` | spec versions: validation (`checkSpec`), the current one (`currentSpec`), one with its diff (`specView`, `getSpecVersion`), writes (`updateSpec`) |
| `src/lineDiff.js` | `lineDiff`: the line diff of spec versions and of proposed → yours edits (pure) |
| `src/rounds.js` | the round machine: the current round, a round's proposals in place order, `ready_round` (`readyRound`), the live attribution of a round in review (`liveRound`), the unproposed hunks |
| `src/proposals.js` | `propose`, verdicts (`setVerdict`), the derived state (`proposalState`) |
| `src/attribution.js` | regions (`regionsOf`), finding a file's regions again (`locateRegions`), attributing live hunks (`attribute`) (pure) |
| `src/threads.js` | threads: opening one on an anchor (`startThread`), replies (`reply`), status (`setThreadStatus`), the API view (`threadView`), counts and the round's threads |
| `src/core/follow.js` | following threads: anchors with their context (`placeOn`), the linear locator (`fileLocator`), `followThreads` (working tree), `followSpec` (spec versions) |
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
- Fields: identity (`id`, `title`, `project`, `worktree`, `branch`, `baseBranch`, `worker`, `conductor`), state (`status`, `outcome`, timestamps, `lastActivityAt`), counters (`rev`, `seq`, `humanSeq`, `agentSeq`), `spec` (versions `{v, text, by, at, round, note}`, appended only), `rounds` (`{n, state, openedAt, readyAt, …, record}`), `proposals` and `nextProposal`, `threads` and `nextThread`, `submissions` and `nextSubmission`. `openSession` in `src/sessions.js` writes the full initial shape.
- A proposal: `{id, round, title, why, specRef, proposedBy, seq, createdAt, hunks, regions, verdict, outcome}`. `hunks` are FileHunks (`docs/protocol.md`); `regions` is null until `ready_round`, then one per hunk: `{hunkId, file, kind: "lines", anchor}` (a core `makeAnchor` over the hunk's working-tree lines: `startLine`, `endLine`, `lines`, `linesHash`, `ctxBefore`/`ctxAfter` hashes) or `{hunkId, file, kind: "file", fileHunkId}`. `verdict` is `{value, seq, at}` or null; `outcome` stays null until the worker stages or commits (a later card).
- A thread: `{id, anchor, status, outdated, openedBy, createdAt, statusSeq, messages}`. A `lines` anchor is `{kind, file, round, startLine, endLine, lines, linesHash, ctxBefore, ctxAfter, drifted}` and a `spec` anchor is the same with `version` in place of `file` and `round`. `ctxBefore`/`ctxAfter` are up to `CONTEXT_LINES` lines of context, stored as text and not as hashes, so that a follow can find them linearly (`placeOn`). A message is `{id, author, body, at, seq, round}`. Threads are never deleted.
- `bump(session, author)` advances `seq` (and `humanSeq` for the human, else `agentSeq`) on every spec version, proposal list, round transition, verdict, thread message, status change and close.
- `branch` and `baseBranch` are copied from cc's worktree row when the session opens; a worktree with no base branch is refused.
- At most one session that is not closed per worktree: `openSession` checks under the `create` lock.
- The operator log (`<data dir>/logs/cc.log`, JSON lines, rotated at `LOG_MAX_BYTES`) records cc outages and recoveries (`src/core/ccFetch.js`).

## Migrations

`start()` runs `migrateSessions()` before listening: `migrateStore(STEPS)` (`src/core/migrate.js`) applies every step, in order, to every stored session under its lock, and writes only a session a step changed. Steps must self-check so a second run is a no-op. An unreadable file is logged and left untouched; an unconfigured store is a no-op. Add a step to `STEPS` whenever the stored shape changes; application code reads the current shape only. The steps fill `proposals: []`, `nextProposal: 1`, each round's `record: null`, and `threads: []`, `nextThread: 1`.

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
- A request builds at most one snapshot (`sessionEnv` memoises it); nothing is cached across requests. `viewSession` (read, lock-free) and `inSession` (write, under the session's lock via `store.mutate`) take a `prefetch(session)` naming the working-tree files the snapshot reads in its second call: the files holding a `lines` region of a round in review (`regionFiles`), or for `ready_round` the files of the proposals' text hunks; `sessionEnv` appends the files of the line threads that are not outdated (`threadFiles`), after those, so that the prefetch's byte total goes to attribution first. `snap.worktreeLines(path)` reads one (prefetched, else lazily).
- Git timeout: `CODE_TOGETHER_GIT_TIMEOUT_MS` (capped by `EXEC_MAX_TIMEOUT_MS`); cc call timeout `CODE_TOGETHER_CC_TIMEOUT_MS`; cc retry back-off `CODE_TOGETHER_CC_RETRY_MS` (`src/core/cc.js`, `src/core/ccFetch.js`).

## Rounds

- `open_session` opens round 1 `drafting`. `propose` (drafting only) replaces the round's proposals; `ready_round` moves it to `review`, re-reading each proposal's hunks from the live Round view (same ids) and recording its regions on the working tree (`regionsOf`). A later card moves a round from `review` to `submitted` and opens the next.
- While a round is in review every working-tree change is read as the user's: the worker's turn has ended.
- Verdicts are written in review on the current round only.

## Attribution

`attribute` (`src/attribution.js`, pure) runs on every read of a round in review (`liveRound`, `src/rounds.js`), over the live Round view and the working-tree lines of the region files. Nothing it computes is stored.

- **Which lines it reads** (`regionLines`, `src/rounds.js`): only what the snapshot prefetched in its second exec call (`prefetchedLines`, `src/views.js`); nothing is read past it. Every limit holds one file alone but the prefetch's byte total, the read's only limit over all its files. A file not read is attributed by file, with the reason as its regions' `byFile` (`BY_FILE`, `src/attribution.js`):
  - `tooLarge`: over `MAX_FILE_BYTES` (`src/core/git.js`; FINISH copies at most the cap plus a byte of each), over `MAX_ATTRIBUTED_LINES` lines (`src/rounds.js`), or past its locating budget (below);
  - `readLimit`: it fits the cap, but the prefetch's byte total (a third of `MAX_DIFF_BYTES`) was spent on the files before it.
  - The prefetch answers only "not read" (`L`). The snapshot tells the two apart: a skip with nothing read before it is the file's own size (or a failed read); a skip after a read is measured with one `sizes` call (`skipped`, in `buildSessionSnapshot`).
  - `ready_round` (`readyLines`) reads a `readLimit` file on its own, held to `MAX_ATTRIBUTED_LINES`, so a `file` region it records for a text hunk always means `tooLarge`.
- **Cost:** per file, one linear pass (normalised lines, where each line text occurs, prefix hashes over per-line hashes), then work charged to the file's own **locating budget** (`locateBudget`, `MAX_LOCATE_STEPS`, one per file: `attribute`'s `budgetFor`; a step is about one memoised lookup, a context block's `linesHash` `SHA_STEPS`, `CELLS_PER_STEP` lineDiff cells one): candidate windows probed, context blocks checked (each place hashed once per block length), scan steps, open-side alignments and edit rows. A file whose locating would pass its budget is attributed by file (`tooLarge`); the other files of the read keep theirs. Measured on `attribute` over real `git diff` output: 5,000 identical 10-line records changed alike (0.5 MB, 5,000 proposals) in about 30 ms; 300k short lines with 200 regions of distinct lengths 7…206 in about 30 ms; a spent budget about 0.25–0.5 s.
- **Region** (`regionsOf`): a text hunk covers its new-side lines `newStart … newStart+newLines−1`, context included (`newLines` 0: the zero-width place after line `newStart`). A file-level hunk, or a hunk whose file the working tree lacks (a deleted file) or was not read, is a `file` region that follows `fileHunkId`.
- **Locating a file's `lines` regions** (`locateRegions`, all of one file together):
  1. **exact:** a region's candidate windows are the occurrences of its rarest line whose window hash (O(1) from the prefix hashes) is its text's, one list per distinct region text; a window is confirmed line by line (trailing whitespace ignored) when taken. Searching outward from its recorded place, a region takes the nearest free window with both its context blocks beside it, else the nearest free one; two as near on either side: none. Regions take theirs best first (full context, then nearer); two equally good over the same lines: neither. A window that is not the recorded place, or lacks its context, loses to a strictly nearer placement by context (step 2) whose gap is about the recorded length (`aboutAsLong`: at least one line, within half the recorded length of it): the region edited in place. A gap closed up behind a block moved away, or far shorter or longer, never beats an exact match → else `unchanged`;
  2. **by context:** the gap between its `ctxBefore` and `ctxAfter` blocks (`CONTEXT_LINES` lines each, from core `anchor.js`), at most `4·len + MAX_REGION_GROWTH` lines, none included and overlapping no placed region → `edited` (a gap equal to its recorded lines → `unchanged`). Before-blocks are looked for outward from the recorded place; the first with an after-block ends at the after-block leaving a gap nearest the recorded length (two equally near: no end from there); two starts as near on either side: `lost`. A block cut short by the file's edge is found like any other. An empty recorded block is an open side: the region starts (ends) at the file's edge, then gives up the lines before (after) its recorded first (last) line, placed as late (early) as a longest alignment allows (`leadingAdded`), so lines added past the edge stay out even when they repeat that line. When the user changed or deleted that first (last) line itself, the lines next to it stay in the region and its edit rows. A region open on **both** sides held the whole file: it skips step 1 and the trimming and is the whole file, with no length bound, `unchanged` only while the file is its recorded lines (one hunk covers such a file, so any line added there is in the region's edit rows);
  3. else, or the file is gone → `lost`.
- **A `file` region** (file-level hunk or deleted file): `unchanged` while the view still has `fileHunkId` in that file, `edited` while the file is in the view with other hunks, else `lost`.
- **Attributed by file** (`byFile` set: the file was not read now, or passed its budget, with that reason; a `file` region recorded for a text hunk of a file still there is one, `tooLarge`): `lost` when the file left the view; `unchanged` while its own hunk is live and every live hunk of the file is a frozen proposal hunk; else `edited`. It holds every hunk of its file that no frozen id claims, so two proposals in one such file are entangled by any user edit there.
- **A proposal** is `lost` if any region is, else `edited` if any is, else `unchanged`.
- **Live hunks** (`changedLines`): a live hunk belongs to every located `lines` region one of its changed lines falls in: an added line at its new-side number, a deleted line at the number of the new-side line after it (a deletion counts up to `endLine + 1`). In none: to the proposal whose frozen hunk has its id, else to every found file-level region of its file. A located region outranks a frozen id because core `diff.js` numbers identical changes in a file by occurrence: once the user edits the first of two identical changes, the second takes the first's id. A hunk in two or more proposals entangles them (`entangledWith`); a hunk in none is a user change.
- **Edit rows:** `lineDiff(region's recorded lines, its lines now)`, renumbered as file lines.
- **Limits:** git's `-U3` merges changes within six lines into one hunk, so a user edit next to a proposal's change joins that proposal's live hunk (and is staged or reverted with it), a line added past the file's edge next to a region open on one side included: the region and its edit rows leave it out, its hunk does not; context lines repeated nearby can make a region `lost`; an in-place edit shrinking a region by more than half, with an exact copy of its lines elsewhere, finds the copy.

## Threads

- **Opening** (`startThread`, under the lock): a `lines` anchor is placed on the working-tree lines as the snapshot reads them (`placeOn`). The file must be listed, and not deleted, by Round or Whole worktree; Staged's new side is the index, so its lines are not the working tree's. A `spec` anchor is placed on the current version only. The first message is the thread's opening.
- **Following:**
  - Every snapshot runs `followThreads` (`sessionEnv`) before anything reads the session, on the read path and the write path alike. `reply` and `setThreadStatus` take a snapshot only to follow (`followFirst`, when a line thread is live) and swallow a refusal from it, so a checkout that can't be read never fails them. Each `lines` thread that is not outdated is looked for in its file as the snapshot prefetched it, whether or not the file is in any diff.
  - `updateSpec` runs `followSpec` over the new version's lines.
  - Located with core `locate`'s `reanchor` rules: exact lines (best context, then nearest the recorded place, then first), else the gap between unique `ctxBefore`/`ctxAfter` blocks, 1 … 2·len + 10 lines (`drifted`).
  - Found: the anchor moves there (`lines`, `linesHash` and context re-read; a spec anchor names the new version). Found exactly at its recorded place: nothing is rewritten, and it keeps `drifted`.
  - Not found, or the file is gone: `outdated: {round, seq, at}`. Status, anchor and quote are kept; it is never followed again.
  - Left where it is: a file not read (not asked for, or past the prefetch caps), one over `MAX_FOLLOWED_LINES`, or one whose locating passes `MAX_FOLLOW_STEPS` (the rest of that file's threads; other files still follow).
- **Cost** (`fileLocator`): an anchor still where it was, with its context, costs its own lines and context. Any other lookup builds the file's index once (normalised lines and where each line occurs) and probes the occurrences of the anchor's rarest line, all charged to the file's budget. Pinned by `tests/follow.test.js`: 200 threads moved in a 200k-line file stay linear, and a file of one repeated line is located in steps linear in the file.
- **Persisting a read's follow:** `viewSession` is lock-free. When its snapshot moved or outdated a thread, `persist` re-runs `followThreads` with that snapshot on the stored session under the lock (`store.mutate`), which bumps `rev` and emits a session event. A follow that changes nothing writes nothing, so polling does not loop.
- **Read models:** REST detail carries every thread (`threadView`) and each proposal's `commented`. `get_round` names each proposal's threads and lists the round's (`roundThreads`). `get_session` json carries no threads; the summary's `counts.threads` comes from `threadCounts`.
- **Who:** the human opens, replies, resolves and reopens (REST); the worker and the conductor only reply (MCP `reply`, `needAgent`).

## Frontend

```
frontend/src/
  App.tsx, main.tsx          the list or the session, by route; the Toaster follows the theme
  features/sessions/         SessionList, turn chip wording
  features/session/          SessionView (header, spec panel/tab, tabs), ViewPane (Staged, Whole worktree), FileList, CommitList, SpecPanel
  features/session/SpecSource  the spec as numbered, selectable lines with its threads
  features/round/            RoundPane (the Round tab), ProposalCard, Hunks (static hunks, RowDiff for DiffRows)
  features/threads/          ThreadsPane (the Threads tab), LineThreads (useLineThreads: selection, rails, cards and composer under a grid's rows), ResolveControls
  state/threads.tsx          ThreadsProvider / useThreads: the session's threads and the human's thread writes
  lib/                       route.ts, endpoints.ts (one function per route), openLink.ts, types.ts
  state/session.ts           useSessions, useSessionDetail (SSE + polling), useCommitFiles, useSpecVersion
  core/                      copied from code-review (below)
  components/ui/             shadcn-style primitives
```

- Data goes through the core resource cache (`core/state/resource.ts`): one entry per key, shared by every hook, invalidated by SSE events a spec `matches`.
- A file's diff is cached by session, view, commit and path, and refetched when its `sig` in the view's listing moves (`core/state/diffResource.ts`); unchanged context is fetched on demand through `/file` (`core/state/fileDiff.ts`).
- The UI makes relative requests only (`api/...`): a root-relative URL would reach cc, not the plugin.
- `useSessionDetail` polls (core `usePolling`) every `REVIEW_POLL_MS` while the round is in review, every `IDLE_POLL_MS` otherwise. A write (verdict, spec) reloads the detail when it succeeds; its SSE event would too.
- Round renders hunks without a file fetch: the detail carries every proposal's, user change's and unproposed hunk (`Hunks` builds core diff rows without gaps).
- **Line threads:** every grid of new-side lines (a Whole worktree `FileDiff` outside a commit, a review-time `Hunks`, the spec's `SpecSource`) uses `useLineThreads` (`features/threads/LineThreads.tsx`). It wires the core selection (`core/diff/useLineSelection.ts`, new side only) and rails (`core/lib/ranges.ts`), and renders, under the row of each line, the cards of the threads ending there and then the selection's bar or composer. Outdated threads have no row. `FileDiff` opens the context hiding a thread's lines or the selection (`reveal`, `core/state/fileDiff.ts`), and extends the rendered rows to reach the routed thread.
- **Routed thread:** `thread=` in the route rings every `ThreadCard` of that thread and scrolls it into view. A jump from the Threads tab navigates, then calls `focusOnArrival`, which ties the pending focus to the URL the jump made: the first card of that thread to show at that URL takes keyboard focus, and any other route drops it. Copies with `takesFocus={false}` (the Threads tab's cards, where the jump starts, and the spec list's copies of live spec threads, which Source replaces) still ring, but during a jump leave the focus and the scroll to the card it lands on; a cold link scrolls every copy. A landed card re-applies its scroll whenever anything holding it resizes (a `ResizeObserver` over its ancestors: revealed context, rows extended above it, a panel switching), until the user scrolls, touches, presses a pointer or key, or `SETTLE_MS` pass (`core/threads/ThreadCard.tsx`). `FileDiff` lists the file's outdated threads above its lines.
- Thread writes (`useThreads`) reload the detail when they succeed and toast the refusal otherwise; unsent composer and reply text lives in the draft store (`core/state/drafts.ts`).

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
- `tests/_pair.js` drives the pairing flow over MCP: `openPair`, `roundHunks`, the standard draft on a 40-line `a.js` (`world40`, `draft`) and a round readied with four proposals (`reviewRound`). Tests play the user by writing worktree files directly.
- `tests/attribution.test.js` builds its hunks with real `git diff` runs on a temp repo (base → draft, base → now), then calls `attribute` on the stored shapes.
- UI tests stub `fetch` (`core/test/stubFetch.ts`), the EventSource (`core/test/fakeEventSource.ts`) and the cc bridge (`core/test/fakeBridge.ts`); `core/test/setup.ts` resets module state after each test.
- `tests/follow.test.js` pins the locator (parity with core `locate` over random cases, linear cost) and `followThreads`/`followSpec`; `tests/threads.test.js` the thread service, routes-free; `frontend/src/features/threads/Threads.test.tsx` the thread UI (anchors posted from each surface, reply, resolve, outdated, Threads tab, closed session).
- `frontend/src/App.test.tsx` also holds source-text guards: no raw-markup escape hatch, prismjs only behind `core/lib/highlight/prism.ts`, `localStorage` only in `core/lib/storage.ts`, no root-relative fetch, colours only from tokens, no theme toggle.

## Visual harness

`harness/playwright/` drives the built UI through the shared code-playwright browser (`resolve.mjs` finds it under `$CC_PROJECTS_ROOT/.plugins/code-playwright`).

- `seed.mjs` builds `tests/_world.js` with a dirty `pair` worktree (two branch commits, a staged change, the worker's unstaged draft, an untracked file), boots `server.js` with `bootServer` against the temp store, the fake cc and `PROJECTS_ROOT: ''`, and opens one session over MCP. Its round is in review: the worker wrote spec v2, proposed six changes and readied the round, then the seed edits the files as the user would (inside one proposal, across the two `src/serve.js` ones, over the lines around the port test's, and `README.md` outside them all). A second session, on worktree `draft`, is drafting with one proposal and one unproposed hunk. A third (`LONG`) has max-length unbroken project, worktree, branch, title and commit-subject names, and a readied card with the long title. Threads: on the pair session, a line thread the worker replied to, one the user's later edit re-anchors, one it outdates, a spec thread, one the worker's spec v3 outdates, a proposal thread with a reply and a resolved session thread; on `LONG`, a line thread on its deep path and a session thread, both with max-length unbroken bodies.
- `snap.mjs` screenshots the list, the Round tab in review, each card state (`card-edited`, `card-entangled`, `card-lost`), the user's changes, the spec's changes, a commented card, the spec's Source with a composer, the Threads tab (open, resolved) and the outdated card, a routed line thread and a line composer in Whole worktree, the drafting Round, Staged, Whole worktree, the phone Spec tab, a file and the commit drill-down, in light and dark at 1280×800 and 390×844, into `harness/playwright/out/` (gitignored); then, embedded (a stand-in bridge), the Open in editor links and the reject-edited confirm. It then loads the `LONG` session (Whole worktree, Round, Threads and its deep file with a line thread) and the list at 1280×800, 1024×768, 900×700, 390×844, 320×568 and 390×200 (`long-*.png`) and fails on page overflow, a card past the edge, a header text overlapping the round chip or past the edge, a tab list past the edge or a tab clipped by it, a thread card's header past the card, a jump's focus not on its card (every theme and size), a keyboard jump at a short desktop height (1024×260, 1280×260, 1024×400) whose focused card is out of view once the layout settles, or a short viewport whose page cannot scroll. Any console error or failed response other than cc's two host files also fails the run.
- Run: `npm run prepare && CC_PROJECTS_ROOT=<projects root> node harness/playwright/snap.mjs`.
