// Copied from code-review src/follow.js; adapted: one mode (reanchor); an unlocatable thread goes outdated (`outdated: {round, seq, at}`) and its status is untouched; `lines` anchors follow the working-tree file as the snapshot prefetched it, whether or not it is in a diff (gone: outdated; not read: left where it is); no renames, file anchors or pastAnchors; anchors carry their context lines (`placeOn`) and are found linearly under a per-file budget (`fileLocator`) instead of core `locate`; `followSpec` follows `spec` anchors to a new spec version
import { CONTEXT_LINES, linesHash } from './anchor.js';

// Threads on lines follow those lines: on every snapshot for the working tree (`followThreads`), on every new version for
// the spec (`followSpec`). A thread found again moves there; one that cannot be found goes outdated and keeps its last
// place, and is never followed again. Locating has core `locate`'s 'reanchor' rules (exact lines, best context, then
// nearest; else the gap between its unique context blocks) but is linear in the file's lines, since every poll runs it,
// and an anchor still where it was costs only its own lines.

/** How many lines a file may have for its threads to be followed; a longer one leaves them where they are. */
export const MAX_FOLLOWED_LINES = 250_000;
/** The locating work one file may spend per follow, in steps (about one line comparison each); past it the rest of its threads stay where they are. */
export const MAX_FOLLOW_STEPS = 2_000_000;

const norm = (l) => l.replace(/[ \t\r]+$/, ''); // linesHash's normalisation, per line

/**
 * Lines [startLine, endLine] (1-based) of `fileLines` as an anchor records them: the lines, their hash, and up to
 * CONTEXT_LINES lines of context each side (fewer at the file's edge), kept as text so they can be found again linearly.
 */
export function placeOn(fileLines, startLine, endLine) {
  const lines = fileLines.slice(startLine - 1, endLine);
  return {
    startLine, endLine, linesHash: linesHash(lines), lines,
    ctxBefore: fileLines.slice(Math.max(0, startLine - 1 - CONTEXT_LINES), startLine - 1),
    ctxAfter: fileLines.slice(endLine, endLine + CONTEXT_LINES),
    drifted: false,
  };
}

export class OverBudget extends Error {}

/** A file's following budget: `used` steps of `limit`. */
export const followBudget = (limit = MAX_FOLLOW_STEPS) => ({ limit, used: 0 });

/**
 * A locator over one file's lines, spending `budget` (OverBudget past it). The index (normalised lines and where each
 * one occurs) is built for the first anchor that is not where it was, once per file.
 */
export function fileLocator(fileLines, budget = followBudget()) {
  const n = fileLines.length;
  const spend = (k) => { budget.used += k; if (budget.used > budget.limit) throw new OverBudget(); };
  let idx = null;
  const index = () => {
    if (!idx) {
      spend(n);
      const lines = fileLines.map(norm);
      const at = new Map();
      lines.forEach((l, i) => { if (at.has(l)) at.get(l).push(i); else at.set(l, [i]); });
      idx = { lines, at };
    }
    return idx;
  };
  // Whether the normalised lines `want` are at 0-based `i` of `line(k)` (a line reader), wholly inside the file.
  const isAt = (line, i, want) => {
    if (i < 0 || i + want.length > n) return false;
    for (let k = 0; k < want.length; k++) {
      spend(1);
      if (line(i + k) !== want[k]) return false;
    }
    return true;
  };
  // Ascending starts of the windows holding `want` (normalised, non-empty): the occurrences of its rarest line, checked.
  const windows = (want) => {
    const { lines, at } = index();
    let rare = null;
    for (const [j, l] of want.entries()) {
      const occ = at.get(l);
      if (!occ) return [];
      if (!rare || occ.length < rare.occ.length) rare = { j, occ };
    }
    spend(rare.occ.length);
    return rare.occ.map((q) => q - rare.j).filter((i) => isAt((k) => lines[k], i, want));
  };
  // 0, 1 or 2: how many of the window [i, i + len)'s context blocks are `before` / `after`, as placeOn would record them.
  const ctxScore = (line, i, len, before, after) => {
    const b = Math.max(0, i - CONTEXT_LINES);
    const e = Math.min(n, i + len + CONTEXT_LINES);
    return (i - b === before.length && isAt(line, b, before) ? 1 : 0) + (e - i - len === after.length && isAt(line, i + len, after) ? 1 : 0);
  };

  return {
    /**
     * Where `anchor` (from `placeOn`) is in the file: `{startLine, endLine, drifted}`, or null when it cannot be found.
     * Exact: its lines, preferring full context, then the nearest to where it was, then the first. Else (`drifted`):
     * the lines between its context blocks when each occurs exactly once, a gap of 1 … 2·len + 10 lines.
     * Throws OverBudget past the file's budget.
     */
    find(anchor) {
      const want = anchor.lines.map(norm);
      const before = anchor.ctxBefore.map(norm);
      const after = anchor.ctxAfter.map(norm);
      const len = want.length;
      // Still where it was, context and all: nothing scores better or nearer, and nothing is indexed.
      const raw = (k) => norm(fileLines[k]);
      const was = anchor.startLine - 1;
      if (isAt(raw, was, want) && ctxScore(raw, was, len, before, after) === 2) return { startLine: anchor.startLine, endLine: anchor.endLine, drifted: false };
      const { lines } = index();
      const line = (k) => lines[k];
      const hits = windows(want).map((i) => ({ i, score: ctxScore(line, i, len, before, after), dist: Math.abs(i - was) }));
      if (hits.length) {
        hits.sort((a, b) => b.score - a.score || a.dist - b.dist || a.i - b.i);
        return { startLine: hits[0].i + 1, endLine: hits[0].i + len, drifted: false };
      }
      if (!before.length || !after.length) return null;
      const bs = windows(before);
      const as = windows(after);
      if (bs.length !== 1 || as.length !== 1) return null;
      const gapStart = bs[0] + before.length;
      const gap = as[0] - gapStart;
      if (gap < 1 || gap > 2 * len + 10) return null;
      return { startLine: gapStart + 1, endLine: gapStart + gap, drifted: true };
    },
  };
}

