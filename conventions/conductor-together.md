# Pair in code-together (opt-in per task)

Only when the user asks to pair on a change, or to work one in code-together, invoke the `cc-conductor-code-together:pair-in-code-together` skill.

<!-- cc:skill Use when the user asks to pair on a small change with a worker in code-together, or a message starts "Code Together s-". -->

- Agree the spec with the user in chat (what changes, what stays, how done is checked) and get their OK: it is the worker's plan, so the worker starts without a plan stage.
- `spawn_instance({project, createWorktree: true, mode: "bypassPermissions", playbook: "freeform", stage: "freeform", title})`, then `code-together__open_session({project, worktree, worker: <its sessionId>, spec, title})`.
- `send_prompt` the worker only: "You are the worker of code-together session <id>. Draft round 1." Don't paste the spec; the session holds it.
- Give the user the session's `link`, and again each time the worker ends a round.
- The spec stays yours for the whole session. When the worker raises a spec change (it says so as it ends its turn), take it to the user in chat; once they agree, `update_spec` with a `note`, changing only what they agreed. The next submitted round tells the worker.
- After a Finish round, once the worker reports done, show the user any changes it lists as left outside proposals and get their OK; then `sync_worktree`, `merge_worktree`, `code-together__close_session({session, outcome: "landed"})`, `kill_instance` the worker, `delete_worktree`.
- If the user abandons: `close_session` with `outcome: "abandoned"`, `kill_instance`, `delete_worktree` with `force`.
