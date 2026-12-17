import { attempt, refuse } from './core/refusals.js';
import { attribute, regionsOf, withFile } from './attribution.js';
import { bump, needNotClosed, needWorker } from './actors.js';
import { inSession } from './views.js';
import { sessionLink } from './links.js';
import { supersedeLive } from './core/submissions.js';
import { applyCarry } from './carry.js';

// The round machine: a round opens `drafting` (the worker writes the working tree and proposes), `ready_round` moves it
// to `review` (the worker's turn ends; every working-tree change is now the user's), recording each proposal's regions
// so the reads can attribute the user's edits, and a delivered submission (src/submit.js) moves it to `submitted`.
// `reopen_round` (src/reopen.js) moves a round in review back to `drafting`, recording what its next `ready_round` carries.

export const currentRound = (session) => session.rounds[session.rounds.length - 1];

/** A new round `n`, drafting. */
export const newRound = (n, at) => ({ n, state: 'drafting', openedAt: at, readyAt: null, submittedAt: null, specVersion: null, choice: null, snapshot: null, record: null, commit: null, reopens: [] });

/** The last submitted round, or null before the first delivery. */
export const lastSubmitted = (session) => session.rounds.findLast((r) => r.state === 'submitted') ?? null;

/**
 * The round whose regions the working tree is attributed to now: the current round while it is in review (the user's
 * turn), else the last submitted round while the worker works its prompt (the next round drafting, or the session
 * finishing); null otherwise. Nobody else edits during the worker's turn, so that round's regions still hold.
 */
export function workRound(session) {
  const round = currentRound(session);
  if (round.state === 'review') return round;
  if (session.status === 'closed') return null;
  return round.state === 'drafting' || session.status === 'finishing' ? lastSubmitted(session) : null;
}

/** The proposals of round `n`, in file → line order of their first hunk. */
export const roundProposals = (session, n) => session.proposals.filter((p) => p.round === n).sort(byPlace);

const firstLine = (h) => (h.kind === 'text' ? h.newStart : 0);
const byPlace = (a, b) => a.hunks[0].file.localeCompare(b.hunks[0].file) || firstLine(a.hunks[0]) - firstLine(b.hunks[0]);

const unique = (xs) => [...new Set(xs)];

/** Working-tree files holding a `lines` region of `round`'s proposals (none for a round not yet readied). */
export const roundRegionFiles = (session, round) => (round?.readyAt
  ? unique(roundProposals(session, round.n).flatMap((p) => p.regions.filter((r) => r.kind === 'lines').map((r) => r.file)))
  : []);

/** Working-tree files a read of the session needs beside its views: those holding a `lines` region of a round in review. */
export function regionFiles(session) {
  const round = currentRound(session);
  return round.state === 'review' ? roundRegionFiles(session, round) : [];
}

/** The region files of the round the working tree is attributed to now (`workRound`). */
export const workRegionFiles = (session) => roundRegionFiles(session, workRound(session));

/** How many working-tree lines a region file may have to be attributed line by line; each file is held to it alone. */
export const MAX_ATTRIBUTED_LINES = 250_000;

/**
 * Lines of the region `files` as the snapshot prefetched them (`prefetchedLines`; nothing is read past it), or why not:
 * 'tooLarge' for a file over the prefetch's per-file size cap or over MAX_ATTRIBUTED_LINES, 'readLimit' for one past the
 * prefetch's byte total (the read's only limit over all its files).
 */
function regionLines(snap, files) {
  const read = new Map();
  for (const f of files) {
    const lines = snap.prefetchedLines(f);
    read.set(f, Array.isArray(lines) && lines.length > MAX_ATTRIBUTED_LINES ? 'tooLarge' : lines);
  }
  return (f) => read.get(f);
}

/**
 * `regionLines` for `ready_round`, which runs once: a file past the prefetch's byte total is read on its own, so a
 * `file` region it records for a text hunk always means its file was too large.
 */
