# code-together

A code-conductor (cc) plugin for pair-programming with an agent on a small code change.

## What it does

1. You shape a spec in chat with the conductor.
2. The conductor creates a dedicated worktree and a worker, and opens a **session** on it (`open_session`).
3. The worker drafts changes into the working tree, uncommitted, and proposes them, each with a **where** and a **why**; then it ends its turn.
4. You approve (the worker stages approved changes when the round is submitted) or reject each proposal, edit the files directly in your own editor (code-together recognises your edits: inside a proposal, outside every one), and may reshape the pinned spec; ask the worker in chat for a change and it reopens the round to drafting (`reopen_round`), keeping your verdicts on what comes back unchanged.
5. You **Submit round**, choosing **Continue** (keep staged) or **Commit**. A round of verdicts, edits and comments on code lines goes straight to the worker; one carrying your spec change, a note, or a new comment on the spec, a proposal or the session is held for the conductor, who settles it with you in chat and releases it (`release_round`). The worker stages, reverts and commits through git (`git apply` of each proposal's patch) and reports it (`mark_staged`, `mark_committed`).
6. **Finish session** submits the last round; when the worker is done, the conductor lands the worktree and closes the session (`close_session`).

Views: **Round** (the round's proposals over index → working tree, and your own changes outside them), **Staged** (HEAD → index), **Whole worktree** (merge base → working tree, with a read-only drill-down into each branch commit), **Threads** (conversations on working-tree lines, spec lines, a proposal or the session; the worker and conductor answer with `reply`), **History** (each submitted round as it was frozen).

The conductor learns the flow from the opt-in convention `conventions/conductor-together.md`; the worker from the skill `skills/pair-session/SKILL.md`.

The plugin itself never writes git or the working tree; all git writes are done by the worker.

## Known limitations

- **`caller` is unauthenticated.** The MCP envelope's `caller` (and so who counts as the conductor or the worker) is whatever the local request says: the backend listens on loopback, and any local process can pose as the conductor or the worker.
- **Requires a cc with `POST /api/exec` and the project location route** (`/api/projects/:name/location`); every git read runs through them.
- **Each System** (where a project lives) needs git ≥ 2.17, the POSIX sh tools the scripts use, and a `TMPDIR` that is an existing absolute directory outside the checkout and its git dir.
- **Filter drivers run.** Working-tree reads, and the `hash-object` that restages a path the index dropped, run the clean/smudge filter drivers the repo configures. Hooks never run (`core.hooksPath=/dev/null` on every git call), and `--no-ext-diff` and `--no-textconv` keep external diff and textconv drivers off.
- **Staged and the commit drill-down are read-only views**: staging, reverting and committing are the worker's, done when a submitted round asks for them.
- **Delivery is recorded by the page that sent it**: a prompt sent while that page closes stays pending, and **Re-send** could then deliver it twice (the banner warns).
- **Comments written while the worker works are sent by the page you wrote them in**: with two pages open, two sent in the same instant may reach the worker out of order. Outside cc they can't be sent at once and ride your next submission.
- **Edits made while the worker is drafting are read as the worker's**: only a round in review attributes working-tree changes to you.
- **A round with a pending, failed or held submission can't be reopened** (Re-send or release it first); after a reopen your review-time edits are part of the worker's draft, and a file too large to diff or a rename- or mode-only change comes back without its verdict even when unchanged.
- **An edit that destroys a proposal's surrounding lines makes it `lost`**: it can be rejected or left without a verdict, not approved.
- **`-U3` hunks can merge nearby edits into one unit**: your edit within a few lines of a proposed change joins that proposal's live hunk.
- **Large files are attributed by file, not by line**: a region file over `MAX_FILE_BYTES` (`src/core/git.js`) or `MAX_ATTRIBUTED_LINES` (`src/rounds.js`), or past its locating budget `MAX_LOCATE_STEPS` (`src/attribution.js`), each per file, or one past the read's byte total over the round's files, follows its hunk id, every edit in it belongs to its proposals, and its card reads edited with no proposed → yours comparison, saying why.
- **Threads in very large files stay put**: a line thread is not followed in a file the snapshot did not read, one over `MAX_FOLLOWED_LINES`, or one past its `MAX_FOLLOW_STEPS` budget (`src/core/follow.js`); it keeps its last place until the file is followable again. A thread whose lines can't be found goes outdated and stays outdated.
- **Working-tree edits show by polling** (`REVIEW_POLL_MS` in review, else `IDLE_POLL_MS`, `frontend/src/state/session.ts`): an edit in the worktree emits no event.
- **Open in editor** renders only inside cc (it needs the cc bridge).
- **Add to prompt** renders only inside cc, and cc holds one chip per session: a new one replaces the pending one.
- **A fresh worktree of this repo needs `npm install`, never `npm ci`.** Dependencies and the built UI are not tracked, and `package-lock.json` is gitignored by design and must never be committed, so `npm ci` (which requires a lockfile) fails.

## Quick start

```bash
npm install          # also builds the UI (`prepare`: vite build into frontend/dist)
npm test             # typecheck + backend tests (node --test) + UI tests (vitest)
node harness/playwright/snap.mjs   # screenshots into harness/playwright/out/ (needs CC_PROJECTS_ROOT and a built UI)
```

Merging a worktree into the main checkout runs `.code-conductor/post-worktree-merge.sh`, which runs `npm install` there (also builds `frontend/dist`); it does not restart the plugin, so restart it afterwards to go live.

cc starts the backend with `npm start` and sets `CONDUCTOR_PLUGIN_DATA_DIR` and `CONDUCTOR_URL`. Standalone, the backend listens on `127.0.0.1` at `PORT` or `DEFAULT_PORT` (`server.js`); `npm run dev` serves the UI with Vite and proxies `/api` to it.

## Stack

- Backend: Node (ESM) + Express; no database: one JSON file per session under the plugin data dir.
- Git: every read runs through cc's `/api/exec` on the project's system; the plugin never runs git locally.
- Frontend: React 19, Vite, Tailwind v4, shadcn-style components (`frontend/src/components/ui`).
- Tests: `node --test` (backend, against a fake cc and temp repos) and vitest + happy-dom (UI).

## Layout

```
server.js            HTTP entry: /health, /api, the built UI; migrates the store, then listens
conductor.plugin.json  cc manifest: frontend, backend, MCP tools and their schemas
src/                 sessions, spec, rounds, proposals, attribution, threads, submissions, the round prompt, patches, the worker's reports, views, routes, MCP tools, text rendering, links, migrations
src/core/            files copied from the code-review plugin (see docs/architecture.md)
frontend/src/        App, features (session list, session view, round, threads, submit, history), lib, state
frontend/src/core/   UI files copied from code-review: diff renderer, resource cache, SSE client
tests/               backend tests and their fixtures (_fakeCc, _git, _world, _store, _schema)
conventions/         the conductor's opt-in pairing convention (cc loads it from the manifest)
skills/              the worker's pair-session skill
harness/playwright/  visual and interaction harness: seed.mjs, snap.mjs, golden.mjs, spec-window.mjs, spec-pane.mjs
```

## Docs

- [docs/features.md](docs/features.md): the UI and the MCP tools, as a user meets them.
- [docs/protocol.md](docs/protocol.md): REST routes, the event stream, the MCP envelope and tools, refusal codes, UI routes and links.
- [docs/architecture.md](docs/architecture.md): components, the git snapshot, on-disk state, migrations, the copied core, tests and the harness.

See `CONVENTIONS.md` for project conventions.
