import { attempt, refuse, Refusal } from './core/refusals.js';
import { bump, HUMAN, needNotClosed, needWorker } from './actors.js';
import { withFile } from './attribution.js';
import { currentRound, liveRound, regionFiles, roundProposals, unproposedHunks } from './rounds.js';
import { inSession } from './views.js';

/** The longest proposal title, in characters; a longer one is clipped. */
export const MAX_PROPOSAL_TITLE_CHARS = 120;
/** The longest `why` (markdown), in characters. */
export const MAX_WHY_CHARS = 20_000;
/** The longest spec reference, in characters; a longer one is clipped. */
export const MAX_SPEC_REF_CHARS = 200;

export const VERDICTS = ['approved', 'rejected'];

const invalid = (reason) => new Refusal('INVALID_ARGUMENT', reason);

/**
 * A proposal's state: `committed`/`staged` from its outcome, else `approved`/`rejected` from its verdict, else `proposed`;
 * with the flags of its live attribution (`attribute`, null when the round is not in review or unreadable).
 */
export function proposalState(p, live) {
  const state = p.outcome?.value ?? p.verdict?.value ?? 'proposed';
  return { state, edited: live?.live === 'edited', lost: live?.live === 'lost', entangled: (live?.entangledWith.length ?? 0) > 0 };
}

// One `propose` item, checked: {title, why, hunks, specRef}.
function checkItem(x, i) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw invalid(`proposals[${i}] must be an object {title, why, hunks, spec?}`);
  if (typeof x.title !== 'string' || !x.title.trim()) throw invalid(`proposals[${i}].title must be a non-blank string`);
  if (typeof x.why !== 'string' || !x.why.trim()) throw invalid(`proposals[${i}].why must be a non-blank string`);
  if (x.why.length > MAX_WHY_CHARS) throw new Refusal('BODY_TOO_LARGE', `proposals[${i}].why is ${x.why.length} characters; the limit is ${MAX_WHY_CHARS}`);
  if (x.spec !== undefined && x.spec !== null && typeof x.spec !== 'string') throw invalid(`proposals[${i}].spec must be a string`);
  if (!Array.isArray(x.hunks) || x.hunks.some((h) => typeof h !== 'string')) throw invalid(`proposals[${i}].hunks must be an array of hunk ids`);
  if (!x.hunks.length) throw new Refusal('PROPOSAL_EMPTY', `proposals[${i}] ("${x.title.trim()}") lists no hunks`);
  return { title: x.title.trim().slice(0, MAX_PROPOSAL_TITLE_CHARS), why: x.why, hunks: x.hunks, specRef: x.spec?.trim().slice(0, MAX_SPEC_REF_CHARS) || null };
}

const hunkKey = (ids) => [...ids].sort().join(',');

/**
 * Worker only, while the round is drafting. Replaces the round's proposals with `items` ({title, why, hunks: [hunkId],
 * spec?}), each hunk a live Round hunk (HUNK_UNKNOWN, `hunks`) listed once in all (HUNK_TWICE). A proposal listing the
 * same hunk set as one it replaces keeps its id (`kept`). The hunks are frozen as they are now. Answers the round, the
 * proposals and the live hunk ids still in none (`unproposed`).
 */
export const propose = (id, items, caller) => attempt(() => inSession(id, async (session, env) => {
  const author = needWorker(session, caller);
  needNotClosed(session);
  const round = currentRound(session);
  if (round.state !== 'drafting') return refuse('ROUND_NOT_DRAFTING', `round ${round.n} is ${round.state}: proposals are made while it is drafting`);
  if (!Array.isArray(items)) throw invalid('proposals must be an array');
  const checked = items.map(checkItem);
  const all = checked.flatMap((x) => x.hunks);
  const twice = [...new Set(all.filter((h, i) => all.indexOf(h) !== i))];
  if (twice.length) return { ...refuse('HUNK_TWICE', `hunks listed more than once: ${twice.join(', ')}`), hunks: twice };
  const snap = await env.snapshot();
  const live = new Map(snap.views.round.files.flatMap((f) => f.hunks.map((h) => [h.id, withFile(f, h)])));
  const unknown = all.filter((h) => !live.has(h));
  if (unknown.length) return { ...refuse('HUNK_UNKNOWN', `not hunks of the live Round view: ${unknown.join(', ')}`), hunks: unknown };

  const before = new Map(roundProposals(session, round.n).map((p) => [hunkKey(p.hunks.map((h) => h.id)), p]));
  const seq = bump(session, author);
  const at = new Date().toISOString();
  const made = checked.map((x) => {
    const kept = before.get(hunkKey(x.hunks));
    return {
      kept: !!kept,
      p: {
        id: kept?.id ?? `p${session.nextProposal++}`, round: round.n, title: x.title, why: x.why, specRef: x.specRef,
        proposedBy: author, seq, createdAt: kept?.createdAt ?? at, hunks: x.hunks.map((h) => live.get(h)),
        regions: null, verdict: null, accepted: [], outcome: null,
      },
    };
  });
  session.proposals = [...session.proposals.filter((p) => p.round !== round.n), ...made.map((m) => m.p)];
  return {
    ok: true, round: { n: round.n, state: round.state },
    proposals: made.map(({ p, kept }) => ({ id: p.id, title: p.title, hunks: p.hunks.map((h) => h.id), kept })),
    unproposed: unproposedHunks(session, snap).map((h) => h.id),
  };
}));

