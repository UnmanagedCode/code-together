import { attempt, refuse, Refusal } from './core/refusals.js';
import { bump, needNotClosed, needWorker } from './actors.js';
import { proposalState } from './proposals.js';
import { attributeRound, lastSubmitted, roundProposals, roundRegionFiles } from './rounds.js';
import { inSession } from './views.js';

// The worker's report of what it did with a submitted round: the approved proposals it staged (`mark_staged`), then the
// commit holding the staged set (`mark_committed`). The plugin checks them against the checkout; it stages nothing.

const invalid = (reason) => new Refusal('INVALID_ARGUMENT', reason);

// Attribution's line normalisation (`linesHash`): trailing spaces, tabs and CR are not compared.
const trimEnd = (l) => l.replace(/[ \t\r]+$/, '');
const sameText = (a, b) => a.length === b.length && a.every((l, i) => trimEnd(l) === trimEnd(b[i]));
const byLine = (r) => r.kind === 'lines' && !r.byFile;

/** A located `lines` region's working-tree lines: its recorded lines while unchanged, the yours side of its edit rows while edited; null when lost. */
const regionText = (anchor, r) => {
  if (r.live === 'lost') return null;
  return r.live === 'unchanged' ? anchor.lines : r.edit.filter((row) => row.kind !== 'del').map((row) => row.text);
};

/**
 * Each of `pids` (proposals `byId`) with a `lines` region whose working-tree lines (`live`, the round attributed now) differ
 * from the ones `round`'s record approved, the user's edits included: `[{id, regions: [{file, approved}]}]`. A region read
 * by file at submission or now (file-level, too large, past the read's limit) has no lines to compare.
 */
function notAsApproved(round, live, byId, pids) {
  return pids.map((pid) => {
    const was = round.record.proposals[pid].regions;
    const now = live.proposals[pid].regions;
    const regions = byId.get(pid).regions.flatMap((r, k) => {
      if (!byLine(was[k]) || !byLine(now[k])) return [];
      const approved = regionText(r.anchor, was[k]);
      const text = regionText(r.anchor, now[k]);
      return text && sameText(text, approved) ? [] : [{ file: r.file, approved }];
    });
    return { id: pid, regions };
  }).filter((x) => x.regions.length);
}

/**
 * Worker only. Marks approved proposals of the last submitted round staged. Each must be a proposal (PROPOSAL_UNKNOWN,
 * `proposals`), approved in that round's record (NOT_APPROVED, `proposals`), have each `lines` region still read in the
 * working tree as the record approved it (NOT_AS_APPROVED, `proposals: [{id, regions: [{file, approved}]}]`), and have
 * none of its attributed hunks left in the Round view (STILL_UNSTAGED, `proposals: [{id, hunks}]`): together, the index
 * holds each region as approved. A proposal already staged or committed stays as it is.
 */
export const markStaged = (id, pids, caller) => attempt(() => inSession(id, async (session, env) => {
  const author = needWorker(session, caller);
  needNotClosed(session);
  if (!Array.isArray(pids) || !pids.length || pids.some((p) => typeof p !== 'string')) throw invalid('proposals must be a non-empty array of proposal ids');
  const unknown = pids.filter((pid) => !session.proposals.some((p) => p.id === pid));
  if (unknown.length) return { ...refuse('PROPOSAL_UNKNOWN', `unknown proposals: ${unknown.join(', ')}`), proposals: unknown };
  const round = lastSubmitted(session);
  const approved = (pid) => round?.record.proposals[pid]?.verdict === 'approved';
  const notApproved = pids.filter((pid) => !approved(pid));
  if (notApproved.length) {
    return { ...refuse('NOT_APPROVED', `only approved proposals of the last submitted round are staged: ${notApproved.join(', ')} ${notApproved.length > 1 ? 'are' : 'is'} not`), proposals: notApproved };
  }
  const live = attributeRound(session, await env.snapshot(), round);
  const byId = new Map(roundProposals(session, round.n).map((p) => [p.id, p]));
  const drifted = notAsApproved(round, live, byId, pids);
  if (drifted.length) {
    const one = drifted.length === 1;
    return { ...refuse('NOT_AS_APPROVED', `${drifted.map((x) => x.id).join(', ')} ${one ? 'differs' : 'differ'} in the working tree from what the user approved: put the approved lines back (details: regions[].approved), then stage ${one ? 'its' : 'their'} patch`), proposals: drifted };
  }
  const left = pids.map((pid) => ({ id: pid, hunks: live.proposals[pid].liveHunks.map((h) => h.id) })).filter((x) => x.hunks.length);
  if (left.length) {
    return { ...refuse('STILL_UNSTAGED', `${left.map((x) => x.id).join(', ')} still ${left.length > 1 ? 'have' : 'has'} changes in the Round view: stage ${left.length > 1 ? 'their' : 'its'} patch first`), proposals: left };
  }
  const fresh = pids.map((pid) => byId.get(pid)).filter((p) => !p.outcome);
  if (fresh.length) {
    const seq = bump(session, author);
    const at = new Date().toISOString();
    for (const p of fresh) p.outcome = { value: 'staged', sha: null, seq, at };
  }
  return { ok: true, proposals: pids.map((pid) => ({ id: pid, state: proposalState(byId.get(pid), null).state })) };
}, { prefetch: (s) => roundRegionFiles(s, lastSubmitted(s)) }));

/**
 * Worker only. Marks every staged proposal committed in `sha` (a full sha or a prefix of at least 7 of a commit of
 * merge-base..HEAD, else COMMIT_NOT_IN_SESSION) and records the commit on every submitted round owning one of them and on the last submitted round when it chose Commit (it may own none). Nothing staged:
 * NOTHING_STAGED.
 */
export const markCommitted = (id, sha, caller) => attempt(() => inSession(id, async (session, env) => {
  const author = needWorker(session, caller);
  needNotClosed(session);
  if (typeof sha !== 'string' || !sha) throw invalid('sha must be a commit sha');
  const staged = session.proposals.filter((p) => p.outcome?.value === 'staged');
  if (!staged.length) return refuse('NOTHING_STAGED', 'no proposal is marked staged: mark_staged what you staged first');
  const snap = await env.snapshot();
  const hit = sha.length >= 7 ? snap.commits.find((c) => c.sha.startsWith(sha)) : null;
  if (!hit) return refuse('COMMIT_NOT_IN_SESSION', `${sha} is not a commit of this session (merge base..HEAD)`);
  const seq = bump(session, author);
  const at = new Date().toISOString();
  for (const p of staged) p.outcome = { value: 'committed', sha: hit.sha, seq, at };
  const commit = { sha: hit.sha, subject: hit.subject };
  const owners = new Set(staged.map((p) => p.round));
  const asked = lastSubmitted(session);
  if (asked?.choice?.mode === 'commit') owners.add(asked.n);
  for (const r of session.rounds) if (r.state === 'submitted' && owners.has(r.n)) r.commit = commit;
  return { ok: true, commit, proposals: staged.map((p) => p.id) };
}));
