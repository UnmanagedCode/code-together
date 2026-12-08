# Features

## Session list

- Title, `project/worktree`, round number, last activity, and a turn chip: **Worker drafting**, **Your turn**, **Sending**, **Finishing**, or **Closed · landed / abandoned**.
- Open sessions first, then by latest activity. **Show closed** adds the closed ones.
- Empty state: "No pairing sessions. Ask the conductor to pair on a change."
- A row opens the session (`?session=<id>`).

## Session view

- **Header:** back to the list, "Code Together" (h1), the session title (h2), `project/worktree`, `branch ← baseBranch`, and the chip "Round n · <turn>". On a phone the chip sits under the title. A long title or name is cut with an ellipsis and shown whole in its tooltip; the same holds in the session list.
- **Short viewport** (under 30rem tall): the page scrolls as a whole instead of each pane.
- **Spec:** rendered markdown.
  - Desktop (≥ 1024 px wide): a pinned panel on the left with its own scroll.
  - Narrower: the first tab, **Spec**.
  - **Spec version** picker: any version; the byline names who wrote it (you, the worker, the conductor) and its note.
  - **Changes since v(n−1)**: the version as a line diff from the one before (from v2 on).
  - **Source**: the version as numbered lines. On the current version its spec threads sit under their last line, and its lines can be selected to comment on (below); a past version's source is read-only.
  - **Spec threads** (current version): listed under the rendered spec; under Source, only the outdated ones are listed, since the others sit on their lines.
  - **Edit** (current version, session not closed): a text box, then **Save as v(n+1)** or **Cancel**. If the spec moved on meanwhile (`SPEC_CONFLICT`), the text box keeps your text and says which version is current; saving again writes your text over it. A save goes against the version you started editing: if the worker or conductor writes a newer one meanwhile, the text box says so as soon as it arrives, and your save is refused once with that notice before a second save replaces it. An unsaved edit is kept while you switch tabs or the window crosses the desktop width, until you save or cancel.
- **Tabs:** **Round** (its proposal count) | **Staged** | **Whole worktree** (Whole on a phone), each file view with its file count | **Threads** (its open thread count); a tab list wider than the screen wraps onto a second line. The tab is `view` in the route; Round is the default.
  - **Round:** the round (below).
  - **Staged:** HEAD → index.
  - **Whole worktree:** merge base of the base branch and HEAD → working tree, plus untracked files. Outside a commit its files show their line threads and take new ones (below).
  - **Threads:** every thread of the session (below).
- **Files (Staged, Whole worktree):** a list (status letter, path, +/−) beside the open file's diff; on a phone, the list, then the file with a back button. Wide screens open the first file when none is chosen.
- **Diff:** the core diff renderer, read-only: syntax highlighting, word emphasis, Inline / Split (Split when the pane is wide enough), Diff options (Ignore whitespace, Context lines), and expandable unchanged context.
- **Commits (Whole worktree):** "All changes · base → working tree", then each commit of merge-base..HEAD, newest first. Choosing a commit lists that commit's files; its diffs carry the badge "commit <short> · read-only".
- **Open in editor:** only inside cc; it opens the file in the user's editor plugin through cc. On Whole worktree file headers (not in a commit, not for a deleted file), on each proposal region in review (at its lines), and on each file of "Your changes outside any proposal" (at the changed lines).
- **Unreadable worktree:** when the checkout cannot be read (removed, base branch unknown, system unreachable, diff too large), the views give way to "Can’t read the worktree" and the reason; the spec stays.
- **Freshness:** a session event (any write to the session) refetches it at once. An open session is also refetched while the page is visible: every `REVIEW_POLL_MS` while its round is in review (edits in your own editor emit no event), every `IDLE_POLL_MS` otherwise (both `frontend/src/state/session.ts`), and on focus or when the page shows again. An open file refetches when its `sig` in the view's listing moves.

## The round

Who may change the working tree depends on the round's state:

