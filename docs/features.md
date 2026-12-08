# Features

## Session list

- Title, `project/worktree`, round number, last activity, and a turn chip: **Worker drafting**, **Your turn**, **Sending**, **Finishing**, or **Closed · landed / abandoned**.
- Open sessions first, then by latest activity. **Show closed** adds the closed ones.
- Empty state: "No pairing sessions. Ask the conductor to pair on a change."
- A row opens the session (`?session=<id>`).

## Session view

- **Header:** back to the list, "Code Together" (h1), the session title (h2), `project/worktree`, `branch ← baseBranch`, and the chip "Round n · <turn>". On a phone the chip sits under the title. A long title or name is cut with an ellipsis and shown whole in its tooltip; the same holds in the session list.
- **Short viewport** (under 30rem tall): the page scrolls as a whole instead of each pane.
- **Spec:** the current spec version, rendered markdown, read-only.
  - Desktop (≥ 1024 px wide): a pinned panel on the left with its own scroll.
  - Narrower: the first tab, **Spec**.
- **Tabs:** **Round** | **Staged** | **Whole worktree** (Whole on a phone), each with its file count; a tab list wider than the screen scrolls sideways in its own box. The tab is `view` in the route; Round is the default.
  - **Round:** index → working tree, plus untracked files.
  - **Staged:** HEAD → index.
  - **Whole worktree:** merge base of the base branch and HEAD → working tree, plus untracked files.
- **Files:** a list (status letter, path, +/−) beside the open file's diff; on a phone, the list, then the file with a back button. Wide screens open the first file when none is chosen.
- **Diff:** the core diff renderer, read-only: syntax highlighting, word emphasis, Inline / Split (Split when the pane is wide enough), Diff options (Ignore whitespace, Context lines), and expandable unchanged context.
- **Commits (Whole worktree):** "All changes · base → working tree", then each commit of merge-base..HEAD, newest first. Choosing a commit lists that commit's files; its diffs carry the badge "commit <short> · read-only".
- **Open in editor:** on Whole worktree file headers (not in a commit, not for a deleted file), only inside cc. It opens the file in the user's editor plugin through cc.
- **Unreadable worktree:** when the checkout cannot be read (removed, base branch unknown, system unreachable, diff too large), the views give way to "Can’t read the worktree" and the reason; the spec stays.
- **Freshness:** a session event (any write to the session) refetches it at once; an open session is also refetched every `IDLE_POLL_MS` (`frontend/src/state/session.ts`) while the page is visible, and on focus. An open file refetches when its `sig` in the view's listing moves.

## MCP tools

The manifest (`conductor.plugin.json`) owns each tool's input and output schema; the wire shapes are in [protocol.md](protocol.md#mcp).

| Tool | Who | What |
|---|---|---|
| `open_session` | conductor | Opens a session on `project`/`worktree` for the live `worker` session there, with `spec` as v1 and round 1 `drafting`. Optional `title`; default: the spec's first non-blank line, without leading `#`. At most one session that is not closed per worktree. |
| `get_session` | any | The session summary, the current spec, and each view's files and hunk count (Whole worktree also its commits), or `viewError`. |
| `close_session` | conductor | Closes the session with `outcome` `landed` or `abandoned`. |

Text format renders the same facts as lines for an agent to read (`src/render.js`).
