import * as store from './core/store.js';
import { attempt, refuse, Refusal } from './core/refusals.js';
import { recordResult as recordSent, storeSubmission, submissionView } from './core/submissions.js';
import { bump, HUMAN, needNotClosed } from './actors.js';
import { byProposalId } from './attribution.js';
import { regionJudge } from './proposals.js';
import { currentSpec, specChange } from './spec.js';
import { currentRound, liveRound, newRound, regionFiles, roundProposals } from './rounds.js';
import { addThread, needBody, roundThreads } from './threads.js';
import { firstLine, threadPlace, threadRow } from './threadRows.js';
import { inSession, viewSession, VIEWS } from './views.js';
import { supersededHeldThreads } from './updates.js';
import { gateOf, HOLDING_ANCHORS, renderNotice, renderPrompt } from './prompt.js';

// Submitting a round: the human's verdicts, edits, threads and choice become the prompt the worker receives: at once, or
// after the conductor releases a held round (`src/release.js`). Preview writes nothing; compose freezes what the prompt
// says (the round's record) and stores the submission pending; the UI sends it through cc's bridge and records the
// result; a delivered one settles the round, a delivered notice of a held one holds it.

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

/** The changed new-side lines of a text hunk as `L<a>-L<b>` (a deletion counts at the line after it). A loop, not a spread: a hunk can hold any number of lines. */
function span(h) {
  let a = Infinity;
  let b = -Infinity;
  let n = h.newStart;
  for (const l of h.lines) {
    if (l.t === 'add' || l.t === 'del') { a = Math.min(a, n); b = Math.max(b, n); }
    if (l.t !== 'del') n++;
  }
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

/**
 * The live hunks whose holding regions (`liveHunkIds`, across the proposals `ps`: {id, verdict, accepted, regions}) are
 * judged apart: `torn`, groups of entangled proposals (each in id order, the groups in `ps` order) where regions of different proposals holding
 * one hunk have different effective verdicts (`regionJudge`); `joined`, proposals where one hunk is held by an
 * accepted and an unaccepted region of their own.
 */
export function judgedApart(ps) {
  const holders = new Map(); // live hunk id → proposal id → the verdicts of its regions holding it
  for (const x of ps) {
    const verdictOf = regionJudge(x);
    for (const g of x.regions) {
      const v = verdictOf(g.hunkId);
      for (const hid of g.liveHunkIds) {
        if (!holders.has(hid)) holders.set(hid, new Map());
        const byPid = holders.get(hid);
        if (!byPid.has(x.id)) byPid.set(x.id, new Set());
        byPid.get(x.id).add(v);
      }
    }
  }
  const links = new Map(ps.map((x) => [x.id, new Set()]));
  const tornIds = new Set();
  const joined = new Set();
  for (const byPid of holders.values()) {
    const ids = [...byPid.keys()];
    // Linked to the first holder both ways: enough for the groups, which are connected components.
    for (const b of ids.slice(1)) { links.get(ids[0]).add(b); links.get(b).add(ids[0]); }
    const verdicts = new Set();
    for (const [id, vs] of byPid) {
      if (vs.size > 1) joined.add(id);
      for (const v of vs) verdicts.add(v);
    }
    if (ids.length > 1 && verdicts.size > 1) for (const id of ids) tornIds.add(id);
  }
  // The entangled groups (connected by shared hunks) holding a torn hunk.
  const seen = new Set();
  const torn = [];
  for (const x of ps) {
    if (seen.has(x.id) || !tornIds.has(x.id)) continue;
    const group = [];
    const todo = [x.id];
    while (todo.length) {
      const y = todo.pop();
      if (seen.has(y)) continue;
      seen.add(y);
      group.push(y);
      todo.push(...links.get(y));
    }
    torn.push(group.sort(byProposalId));
  }
  return { torn, joined: [...joined].sort(byProposalId) };
}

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
 * human's, and those of the round's updates superseded while held: `supersededHeldThreads`), the spec change, what blocks it (`blockers`, in the order compose refuses them), and the record to freeze.
 */
