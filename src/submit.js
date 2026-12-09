import * as store from './core/store.js';
import { attempt, refuse, Refusal } from './core/refusals.js';
import { recordResult as recordSent, storeSubmission, submissionView } from './core/submissions.js';
import { bump, HUMAN, needNotClosed } from './actors.js';
import { byProposalId } from './attribution.js';
import { currentSpec } from './spec.js';
import { currentRound, liveRound, newRound, regionFiles, roundProposals } from './rounds.js';
import { addThread, needBody, roundThreads } from './threads.js';
import { inSession, viewSession, VIEWS } from './views.js';
import { renderPrompt } from './prompt.js';

// Submitting a round: the human's verdicts, edits, threads and choice become the prompt the conductor relays to the
// worker. Preview writes nothing; compose freezes what the prompt says (the round's record) and stores the submission
// pending; the UI sends it through cc's bridge and records the result; a delivered one settles the round.

export const MODES = ['continue', 'commit'];
/** The longest commit message a choice may carry, in characters. */
export const MAX_COMMIT_MESSAGE_CHARS = 5_000;

const invalid = (reason) => new Refusal('INVALID_ARGUMENT', reason);

/** `c` as a round's choice {mode, message, finish}: the message trimmed (blank: null, the worker writes it), commit mode only. */
export function checkChoice(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw invalid('choice must be an object {mode, message, finish}');
  if (!MODES.includes(c.mode)) throw invalid(`choice.mode must be ${MODES.join(' or ')}`);
  if (typeof c.finish !== 'boolean') throw invalid('choice.finish must be a boolean');
  if (c.message !== undefined && c.message !== null && typeof c.message !== 'string') throw invalid('choice.message must be a string or null');
  const message = c.message?.trim() || null;
  if (message && c.mode !== 'commit') throw invalid('a commit message goes with mode commit only');
  if (message && message.length > MAX_COMMIT_MESSAGE_CHARS) throw new Refusal('BODY_TOO_LARGE', `the commit message is ${message.length} characters; the limit is ${MAX_COMMIT_MESSAGE_CHARS}`);
  return { mode: c.mode, message, finish: c.finish };
}

// The note: absent or a string; a non-blank one is held to the thread body limits.
function checkNote(note) {
  if (note !== undefined && note !== null && typeof note !== 'string') throw invalid('note must be a string');
  const body = (note ?? '').trim();
  if (body) needBody(body);
  return body;
}

/** The changed new-side lines of a text hunk as `L<a>-L<b>` (a deletion counts at the line after it). */
function span(h) {
  const at = [];
  let n = h.newStart;
  for (const l of h.lines) {
    if (l.t === 'add') at.push(n);
    if (l.t === 'del') at.push(n); else n++;
  }
  const a = Math.min(...at);
  const b = Math.max(...at);
  return b > a ? `L${a}-L${b}` : `L${a}`;
}

/** The user's changes as places, one per file: its changed lines, or what the file is (`new file`, `deleted`, `file-level change`). */
export function changePlaces(hunks) {
  const by = new Map();
  for (const h of hunks) {
    if (!by.has(h.file)) by.set(h.file, { status: h.fileStatus, spans: [] });
    if (h.kind === 'text') by.get(h.file).spans.push(span(h));
  }
  return [...by].map(([file, { status, spans }]) => ({
    file, place: status === 'added' ? '(new file)' : status === 'deleted' ? '(deleted)' : spans.length ? spans.join(', ') : '(file-level change)',
  }));
}

/** Groups of entangled proposals (joined by one of the user's edits), each in id order, from `attribute`'s `entangledWith`. */
function entangledGroups(ids, att) {
  const seen = new Set();
  const groups = [];
  for (const id of ids) {
    if (seen.has(id) || !att[id].entangledWith.length) continue;
    const group = [];
    const todo = [id];
    while (todo.length) {
      const x = todo.pop();
      if (seen.has(x)) continue;
      seen.add(x);
      group.push(x);
      todo.push(...att[x].entangledWith);
    }
    groups.push(group.sort(byProposalId));
  }
  return groups;
}

