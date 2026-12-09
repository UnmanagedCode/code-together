import { clean } from './core/text.js';
import { anchorLabel } from './core/anchor.js';

// The text of a submitted round: what the conductor relays to the worker unchanged. Pure. Header fields (ids, names,
// paths, titles) go through clean(); thread lines are clipped to CLIP characters; the user's note and commit message go
// verbatim. A section with nothing in it is left out.

/** The longest a title or a thread's line runs in the prompt, in characters. */
export const CLIP = 120;
const clip = (s) => (s.length > CLIP ? `${s.slice(0, CLIP - 1)}…` : s);
const name = (s) => clip(clean(s));

/** Where a region is now: `file L<a>-L<b>`, `file (emptied, at L<a>)`, or the file alone (lost, or a whole-file region). */
export function regionPlace({ file, startLine, endLine }) {
  if (startLine === null || endLine === null) return clean(file);
  if (endLine < startLine) return `${clean(file)} (emptied, at L${startLine})`;
  return `${clean(file)} L${startLine}${endLine > startLine ? `-L${endLine}` : ''}`;
}

const proposalItem = (p, extra = '') => {
  const places = [...new Set(p.regions.map(regionPlace))].join(', ');
  return `${clean(p.id)} "${name(p.title)}"${places ? ` · ${places}` : ''}${p.edited ? " (with the user's edit)" : ''}${extra}`;
};

/** Where a thread sits, for its line: `on p3`, `on the session`, else its anchor label (`a.js#L2-L4`, `the spec#L5`). */
const threadPlace = (t) => (t.anchor.kind === 'proposal' ? `on ${clean(t.anchor.proposalId)}` : t.anchor.kind === 'session' ? 'on the session' : clean(anchorLabel(t.anchor)));

/**
 * The round prompt. `p` holds:
 * - `session` {id, project, worktree, worker}, `round` (its number);
 * - `proposals`: [{id, title, verdict, edited, lost, regions: [{file, startLine, endLine}]}], in place order;
 * - `userChanges`: [{file, place}], one per file, `place` its changed lines (`L20-L24, L40`) or what the file is (`new file`);
 * - `choice` {mode, message, finish}; `spec` {from, to} when the user changed the spec this round, else null;
 * - `threads`: [{id, anchor, outdated, status, line}] to answer, `line` the first line of the newest human message;
 * - `note` {id, body} (the user's note, a session thread) or null.
 */
export function renderPrompt(p) {
  const { session: s, round: n, choice } = p;
  const sid = clean(s.id);
  const worker = clean(s.worker);
  const by = (pred) => p.proposals.filter(pred);
  const list = (items, item = (x) => proposalItem(x)) => items.map(item).join('; ');
  const steps = [];
  const stage = by((x) => x.verdict === 'approved');
  const revert = by((x) => x.verdict === 'rejected');
  const keepEdit = by((x) => !x.verdict && x.edited && !x.lost);
  const keep = by((x) => !x.verdict && !x.edited && !x.lost);
  const lost = by((x) => !x.verdict && x.lost);
  if (stage.length) steps.push(`- Stage (approved): ${list(stage)}`);
  if (revert.length) steps.push(`- Revert (rejected; this also discards any user edit there): ${list(revert, (x) => proposalItem(x, x.lost ? ' (lost: no patch; find what is left of it)' : ''))}`);
  if (keepEdit.length) steps.push(`- Keep the user's edit and propose it again, revising only where the spec or a thread asks (no verdict, edited): ${list(keepEdit)}`);
  if (keep.length) steps.push(`- Keep or revise, then propose again (no verdict): ${list(keep)}`);
  if (lost.length) steps.push(`- Find what is there now and propose it again (lost: the user's edits moved it out of recognition): ${list(lost)}`);
  if (p.userChanges.length) {
    const what = choice.finish
      ? 'leave them in the working tree untouched and list them in your final message'
      : 'keep them, never revert them, and propose them next round';
    steps.push(`- The user's own changes outside every proposal: ${what}: ${p.userChanges.map((u) => `${clean(u.file)} ${u.place}`).join('; ')}`);
  }
  const out = [
    `Code Together ${sid} · round ${n} submitted · ${clean(s.project)}/${clean(s.worktree)} · worker ${worker}`,
    `Relay this message unchanged to the worker with send_prompt (sessionId ${worker}).`,
    '',
    `Worker — session ${sid}, round ${n}. code-together__get_round {session: "${sid}", round: ${n}} has each proposal's patch, edit and threads. Do these in order:`,
    ...steps,
  ];
  if (stage.length) out.push('Then mark_staged every proposal you staged.');
  if (choice.mode === 'commit') {
    out.push(choice.message
      ? `Commit: commit the staged set with this message: "${choice.message}". Then mark_committed with the sha.`
      : 'Commit: commit the staged set, writing the commit message yourself. Then mark_committed with the sha.');
  } else out.push('Continue: do not commit.');
  if (p.spec) out.push(`Spec: the user changed it (v${p.spec.from} → v${p.spec.to}); get_round shows the diff.`);
  if (p.threads.length) {
    out.push('Answer each with reply:');
    for (const t of p.threads) {
      const tags = [t.outdated && 'outdated', t.status === 'resolved' && 'resolved'].filter(Boolean);
      out.push(`- [${clean(t.id)}] ${threadPlace(t)}${tags.length ? ` (${tags.join(', ')})` : ''}: ${clip(t.line)}`);
    }
  }
  if (p.note) out.push(`Note from the user [${clean(p.note.id)}] (reply on that thread): ${p.note.body}`);
  out.push(choice.finish
    ? 'Finish: draft nothing more. When the steps above are done, end your turn saying so; the conductor lands the worktree.'
    : `Next: update_spec if this round changed what you agreed, draft round ${n + 1} into the working tree, propose every change (hunks + why), then ready_round.`);
  return out.join('\n');
}
