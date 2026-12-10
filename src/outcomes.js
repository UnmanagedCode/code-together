import { attempt, refuse, Refusal } from './core/refusals.js';
import { bump, needNotClosed, needWorker } from './actors.js';
import { trimEnd } from './attribution.js';
import { proposalState, regionJudge } from './proposals.js';
import { attributeRound, lastSubmitted, roundProposals, roundRegionFiles } from './rounds.js';
import { inSession } from './views.js';

// The worker's report of what it did with a submitted round: the approved (or partly accepted) proposals it staged (`mark_staged`), then the
// commit holding the staged set (`mark_committed`). The plugin checks them against the checkout; it stages nothing.

const invalid = (reason) => new Refusal('INVALID_ARGUMENT', reason);

const sameText = (a, b) => a.length === b.length && a.every((l, i) => trimEnd(l) === trimEnd(b[i]));
const byLine = (r) => r.kind === 'lines' && !r.byFile;

/** A located `lines` region's working-tree lines: its recorded lines while unchanged, the yours side of its edit rows while edited; null when lost. */
const regionText = (anchor, r) => {
  if (r.live === 'lost') return null;
  return r.live === 'unchanged' ? anchor.lines : r.edit.filter((row) => row.kind !== 'del').map((row) => row.text);
};

/** Whether a region of proposal `pid` was approved in `round`'s record (whole, or its hunk accepted), by its frozen hunk id. */
const approvedIn = (round, pid) => {
  const verdictOf = regionJudge(round.record.proposals[pid]);
  return (hunkId) => verdictOf(hunkId) === 'approved';
};

/**
 * Each of `pids` (proposals `byId`) with an approved `lines` region whose working-tree lines (`live`, the round attributed
 * now) differ from the ones `round`'s record approved, the user's edits included: `[{id, regions: [{file, approved}]}]`.
 * A region read by file at submission or now (file-level, too large, past the read's limit) has no lines to compare.
 */
function notAsApproved(round, live, byId, pids) {
  return pids.map((pid) => {
    const was = round.record.proposals[pid].regions;
    const now = live.proposals[pid].regions;
    const isApproved = approvedIn(round, pid);
    const regions = byId.get(pid).regions.flatMap((r, k) => {
      if (!isApproved(r.hunkId) || !byLine(was[k]) || !byLine(now[k])) return [];
      const approved = regionText(r.anchor, was[k]);
      const text = regionText(r.anchor, now[k]);
      return text && sameText(text, approved) ? [] : [{ file: r.file, approved }];
    });
    return { id: pid, regions };
  }).filter((x) => x.regions.length);
}

/**
 * Worker only. Marks approved or partly accepted proposals of the last submitted round staged. Each must be a proposal
 * (PROPOSAL_UNKNOWN, `proposals`), approved or with accepted hunks in that round's record (NOT_APPROVED, `proposals`),
 * have each approved `lines` region (every region of an approved proposal, the accepted ones of a partly accepted one)
 * still read in the working tree as the record approved it (NOT_AS_APPROVED, `proposals: [{id, regions: [{file,
 * approved}]}]`), and have none of the live hunks those regions hold left in the Round view (STILL_UNSTAGED,
 * `proposals: [{id, hunks}]`): together, the index holds each approved region as approved, and the undecided rest may
 * stay unstaged. A proposal already staged or committed stays as it is.
 */
export const markStaged = (id, pids, caller) => attempt(() => inSession(id, async (session, env) => {
  const author = needWorker(session, caller);
  needNotClosed(session);
  if (!Array.isArray(pids) || !pids.length || pids.some((p) => typeof p !== 'string')) throw invalid('proposals must be a non-empty array of proposal ids');
  const unknown = pids.filter((pid) => !session.proposals.some((p) => p.id === pid));
  if (unknown.length) return { ...refuse('PROPOSAL_UNKNOWN', `unknown proposals: ${unknown.join(', ')}`), proposals: unknown };
  const round = lastSubmitted(session);
  const entry = (pid) => round?.record.proposals[pid];
  const notApproved = pids.filter((pid) => !(entry(pid)?.verdict === 'approved' || entry(pid)?.accepted.length));
  if (notApproved.length) {
    return { ...refuse('NOT_APPROVED', `only approved or partly accepted proposals of the last submitted round are staged: ${notApproved.join(', ')} ${notApproved.length > 1 ? 'are' : 'is'} not`), proposals: notApproved };
  }
  const live = attributeRound(session, await env.snapshot(), round);
  const byId = new Map(roundProposals(session, round.n).map((p) => [p.id, p]));
  const drifted = notAsApproved(round, live, byId, pids);
  if (drifted.length) {
    const one = drifted.length === 1;
    return { ...refuse('NOT_AS_APPROVED', `${drifted.map((x) => x.id).join(', ')} ${one ? 'differs' : 'differ'} in the working tree from what the user approved: put the approved lines back (details: regions[].approved), then stage ${one ? 'its' : 'their'} patch`), proposals: drifted };
  }
  const unstaged = (pid) => {
    const isApproved = approvedIn(round, pid);
    const held = new Set(live.proposals[pid].regions.filter((g) => isApproved(g.hunkId)).flatMap((g) => g.liveHunkIds));
    return live.proposals[pid].liveHunks.filter((h) => held.has(h.id)).map((h) => h.id);
  };
  const left = pids.map((pid) => ({ id: pid, hunks: unstaged(pid) })).filter((x) => x.hunks.length);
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
