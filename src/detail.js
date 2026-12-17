import { attempt, refuse, Refusal } from './core/refusals.js';
import { summaryOf } from './sessions.js';
import { changeView, currentSpec, specChange, specView } from './spec.js';
import * as store from './core/store.js';
import { submissionView } from './core/submissions.js';
import { attributeRound, currentRound, lastSubmitted, liveRound, regionFiles, roundProposals, unproposedHunks, workRegionFiles, workRound } from './rounds.js';
import { proposalState, regionJudge } from './proposals.js';
import { patchOf } from './patch.js';
import { fileEntry, viewSession, VIEWS } from './views.js';
import { proposalThreads, roundThreads, threadView } from './threads.js';

// The read models over one snapshot: the session detail (REST and `get_session`) and a round (`get_round`).

/** The view file list as the API shows it. */
const listed = (files) => ({ files: files.map(fileEntry), hunks: files.reduce((n, f) => n + f.hunks.length, 0) });

/** Whether proposal `pid` has an open thread on it. */
const commented = (session, pid) => proposalThreads(session, pid).some((t) => t.status === 'open');

const attributionOf = (a) => a && { live: a.live, regions: a.regions, liveHunks: a.liveHunks, entangledWith: a.entangledWith };

/**
 * A proposal with its state, flags and attribution: live in review (null outside it or without a snapshot), or a
 * submitted round's frozen record entry. `accepted`: its hunks accepted one by one (empty unless partly accepted).
 * `outcome`: what the worker reported doing with it.
 */
const proposalView = (session, p, live) => ({
  id: p.id, round: p.round, title: p.title, why: p.why, specRef: p.specRef, proposedBy: p.proposedBy, createdAt: p.createdAt,
  hunks: p.hunks, verdict: p.verdict?.value ?? null, accepted: p.accepted, ...proposalState(p, live), commented: commented(session, p.id),
  outcome: p.outcome && { value: p.outcome.value, sha: p.outcome.sha }, attribution: attributionOf(live) ?? null,
});

/**
 * A round's tally from its frozen record: verdicts (a partly accepted proposal counts as `partial` only), edited
 * proposals and the user's changes outside them.
 */
function tallyOf(record) {
  const ps = Object.values(record.proposals);
  const whole = ps.filter((x) => !x.accepted.length);
  return {
    approved: whole.filter((x) => x.verdict === 'approved').length, rejected: whole.filter((x) => x.verdict === 'rejected').length,
    noVerdict: whole.filter((x) => !x.verdict).length, partial: ps.length - whole.length, edited: ps.filter((x) => x.edited).length, userChanges: record.userChanges.length,
  };
}

/**
 * A round as the session detail lists it: its state and times, what was chosen and committed, (submitted) its tally,
 * and each time the worker reopened it (`reopens`: {at, reason}).
 */
const roundSummary = ({ n, state, openedAt, readyAt, submittedAt, specVersion, choice, commit, record, reopens }) => ({
  n, state, openedAt, readyAt, submittedAt, specVersion, choice, commit, tally: record ? tallyOf(record) : null,
  reopens: reopens.map(({ at, reason }) => ({ at, reason })),
});

/**
 * The session with its current spec (and its diff from the version before), its live views (one snapshot), or a
 * `viewError` when the checkout cannot be read now, and the current round's proposals: attributed while it is in
 * review, with the user's changes outside them (`userChanges`); while drafting, the live hunks no proposal lists
 * (`unproposed`). `views` is keyed by VIEWS; Whole worktree also lists the commits of merge-base..HEAD, newest first.
 * `threads` are every thread of the session, its line threads followed by this read's snapshot.
 */
