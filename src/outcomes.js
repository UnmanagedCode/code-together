import { attempt, refuse, Refusal } from './core/refusals.js';
import { bump, needNotClosed, needWorker } from './actors.js';
import { proposalState } from './proposals.js';
import { attributeRound, lastSubmitted, roundProposals, roundRegionFiles } from './rounds.js';
import { inSession } from './views.js';

// The worker's report of what it did with a submitted round: the approved proposals it staged (`mark_staged`), then the
// commit holding the staged set (`mark_committed`). The plugin checks them against the checkout; it stages nothing.

const invalid = (reason) => new Refusal('INVALID_ARGUMENT', reason);

/**
 * Worker only. Marks approved proposals of the last submitted round staged. Each must be a proposal (PROPOSAL_UNKNOWN,
 * `proposals`), approved in that round's record (NOT_APPROVED, `proposals`), and have none of its attributed hunks left
 * in the Round view (STILL_UNSTAGED, `proposals: [{id, hunks}]`). A proposal already staged or committed stays as it is.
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
  const left = pids.map((pid) => ({ id: pid, hunks: live.proposals[pid].liveHunks.map((h) => h.id) })).filter((x) => x.hunks.length);
  if (left.length) {
    return { ...refuse('STILL_UNSTAGED', `${left.map((x) => x.id).join(', ')} still ${left.length > 1 ? 'have' : 'has'} changes in the Round view: stage ${left.length > 1 ? 'their' : 'its'} patch first`), proposals: left };
  }
  const byId = new Map(roundProposals(session, round.n).map((p) => [p.id, p]));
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