/**
 * What happens to the region of frozen hunk `hunkId` of a proposal (or of a record entry): `approved` when the proposal
 * is approved or that hunk is accepted, else the proposal's verdict (`rejected` or null). `verdict` is the value. The
 * judge answers by frozen hunk id, each in O(1).
 */
export function regionJudge({ verdict, accepted }) {
  const acc = new Set(accepted);
  return (hunkId) => (verdict === 'approved' || acc.has(hunkId) ? 'approved' : verdict);
}

/**
 * The normal form of proposal `p`'s verdict and accepted hunks: approval accepts every hunk (`accepted` empty), and
 * every hunk accepted is approval; `accepted` lists frozen hunk ids in `p.hunks` order.
 */
export function normalizeVerdict(p, verdict, accepted) {
  const ids = p.hunks.map((h) => h.id);
  const want = new Set(accepted);
  const acc = ids.filter((h) => want.has(h));
  if (verdict === 'approved' || (acc.length && acc.length === ids.length)) return { verdict: 'approved', accepted: [] };
  return { verdict, accepted: acc };
}

// Writes form `f` (`normalizeVerdict`'s) onto `p` when it differs, bumping the human's seq once.
function setForm(session, p, f) {
  const sameVerdict = (p.verdict?.value ?? null) === f.verdict;
  if (sameVerdict && p.accepted.join('\n') === f.accepted.join('\n')) return;
  const seq = bump(session, HUMAN);
  if (!sameVerdict) p.verdict = f.verdict === null ? null : { value: f.verdict, seq, at: new Date().toISOString() };
  p.accepted = f.accepted;
}

const verdictView = (p) => ({ id: p.id, verdict: p.verdict?.value ?? null, accepted: p.accepted });

// The proposal `pid` of the current round in review, for the human to judge.
function judged(session, pid) {
  needNotClosed(session);
  const p = session.proposals.find((x) => x.id === pid);
  if (!p) throw new Refusal('PROPOSAL_UNKNOWN', `unknown proposal: ${pid}`);
  const round = currentRound(session);
  if (p.round !== round.n || round.state !== 'review') throw new Refusal('ROUND_NOT_IN_REVIEW', `${pid} is not in a round under review`);
  return p;
}

async function needFound(session, env, pid, what) {
  const live = liveRound(session, await env.snapshot());
  if (live.proposals[pid].live === 'lost') throw new Refusal('PROPOSAL_LOST', `${pid}'s lines can't be found after your edits, so ${what}: reject it, or leave it without a verdict`);
}

/**
 * The human's verdict on a proposal of the current round while it is in review (ROUND_NOT_IN_REVIEW otherwise):
 * `approved`, `rejected`, or null to clear it, in the normal form (`normalizeVerdict`): approval clears the accepted
 * hunks, `rejected` and null keep them (with hunks accepted, `rejected` rejects the rest). A lost proposal cannot be
 * approved (PROPOSAL_LOST). Setting the verdict it already has writes nothing.
 */
export const setVerdict = (id, pid, verdict) => attempt(() => inSession(id, async (session, env) => {
  if (verdict !== null && !VERDICTS.includes(verdict)) throw invalid(`verdict must be ${VERDICTS.join(', ')} or null`);
  const p = judged(session, pid);
  if (verdict === 'approved') await needFound(session, env, pid, 'it can\'t be approved');
  setForm(session, p, normalizeVerdict(p, verdict, p.accepted));
  return { ok: true, proposal: verdictView(p) };
}, { prefetch: regionFiles }));

/**
 * The human accepts (`accepted: true`) or un-accepts frozen hunks `hunks` of a proposal of the current round in review
 * (HUNK_UNKNOWN, `hunks`, for ids not its own), in the normal form (`normalizeVerdict`): un-accepting a hunk of an
 * approved proposal clears the approval and accepts its other hunks. A lost proposal gains no accepted hunk
 * (PROPOSAL_LOST); un-accepting is always allowed. An unchanged state writes nothing.
 */
export const setAccepted = (id, pid, { hunks, accepted } = {}) => attempt(() => inSession(id, async (session, env) => {
  if (!Array.isArray(hunks) || !hunks.length || hunks.some((h) => typeof h !== 'string')) throw invalid('hunks must be a non-empty array of hunk ids');
  if (typeof accepted !== 'boolean') throw invalid('accepted must be a boolean');
  const p = judged(session, pid);
  if (hunks.length > p.hunks.length) throw invalid(`hunks must list at most ${pid}'s ${p.hunks.length} hunk ids`);
  const own = new Set(p.hunks.map((x) => x.id));
  const unknown = hunks.filter((h) => !own.has(h));
  if (unknown.length) return { ...refuse('HUNK_UNKNOWN', `not hunks of ${pid}: ${unknown.join(', ')}`), hunks: unknown };
  if (accepted) await needFound(session, env, pid, 'no hunk of it can be accepted');
  const approved = p.verdict?.value === 'approved';
  const was = approved ? p.hunks.map((h) => h.id) : p.accepted;
  const drop = new Set(hunks);
  const next = accepted ? [...was, ...hunks] : was.filter((h) => !drop.has(h));
  setForm(session, p, normalizeVerdict(p, approved ? (accepted ? 'approved' : null) : p.verdict?.value ?? null, next));
  return { ok: true, proposal: verdictView(p) };
}, { prefetch: regionFiles }));
