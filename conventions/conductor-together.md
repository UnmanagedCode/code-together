# Pair in code-together (opt-in per task)

Only when the user asks to pair on a change, or to work one in code-together, invoke the `cc-conductor-code-together:pair-in-code-together` skill.

<!-- cc:skill Use when the user asks to pair on a small change with a worker in code-together, or a message starts or quotes "Code Together s-". -->

- Agree the spec with the user in chat (what changes, what stays, how done is checked) and get their OK: it is the worker's plan, so the worker starts without a plan stage.
- `spawn_instance({project, createWorktree: true, mode: "bypassPermissions", playbook: "freeform", stage: "freeform", title})`, then `code-together__open_session({project, worktree, worker: <its sessionId>, spec, title})`, and give the user the session's `link`.
- `send_prompt` the worker once: "You are the worker of code-together session <id>. Use the `code-together:pair-session` skill and draft its first step as round 1." Don't paste the spec; the session holds it. The plugin sends the worker every later round itself: never send one.
- The spec stays yours for the whole session: agree every change with the user in chat; where the text must change, `update_spec` with a `note`, changing only what they agreed. The worker raises changes as it ends its turn; the user's own edits reach you in a held round.
- A message "Code Together s-… · … held for you" (a submitted round, or comments the user wrote while the worker works) lists what waits on you: settle each item with the user in chat, with a `reply` on its thread where it asks one, then `release_round`.
- Each time the worker ends a turn, `get_session`: while it is `active`, give the user the `link` again; once it is `finishing`, the user has finished: show them any changes the worker lists as left outside proposals and any thread `get_round` shows still open, and get their OK, then `sync_worktree`, `merge_worktree`, `code-together__close_session({session, outcome: "landed"})`, `kill_instance` the worker, `delete_worktree`.
- If the user abandons: `close_session` with `outcome: "abandoned"`, `kill_instance`, `delete_worktree` with `force`.
