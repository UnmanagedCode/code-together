import { Refusal } from './core/refusals.js';
import { isConductorProject } from './core/checkouts.js';

// Who acts on a session: the calling agent (worker or conductor, from cc's unauthenticated `caller`) or the human
// (the UI over REST), the author each one writes as, and the change counters every write advances.

/** The human, as an author: every REST write is theirs. */
export const HUMAN = Object.freeze({ kind: 'human' });

/** The calling agent session of an MCP write: CALLER_UNKNOWN without one. `conductor`: it calls from cc's conductor project. */
export function needCaller(caller) {
  if (!caller?.sessionId) throw new Refusal('CALLER_UNKNOWN', 'this tool needs the calling session; call it from a Claude Code session');
  return { sessionId: caller.sessionId, conductor: isConductorProject(caller.project) };
}

/** The caller as a conductor (its author), or NOT_CONDUCTOR. */
export function needConductor(caller) {
  const { sessionId, conductor } = needCaller(caller);
  if (!conductor) throw new Refusal('NOT_CONDUCTOR', 'only the conductor may do this');
  return { kind: 'session', sessionId, role: 'conductor' };
}

/** The caller as the session's worker (its author), or NOT_SESSION_WORKER. */
export function needWorker(session, caller) {
  const { sessionId } = needCaller(caller);
  if (sessionId !== session.worker) throw new Refusal('NOT_SESSION_WORKER', `only the worker of session ${session.id} may do this`);
  return { kind: 'session', sessionId, role: 'worker' };
}

/** The caller as the session's worker or a conductor (its author), or NOT_SESSION_AGENT. */
export function needAgent(session, caller) {
  const { sessionId, conductor } = needCaller(caller);
  if (sessionId === session.worker) return { kind: 'session', sessionId, role: 'worker' };
  if (conductor) return { kind: 'session', sessionId, role: 'conductor' };
  throw new Refusal('NOT_SESSION_AGENT', `only the worker of session ${session.id} or the conductor may do this`);
}

/** SESSION_CLOSED when the session is closed. */
export function needNotClosed(session) {
  if (session.status === 'closed') throw new Refusal('SESSION_CLOSED', `session ${session.id} is closed`);
}

/** Advances the session's change counter for one event by `author` (HUMAN or an agent); returns the new seq. */
export function bump(session, author) {
  session.seq += 1;
  if (author.kind === 'human') session.humanSeq = session.seq; else session.agentSeq = session.seq;
  session.lastActivityAt = new Date().toISOString();
  return session.seq;
}