export const getSession = (id) => attempt(() => viewSession(id, async (session, env) => {
  const { snap, viewError } = await env.readable();
  const views = snap && Object.fromEntries(VIEWS.map((v) => [v, listed(snap.views[v].files)]));
  if (views) views.whole.commits = snap.commits.map(({ sha, short, subject }) => ({ sha, short, subject }));
  const round = currentRound(session);
  const live = snap && liveRound(session, snap);
  return {
    ok: true, session: summaryOf(session), spec: specView(session, currentSpec(session).v), views, viewError,
    proposals: roundProposals(session, round.n).map((p) => proposalView(session, p, live?.proposals[p.id])),
    userChanges: live?.userChanges ?? [],
    unproposed: snap && round.state === 'drafting' ? unproposedHunks(session, snap) : [],
    threads: session.threads.map(threadView),
    rounds: session.rounds.map(roundSummary),
    submissions: session.submissions.map(submissionView),
  };
}, { prefetch: regionFiles }));

/**
 * A submitted round as the History tab shows it, from the store alone (nothing is re-read from git): its proposals as
 * the record froze them (verdicts, attribution, live hunks, proposed → yours rows) with what the worker did since
 * (`outcome`), the user's changes, the ids of its threads, the view listings at submission and the delivered prompt.
 */
export const roundHistory = (id, n) => attempt(() => {
  const session = store.read(id);
  if (!session) return refuse('SESSION_UNKNOWN', `unknown session: ${id}`);
  const k = Number(n);
  const round = Number.isInteger(k) ? session.rounds.find((r) => r.n === k && r.record) : null;
  if (!round) return refuse('ROUND_UNKNOWN', `session ${id} has no submitted round ${n}`);
  const sub = session.submissions.find((s) => s.kind === 'round' && s.round === round.n && s.status === 'delivered');
  return {
    ok: true, round: roundSummary(round),
    proposals: roundProposals(session, round.n).map((p) => proposalView(session, p, round.record.proposals[p.id])),
    userChanges: round.record.userChanges, threads: round.record.threads,
    snapshot: { headSha: round.snapshot.headSha, mergeBase: round.snapshot.mergeBase, views: Object.fromEntries(VIEWS.map((v) => [v, round.snapshot.views[v].files])) },
    submission: sub ? submissionView(sub) : null,
  };
});

/**
 * Each live proposal's hunks to patch: a hunk an entangled group shares goes to its lowest-id member only, so every live
 * hunk is in one patch and the group's patches apply one after another. A lost proposal gets none.
 */
function patchHunks(live) {
  const taken = new Set();
  const out = new Map();
  const ids = Object.keys(live.proposals).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  for (const pid of ids) {
    const att = live.proposals[pid];
    if (att.live === 'lost') continue;
    out.set(pid, att.liveHunks.filter((h) => !taken.has(h.id)));
    for (const h of att.liveHunks) taken.add(h.id);
  }
  return out;
}

/**
 * A partly accepted proposal's patch hunks (`patchHunks`'s) split by its live `regions` (`liveHunkIds`): `acceptedPatch`,
 * the hunks every region holding them is approved for (`regionJudge` of `judged`, {verdict, accepted}), and
 * `restPatch`, the others; both null unless it has accepted hunks.
 */
function splitPatches(hunks, regions, judged, files) {
  if (!judged.accepted.length || !hunks) return { acceptedPatch: null, restPatch: null };
  const verdictOf = regionJudge(judged);
  const holding = new Map(); // live hunk id → the verdicts of the regions holding it
  for (const g of regions) {
    const v = verdictOf(g.hunkId);
    for (const hid of g.liveHunkIds) {
      if (!holding.has(hid)) holding.set(hid, []);
      holding.get(hid).push(v);
    }
  }
  const accepted = (h) => (holding.get(h.id) ?? []).length > 0 && holding.get(h.id).every((v) => v === 'approved');
  return { acceptedPatch: patchOf(hunks.filter(accepted), files), restPatch: patchOf(hunks.filter((h) => !accepted(h)), files) };
}

const MARK = { ctx: ' ', add: '+', del: '-' };
const hunkText = ({ id, file, header, kind, lines }) => ({ id, file, header: kind === 'text' ? header : null, lines: lines.map((l) => MARK[l.t] + l.text) });

