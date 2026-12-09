---
name: pair-session
description: Work a code-together pairing session (code-together__* tools) as its worker. Use when a prompt names a code-together session.
---

# Pair session (worker)

- Draft into the working tree only; stage or commit only what a submitted round's prompt lists.
- Propose every change, one proposal per concern, its `why` tied to a spec item; with nothing left to change, propose nothing. Then `ready_round` and end your turn: until the next submitted round the user may be editing these files, so touch nothing.
- Stage a proposal with `git apply --cached` of its `get_round` `patch`, revert it with `git apply -R` of the same patch. A file-level change has no patch: `git add -- <path>` stages it; `git checkout -- <path>` reverts it, or delete it if it is new. A patch already carries the user's edits: never re-type them.
- Build only what the spec says; the conductor owns it and agrees changes with the user. When the work needs a spec change, or a user's comment asks for something outside the spec, don't build it: `reply` on that comment's thread that it is a spec change you are raising, and end your turn with one `Spec change: <what, and why>` line per change.