const firstLine = (body) => body.split('\n').find((l) => l.trim()) ?? '';
const snapshotOf = (snap) => ({
  headSha: snap.headSha, mergeBase: snap.mergeBase,
  views: Object.fromEntries(VIEWS.map((v) => [v, {
    fingerprint: snap.views[v].fingerprint,
    files: snap.views[v].files.map((f) => ({ path: f.path, status: f.status, additions: f.additions, deletions: f.deletions, hunkIds: f.hunks.map((h) => h.id) })),
  }])),
});

/**
 * Everything a submission of the current round (in review) says, over one snapshot: the proposals with their verdicts
 * and live attribution, the user's changes, the threads to answer (the round's threads whose newest message is the
 * human's), the spec change, what blocks it (`blockers`, in the order compose refuses them), and the record to freeze.
 */
function draft(session, snap, choice) {
  const round = currentRound(session);
  const live = liveRound(session, snap);
  const proposals = roundProposals(session, round.n).map((p) => {
    const att = live.proposals[p.id];
    return { id: p.id, title: p.title, verdict: p.verdict?.value ?? null, edited: att.live === 'edited', lost: att.live === 'lost', regions: att.regions, att };
  });
  const verdictOf = Object.fromEntries(proposals.map((x) => [x.id, x.verdict]));
  const blockers = [];
  const lostApproved = proposals.filter((x) => x.verdict === 'approved' && x.lost).map((x) => x.id);
  if (lostApproved.length) {
    blockers.push({ code: 'PROPOSAL_LOST', reason: `${lostApproved.join(', ')} can't be found after your edits, so can't be approved: reject them or clear their verdict`, proposals: lostApproved });
  }
  const torn = entangledGroups(proposals.map((x) => x.id), live.proposals).filter((g) => new Set(g.map((id) => verdictOf[id])).size > 1);
  if (torn.length) {
    blockers.push({ code: 'ENTANGLED_VERDICTS', reason: `your edits joined ${torn.map((g) => g.join(' and ')).join('; ')}: give each group one verdict`, groups: torn });
  }
  const canCommit = snap.views.staged.files.length > 0 || proposals.some((x) => x.verdict === 'approved');
  if (choice.finish && choice.mode === 'continue' && canCommit) {
    blockers.push({ code: 'FINISH_NEEDS_COMMIT', reason: 'finishing lands the worktree: commit what is approved and staged (choose Commit)' });
  }
  const threads = roundThreads(session, round.n).filter((t) => t.messages.at(-1).author.kind === 'human')
    .map((t) => ({ id: t.id, anchor: t.anchor, outdated: !!t.outdated, status: t.status, line: firstLine(t.messages.at(-1).body) }));
  const mine = session.spec.filter((v) => v.round === round.n && v.by.kind === 'human');
  const spec = mine.length ? { from: mine[0].v - 1, to: currentSpec(session).v } : null;
  const record = {
    proposals: Object.fromEntries(proposals.map((x) => [x.id, {
      verdict: x.verdict, live: x.att.live, edited: x.edited, entangledWith: x.att.entangledWith, regions: x.att.regions, liveHunks: x.att.liveHunks,
    }])),
    userChanges: live.userChanges,
    threads: roundThreads(session, round.n).map((t) => t.id),
  };
  return { round, proposals, userChanges: changePlaces(live.userChanges), threads, spec, blockers, canCommit, record, staged: snap.views.staged.files.length };
}

const promptOf = (session, d, choice, note) => renderPrompt({
  session: { id: session.id, project: session.project, worktree: session.worktree, worker: session.worker },
  round: d.round.n, proposals: d.proposals, userChanges: d.userChanges, choice, spec: d.spec, threads: d.threads, note,
});

// The current round must be in review: what a submission judges.
function needReview(session) {
  needNotClosed(session);
  const round = currentRound(session);
  if (round.state !== 'review') throw new Refusal('ROUND_NOT_IN_REVIEW', `round ${round.n} is ${round.state}: a round is submitted while it is in review`);
}

/**
 * The recap behind Submit round and Finish session, writing nothing: counts, the user's changes, the threads to
 * answer, the spec change, what blocks the submission (`blockers`: {code, reason, proposals? | groups?}), whether
 * anything can be committed (`canCommit`: approved proposals or a non-empty Staged view) and the prompt text (the
 * note's thread id predicted). The checkout must be readable.
 */
