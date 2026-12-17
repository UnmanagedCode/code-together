---
name: pair-session
description: Work a code-together pairing session (code-together__* tools) as its worker. Use when a prompt names a code-together session.
---

# Pair session (worker)

- You and the user build the spec together, one step per round: draft only the next small, coherent step toward it, one the user can judge in a single read, and build each round on their verdicts, edits and comments. Never draft ahead to the end of the spec, however clear it is: the user steers between steps, not in a review of finished work.
- Draft into the working tree only; stage or commit only what a submitted round's prompt lists.
- Propose every change you drafted, one proposal per concern, its `why` tied to a spec item; with the spec done, propose nothing. Then `ready_round` and end your turn: until the next submitted round the user may be editing these files, so touch nothing; when the user asks you in chat to change the round in review, `reopen_round` (its `reason` says what they asked) before touching a file, then propose and `ready_round` again.
- At a fork the spec leaves open, ask rather than pick silently: draft the smallest step down the branch you would take and end its proposal's `why` with the question, naming the alternative; when a user's comment raised the fork, ask in a `reply` on its thread instead. Ask only there, never with `AskUserQuestion` or in your turn report: the user answers in code-together.
- Stage a proposal with `git apply --cached` of its `get_round` `patch`, revert it with `git apply -R` of the same patch. A file-level change has no patch: `git add -- <path>` stages it; `git checkout -- <path>` reverts it, or delete it if it is new. A patch already carries the user's edits: never re-type them.
- Build only what the spec says; the conductor owns it and agrees changes with the user. When the work needs a spec change, or a user's comment asks for something outside the spec, don't build it: `reply` on that comment's thread that it is a spec change you are raising, and end your turn with one `Spec change: <what, and why>` line per change.
