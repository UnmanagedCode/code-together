import { attempt, refuse, Refusal } from './core/refusals.js';
import { anchorView } from './core/anchor.js';
import { placeOn, threadFiles } from './core/follow.js';
import { splitLines } from './core/git.js';
import { bump, HUMAN, needNotClosed } from './actors.js';
import { currentSpec } from './spec.js';
import { inSession } from './views.js';
import { submissionView } from './core/submissions.js';
import { composeUpdate } from './updates.js';

// Conversations on the session: the human opens a thread on working-tree lines, spec lines, a proposal or the session,
// and resolves or reopens it; the human, the worker and the conductor reply. Threads are never deleted: one whose lines
// can no longer be found goes outdated (core/follow.js) and keeps its last place. A human message written while the
// worker works composes an update in the same write (src/updates.js).

/** The longest message body, in characters. */
export const MAX_BODY_CHARS = 20_000;
export const STATUSES = ['open', 'resolved'];

const now = () => new Date().toISOString();
const invalid = (reason) => new Refusal('INVALID_ARGUMENT', reason);
const currentRound = (session) => session.rounds[session.rounds.length - 1];

/** `body` as a message body: a non-blank string of at most MAX_BODY_CHARS, else INVALID_ARGUMENT or BODY_TOO_LARGE. */
export function needBody(body) {
  if (typeof body !== 'string' || !body.trim()) throw invalid('body must be a non-blank string');
  if (body.length > MAX_BODY_CHARS) throw new Refusal('BODY_TOO_LARGE', `body is ${body.length} characters; the limit is ${MAX_BODY_CHARS}`);
  return body;
}

// What each anchor kind takes besides `kind`, and what of it is required.
const KINDS = {
  lines: { takes: ['file', 'startLine', 'endLine'], needs: ['file', 'startLine'] },
  spec: { takes: ['version', 'startLine', 'endLine'], needs: ['version', 'startLine'] },
  proposal: { takes: ['proposalId'], needs: ['proposalId'] },
  session: { takes: [], needs: [] },
};
export const ANCHOR_KINDS = Object.keys(KINDS);

/** The anchor a new thread asks for, checked for shape: its kind, only the keys that kind takes, and the ones it needs. */
function checkAnchor(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw invalid('anchor must be an object');
  if (typeof a.kind !== 'string' || !Object.hasOwn(KINDS, a.kind)) throw invalid(`anchor kind must be one of ${ANCHOR_KINDS.join(', ')}`);
  const k = KINDS[a.kind];
  const extra = Object.keys(a).filter((x) => x !== 'kind' && !k.takes.includes(x) && a[x] !== undefined);
  if (extra.length) throw invalid(`a ${a.kind} anchor takes ${k.takes.length ? `only ${k.takes.join(', ')}` : 'nothing besides its kind'}`);
  const lacking = k.needs.filter((x) => a[x] === undefined);
  if (lacking.length) throw invalid(`a ${a.kind} anchor needs ${lacking.join(', ')}`);
}

// Lines [startLine, endLine ?? startLine] of `all`, checked: integers inside the text, start ≤ end.
function range(all, { startLine, endLine = startLine }, what) {
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || startLine > endLine) {
    throw invalid('startLine and endLine must be integers with 1 <= startLine <= endLine');
  }
  if (endLine > all.length) throw invalid(`${what} has ${all.length} lines`);
  return [startLine, endLine];
}

/**
 * The stored anchor of a new thread. `lines`: working-tree lines of a file the Round or Whole worktree view lists (the
 * views whose new side is the working tree); `spec`: lines of the current spec version (SPEC_CONFLICT for another one);
 * `proposal`: a proposal of the session; `session`: the session.
 */
async function buildAnchor(session, env, a) {
  if (a.kind === 'session') return { kind: 'session' };
  if (a.kind === 'proposal') {
    if (typeof a.proposalId !== 'string' || !session.proposals.some((p) => p.id === a.proposalId)) throw new Refusal('PROPOSAL_UNKNOWN', `unknown proposal: ${a.proposalId}`);
    return { kind: 'proposal', proposalId: a.proposalId };
  }
  if (a.kind === 'spec') {
    const spec = currentSpec(session);
    if (a.version !== spec.v) return { ...refuse('SPEC_CONFLICT', `the spec is at v${spec.v}, not v${a.version}: comment on the current version`), version: spec.v };
    const all = splitLines(spec.text);
    const [s, e] = range(all, a, `spec v${spec.v}`);
    return { kind: 'spec', version: spec.v, ...placeOn(all, s, e) };
  }
  if (typeof a.file !== 'string' || !a.file) throw invalid('file must be a non-empty path');
  const snap = await env.snapshot();
  const entry = [snap.views.round, snap.views.whole].flatMap((v) => v.files).find((f) => f.path === a.file && f.status !== 'deleted');
  if (!entry) throw new Refusal('FILE_NOT_IN_VIEW', `${a.file} is not a working-tree file of the Round or Whole worktree view`);
  if (entry.binary || entry.tooLarge) throw new Refusal('BINARY_FILE', `${a.file} has no lines to comment on (binary or too large)`);
  const all = await snap.worktreeLines(a.file);
  if (!all) throw new Refusal('FILE_NOT_IN_VIEW', `${a.file} is not in the working tree`);
  const [s, e] = range(all, a, a.file);
  return { kind: 'lines', file: a.file, round: currentRound(session).n, ...placeOn(all, s, e) };
}