export const previewSubmission = (id, { choice, note } = {}) => attempt(() => viewSession(id, async (session, env) => {
  needReview(session);
  const c = checkChoice(choice);
  const body = checkNote(note);
  const d = draft(session, await env.snapshot(), c);
  const count = (pred) => d.proposals.filter(pred).length;
  return {
    ok: true,
    recap: {
      round: d.round.n,
      counts: {
        approved: count((x) => x.verdict === 'approved'), approvedEdited: count((x) => x.verdict === 'approved' && x.edited),
        rejected: count((x) => x.verdict === 'rejected'), noVerdict: count((x) => !x.verdict), lost: count((x) => x.lost),
        userChanges: d.record.userChanges.length,
      },
      userChanges: d.userChanges, threads: d.threads.length, spec: d.spec, staged: d.staged, canCommit: d.canCommit,
      blockers: d.blockers,
      text: promptOf(session, d, c, body ? { id: `t${session.nextThread}`, body } : null),
    },
  };
}, { prefetch: regionFiles }));

/**
 * Composes the current round's submission to the conductor and stores it pending (superseding a pending or failed
 * one). Refuses what `previewSubmission` lists as blockers (PROPOSAL_LOST `proposals`, ENTANGLED_VERDICTS `groups`,
 * FINISH_NEEDS_COMMIT). Freezes the verdicts, the round's record (attribution, the user's changes, its threads), the
 * choice, the spec version and the snapshot's view listings. A non-blank `note` becomes a human thread on the session.
 */
export const composeSubmission = (id, { choice, note } = {}) => attempt(() => inSession(id, async (session, env) => {
  needReview(session);
  const c = checkChoice(choice);
  const body = checkNote(note);
  const snap = await env.snapshot();
  const d = draft(session, snap, c);
  if (d.blockers.length) {
    const { code, reason, ...details } = d.blockers[0];
    return { ...refuse(code, reason), ...details };
  }
  const noteThread = body ? addThread(session, { kind: 'session' }, body) : null;
  if (noteThread) d.record.threads.push(noteThread.id);
  const frozen = {
    verdicts: Object.fromEntries(d.proposals.map((x) => [x.id, x.verdict])),
    record: d.record, choice: c, specVersion: currentSpec(session).v, snapshot: snapshotOf(snap),
  };
  const text = promptOf(session, d, c, noteThread ? { id: noteThread.id, body } : null);
  const sub = storeSubmission(session, { round: d.round.n, recipient: session.conductor, text, frozen });
  bump(session, HUMAN);
  return { ok: true, submission: submissionView(sub) };
}, { prefetch: regionFiles }));

/**
 * A delivered submission settles its round: `submitted`, with the frozen choice, spec version, snapshot and record
 * (what the prompt said), its proposals' verdicts set to the frozen ones; then round n+1 opens drafting, or with
 * `finish` the session goes `finishing` and no round opens.
 */
function settle(session, sub) {
  const round = currentRound(session);
  if (round.n !== sub.round || round.state !== 'review') throw new Refusal('ROUND_NOT_IN_REVIEW', `round ${sub.round} is no longer in review`);
  const { frozen } = sub;
  const at = sub.deliveredAt;
  const seq = bump(session, HUMAN);
  Object.assign(round, { state: 'submitted', submittedAt: at, choice: frozen.choice, specVersion: frozen.specVersion, snapshot: frozen.snapshot, record: frozen.record });
  for (const p of roundProposals(session, round.n)) {
    const v = frozen.verdicts[p.id] ?? null;
    if ((p.verdict?.value ?? null) !== v) p.verdict = v ? { value: v, seq, at } : null;
  }
  if (frozen.choice.finish) session.status = 'finishing';
  else session.rounds.push(newRound(round.n + 1, at));
}

/** Records the UI's report of sending submission `sid` (`{ok, code?}`); a delivered one settles its round (`settle`). */
export const recordResult = (id, sid, result) => attempt(() => store.mutate(id, (session) => {
  needNotClosed(session);
  const sub = recordSent(session, sid, result ?? {}, (s) => settle(session, s));
  if (sub.status === 'failed') bump(session, HUMAN);
  return { ok: true, submission: submissionView(sub) };
}));
