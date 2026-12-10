# Features

## Session list

- Title, `project/worktree`, round number, last activity, and a turn chip: **Worker drafting**, **Your turn**, **Sending**, **Waiting for the conductor** (a submitted round is held for it), **Finishing**, or **Closed · landed / abandoned**.
- Open sessions first, then by latest activity. **Show closed** adds the closed ones.
- Empty state: "No pairing sessions. Ask the conductor to pair on a change."
- A row opens the session (`?session=<id>`).

## Session view

- **Header:** back to the list, "Code Together" (h1), the session title (h2), `project/worktree`, `branch ← baseBranch`, the chip "Round n · <turn>", then **Submit round** (primary) and, set apart, **Finish session** (described as "Lands the worktree after this round"). Both are enabled only while the round is in review, and gone once the session is finishing or closed; on a phone (< 768 px) they are one **Submit** menu. On a phone the chip sits under the title. A long title or name is cut with an ellipsis and shown whole in its tooltip; the same holds in the session list. Below them, a **re-send banner** when the last submission is failed ("Round n wasn’t delivered (code)") or pending ("Round n isn’t recorded as delivered", warning it may already have arrived) and this page is not delivering it now: **Re-send** sends the same submission again, and the warning names who it went to (the worker, or the conductor for a held round). A **held banner** ("Round n is waiting for the conductor: …", listing what it waits on) shows while the last submission is held; it offers no Re-send, and Submit stays enabled: submitting again replaces the held round.
- **Short viewport** (under 30rem tall): the page scrolls as a whole instead of each pane.
- **Spec:** rendered markdown.
  - Desktop (≥ 1024 px wide): a pinned panel on the left with its own scroll. Drag the divider on its right edge (or focus it and use ←/→, Home, End) to resize it between 288 px and the width that leaves the views 512 px; with no width chosen it takes 28% of the window (at most 512 px). **Hide spec panel** (the last button in the spec's header row) folds it into a slim rail; the rail, **Show spec panel**, reopens it. Width and collapsed state are remembered in this browser, for every session. A narrower window narrows the pane without forgetting the chosen width. The full window and a jump to a spec thread show the spec even when it is collapsed (the rail returns after the full window), and **Side by side** reopens it. While **Source**, **Changes since** or **Edit** is on, it fills the window below the header, the views hidden (kept as they were: open file, expanded context, composers). **Side by side** (in the spec's header row) puts it back in the left pane, keeping the mode and any unsaved edit; **Full window** expands it again. Turning the mode off, **Save** or **Cancel** returns to the split, and the next mode turned on opens full window again. A jump from the Threads tab to a live spec thread turns Source on, so it opens full window too.
  - Narrower: the first tab, **Spec**. Source and Changes since stay on when you leave the Spec tab and come back.
  - **Spec version** picker: any version; the byline names who wrote it (you or the conductor) and its note.
  - **Changes since v(n−1)**: the version as a line diff from the one before (from v2 on). Picking v1, which has no diff, turns it off.
  - **Source**: the version as numbered lines. On the current version its spec threads sit under their last line, and its lines can be selected to comment on (below); a past version's source is read-only.
  - **Spec threads** (current version): listed under the rendered spec; under Source, only the outdated ones are listed, since the others sit on their lines.
  - **Edit** (current version, session not closed): a text box, then **Save as v(n+1)** or **Cancel**. If the spec moved on meanwhile (`SPEC_CONFLICT`), the text box keeps your text and says which version is current; saving again writes your text over it. A save goes against the version you started editing: if the conductor writes a newer one meanwhile, the text box says so as soon as it arrives, and your save is refused once with that notice before a second save replaces it. An unsaved edit is kept while you switch tabs or the window crosses the desktop width, until you save or cancel. Starting an edit turns Source and Changes off, so Save or Cancel usually lands on the rendered spec (a jump to a live spec thread during the edit turns Source on, and it stays on). Source and Changes are also kept while the window crosses the desktop width.
