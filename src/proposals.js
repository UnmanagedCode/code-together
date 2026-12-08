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
        regions: null, verdict: null, outcome: null,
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
 * The human's verdict on a proposal of the current round while it is in review (ROUND_NOT_IN_REVIEW otherwise):
 * `approved`, `rejected`, or null to clear it. A lost proposal cannot be approved (PROPOSAL_LOST). Setting the verdict it
 * already has writes nothing.
 */
export const setVerdict = (id, pid, verdict) => attempt(() => inSession(id, async (session, env) => {
  if (verdict !== null && !VERDICTS.includes(verdict)) throw invalid(`verdict must be ${VERDICTS.join(', ')} or null`);
  needNotClosed(session);
  const p = session.proposals.find((x) => x.id === pid);
  if (!p) return refuse('PROPOSAL_UNKNOWN', `unknown proposal: ${pid}`);
  const round = currentRound(session);
  if (p.round !== round.n || round.state !== 'review') return refuse('ROUND_NOT_IN_REVIEW', `${pid} is not in a round under review`);
  if (verdict === 'approved') {
    const live = await liveRound(session, await env.snapshot());
    if (live.proposals[pid].live === 'lost') return refuse('PROPOSAL_LOST', `${pid}'s lines can't be found after your edits: reject it, or leave it without a verdict`);
  }
  if ((p.verdict?.value ?? null) !== verdict) {
    p.verdict = verdict === null ? null : { value: verdict, seq: bump(session, HUMAN), at: new Date().toISOString() };
    if (verdict === null) bump(session, HUMAN);
  }
  return { ok: true, proposal: { id: p.id, verdict: p.verdict?.value ?? null } };
}, { prefetch: regionFiles }));
