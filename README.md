# code-together

A code-conductor (cc) plugin for pair-programming with an agent on a small code change.

## What it does

1. You shape a spec in chat with the conductor.
2. The conductor creates a dedicated worktree and a worker, and opens a **session** on it (`open_session`).
3. The worker proposes changes into the working tree, uncommitted, each with a **where** and a **why**.
4. You approve (the worker stages approved changes when the round is submitted), edit in place, reject or comment, and may reshape the pinned spec.
5. Each round you choose **Continue** (keep staged) or **Commit**.
6. The conductor relays every round and closes the session (`close_session`).

Views: **Round** (index → working tree), **Staged** (HEAD → index), **Whole worktree** (merge base → working tree, with a read-only drill-down into each branch commit).

The plugin itself never writes git or the working tree; all git writes are done by the worker.

## Status and known limitations

- What exists: sessions (open, list, read, close), the three live views, the commit drill-down, the read-only spec (its first version), the session list and session view UI, and the MCP tools `open_session`, `get_session` and `close_session`.
- Not built: proposals, verdicts, rounds beyond the first, spec editing, threads, submission and finishing. A session stays in round 1 `drafting`; the UI has no Submit or Finish.
- The Round tab shows the raw unstaged diff (index → working tree, plus untracked files).
- Open in editor links render only inside cc (they need the cc bridge) and only on Whole worktree file headers.

## Quick start

```bash
npm install          # also builds the UI (`prepare`: vite build into frontend/dist)
npm test             # typecheck + backend tests (node --test) + UI tests (vitest)
node harness/playwright/snap.mjs   # screenshots into harness/playwright/out/ (needs CC_PROJECTS_ROOT and a built UI)
```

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
src/                 sessions, views, routes, MCP tools, text rendering, links, migrations
src/core/            files copied from the code-review plugin (see docs/architecture.md)
frontend/src/        App, features (session list, session view), lib, state
frontend/src/core/   UI files copied from code-review: diff renderer, resource cache, SSE client
tests/               backend tests and their fixtures (_fakeCc, _git, _world, _store, _schema)
harness/playwright/  visual harness: seed.mjs, snap.mjs
```

## Docs

- [docs/features.md](docs/features.md): the UI and the MCP tools, as a user meets them.
- [docs/protocol.md](docs/protocol.md): REST routes, the event stream, the MCP envelope and tools, refusal codes, UI routes and links.
- [docs/architecture.md](docs/architecture.md): components, the git snapshot, on-disk state, migrations, the copied core, tests and the harness.

See `CONVENTIONS.md` for project conventions.