function draft(session, snap, choice) {
  const round = currentRound(session);
  const live = liveRound(session, snap);
  const proposals = roundProposals(session, round.n).map((p) => {
    const att = live.proposals[p.id];
    return {
      id: p.id, title: p.title, verdict: p.verdict?.value ?? null, accepted: p.accepted, edited: att.live === 'edited', lost: att.live === 'lost', regions: att.regions, att,
    };
  });
  const blockers = [];
  const lostApproved = proposals.filter((x) => (x.verdict === 'approved' || x.accepted.length) && x.lost).map((x) => x.id);
  if (lostApproved.length) {
    blockers.push({ code: 'PROPOSAL_LOST', reason: `${lostApproved.join(', ')} can't be found after your edits, so can't be approved: un-accept their hunks, and reject them or clear their verdict`, proposals: lostApproved });
  }
  const { torn, joined } = judgedApart(proposals);
  if (torn.length) {
    blockers.push({ code: 'ENTANGLED_VERDICTS', reason: `your edits joined ${torn.map((g) => g.join(' and ')).join('; ')}: give each group one verdict`, groups: torn });
  }
  if (joined.length) {
    blockers.push({ code: 'JOINED_HUNKS', reason: `your edits joined an accepted hunk of ${joined.join(', ')} with one that is not: accept or un-accept them together`, proposals: joined });
  }
  const canCommit = snap.views.staged.files.length > 0 || proposals.some((x) => x.verdict === 'approved' || x.accepted.length);
  if (choice.finish && choice.mode === 'continue' && canCommit) {
    blockers.push({ code: 'FINISH_NEEDS_COMMIT', reason: 'finishing lands the worktree: commit what is approved and staged (choose Commit)' });
  }
  const unanswered = roundThreads(session, round.n).filter((t) => t.messages.at(-1).author.kind === 'human');
  const listed = new Set([...unanswered.map((t) => t.id), ...supersededHeldThreads(session, round.n)]);
  const threads = session.threads.filter((t) => listed.has(t.id)).map(threadRow);
  const spec = specChange(session, round.n);
  const holds = {
    spec: specChange(session, round.n, (v) => v.by.kind === 'human'),
    threads: unanswered.filter((t) => HOLDING_ANCHORS.includes(t.anchor.kind) && t.messages.at(-1).round === round.n)
      .map(({ id, anchor, messages }) => ({ id, place: threadPlace(anchor), line: firstLine(messages.at(-1).body) })),
  };
  const record = {
    proposals: Object.fromEntries(proposals.map((x) => [x.id, {
      verdict: x.verdict, accepted: x.accepted, live: x.att.live, edited: x.edited, entangledWith: x.att.entangledWith, regions: x.att.regions, liveHunks: x.att.liveHunks,
    }])),
    userChanges: live.userChanges,
    threads: roundThreads(session, round.n).map((t) => t.id),
  };
  return { round, proposals, userChanges: changePlaces(live.userChanges), threads, spec, holds, blockers, canCommit, record, staged: snap.views.staged.files.length };
}

/** renderPrompt's input from a draft, without the choice and the note: JSON, so the UI can render it as compose will. */
const promptInput = (session, d) => ({
  session: { id: session.id, project: session.project, worktree: session.worktree, worker: session.worker },
  round: d.round.n,
  proposals: d.proposals.map(({ id, title, verdict, accepted, edited, lost, regions }) => ({
    id, title, verdict, edited, lost,
    regions: regions.map(({ hunkId, file, startLine, endLine, live }) => ({ file, startLine, endLine, accepted: accepted.includes(hunkId), edited: live === 'edited' })),
  })),
  userChanges: d.userChanges, spec: d.spec, threads: d.threads,
});

// The current round must be in review: what a submission judges.
function needReview(session) {
  needNotClosed(session);
  const round = currentRound(session);
  if (round.state !== 'review') throw new Refusal('ROUND_NOT_IN_REVIEW', `round ${round.n} is ${round.state}: a round is submitted while it is in review`);
}

/**
 * The recap behind Submit round and Finish session, writing nothing (not even a thread follow): counts, the user's
 * changes, the threads to answer, every open thread of the session (`openThreads`, as `threadRow`s), the spec change, what blocks the submission (`blockers`: {code, reason, proposals? |
 * groups?}), what holds it for the conductor (`holds`: {spec, threads}, `gateOf`'s input), whether anything can be committed (`canCommit`: approved proposals or a non-empty Staged view), and the
 * prompt's input (`prompt`: renderPrompt's argument without `choice` and `note`) with the note's predicted thread id
 * (`noteId`). The checkout must be readable.
 */
export const previewSubmission = (id, { choice } = {}) => attempt(() => viewSession(id, async (session, env) => {
  needReview(session);
  const c = checkChoice(choice);
  const d = draft(session, await env.snapshot(), c);
  const count = (pred) => d.proposals.filter(pred).length;
  return {
    ok: true,
    recap: {
      round: d.round.n,
      counts: {
        approved: count((x) => x.verdict === 'approved'), approvedEdited: count((x) => x.verdict === 'approved' && x.edited),
        rejected: count((x) => x.verdict === 'rejected' && !x.accepted.length), noVerdict: count((x) => !x.verdict && !x.accepted.length),
        partial: count((x) => x.accepted.length > 0), lost: count((x) => x.lost),
        userChanges: d.record.userChanges.length,
      },
      userChanges: d.userChanges, threads: d.threads.length, spec: d.spec, holds: d.holds, staged: d.staged, canCommit: d.canCommit,
      openThreads: session.threads.filter((t) => t.status === 'open').map(threadRow),
      blockers: d.blockers,
      prompt: promptInput(session, d), noteId: `t${session.nextThread}`,
    },
  };
}, { prefetch: regionFiles, persist: false }));

