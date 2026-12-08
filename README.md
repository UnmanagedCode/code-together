# code-together

A code-conductor (cc) plugin for pair-programming with an agent on a small code change.

## What it does

1. You shape a spec in chat with the conductor.
2. The conductor creates a dedicated worktree and a worker.
3. The worker proposes changes into the working tree, uncommitted, each with a **where** and a **why**.
4. You approve (the worker stages approved changes when the round is submitted), edit in place, reject or comment, and may reshape the pinned spec.
5. Each round you choose **Continue** (keep staged) or **Commit**.
6. The conductor relays every round.

Views: **Round**, **Staged**, **Whole worktree** (base → working tree, including commits).

The plugin itself never writes git; all git writes are done by the worker.

## Technical status

Not built yet. The implementation is to follow the code-review plugin (a sibling cc plugin), which is the reference implementation for plugin structure.

See `CONVENTIONS.md` for project conventions.