const currentRound = (session) => session.rounds[session.rounds.length - 1];
const outdate = (session, t) => { t.outdated = { round: currentRound(session).n, seq: session.seq, at: new Date().toISOString() }; };

/**
 * Moves `t` to `loc` in `fileLines` (its anchor's other fields kept), or outdates it when `loc` is null. Answers
 * 'moved', 'outdated' or null when the thread is where it was: an unchanged thread is never rewritten.
 */
function settle(session, t, fileLines, loc) {
  if (!loc) { outdate(session, t); return 'outdated'; }
  // Found exactly where it is recorded: it keeps how it got there (a re-anchored thread stays `drifted` until it moves).
  const stays = !loc.drifted && loc.startLine === t.anchor.startLine && loc.endLine === t.anchor.endLine;
  const next = { ...t.anchor, ...placeOn(fileLines, loc.startLine, loc.endLine), drifted: stays ? t.anchor.drifted : loc.drifted };
  if (JSON.stringify(next) === JSON.stringify(t.anchor)) return null;
  t.anchor = next;
  return 'moved';
}

const live = (kind) => (t) => t.anchor.kind === kind && !t.outdated;

/** Working-tree files a snapshot reads for the session's threads: those holding a `lines` thread that is not outdated. */
export const threadFiles = (session) => [...new Set(session.threads.filter(live('lines')).map((t) => t.anchor.file))];

/**
 * Follows every `lines` thread that is not outdated to where its lines are now in the working tree, as `snap` prefetched
 * them (`prefetchedLines`): a file gone outdates its threads; a file not read (not asked for, or past the prefetch caps),
 * longer than MAX_FOLLOWED_LINES, or past its budget (`limit` steps per file) leaves them where they are. Mutates
 * `session`; answers {moved, outdated}, the counts of threads it changed.
 */
export function followThreads(session, snap, { limit = MAX_FOLLOW_STEPS } = {}) {
  const report = { moved: 0, outdated: 0 };
  const byFile = new Map();
  for (const t of session.threads.filter(live('lines'))) byFile.set(t.anchor.file, [...(byFile.get(t.anchor.file) ?? []), t]);
  for (const [file, threads] of byFile) {
    const fileLines = snap.prefetchedLines(file);
    if (fileLines !== null && (!Array.isArray(fileLines) || fileLines.length > MAX_FOLLOWED_LINES)) continue;
    const locator = fileLines && fileLocator(fileLines, followBudget(limit));
    for (const t of threads) {
      let loc;
      try { loc = locator ? locator.find(t.anchor) : null; } catch (e) {
        if (e instanceof OverBudget) break;
        throw e;
      }
      const what = settle(session, t, fileLines, loc);
      if (what) report[what]++;
    }
  }
  return report;
}

/**
 * Follows every `spec` thread that is not outdated to spec version `version` (its lines `specLines`): found, it moves
 * there and names that version; else it goes outdated. Mutates `session`; answers {moved, outdated}.
 */
export function followSpec(session, specLines, version) {
  const report = { moved: 0, outdated: 0 };
  const locator = fileLocator(specLines, followBudget(Infinity)); // a spec is short (MAX_SPEC_CHARS)
  for (const t of session.threads.filter(live('spec'))) {
    const loc = locator.find(t.anchor);
    if (loc) t.anchor = { ...t.anchor, version };
    const what = settle(session, t, specLines, loc);
    if (what) report[what]++;
  }
  return report;
}
