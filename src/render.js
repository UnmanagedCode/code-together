import { clean } from './core/text.js';

// Plain-text renderings for MCP results: agents read these, so they stay compact. Header fields go through clean().

/** The two header lines of a SessionSummary: identity and state, then who and where. */
export const summaryLines = (s) => [
  `${clean(s.id)} · ${clean(s.title)} · round ${s.round.n} ${s.round.state} · turn ${s.turn} · ${s.status}${s.outcome ? ` (${s.outcome})` : ''}`,
  `${clean(s.project)}/${clean(s.worktree)} · branch ${clean(s.branch)} ← ${clean(s.baseBranch)} · worker ${clean(s.worker)} · spec v${s.specVersion}`,
  `link: ${s.link}`,
];

/** Ack of `open_session` and `close_session`. */
export const renderSessionAck = (verb, s) => [`${verb} session ${clean(s.id)}`, ...summaryLines(s)].join('\n');

const files = (fs) => fs.map((f) => `  ${clean(f.path)}  ${f.status}  +${f.additions} -${f.deletions}  hunks ${f.hunkIds.length}`);

/** `get_session`: the summary, the spec text, then each view's files (or why the views are unavailable). */
export function renderSession(res) {
  const out = [...summaryLines(res.session), `spec v${res.spec.version}:`, res.spec.text];
  if (res.viewError) {
    out.push(`views unavailable: ${clean(res.viewError.code)}: ${clean(res.viewError.reason)}`);
    return out.join('\n');
  }
  const { round, staged, whole } = res.views;
  out.push(`round (index → working tree): ${round.files.length} files, ${round.hunks} hunks`, ...files(round.files));
  out.push(`staged (HEAD → index): ${staged.files.length} files, ${staged.hunks} hunks`, ...files(staged.files));
  out.push(`whole worktree (base → working tree): ${whole.files.length} files, ${whole.hunks} hunks`, ...files(whole.files));
  out.push(`commits (merge base..HEAD): ${whole.commits.length}`, ...whole.commits.map((c) => `  ${clean(c.short)} ${clean(c.subject)}`));
  return out.join('\n');
}