| State | The working tree is | The Round tab shows |
|---|---|---|
| `drafting` | the worker's: it writes the draft and proposes it | the banner "Worker is drafting round n — leave the files alone until it is ready."; the proposals so far, read-only (chip **Proposed**); **Not proposed**: live hunks no proposal lists yet |
| `review` (after the worker's `ready_round`) | yours: every change in it is read as your edit | the hint "Edit the files in your own editor; changes show here within seconds."; the proposals to judge; **Your changes outside any proposal** |

Proposals are in file → line order of their first hunk.

### Proposal card

- **Header:** id (`p<n>`), title, and the state chip: **No verdict**, **Approved**, **Rejected** (later **Staged**, **Committed**), with "· your edit" when you edited it; **commented** while a thread on the proposal is open.
- **Where:** each hunk's region (its new-side lines, context included): in review where it is now (`L40–48`, "emptied", or "lines not found"), with **Open in editor**; while drafting the proposed lines.
- **Spec:** the spec item the worker tied it to, if any. **Why:** markdown.
- **Changes:** while drafting the proposed hunks; in review the live hunks attributed to it, so your edits inside it show here. In review they show their line threads under the threads' last lines and take new ones; while drafting they take none.
- **Your edit in `<file>` (proposed → yours):** for each region you edited, the line diff from the worker's lines (as readied) to yours (as now), numbered as file lines.
- **Lost:** "Can’t find this proposal’s lines after your edits…": neither the region nor its surrounding lines can be found. **Approve** is disabled; reject it, or leave it without a verdict for the worker to look again. Its hunks show under your changes.
- **Entangled:** "Your edit joined this with p4: give them the same verdict." One of your edits changed lines in both proposals' regions, so one live hunk belongs to both.
- **Approve** / **Reject** (review only; `aria-pressed` shows the current verdict; pressing it again clears it). While a verdict is being saved both stay focused and focusable but ignore presses (`aria-disabled`).
  - Approve: the worker will stage the region as it is now, your edit included.
  - Reject: the worker will revert the whole region. On an edited proposal a dialog confirms first: "Rejecting reverts this region, including your edit."
  - No verdict: the worker keeps your edit and proposes the region again.
- **Threads on the proposal** follow, then **Comment** (session not closed), which opens a composer for a new one.

### Your changes outside any proposal

Live Round hunks in no proposal's region while the round is in review (new untracked files included), grouped by file, each file with **Open in editor**, and the note "The worker keeps these and proposes them next round." Like a card's changes, they show and take line threads.

### How your edits are attributed

When the worker readies the round, each proposal hunk's working-tree lines (context included) are recorded as its region. On every read:

- the region's lines found unchanged anywhere in the file: **unchanged**;
- else the lines between its surrounding context lines: **edited** (your edit); lines you add before the file's first line or after its last stay out of a region that starts or ends there, unless you also changed that region's first (last) line itself; a region that held the whole file (an added file, say) is the whole file, so every line you add there shows in its edit;
- a proposal's lines you cut and paste elsewhere whole are found where you put them, **unchanged**;
- else, or the file is gone: **lost**;
- a live hunk belongs to every found region one of its changed lines falls in; only a hunk in no found region goes by hunk id (the worker's own hunk id: that proposal's), since ids of identical changes shift when you edit one; the rest are your changes;
- the same change made in several identical places stays with the proposal of each place, whichever of them you edit; an identical copy of a proposal's lines elsewhere does not draw it away from its own lines once you edit them;
- a file too large to attribute by line (over `MAX_FILE_BYTES` or `MAX_ATTRIBUTED_LINES`, or past its locating budget `MAX_LOCATE_STEPS`; each file is held to these alone) is attributed by file, as is one the read could not fit after the round's other files (a third of `MAX_DIFF_BYTES` over all of them): its region shows "whole file", every change in that file is the proposal's (two proposals in it become entangled when you edit there), and once you change anything in that file the card reads "your edit" with the note "Your edit in `<file>` can’t be compared with the proposal:" and the reason, "the file is too large" or "this round’s files are too large to read together". Its hunks still show your edit; a reject still asks first.

The exact rules and their limits are in [architecture.md](architecture.md#attribution).

## Threads

A thread is a conversation that the user opens on one of these places:

| Anchor | Opened from | Its place |
|---|---|---|
| working-tree lines of a file | selected line numbers in Whole worktree (not a commit), or in review on a card's changes or your changes | `src/port.js · L5–L6`; a rail on the gutter, the card under its last line |
| spec lines | selected line numbers in the spec's Source, current version only | `Spec v2 · L9` |
| a proposal | **Comment** on its card | `Proposal p2`; listed on the card |
| the session | **Comment on the session** in the Threads tab | `The session` |

- **Selecting lines:** click a new-side (working-tree or spec) line number, drag or shift-click to extend; keyboard: Enter or Space selects, Shift+↑/↓ extends, `c` comments. A mouse release opens the composer; a tap or key shows a **Comment** / **Clear** bar under the selection. Old-side lines and Staged take no selection. The hint "Click or drag line numbers to comment" shows on commentable diffs (not on touch).
- **Composer:** markdown, a counter up to `MAX_BODY_CHARS` (`src/threads.js`); **Post** or **Cancel**. An unsent draft is kept per anchor while you move around the session.
- **Card:** the status (**open**, **resolved**), **outdated**, **re-anchored** (found again by its surrounding lines after its own lines changed), its place, then each message with its author (you, the worker, the conductor) and round, as markdown. While the session is open: a **Reply** box, then **Resolve** or **Reopen**. Only you resolve or reopen; the worker and the conductor reply through `reply`.
- **Following:** a line thread moves with its lines as the working tree changes, and a spec thread moves with them to each new spec version. When its lines can't be found it goes **outdated**: "Outdated since round n: its lines can’t be found any more. It was on:" and the lines it last sat on. It keeps its status and messages, is never deleted and never moves again, and no diff places it on a row: Whole worktree lists a file's outdated threads above its lines ("Outdated threads on `<file>`"), and the spec lists its own under the spec. A file too large to follow leaves its threads where they were (see [architecture.md](architecture.md#threads)).
- **Threads tab:** **Open** and **Resolved** (each with its count). Each card shows its place as a link, with its lines quoted: a line thread opens Whole worktree on its file (or Round, if only Round lists the file), a spec thread opens the spec's Source, and a proposal thread opens Round. A line thread jumps to Round only in review, when Round shows line threads; a proposal thread only while its proposal is in the Round tab. An outdated line thread opens its file in Whole worktree while Whole lists it, landing on the file's outdated list rather than on a line. An outdated spec thread opens the spec's list. In each case the thread is ringed and scrolled into view (`thread` in the route), and keyboard focus moves to the card it lands on; a link opened cold (the Threads tab's own `view=threads&thread=` included) rings and scrolls without taking focus. A session thread has no place to open, nor has an outdated line thread whose file Whole worktree does not list (no view lists it, or only Round does, e.g. after a staged change is reverted on disk), nor a thread whose place no view shows now.
- **Closed session:** threads are read-only: no reply, resolve, comment or selection.

## MCP tools

The manifest (`conductor.plugin.json`) owns each tool's input and output schema; the wire shapes are in [protocol.md](protocol.md#mcp).

| Tool | Who | What |
|---|---|---|
| `open_session` | conductor | Opens a session on `project`/`worktree` for the live `worker` session there, with `spec` as v1 and round 1 `drafting`. Optional `title`; default: the spec's first non-blank line, without leading `#`. At most one session that is not closed per worktree. |
| `get_session` | any | The session summary, the current spec (with its diff from the version before), and each view's files and hunk count (Whole worktree also its commits; Round its `unproposed` hunk ids while drafting and the user's `userChanges` in review), or `viewError`. |
| `update_spec` | the session's worker, or the conductor | Writes a new spec version from `base` (the version edited), with an optional `note`. A stale `base` refuses `SPEC_CONFLICT`; an identical text writes nothing. |
| `propose` | the session's worker, while drafting | Replaces the round's proposals: each `{title, why, hunks, spec?}`, every live Round hunk in at most one. The same hunk set keeps its id. Answers the hunks still unproposed. |
| `ready_round` | the session's worker | Ends the worker's turn: the round goes to review and each proposal's regions are recorded. Refuses while a live hunk is unproposed or a proposed one is gone. Answers the session link. |
| `get_round` | any | A round (default: the current one): each proposal's state and flags (`edited`, `lost`, `entangledWith`, `commented`), its threads' ids, where its regions are now with proposed → yours rows, the user's changes outside them, (drafting) the unproposed hunks, and the round's threads (each one still open or written in that round) with their messages. |
| `reply` | the session's worker, or the conductor | Adds a message to a thread. Agents never open, resolve or reopen threads. |
| `close_session` | conductor | Closes the session with `outcome` `landed` or `abandoned`. |

Text format renders the same facts as lines for an agent to read (`src/render.js`).