// A message by `author`, bumping the session's change counter.
function message(session, author, body) {
  const seq = bump(session, author);
  return { id: `m${seq}`, author, body, at: now(), seq, round: currentRound(session).n };
}

/** A thread as the API shows it: its anchor's place (`anchorView`), its last located lines (`quote`, line anchors only), and its messages. */
export const threadView = (t) => ({
  id: t.id, anchor: anchorView(t.anchor), quote: t.anchor.lines ?? null, status: t.status, outdated: t.outdated,
  openedBy: t.openedBy, createdAt: t.createdAt,
  messages: t.messages.map(({ id, author, body, at, round }) => ({ id, author, body, at, round })),
});

/** Thread counts: `open` and `resolved` by status (they sum to every thread), `outdated` those of either that lost their place. */
export function threadCounts(session) {
  const c = { open: 0, resolved: 0, outdated: 0 };
  for (const t of session.threads) {
    c[t.status]++;
    if (t.outdated) c.outdated++;
  }
  return c;
}

/** The threads on proposal `pid`, in id order. */
export const proposalThreads = (session, pid) => session.threads.filter((t) => t.anchor.kind === 'proposal' && t.anchor.proposalId === pid);

/** The threads of round `n`: each one with a message written in that round, and each one still open. */
export const roundThreads = (session, n) => session.threads.filter((t) => t.status === 'open' || t.messages.some((m) => m.round === n));

const findThread = (session, tid) => {
  const t = session.threads.find((x) => x.id === tid);
  if (!t) throw new Refusal('THREAD_UNKNOWN', `unknown thread: ${tid}`);
  return t;
};

/**
 * Best effort: follows the session's line threads before a reply or status change answers, so its view (and the
 * stored session) has their place now. A checkout that can't be read now (a refusal: gone, unreachable, …) leaves them
 * at their stored place: the write never fails for it, and the next read follows them.
 */
async function followFirst(session, env) {
  if (!threadFiles(session).length) return;
  try {
    await env.snapshot();
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
  }
}

const updateView = (u) => (u ? submissionView(u) : null);

/**
 * The human opens a thread on `anchor` ({kind: lines | spec | proposal | session, …}) with its first message `body`;
 * `update`: the update it composed (`composeUpdate`), or null.
 */
export const startThread = (id, { anchor, body } = {}) => attempt(() => inSession(id, async (session, env) => {
  needNotClosed(session);
  needBody(body);
  checkAnchor(anchor);
  const built = await buildAnchor(session, env, anchor);
  if (built.ok === false) return built;
  const thread = addThread(session, built, body);
  return { ok: true, thread: threadView(thread), update: updateView(composeUpdate(session, thread, thread.messages[0])) };
}));

/** Adds an open thread by the human on a built (stored-shape) anchor, `body` its first message; answers it. The caller holds the lock and has checked `body`. */
export function addThread(session, anchor, body) {
  const first = message(session, HUMAN, body);
  const thread = {
    id: `t${session.nextThread++}`, anchor, status: 'open', outdated: null,
    openedBy: HUMAN, createdAt: first.at, statusSeq: first.seq, messages: [first],
  };
  session.threads.push(thread);
  return thread;
}

/**
 * A reply on thread `tid` by `author(session)` (the human, or an agent the caller's role allows: that call's refusal
 * otherwise), answering the thread where its lines are now (`followFirst`) and the update a human reply composed
 * (`composeUpdate`; null for an agent's).
 */
export const reply = (id, tid, { body } = {}, author) => attempt(() => inSession(id, async (session, env) => {
  const by = author(session);
  needNotClosed(session);
  needBody(body);
  const thread = findThread(session, tid);
  await followFirst(session, env);
  const m = message(session, by, body);
  thread.messages.push(m);
  return { ok: true, thread: threadView(thread), update: updateView(composeUpdate(session, thread, m)) };
}));

/** The human resolves (`resolved`) or reopens (`open`) thread `tid`; its present status writes nothing (a follow it made is still stored). */
export const setThreadStatus = (id, tid, { status } = {}) => attempt(() => inSession(id, async (session, env) => {
  needNotClosed(session);
  if (!STATUSES.includes(status)) throw invalid(`status must be ${STATUSES.join(' or ')}`);
  const thread = findThread(session, tid);
  await followFirst(session, env);
  if (thread.status !== status) {
    thread.status = status;
    thread.statusSeq = bump(session, HUMAN);
  }
  return { ok: true, thread: threadView(thread) };
}));