/**
 * Whether submission `sid` may be sent again (Retry, Re-send): it is pending or failed (SUBMISSION_NOT_PENDING). A round's
 * must still be in review, and the Round view as it was composed (ROUND_MOVED otherwise, with the frozen `choice`):
 * a re-send must not carry changes its frozen record does not show. An update's session must not be closed; a live
 * update means the worker still works (`ready_round` supersedes them). Writes nothing.
 */
export const checkResend = (id, sid) => attempt(() => viewSession(id, async (session, env) => {
  const sub = session.submissions.find((s) => s.id === sid);
  if (!sub) return refuse('SUBMISSION_UNKNOWN', `unknown submission: ${sid}`);
  if (sub.kind === 'update') needNotClosed(session);
  if (sub.status !== 'pending' && sub.status !== 'failed') return refuse('SUBMISSION_NOT_PENDING', `submission ${sid} is ${sub.status}`);
  if (sub.kind === 'update') return { ok: true, submission: submissionView(sub) };
  needReview(session);
  const snap = await env.snapshot();
  if (snap.views.round.fingerprint !== sub.frozen.snapshot.views.round.fingerprint) {
    return { ...refuse('ROUND_MOVED', `the Round view changed since round ${sub.round}'s prompt was composed: compose it again`), choice: sub.frozen.choice };
  }
  return { ok: true, submission: submissionView(sub) };
}, { persist: false }));

/**
 * Composes the current round's submission and stores it pending (superseding a pending, failed or held round): the prompt
 * to the worker, or, when `gateOf` finds something the conductor must settle, the notice to the conductor (the worker's
 * prompt is kept as `prompt` for the release). Refuses what `previewSubmission` lists as blockers (PROPOSAL_LOST `proposals`, ENTANGLED_VERDICTS `groups`,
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
  const noted = noteThread ? { id: noteThread.id, body } : null;
  const input = { ...promptInput(session, d), choice: c, note: noted };
  const prompt = renderPrompt(input);
  const gate = gateOf(d.holds, noted);
  const frozen = {
    input,
    verdicts: Object.fromEntries(d.proposals.map((x) => [x.id, x.verdict])),
    accepted: Object.fromEntries(d.proposals.map((x) => [x.id, x.accepted])),
    record: d.record, choice: c, specVersion: currentSpec(session).v, snapshot: snapshotOf(snap),
  };
  const sub = storeSubmission(session, { kind: 'round', round: d.round.n, ...(gate
    ? { recipient: session.conductor, text: renderNotice({ session: input.session, round: d.round.n, choice: c, gate }), gate }
    : { recipient: session.worker, text: prompt, gate: null }), prompt, frozen });
  bump(session, HUMAN);
  return { ok: true, submission: submissionView(sub) };
}, { prefetch: regionFiles }));

/**
 * A delivered submission settles its round: `submitted`, with the frozen choice, spec version, snapshot and record
 * (what the prompt said), its proposals' verdicts set to the frozen ones; then round n+1 opens drafting, or with
 * `finish` the session goes `finishing` and no round opens.
 */
export function settle(session, sub, by = HUMAN) {
  const round = currentRound(session);
  if (round.n !== sub.round || round.state !== 'review') throw new Refusal('ROUND_NOT_IN_REVIEW', `round ${sub.round} is no longer in review`);
  const { frozen } = sub;
  const at = sub.deliveredAt;
  const seq = bump(session, by);
  Object.assign(round, { state: 'submitted', submittedAt: at, choice: frozen.choice, specVersion: frozen.specVersion, snapshot: frozen.snapshot, record: frozen.record });
  for (const p of roundProposals(session, round.n)) {
    const v = frozen.verdicts[p.id] ?? null;
    if ((p.verdict?.value ?? null) !== v) p.verdict = v ? { value: v, seq, at } : null;
    p.accepted = frozen.accepted[p.id] ?? [];
  }
  if (frozen.choice.finish) session.status = 'finishing';
  else session.rounds.push(newRound(round.n + 1, at));
}

/** Records the UI's report of sending submission `sid` (`{ok, code?}`); a delivered round settles (`settle`), a delivered update is only recorded. */
export const recordResult = (id, sid, result) => attempt(() => store.mutate(id, (session) => {
  needNotClosed(session);
  const sub = recordSent(session, sid, result ?? {}, (s) => { if (s.kind === 'round') settle(session, s); });
  if (sub.status !== 'delivered' || sub.kind !== 'round') bump(session, HUMAN);
  return { ok: true, submission: submissionView(sub) };
}));
