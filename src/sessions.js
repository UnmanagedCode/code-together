import * as store from './core/store.js';
import { withLock } from './core/mutex.js';
import { attempt, refuse, Refusal } from './core/refusals.js';
import { lookupCheckout, isConductorProject, sessionRow } from './core/checkouts.js';
import { checkSpec, currentSpec } from './spec.js';
import { sessionLink } from './links.js';
import { fileEntry, viewSession, VIEWS } from './views.js';

export const OUTCOMES = ['landed', 'abandoned'];
/** Longest session title, in characters; a longer one is clipped. */
export const MAX_TITLE_CHARS = 120;

const now = () => new Date().toISOString();
const invalid = (reason) => new Refusal('INVALID_ARGUMENT', reason);

/** The calling agent session of an MCP write: CALLER_UNKNOWN without one. `conductor`: it calls from cc's conductor project. */
export function needCaller(caller) {
  if (!caller?.sessionId) throw new Refusal('CALLER_UNKNOWN', 'this tool needs the calling session; call it from a Claude Code session');
  return { sessionId: caller.sessionId, conductor: isConductorProject(caller.project) };
}

/** The caller as a conductor, or NOT_CONDUCTOR. */
export function needConductor(caller) {
  const actor = needCaller(caller);
  if (!actor.conductor) throw new Refusal('NOT_CONDUCTOR', 'only the conductor may do this');
  return actor;
}

/** Advances the session's change counter for one event by `actor` ('human' or 'agent'); returns the new seq. */
export function bump(session, actor) {
  session.seq += 1;
  if (actor === 'human') session.humanSeq = session.seq; else session.agentSeq = session.seq;
  session.lastActivityAt = now();
  return session.seq;
}

export const currentRound = (session) => session.rounds[session.rounds.length - 1];

/** Whose move it is: the worker drafts, the human reviews, a submission is on its way, or the session is over. */
export function turnOf(session) {
  if (session.status !== 'active') return 'done';
  const last = session.submissions[session.submissions.length - 1];
  if (last && (last.status === 'pending' || last.status === 'failed')) return 'sending';
  return currentRound(session).state === 'review' ? 'human' : 'worker';
}

/** SessionSummary: identity, state and the session's link; reads only the stored session. */
export function summaryOf(session) {
  const round = currentRound(session);
  const last = session.submissions[session.submissions.length - 1];
  return {
    id: session.id, title: session.title, project: session.project, worktree: session.worktree, branch: session.branch, baseBranch: session.baseBranch,
    worker: session.worker, conductor: session.conductor, status: session.status, outcome: session.outcome,
    round: { n: round.n, state: round.state }, specVersion: currentSpec(session).v, turn: turnOf(session),
    lastSubmission: last ? { id: last.id, round: last.round, status: last.status, code: last.code } : null,
    createdAt: session.createdAt, lastActivityAt: session.lastActivityAt, link: sessionLink(session.id),
  };
}

const defaultTitle = (spec) => spec.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean).slice(0, MAX_TITLE_CHARS);

/**
 * Opens a session on a worktree for a live worker there, with spec v1 and round 1 drafting. Conductor only; at most one
 * session that is not closed per worktree (SESSION_EXISTS, `id` the open one).
 */
export const openSession = (args, caller) => attempt(async () => {
  const actor = needConductor(caller);
  for (const k of ['project', 'worktree', 'worker']) if (typeof args[k] !== 'string' || !args[k]) throw invalid(`${k} must be a non-empty string`);
  if (args.title !== undefined && typeof args.title !== 'string') throw invalid('title must be a string');
  const spec = checkSpec(args.spec);
  const co = await lookupCheckout({ project: args.project, worktree: args.worktree });
  if (!co.baseBranch) throw new Refusal('CHECKOUT_UNKNOWN', `code-conductor names no base branch for worktree ${args.worktree} of ${args.project}`);
  const worker = await sessionRow(args.worker);
  if (!worker?.live || worker.project !== args.project || worker.worktree !== args.worktree) {
    throw new Refusal('WORKER_UNKNOWN', `${args.worker} is not a live session in ${args.project}/${args.worktree}`);
  }
  return withLock('create', async () => {
    const open = store.list().find((s) => s.status !== 'closed' && s.project === args.project && s.worktree === args.worktree);
    if (open) return { ...refuse('SESSION_EXISTS', `session ${open.id} is already open on ${args.project}/${args.worktree}`), id: open.id };
    const at = now();
    const by = { kind: 'session', sessionId: actor.sessionId, role: 'conductor' };
    const session = {
      id: store.newId(), rev: 0, seq: 0, humanSeq: 0, agentSeq: 0,
      title: (args.title?.trim() || defaultTitle(spec)).slice(0, MAX_TITLE_CHARS),
      project: args.project, worktree: args.worktree, branch: co.branch, baseBranch: co.baseBranch,
      worker: args.worker, conductor: actor.sessionId,
      status: 'active', outcome: null, createdAt: at, closedAt: null, lastActivityAt: at,
      spec: [{ v: 1, text: spec, by, at, round: 1, note: null }],
      rounds: [{ n: 1, state: 'drafting', openedAt: at, readyAt: null, submittedAt: null, specVersion: null, choice: null, snapshot: null, commit: null }],
      submissions: [], nextSubmission: 1,
    };
    bump(session, 'agent');
    store.write(session);
    return { ok: true, session: summaryOf(session) };
  });
});

/** Summaries: open sessions (status `open`, the default) or `all`; sessions that are not closed first, then the latest activity first. */
export const listSessions = ({ status = 'open' } = {}) => attempt(async () => {
  if (!['open', 'all'].includes(status)) throw invalid('status must be open or all');
  const rows = store.list().filter((s) => status === 'all' || s.status !== 'closed')
    .sort((a, b) => Number(a.status === 'closed') - Number(b.status === 'closed') || b.lastActivityAt.localeCompare(a.lastActivityAt) || b.id.localeCompare(a.id));
  return { ok: true, sessions: rows.map(summaryOf) };
});

/** The view file list as the API shows it. */
const listed = (files) => ({ files: files.map(fileEntry), hunks: files.reduce((n, f) => n + f.hunks.length, 0) });

/**
 * The session with its current spec and its live views (one snapshot), or a `viewError` when the checkout cannot be
 * read now. `views` is keyed by VIEWS; Whole worktree also lists the commits of merge-base..HEAD, newest first.
 */
export const getSession = (id) => attempt(() => viewSession(id, async (session, env) => {
  const { snap, viewError } = await env.readable();
  const spec = currentSpec(session);
  const views = snap && Object.fromEntries(VIEWS.map((v) => [v, listed(snap.views[v].files)]));
  if (views) views.whole.commits = snap.commits.map(({ sha, short, subject }) => ({ sha, short, subject }));
  return {
    ok: true, session: summaryOf(session),
    spec: { version: spec.v, text: spec.text, by: spec.by, at: spec.at, diff: null },
    views, viewError,
  };
}));

/** Closes a session with its outcome. Conductor only; a closed session refuses SESSION_CLOSED. */
export const closeSession = (id, { outcome } = {}, caller) => attempt(async () => {
  needConductor(caller);
  if (!OUTCOMES.includes(outcome)) throw invalid(`outcome must be one of ${OUTCOMES.join(', ')}`);
  return store.mutate(id, (session) => {
    if (session.status === 'closed') return refuse('SESSION_CLOSED', `session ${id} is already closed`);
    session.status = 'closed';
    session.outcome = outcome;
    session.closedAt = now();
    bump(session, 'agent');
    return { ok: true, session: summaryOf(session) };
  });
});