- **Tabs:** **Round** (its proposal count) | **Staged** | **Whole worktree** (Whole on a phone), each file view with its file count | **Threads** (its open thread count) | **History** (its submitted rounds); a tab list wider than the screen wraps onto a second line. The tab is `view` in the route; Round is the default.
  - **Round:** the round (below).
  - **Staged:** HEAD → index.
  - **Whole worktree:** merge base of the base branch and HEAD → working tree, plus untracked files. Outside a commit its files show their line threads and take new ones (below).
  - **Threads:** every thread of the session (below).
  - **History:** every round (below).
- **Files (Staged, Whole worktree):** a collapsible file tree beside the open file's diff; on a phone, the tree, then the file with a back button. The commit drill-down lists its files the same way.
  - **Rows:** a folder row shows a chevron and its name; a file row shows its status letter, its name and +/−. Each row's tooltip is its full path.
  - **Indent stops deepening** past `INDENT_CAP` levels (`frontend/src/features/session/FileList.tsx`), so a deep tree keeps room for its names; deeper rows still report their real level to assistive tech.
  - **Invisible format characters (Unicode category Cf) show as codes:** in a row's name, bidi marks, embeddings, overrides and isolates, zero-width characters, U+FEFF, the soft hyphen and the rest of Cf read as `⟨U+200F⟩` etc., so they can't make one name look like another; the tooltip keeps the raw path.
  - **Order:** in each folder, its sub-folders first, then its files, each sorted by path (code-unit order, as git sorts).
  - **Compacted chains:** a folder whose only child is a folder shares its row with it (`src/core/x`); a folder is never merged into a file.
  - **Expanded at first:** nothing is hidden until you collapse it.
  - **Mouse:** a click opens a file, or collapses / expands a folder.
  - **Keyboard** (one tab stop in the tree): Up/Down move between visible rows; Right expands a folder, then moves into it; Left collapses a folder, else moves to the parent folder; Home/End go to the first/last row; Enter or Space opens a file or toggles a folder. Moving never opens a file.
  - **Collapse is kept per view** (Staged, and Whole worktree with its commit drill-down) while the session page is open: across refreshes, opening a file, opening a commit and switching tabs. It is not saved in the link or across reloads.
  - **Only a file named in the link opens its folders** (`file=`: a jump from the Threads tab or a link opened cold), when it changes or the tree appears. The wide screen's default file never does.
  - **Wide screens open the tree's first file** when none is chosen.
- **Diff:** the core diff renderer, read-only: syntax highlighting, word emphasis, Inline / Split (Split when the pane is wide enough), Diff options (Ignore whitespace, Context lines), and expandable unchanged context.
- **Commits (Whole worktree):** "All changes · base → working tree", then each commit of merge-base..HEAD, newest first. Choosing a commit lists that commit's files; its diffs carry the badge "commit <short> · read-only".
- **Open in editor:** only inside cc; it opens the file in the user's editor plugin through cc. On Whole worktree file headers (not in a commit, not for a deleted file), on each proposal region in review (at its lines), and per hunk as **Open L6–16** (at the right of its `@@` line) on a proposal card's changes and on "Your changes outside any proposal" in review, and on each hunk of a Whole worktree file (not in a commit, not for a deleted file). A hunk's lines are always working-tree (new-side) lines: its added lines, or for a hunk that only deletes the unchanged lines either side of the removal; a hunk with no lines to show offers the file itself. No hunk links while the worker drafts, in History, in Staged or in a commit.
- **Unreadable worktree:** when the checkout cannot be read (removed, base branch unknown, system unreachable, diff too large), the views give way to "Can’t read the worktree" and the reason; the spec stays.
- **Freshness:** a session event (any write to the session) refetches it at once. An open session is also refetched while the page is visible: every `REVIEW_POLL_MS` while its round is in review (edits in your own editor emit no event), every `IDLE_POLL_MS` otherwise (both `frontend/src/state/session.ts`), and on focus or when the page shows again. An open file refetches when its `sig` in the view's listing moves.

## The round

Who may change the working tree depends on the round's state:

