import { clean } from './core/text.js';
import { anchorLabel } from './core/anchor.js';

// Plain-text renderings for MCP results: agents read these, so they stay compact. Header fields go through clean().

const threadCount = ({ open, resolved, outdated }) => (open + resolved ? ` · threads ${open} open, ${resolved} resolved${outdated ? `, ${outdated} outdated` : ''}` : '');

/** The header lines of a SessionSummary: identity and state, then who and where, then the link. */
export const summaryLines = (s) => [
  `${clean(s.id)} · ${clean(s.title)} · round ${s.round.n} ${s.round.state} · turn ${s.turn} · ${s.status}${s.outcome ? ` (${s.outcome})` : ''}${threadCount(s.counts.threads)}`,
  `${clean(s.project)}/${clean(s.worktree)} · branch ${clean(s.branch)} ← ${clean(s.baseBranch)} · worker ${clean(s.worker)} · spec v${s.specVersion}`,
  `link: ${s.link}`,
];

/** Ack of `open_session` and `close_session`. */
export const renderSessionAck = (verb, s) => [`${verb} session ${clean(s.id)}`, ...summaryLines(s)].join('\n');

const files = (fs) => fs.map((f) => `  ${clean(f.path)}  ${f.status}  +${f.additions} -${f.deletions}  hunks ${f.hunkIds.length}`);

const flags = (p) => [
  p.accepted.length && `partly accepted: hunks ${p.accepted.map(clean).join(', ')}`, p.edited && 'edited by the user', p.lost && 'lost', p.entangled && 'entangled', p.commented && 'commented',
].filter(Boolean);
const proposalLine = (p) => `  ${p.id} "${clean(p.title)}" · ${p.state}${flags(p).map((f) => ` · ${f}`).join('')} · hunks ${p.hunks.map((h) => clean(h.id)).join(', ')}`;
const hunkLabel = (h) => `${clean(h.id)} ${clean(h.file)}${h.kind === 'text' ? ` ${clean(h.header)}` : ''}`;

/** `get_session`: the summary, the spec text, then each view's files (or why the views are unavailable) and the round's proposals. */
export function renderSession(res) {
  const out = [...summaryLines(res.session), `spec v${res.spec.version}${res.spec.note ? ` (${clean(res.spec.note)})` : ''}:`, res.spec.text];
  if (res.viewError) {
    out.push(`views unavailable: ${clean(res.viewError.code)}: ${clean(res.viewError.reason)}`);
    return out.join('\n');
  }
  const { round, staged, whole } = res.views;
  out.push(`round (index → working tree): ${round.files.length} files, ${round.hunks} hunks`, ...files(round.files));
  out.push(`staged (HEAD → index): ${staged.files.length} files, ${staged.hunks} hunks`, ...files(staged.files));
  out.push(`whole worktree (base → working tree): ${whole.files.length} files, ${whole.hunks} hunks`, ...files(whole.files));
  out.push(`commits (merge base..HEAD): ${whole.commits.length}`, ...whole.commits.map((c) => `  ${clean(c.short)} ${clean(c.subject)}`));
  out.push(`proposals of round ${res.session.round.n}: ${res.proposals.length}`, ...res.proposals.map(proposalLine));
  if (res.unproposed.length) out.push(`unproposed hunks: ${res.unproposed.length}`, ...res.unproposed.map((h) => `  ${hunkLabel(h)}`));
  if (res.userChanges.length) out.push(`the user's changes outside every proposal: ${res.userChanges.length}`, ...res.userChanges.map((h) => `  ${hunkLabel(h)}`));
  return out.join('\n');
}

/** `update_spec`. */
export const renderSpecAck = ({ spec }) => (spec.unchanged ? `spec unchanged: still v${spec.version}` : `spec v${spec.version} written`);

const unproposedLine = (ids) => (ids.length ? `unproposed hunks (propose or revert them before ready_round): ${ids.map(clean).join(', ')}` : 'every live hunk is proposed');

/** `propose`: the round's proposals and what no proposal lists yet. */
export const renderPropose = (res) => [
  `round ${res.round.n} ${res.round.state}: ${res.proposals.length} proposals`,
  ...res.proposals.map((p) => `  ${p.id} "${clean(p.title)}" · hunks ${p.hunks.map(clean).join(', ')}${p.kept ? ' (kept)' : ''}`),
  unproposedLine(res.unproposed),
].join('\n');

/** `ready_round`. */
export const renderReady = (res) => [`round ${res.round.n} is in review: leave the working tree alone until the next submitted round`, `link: ${res.link}`].join('\n');

/** `reopen_round`: the round drafting again, what to propose, then the threads the user spoke last on. */
export const renderReopen = (res) => [
  `round ${res.round.n} reopened, ${res.round.state}: ${clean(res.reopen.reason)}`,
  `Propose the round's whole list again (the user's edits are in unproposed: keep them, never revert them), then ready_round. Hunks that come back unchanged keep the user's verdicts.`,
  res.unproposed.length ? `unproposed hunks: ${res.unproposed.map(clean).join(', ')}` : 'every live hunk is proposed',
  ...(res.threads.length ? [`threads the user spoke last on: ${res.threads.length}`, ...res.threads.map((t) => `  [${clean(t.id)}] ${t.place}${t.outdated ? ' · outdated' : ''} · ${t.status}: ${clean(t.line)}`)] : []),
].join('\n');