/** The round `get_round` answers by default: the last submitted one while the worker drafts the next, else the current one. */
const defaultRound = (session) => (currentRound(session).state === 'drafting' && lastSubmitted(session)) || currentRound(session);

/**
 * One round as the worker works it (default: `defaultRound`): its proposals with state, flags and where their regions
 * are (an edited region with its proposed → yours rows), the user's changes outside them and, while it is drafting,
 * the live hunks no proposal lists. A submitted round reads these from its frozen record. Each proposal's `patch` is
 * its attributed hunks as they are in the Round view now (the user's edits included), for the round the working tree
 * is attributed to (`workRound`: in review, or the last submitted one while the worker works it), a hunk an entangled
 * group shares in its lowest-id member's only (`patchHunks`); null otherwise, when it is lost, or when nothing of it
 * is left to patch. A partly accepted proposal (`accepted`: its hunks accepted one by one, the record's for a submitted
 * round) also splits it into `acceptedPatch` and `restPatch` (`splitPatches`). The spec part is the current version and the round's own spec change (`specChange`, with its
 * diff), null when the round wrote none. Each proposal names its threads (`threads`, `commented` when one is open);
 * `threads` are the round's (`roundThreads`). The checkout must be readable (its refusal otherwise).
 */
export const getRound = (id, { round: n } = {}) => attempt(() => viewSession(id, async (session, env) => {
  if (n !== undefined && !Number.isInteger(n)) throw new Refusal('INVALID_ARGUMENT', 'round must be an integer');
  const round = n === undefined ? defaultRound(session) : session.rounds.find((r) => r.n === n);
  if (!round) return refuse('ROUND_UNKNOWN', `session ${id} has no round ${n}`);
  const snap = await env.snapshot();
  const live = round === workRound(session) ? attributeRound(session, snap, round) : null;
  const toPatch = live ? patchHunks(live) : new Map();
  const drafting = round === currentRound(session) && round.state === 'drafting';
  return {
    ok: true,
    round: { n: round.n, state: round.state, choice: round.choice, specVersion: round.specVersion },
    spec: { version: currentSpec(session).v, change: changeView(session, specChange(session, round.n)) },
    proposals: roundProposals(session, round.n).map((p) => {
      const entry = round.record?.proposals[p.id];
      const att = entry ?? live?.proposals[p.id];
      const judged = entry ? { verdict: entry.verdict, accepted: entry.accepted } : { verdict: p.verdict?.value ?? null, accepted: p.accepted };
      const { state, edited, lost } = proposalState(p, att);
      const files = snap.views.round.files;
      return {
        id: p.id, title: p.title, why: p.why, specRef: p.specRef, state, edited, lost, entangledWith: att?.entangledWith ?? [], commented: commented(session, p.id),
        accepted: judged.accepted,
        hunks: p.hunks.map(({ id: hid, file, kind, header }) => ({ id: hid, file, header: kind === 'text' ? header : null, accepted: judged.accepted.includes(hid) })),
        regions: (att?.regions ?? []).map(({ hunkId, file, startLine, endLine, byFile, live: where, edit }) => ({
          file, startLine, endLine, byFile, live: where, edit, accepted: judged.accepted.includes(hunkId),
        })),
        patch: toPatch.has(p.id) ? patchOf(toPatch.get(p.id), files) : null,
        ...splitPatches(toPatch.get(p.id), live?.proposals[p.id].regions ?? [], judged, files),
        threads: proposalThreads(session, p.id).map((t) => t.id),
      };
    }),
    userChanges: (round.record?.userChanges ?? live?.userChanges ?? []).map(hunkText),
    unproposed: drafting ? unproposedHunks(session, snap).map(hunkText) : [],
    threads: roundThreads(session, round.n).map(threadView),
  };
}, { prefetch: workRegionFiles }));