| State | The working tree is | The Round tab shows |
|---|---|---|
| `drafting` | the worker's: it writes the draft and proposes it | the banner "Worker is drafting round n — leave the files alone until it is ready."; the proposals so far, read-only (chip **Proposed**); **Not proposed**: live hunks no proposal lists yet |
| `review` (after the worker's `ready_round`) | yours: every change in it is read as your edit | the hint "Edit the files in your own editor; changes show here within seconds."; the proposals to judge; **Your changes outside any proposal**; with no proposals, **Nothing left to review** (what to do next, by whether Staged holds files: Submit round to commit it, Finish session, or submit with a note for more) |

Proposals are in file → line order of their first hunk.

### Proposal card

- **Header:** id (`p<n>`), title, and the state chip: **No verdict**, **Approved**, **Rejected**, **Partly accepted · n of N** (n of its N hunks accepted), **n of N accepted · rest rejected**, then **Staged** (a partly accepted one **Staged · n of N hunks**) once the worker reports it staged (`mark_staged`) and **Committed `<short sha>`** once it reports the commit (`mark_committed`), with "· your edit" when you edited it; **commented** while a thread on the proposal is open.
- **Where:** each hunk's region (its new-side lines, context included): in review where it is now (`L40–48`, "emptied", or "lines not found"), with **Open in editor**; while drafting the proposed lines.
- **Spec:** the spec item the worker tied it to, if any. **Why:** markdown.
- **Changes:** each file's hunks under a label with its path (cut from the left, so the file name stays) and status, one label for consecutive hunks of a file; while drafting the proposed hunks; in review the live hunks attributed to it, so your edits inside it show here. In review they show their line threads under the threads' last lines and take new ones; while drafting they take none.
- **Your edit in `<file>` (proposed → yours):** for each region you edited, the line diff from the worker's lines (as readied) to yours (as now), numbered as file lines.
- **Lost:** "Can’t find this proposal’s lines after your edits…": neither the region nor its surrounding lines can be found. **Approve** is disabled; reject it, or leave it without a verdict for the worker to look again. Its hunks show under your changes.
- **Entangled:** "Your edit joined this with p4: give them the same verdict." One of your edits changed lines in both proposals' regions, so one live hunk belongs to both.
- **Accept** on each hunk (review only): accepts that hunk alone. An accepted hunk collapses to one row, "✓ Accepted · L40–48 · +3 −1 · your edit · 1 thread" (where its region is, its lines, whether you edited it, its line threads), which expands it (`aria-expanded`), with **Un-accept**; expanded, its header shows **Collapse**. Accepting moves focus to the collapsed row, un-accepting to the hunk's Accept. A thread routed to a line of a collapsed hunk expands it. Accepting every hunk approves the proposal; un-accepting a hunk of an approved one leaves the others accepted and clears the verdict. Several of your live hunks under one header (your edit joined them) share one toggle; `aria-pressed="mixed"` with "Your edit joined an accepted hunk with this one: accept or un-accept them together." when the frozen hunks behind it disagree (Submit blocks on it). A lost proposal's Accept is disabled.
- **Approve** / **Reject** (review only; `aria-pressed` shows the current verdict; pressing it again clears it). Approved, every hunk is collapsed as accepted. With hunks accepted, Reject reads **Reject rest**: it rejects the hunks not accepted and keeps the accepted ones; on an edited rest a dialog confirms first: "Rejecting reverts the rest of this proposal, including your edit. Accepted hunks are kept." While a verdict is being saved both stay focused and focusable but ignore presses (`aria-disabled`).
  - Approve: the worker will stage the region as it is now, your edit included.
  - Reject: the worker will revert the whole region. On an edited proposal a dialog confirms first: "Rejecting reverts this region, including your edit."
  - No verdict: the worker keeps your edit and proposes the region again.
  - Partly accepted: the worker stages the accepted hunks as they are now; the rest is rejected (Reject rest) or, without a verdict, kept and proposed again.
- **Threads on the proposal** follow, then **Comment** (session not closed), which opens a composer for a new one.

### Your changes outside any proposal

Live Round hunks in no proposal's region while the round is in review (new untracked files included), grouped by file under a label with its path and status, each hunk with its **Open L…** link, and the note "The worker keeps these and proposes them next round." Like a card's changes, they show and take line threads.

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

## Submitting a round

**Submit round** (or **Finish session**) opens the submit dialog; nothing is written until you send it.

- **Recap:** "2 approved (1 with your edit) · 1 partly accepted (2 of 5 hunks) · 1 rejected · 1 without a verdict · 1 lost · 2 of your changes outside proposals", then "3 threads with new comments · spec changed v3 → v4" (the versions you or the conductor wrote this round; the threads the worker will answer: those whose newest message is yours, and those of comments held for the conductor that the worker's `ready_round` overtook, even once the conductor replied). Parts that are zero are left out; a round with no proposals starts "No proposals". It follows your verdicts and edits while open.
- **When the worker has staged what you approved:** **Continue — keep it staged**, or **Commit** with **Message (optional)** ("Empty: the worker writes it"). Commit is disabled, saying why, while nothing is approved, partly accepted or staged.
- **Where it goes:** the dialog's description says whether the round goes straight to the worker or waits for the conductor, and why. A round is **held** for the conductor when it carries a spec version you wrote this round (after v1; one the conductor wrote never holds), a note, or a new message of yours, written this round, on a spec, proposal or session thread. Everything else goes to the worker at once: verdicts and edits, Continue, Commit and Finish, comments on code lines, and messages from an earlier round. The rule is `gateOf` (`src/prompt.js`), shared by the dialog and compose.
- **Note (optional):** kept in the session as a session thread; a note goes to the conductor first.
- **Prompt preview:** the worker's prompt as it would be sent, following your input; when the round is held, a line says the worker gets it once the conductor releases it, with the spec and threads as they are then.
- **Blocked** (an alert, and the send button disabled): **Approved but lost** (an approved or partly accepted proposal whose lines can't be found: un-accept its hunks, and reject it or clear its verdict); **Joined proposals need one verdict** (proposals your edit entangled judge the hunk they share differently); **Joined hunks need one answer** (your edit joined an accepted hunk with one that is not: accept or un-accept them together).
- **Send** composes the submission and sends it through cc: to the worker, "Sent to the worker" confirms it, the round becomes submitted and round n+1 opens drafting; held, the notice goes to the conductor, "Sent to the conductor" confirms it, and the round stays in review until the conductor releases it (`release_round`), when the plugin sends the worker the round and round n+1 opens. A refused compose (the round moved underneath) stays in the dialog with the reason.
- **Delivery fallback:** without cc (no bridge) the text is shown to copy into the recipient's session (the worker's, or the conductor's for a held round), then **Mark as sent**; a failed send shows cc's reason with **Retry** (the same submission), **Open agent**, **Copy prompt** and **Mark as sent**; no answer within `SEND_DEADLINE_MS` (`frontend/src/core/state/submit.ts`) warns that a retry could deliver it twice. **Retry** and the header's **Re-send** first check that the Round view is as it was when the prompt was composed; if your edits moved it, nothing is sent and the dialog reopens with "Round n changed after its prompt was composed, so it wasn’t sent again.", starting from that submission's choice (in finish mode for a finish), to send afresh.
- **Finish session** opens the same dialog in finish mode (`finish=1` in the route, so a link opens it too; outside review the key is dropped): titled "Finish the session after round n"; while anything is approved, partly accepted or staged, Commit is forced ("Finishing lands the worktree: what is staged is committed.", message optional), else "Nothing to commit."; your changes outside proposals are listed with "Stay uncommitted; the conductor asks you before landing."; every open thread of the session is listed under **Open threads** (id, place, first line of your newest message) with "Resolve the settled ones in Threads before you finish; the conductor asks you about any still open before landing.", and never blocks finishing; the button reads **Finish session**. Once the worker has the round (at once, or after the conductor's release) the session is **finishing**: no round opens, and the conductor lands the worktree when it sees `finishing`.
- Your edits after a submission belong to the next round only once the worker readies it (see the round table): leave the files alone while the worker works.

## History

Every round, newest first: its number, state, choice ("Continue", "Commit: “message”", "Finish · Commit"), commit (short sha and subject, once the worker reports it; a round that didn't choose Commit, whose staged work a later Commit landed, reads "committed in round n · " before it, or "committed later · " when no later Commit round carries that commit), spec version and tally ("2 approved · 0 rejected · 1 partly accepted · …"; "No proposals" for an empty round). A submitted round expands (`round` in the route) into what was frozen when it was submitted — nothing is re-read from git:

- its proposal cards with their verdicts and accepted hunks (collapsed as accepted, an approved card's all of them; expand to read them), the worker's outcome as the state chip (**Staged**, **Committed `<sha>`**), their changes and "proposed → yours" edit rows as they were, and their threads among the round's; no verdict, comment, Open in editor or Open L… (the lines are frozen);
- **Your changes outside any proposal** as they were;
- **Threads**: the round's other threads (its session, line and spec threads, the note included);
- **When submitted**: HEAD and base, and each view's files and +/− at the time;
- **The prompt sent**: the prompt the worker received.

## Threads

A thread is a conversation that the user opens on one of these places:

| Anchor | Opened from | Its place |
|---|---|---|
| working-tree lines of a file | selected line numbers in Whole worktree (not a commit), or in review on a card's changes or your changes | `src/port.js · L5–L6`; a rail on the gutter, the card under its last line |
| spec lines | selected line numbers in the spec's Source, current version only | `Spec v2 · L9` |
| a proposal | **Comment** on its card | `Proposal p2`; listed on the card |
| the session | **Comment on the session** in the Threads tab | `The session` |

- **Selecting lines:** click a new-side (working-tree or spec) line number, drag or shift-click to extend; keyboard: Enter or Space selects, Shift+↑/↓ extends, `c` comments. A mouse release opens the composer; a tap or key shows a **Comment** / **Clear** bar under the selection. Old-side lines and Staged take no selection. The hint "Click or drag line numbers to comment" shows on commentable diffs (not on touch).
- **Composer:** markdown, a counter up to `MAX_BODY_CHARS` (`src/threads.js`); **Post** or **Cancel**. An unsent draft is kept per anchor while you move around the session. A hint under the text box (its accessible description) says where the comment goes (`commentRoute`, `frontend/src/features/threads/route.ts`):

  | State | Code lines | Spec, proposal or session |
  |---|---|---|
  | the worker drafts or finishes, inside cc | "Goes to the worker now." | "Goes to the conductor now; it reaches the worker once the conductor releases it." |
  | the worker drafts, outside cc | "Can’t be sent from outside cc; it rides your next submission." | same |
  | finishing, outside cc | "Can’t be sent from outside cc, and the session is finishing: open it in cc to send it." | same |
  | review (your turn) | "Rides your next submission." | "Rides your next submission and holds it for the conductor." |
  | a round is being sent | "Rides your next submission, not the one being sent." | the same, "…and holds it for the conductor." |
  | a round is held for the conductor | "Rides round n to the worker when the conductor releases it." | same |
- **Card:** the status (**open**, **resolved**), **outdated**, **re-anchored** (found again by its surrounding lines after its own lines changed), its place, then each message with its author (you, the worker or the conductor) and round, as markdown. While the session is open: a **Reply** box with the composer's hint for its anchor, then **Resolve** or **Reopen**. Only you resolve or reopen; the worker and the conductor reply through `reply`.
- **Following:** a line thread moves with its lines as the working tree changes, and a spec thread moves with them to each new spec version. When its lines can't be found it goes **outdated**: "Outdated since round n: its lines can’t be found any more. It was on:" and the lines it last sat on. It keeps its status and messages, is never deleted and never moves again, and no diff places it on a row: Whole worktree lists a file's outdated threads above its lines ("Outdated threads on `<file>`"), and the spec lists its own under the spec. A file too large to follow leaves its threads where they were (see [architecture.md](architecture.md#threads)).
- **Threads tab:** **Open** and **Resolved** (each with its count). Each card shows its place as a link, with its lines quoted: a line thread opens Whole worktree on its file (or Round, if only Round lists the file), a spec thread opens the spec's Source, and a proposal thread opens Round. A line thread jumps to Round only in review, when Round shows line threads; a proposal thread only while its proposal is in the Round tab. An outdated line thread opens its file in Whole worktree while Whole lists it, landing on the file's outdated list rather than on a line. An outdated spec thread opens the spec's list. In each case the thread is ringed and scrolled into view (`thread` in the route), and keyboard focus moves to the card it lands on; a link opened cold (the Threads tab's own `view=threads&thread=` included) rings and scrolls without taking focus. A session thread has no place to open, nor has an outdated line thread whose file Whole worktree does not list (no view lists it, or only Round does, e.g. after a staged change is reverted on disk), nor a thread whose place no view shows now.
- **Closed session:** threads are read-only: no reply, resolve, comment or selection.

### Comments while the worker works

While the worker drafts a round, or the session is finishing, each comment you post (a reply or a new thread) is sent at once, one at a time, oldest first, by the page you wrote it in:

- **Code lines:** goes to the worker now; it folds what you ask into the round it is drafting (once it has readied the round it only replies: the comment then rides your next submission).
- **Spec, a proposal or the session:** goes to the conductor now, and waits for it: the conductor settles it with you, then `release_round` sends it to the worker. The header's **held banner** ("Your comment on <place> waits for the conductor: …", labelled "Comments held for the conductor") shows meanwhile. When the worker readies the round first, the held comment rides your submission instead: the round's prompt lists its thread, and it holds the round while its newest message is still yours.
- **Not delivered:** a failed send, or one the page did not record (closed mid-send, no answer from cc), stops the comments after it; the header's banner ("N comments weren’t delivered (code)", or "aren’t recorded as delivered" with the warning that re-sending could deliver them twice) offers **Re-send**, which sends them oldest first.
- Outside cc nothing is sent at once, and no not-delivered banner or Re-send shows: comments wait and ride your next submission (finishing: open the session in cc to send them).

## MCP tools

The manifest (`conductor.plugin.json`) owns each tool's input and output schema; the wire shapes are in [protocol.md](protocol.md#mcp).

| Tool | Who | What |
|---|---|---|
| `open_session` | conductor | Opens a session on `project`/`worktree` for the live `worker` session there, with `spec` as v1 and round 1 `drafting`. Optional `title`; default: the spec's first non-blank line, without leading `#`. At most one session that is not closed per worktree. |
| `get_session` | any | The session summary, the current spec (with its diff from the version before), and each view's files and hunk count (Whole worktree also its commits; Round its `unproposed` hunk ids while drafting and the user's `userChanges` in review), or `viewError`. |
| `update_spec` | the conductor | Writes a new spec version, once the user agreed the change, from `base` (the version edited), with an optional `note`. A stale `base` refuses `SPEC_CONFLICT`; an identical text writes nothing. |
| `propose` | the session's worker, while drafting | Replaces the round's proposals: each `{title, why, hunks, spec?}`, every live Round hunk in at most one. The same hunk set keeps its id. Answers the hunks still unproposed. |
| `ready_round` | the session's worker | Ends the worker's turn: the round goes to review and each proposal's regions are recorded; with nothing proposed and nothing live in Round it readies an empty round. Refuses while a live hunk is unproposed or a proposed one is gone. Answers the session link. |
| `get_round` | any | A round (default: the last submitted one while the worker drafts the next, else the current one): each proposal's state and flags (`edited`, `lost`, `entangledWith`, `commented`), the hunks you accepted one by one (`accepted`, on the proposal, its hunks and its regions), its threads' ids, where its regions are with proposed → yours rows (a submitted round's as its record froze them), its `patch` and, partly accepted, `acceptedPatch`/`restPatch` (below), the user's changes outside them, (drafting) the unproposed hunks, and the round's threads (each one still open or written in that round) with their messages, and the spec change that round made (none when it made none). |
| `reply` | the session's worker, or the conductor | Adds a message to a thread. Agents never open, resolve or reopen threads. |
| `mark_staged` | the session's worker | Reports approved or partly accepted proposals of the last submitted round staged; what you approved (all of it, or the accepted hunks) must read in the working tree as you approved it, your edits included, with nothing of it left in the Round view (a partly accepted proposal's rest may stay). |
| `mark_committed` | the session's worker | Reports the commit holding the staged set: every staged proposal becomes committed in it, and each submitted round owning one of them, or the last submitted round when it chose Commit, records the commit. |
| `release_round` | conductor | Sends what is held for the conductor to the worker: a held round, or the comments the user wrote while the worker works (all in one prompt, in the order written), with the spec and threads as they are now; the answer quotes what the worker received. Refuses `ROUND_NOT_HELD` (nothing held; once the round is in review held comments ride the user's submission), `ROUND_MOVED` (the user changed the round after submitting: they submit again) and `DELIVERY_FAILED` (`details.cause` is cc's code; what was held stays held). |
| `close_session` | conductor | Closes the session with `outcome` `landed` or `abandoned`; `landed` refuses `UPDATE_HELD` while comments are held for the conductor (`release_round` them first). |

Text format renders the same facts as lines for an agent to read (`src/render.js`).

**Patches.** A proposal's `patch` is a unified diff of its attributed hunks as they are in the Round view now, the user's edits included: `git apply --cached` stages it, `git apply -R` reverts it. A live hunk entangled proposals share travels in the lowest-id member's patch only, so each member's patch may be partial or null and the group's patches apply one after another. It is null for a lost proposal, one with nothing left unstaged, a file-level change (binary, too large, a mode-only change: `git add -- <path>` / `git checkout -- <path>`), and outside the round the working tree is attributed to (in review, or the last submitted round while the worker works it). A partly accepted proposal also carries its patch split in two: `acceptedPatch`, the live hunks every region holding them is accepted for (stage it), and `restPatch`, the others (revert it when the proposal is rejected; keep it otherwise); both are null for any other proposal. The plugin builds patches; the worker applies them.

**The round prompt** (`renderPrompt`, `src/prompt.js`) is what the worker receives, at once or on release: a header line `Code Together <session> · round <n> submitted · <project>/<worktree>`, a line naming `get_round`, then the steps in order — Stage (approved; a partly accepted proposal as "(accepted hunks only: acceptedPatch)"), Revert (rejected; a rejected rest as "(the rest: restPatch)"), Keep or revise (no verdict; a rest without a verdict as "(the rest of a partly accepted proposal)"), Find what is there now (lost), the user's own changes (keep them and propose them next round; on Finish leave them and list them), `mark_staged`, Commit (then `mark_committed`) or Continue, the spec change, Answer each thread with `reply`, the Note, then Next (draft the next step as round n+1) or Finish. Empty steps are left out.

**The held notice** (`renderNotice`, `src/prompt.js`) is what Submit sends the conductor for a held round: `Code Together <session> · round <n> held for you · <project>/<worktree> · worker <id>`, the choice, one line each for the spec change, the note and the threads that wait, and the `release_round` call. For comments written while the worker works, the **update notice** (`renderUpdateNotice`) reads `Code Together <session> · round <n> comments held for you · …`, lists the threads that wait and the `release_round` call (finishing: "…, before you land the session."), and the worker's **update prompt** (`renderUpdate`) reads `Code Together <session> · the user commented while you work on round <n> · …`, a `get_round` line, the threads as the round prompt lists them, the spec change since, then fold them into round n while drafting (touch no file after `ready_round`) or, finishing, answer only.

**Plugin surfaces.** The conductor convention `conventions/conductor-together.md` (opt-in "Pair in code-together"; cc loads the part after its `<!-- cc:skill … -->` line as the skill `cc-conductor-code-together:pair-in-code-together`) tells the conductor when to open a session, to name the worker skill in its one round-1 prompt, to keep the spec and write the changes the user agreed, to settle anything held (a round, or comments written while the worker works) with the user and `release_round` it (it never sends a round itself), and to land once it sees `finishing` and the user has OK'd what is left outside proposals and any open thread. The worker skill `skills/pair-session/SKILL.md` (`pair-session`) tells the worker to draft one small step per round and build on the user's verdicts. It also covers how to draft, propose, stage and revert with patches, and report; to ask at a design fork in its proposal's `why` (or a reply on the thread that raised it), never with `AskUserQuestion`; and to raise spec changes (a thread reply plus a `Spec change:` line in its turn report) rather than build them.