export async function readyLines(snap, files) {
  const prefetched = regionLines(snap, files);
  const read = new Map();
  for (const f of files) {
    let lines = prefetched(f);
    if (lines === 'readLimit') {
      lines = await snap.worktreeLines(f);
      if (lines && lines.length > MAX_ATTRIBUTED_LINES) lines = 'tooLarge';
    }
    read.set(f, lines);
  }
  return (f) => read.get(f);
}

/** `round`'s proposals attributed over the snapshot's Round view and its region files (`attribute`); its regions must be recorded. */
export const attributeRound = (session, snap, round) =>
  attribute({ files: snap.views.round.files, proposals: roundProposals(session, round.n), linesOf: regionLines(snap, roundRegionFiles(session, round)) });

/** The current round under review, attributed over the snapshot (`attribute`); null while it is not in review. */
export function liveRound(session, snap) {
  const round = currentRound(session);
  return round.state === 'review' ? attributeRound(session, snap, round) : null;
}

/** Live Round hunks (with their file) that no proposal of the current round lists. */
export function unproposedHunks(session, snap) {
  const listed = new Set(roundProposals(session, currentRound(session).n).flatMap((p) => p.hunks.map((h) => h.id)));
  return snap.views.round.files.flatMap((f) => f.hunks.filter((h) => !listed.has(h.id)).map((h) => withFile(f, h)));
}

const hunkRef = ({ id, file, header }) => ({ id, file, header });
// The text-hunk files of the drafting round's proposals: `ready_round` reads them with its snapshot to record regions.
const draftFiles = (session) => unique(roundProposals(session, currentRound(session).n).flatMap((p) => p.hunks.filter((h) => h.kind === 'text').map((h) => h.file)));

/**
 * Worker only. Ends the worker's turn: the drafting round goes to review, and each proposal's hunks are re-read from
 * the live Round view (same ids) and its regions recorded on the working tree. Every live hunk must be proposed
 * (UNPROPOSED_HUNKS, `hunks`) and every proposed hunk still live (STALE_PROPOSALS, `proposals`). An empty round (nothing
 * proposed, nothing live) is readied too: the worker has nothing left, and the user commits or finishes from it.
 * Every live update is superseded: what the user wrote while the worker drafted now rides their submission.
 * A reopened round's proposals get the judgements its latest reopen carries (`applyCarry`): its first ready since then.
 */
export const readyRound = (id, caller) => attempt(() => inSession(id, async (session, env) => {
  const author = needWorker(session, caller);
  needNotClosed(session);
  const round = currentRound(session);
  if (round.state !== 'drafting') return refuse('ROUND_NOT_DRAFTING', `round ${round.n} is ${round.state}, not drafting`);
  const proposals = roundProposals(session, round.n);
  const snap = await env.snapshot();
  const live = new Map(snap.views.round.files.flatMap((f) => f.hunks.map((h) => [h.id, withFile(f, h)])));
  const stale = proposals.map((p) => ({ id: p.id, hunks: p.hunks.filter((h) => !live.has(h.id)).map((h) => h.id) })).filter((p) => p.hunks.length);
  if (stale.length) {
    return { ...refuse('STALE_PROPOSALS', `the working tree changed since ${stale.map((p) => p.id).join(', ')} were proposed: propose again`), proposals: stale };
  }
  const unproposed = unproposedHunks(session, snap);
  if (unproposed.length) {
    return { ...refuse('UNPROPOSED_HUNKS', `${unproposed.length} live hunks are in no proposal: propose or revert them`), hunks: unproposed.map(hunkRef) };
  }
  const linesOf = await readyLines(snap, draftFiles(session));
  for (const p of proposals) {
    p.hunks = p.hunks.map((h) => live.get(h.id));
    p.regions = regionsOf(p.hunks, linesOf, round.n);
  }
  supersedeLive(session, 'update');
  round.state = 'review';
  round.readyAt = new Date().toISOString();
  const seq = bump(session, author);
  const reopen = round.reopens.at(-1);
  if (reopen) for (const p of proposals) applyCarry(p, reopen.carry, seq, round.readyAt);
  return { ok: true, round: { n: round.n, state: round.state }, link: sessionLink(session.id) };
}, { prefetch: draftFiles }));