const MARK = { ctx: ' ', add: '+', del: '-' };
const rows = (diff) => diff.map((r) => `      ${MARK[r.kind]}${r.text}`);
const place = (r) => (r.startLine === null ? clean(r.file) : r.endLine < r.startLine ? `${clean(r.file)} (emptied, before L${r.startLine})` : `${clean(r.file)} L${r.startLine}-L${r.endLine}`);
const hunkBlock = (h) => [`  ${clean(h.id)} ${clean(h.file)}${h.header ? ` ${clean(h.header)}` : ' (file-level change)'}`, ...h.lines.map((l) => `    ${l}`)];

/** `get_round`: the round, its spec diff, each proposal with where its regions are now, then the hunks outside them. */
// Why a region is attributed by file, by its `byFile`.
const BY_FILE_TEXT = { tooLarge: 'its file is too large to compare by line', readLimit: 'the round\'s files are too large to read together' };

export function renderRound(res) {
  const r = res.round;
  const { version, change } = res.spec;
  const out = [`round ${r.n} ${r.state} · spec v${version}${change ? '' : `, unchanged in round ${r.n}`}`];
  if (change) out.push(`spec changes in round ${r.n} (v${change.from} → v${change.to}):`, ...rows(change.diff.filter((d) => d.kind !== 'ctx')));
  out.push(`proposals: ${res.proposals.length}`);
  for (const p of res.proposals) {
    out.push(proposalLine({ ...p, entangled: p.entangledWith.length > 0 }));
    if (p.specRef) out.push(`    spec: ${clean(p.specRef)}`);
    out.push(`    why: ${p.why}`);
    if (p.entangledWith.length) out.push(`    one of the user's edits joins it to ${p.entangledWith.map(clean).join(', ')}`);
    if (p.threads.length) out.push(`    threads: ${p.threads.map(clean).join(', ')}`);
    for (const g of p.regions) {
      out.push(`    ${place(g)} · ${g.live}${g.byFile ? ` (${BY_FILE_TEXT[g.byFile]}: attributed by file, the whole file is this proposal's)` : ''}`);
      if (g.edit) out.push('      proposed → yours:', ...rows(g.edit));
    }
    // Unindented in a fence, so it can be fed to git apply as it stands. A partly accepted proposal's in its two parts.
    const fence = (label, patch) => (patch ? [`    ${label}:`, '```diff', patch.replace(/\n$/, ''), '```'] : []);
    if (p.accepted.length) {
      out.push(...fence('acceptedPatch, its accepted hunks (git apply --cached stages it)', p.acceptedPatch), ...fence('restPatch, the rest (git apply -R reverts it)', p.restPatch));
    } else out.push(...fence('patch (git apply --cached stages it; git apply -R reverts it)', p.patch));
  }
  if (res.userChanges.length) out.push(`the user's changes outside every proposal: ${res.userChanges.length}`, ...res.userChanges.flatMap(hunkBlock));
  if (res.unproposed.length) out.push(`unproposed hunks: ${res.unproposed.length}`, ...res.unproposed.flatMap(hunkBlock));
  if (res.threads.length) out.push(`threads (open, or written in round ${r.n}): ${res.threads.length}`, ...res.threads.flatMap(threadLines));
  return out.join('\n');
}

const who = (a) => (a.kind === 'human' ? 'the user' : clean(a.role));

/**
 * A thread as lines: its id, place (`anchorLabel`), status and whether it is outdated (with the lines it last sat on),
 * then each message with its author and round; bodies verbatim, indented.
 */
export const threadLines = (t) => [
  `[${clean(t.id)}] ${clean(anchorLabel(t.anchor))} · ${t.status}${t.outdated ? ` · outdated since round ${t.outdated.round}: its lines can't be found; they were:` : ''}`,
  ...(t.outdated && t.quote ? t.quote.map((l) => `    > ${l}`) : []),
  ...t.messages.flatMap((m) => [`  ${who(m.author)} (round ${m.round}):`, ...m.body.split('\n').map((l) => `    ${l}`)]),
];

/** `reply`: the thread as it is now. */
export const renderReply = (res) => [`replied on ${clean(res.thread.id)}`, ...threadLines(res.thread)].join('\n');

/** `mark_staged`. */
export const renderStaged = (res) => `marked ${res.proposals.map((p) => `${clean(p.id)} ${p.state}`).join(', ')}`;

/** `mark_committed`. */
export const renderCommitted = (res) => `${res.proposals.map(clean).join(', ')} committed in ${clean(res.commit.sha.slice(0, 12))} ${clean(res.commit.subject)}`;

/** `release_round`: the round (or its comments) and worker, then the prompt the worker received. */
export const renderRelease = (res) => `round ${res.round}${res.comments ? ' comments' : ''} released to worker ${clean(res.worker)}; it received:\n\n${res.prompt}`;
