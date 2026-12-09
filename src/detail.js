import { attempt, refuse, Refusal } from './core/refusals.js';
import { summaryOf } from './sessions.js';
import { currentSpec, specView } from './spec.js';
import { currentRound, liveRound, regionFiles, roundProposals, unproposedHunks } from './rounds.js';
import { proposalState } from './proposals.js';
import { fileEntry, viewSession, VIEWS } from './views.js';
import { proposalThreads, roundThreads, threadView } from './threads.js';

// The read models over one snapshot: the session detail (REST and `get_session`) and a round (`get_round`).

/** The view file list as the API shows it. */
const listed = (files) => ({ files: files.map(fileEntry), hunks: files.reduce((n, f) => n + f.hunks.length, 0) });

/** Whether proposal `pid` has an open thread on it. */
const commented = (session, pid) => proposalThreads(session, pid).some((t) => t.status === 'open');

/** A proposal with its state, flags and live attribution (null outside review or without a snapshot). */
const proposalView = (session, p, live) => ({
  id: p.id, round: p.round, title: p.title, why: p.why, specRef: p.specRef, proposedBy: p.proposedBy, createdAt: p.createdAt,
  hunks: p.hunks, verdict: p.verdict?.value ?? null, ...proposalState(p, live), commented: commented(session, p.id), attribution: live ?? null,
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
  };
}, { prefetch: regionFiles }));

const MARK = { ctx: ' ', add: '+', del: '-' };
const hunkText = ({ id, file, header, kind, lines }) => ({ id, file, header: kind === 'text' ? header : null, lines: lines.map((l) => MARK[l.t] + l.text) });

/**
 * One round as the worker works it (default: the current round): its proposals with state, flags and where their
 * regions are now (an edited region with its proposed → yours rows), the user's changes outside them and, while it is
 * drafting, the live hunks no proposal lists. The spec part is the current version and its diff from the one before.
 * Each proposal names its threads (`threads`, `commented` when one is open); `threads` are the round's (`roundThreads`).
 * The checkout must be readable (its refusal otherwise).
 */
export const getRound = (id, { round: n } = {}) => attempt(() => viewSession(id, async (session, env) => {
  if (n !== undefined && !Number.isInteger(n)) throw new Refusal('INVALID_ARGUMENT', 'round must be an integer');
  const round = n === undefined ? currentRound(session) : session.rounds.find((r) => r.n === n);
  if (!round) return refuse('ROUND_UNKNOWN', `session ${id} has no round ${n}`);
  const snap = await env.snapshot();
  const live = round === currentRound(session) ? liveRound(session, snap) : null;
  const spec = specView(session, currentSpec(session).v);
  return {
    ok: true,
    round: { n: round.n, state: round.state, choice: round.choice, specVersion: round.specVersion },
    spec: { version: spec.version, diff: spec.diff },
    proposals: roundProposals(session, round.n).map((p) => {
      const att = live?.proposals[p.id];
      const { state, edited, lost } = proposalState(p, att);
      return {
        id: p.id, title: p.title, why: p.why, specRef: p.specRef, state, edited, lost, entangledWith: att?.entangledWith ?? [], commented: commented(session, p.id),
        hunks: p.hunks.map(({ id: hid, file, kind, header }) => ({ id: hid, file, header: kind === 'text' ? header : null })),
        regions: (att?.regions ?? []).map(({ file, startLine, endLine, byFile, live: where, edit }) => ({ file, startLine, endLine, byFile, live: where, edit })),
        threads: proposalThreads(session, p.id).map((t) => t.id),
      };
    }),
    userChanges: (live?.userChanges ?? []).map(hunkText),
    unproposed: round === currentRound(session) && round.state === 'drafting' ? unproposedHunks(session, snap).map(hunkText) : [],
    threads: roundThreads(session, round.n).map(threadView),
  };
}, { prefetch: regionFiles }));
