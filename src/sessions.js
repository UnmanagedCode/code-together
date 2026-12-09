import * as store from './core/store.js';
import { withLock } from './core/mutex.js';
import { attempt, refuse, Refusal } from './core/refusals.js';
import { lookupCheckout, sessionRow } from './core/checkouts.js';
import { bump, needConductor } from './actors.js';
import { checkSpec, currentSpec } from './spec.js';
import { currentRound, newRound } from './rounds.js';
import { sessionLink } from './links.js';
import { threadCounts } from './threads.js';
import { lastRoundSubmission } from './core/submissions.js';
import { heldUpdates } from './updates.js';

export const OUTCOMES = ['landed', 'abandoned'];
/** Longest session title, in characters; a longer one is clipped. */
export const MAX_TITLE_CHARS = 120;

const now = () => new Date().toISOString();
const invalid = (reason) => new Refusal('INVALID_ARGUMENT', reason);

/** Whose move it is: the worker drafts, the human reviews, a round submission is on its way, the conductor holds a submitted round, or the session is over. Updates never change it. */
export function turnOf(session) {
  if (session.status !== 'active') return 'done';
  const last = lastRoundSubmission(session);
  if (last && (last.status === 'pending' || last.status === 'failed')) return 'sending';
  if (last?.status === 'held') return 'conductor';
  return currentRound(session).state === 'review' ? 'human' : 'worker';
}

/** SessionSummary: identity, state and the session's link; reads only the stored session. */
export function summaryOf(session) {
  const round = currentRound(session);
  const last = lastRoundSubmission(session);
  return {
    id: session.id, title: session.title, project: session.project, worktree: session.worktree, branch: session.branch, baseBranch: session.baseBranch,
    worker: session.worker, conductor: session.conductor, status: session.status, outcome: session.outcome,
    round: { n: round.n, state: round.state }, specVersion: currentSpec(session).v, turn: turnOf(session),
    counts: { threads: threadCounts(session) },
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
    const by = actor;
    const session = {
      id: store.newId(), rev: 0, seq: 0, humanSeq: 0, agentSeq: 0,
      title: (args.title?.trim() || defaultTitle(spec)).slice(0, MAX_TITLE_CHARS),
      project: args.project, worktree: args.worktree, branch: co.branch, baseBranch: co.baseBranch,
      worker: args.worker, conductor: actor.sessionId,
      status: 'active', outcome: null, createdAt: at, closedAt: null, lastActivityAt: at,
      spec: [{ v: 1, text: spec, by, at, round: 1, note: null }],
      rounds: [newRound(1, at)],
      proposals: [], nextProposal: 1,
      threads: [], nextThread: 1,
      submissions: [], nextSubmission: 1,
    };
    bump(session, by);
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

/**
 * Closes a session with its outcome. Conductor only; a closed session refuses SESSION_CLOSED; `landed` refuses
 * UPDATE_HELD while comments are held for the conductor (`heldUpdates`).
 */
export const closeSession = (id, { outcome } = {}, caller) => attempt(async () => {
  const actor = needConductor(caller);
  if (!OUTCOMES.includes(outcome)) throw invalid(`outcome must be one of ${OUTCOMES.join(', ')}`);
  return store.mutate(id, (session) => {
    if (session.status === 'closed') return refuse('SESSION_CLOSED', `session ${id} is already closed`);
    if (outcome === 'landed' && heldUpdates(session).length) return refuse('UPDATE_HELD', `session ${id} has comments held for you: release_round them, then close`);
    session.status = 'closed';
    session.outcome = outcome;
    session.closedAt = now();
    bump(session, actor);
    return { ok: true, session: summaryOf(session) };
  });
});
