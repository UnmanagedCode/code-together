import { CONTEXT_LINES, linesHash, makeAnchor } from './core/anchor.js';
import { lineDiff, lineDiffCells, MAX_LCS_CELLS } from './lineDiff.js';

// Who changed what in a round under review. While a round is in review the worker's turn has ended, so every change
// to the working tree is the user's; `ready_round` records, per proposal hunk, the working-tree lines it covers (its
// region), and every read finds those regions again and attributes the live Round hunks to them. Pure: the caller
// passes the working-tree lines. Finding regions is linear in a file's lines (no window is hashed per offset), so it
// stays cheap on every poll; each file spends its own budget, and the caller bounds which files are read at all.

/** How many lines a region found by its context alone may hold beyond four times its recorded length. */
export const MAX_REGION_GROWTH = 40;

/** A hunk as views list it, with its file's path and status beside it. */
export const withFile = (f, h) => ({ file: f.path, fileStatus: f.status, ...h });

/**
 * Why a file's regions are attributed by file rather than by line (a region's `byFile`): `tooLarge`, the file itself is
 * past a per-file limit (bytes, lines or locating steps); `readLimit`, the read's total over its region files was spent.
 */
export const BY_FILE = ['tooLarge', 'readLimit'];

/**
 * The regions of a proposal's hunks, as `ready_round` records them from the working tree (`linesOf(path)`: the file's
 * lines; null when it is absent, a BY_FILE reason when it was not read). A text hunk covers its new-side lines, context
 * included (a pure deletion with no context: the zero-width place after line `newStart`); a file-level hunk, or a hunk
 * whose file is absent (a deletion) or was not read, is a `file` region that follows the hunk id.
 */
export function regionsOf(hunks, linesOf, round) {
  return hunks.map((h) => {
    const fileLines = h.kind === 'text' ? linesOf(h.file) : null;
    if (!Array.isArray(fileLines)) return { hunkId: h.id, file: h.file, kind: 'file', fileHunkId: h.id };
    const startLine = h.newLines > 0 ? h.newStart : h.newStart + 1;
    const endLine = h.newStart + h.newLines - (h.newLines > 0 ? 1 : 0);
    const anchor = makeAnchor({ file: h.file, side: 'new', startLine, endLine, round, fileLines, hunks: [h] });
    return { hunkId: h.id, file: h.file, kind: 'lines', anchor };
  });
}

export const trimEnd = (l) => l.replace(/[ \t\r]+$/, ''); // linesHash's normalisation, per line
const B1 = 0x01000193;
const B2 = 0x5bd1e995;

/** The locating work one file may spend per read, in steps (about one memoised lookup each); past it the file is attributed by file. */
export const MAX_LOCATE_STEPS = 4_000_000;
const SHA_STEPS = 16; // a context block's linesHash
const CELLS_PER_STEP = 8; // lineDiff DP cells

/** A file's locating budget: `used` steps of `limit` (`attribute` makes one per file unless given `budgetFor`). */
export const locateBudget = (limit = MAX_LOCATE_STEPS) => ({ limit, used: 0 });
class OverBudget extends Error {}
function spend(budget, n) {
  budget.used += n;
  if (budget.used > budget.limit) throw new OverBudget();
}

// Two 32-bit hashes of a normalised line (FNV-1a and a multiplicative variant).
function lineHashes(l) {
  let a = 0x811c9dc5;
  let b = 0x9747b28c;
  for (let k = 0; k < l.length; k++) {
    const c = l.charCodeAt(k);
    a = Math.imul(a ^ c, B1);
    b = Math.imul(b ^ c, B2) ^ (b >>> 15);
  }
  return [a >>> 0, b >>> 0];
}

/**
 * A file's lines prepared for locating, all of it linear in the file's lines: normalised lines, where each line text
 * occurs, and prefix hashes over per-line hashes (any window's hash in O(1)). Context blocks are hashed (linesHash)
 * only where looked at, once per place.
 */
function fileIndex(lines, budget) {
  const n = lines.length;
  const norm = lines.map(trimEnd);
  const at = new Map();
  const P1 = new Uint32Array(n + 1);
  const P2 = new Uint32Array(n + 1);
  const W1 = new Uint32Array(n + 1);
  const W2 = new Uint32Array(n + 1);
  W1[0] = 1;
  W2[0] = 1;
  norm.forEach((l, i) => {
    const [a, b] = lineHashes(l);
    P1[i + 1] = (Math.imul(P1[i], B1) + a) >>> 0;
    P2[i + 1] = (Math.imul(P2[i], B2) + b) >>> 0;
    W1[i + 1] = Math.imul(W1[i], B1) >>> 0;
    W2[i + 1] = Math.imul(W2[i], B2) >>> 0;
    if (at.has(l)) at.get(l).push(i); else at.set(l, [i]);
  });
  const blocks = [null, [], [], []];
  const byText = new Map();
  const blockHash = (i, k) => {
    let h = blocks[k][i];
    if (h === undefined) {
      const text = norm.slice(i, i + k);
      const key = `${k}\n${text.join('\n')}`;
      h = byText.get(key);
      if (h === undefined) {
        spend(budget, SHA_STEPS);
        byText.set(key, (h = linesHash(text)));
      }
      blocks[k][i] = h;
    }
    return h;
  };
  return {
    norm,
    length: n,
    /** Whether the `k` lines at `i` are a context block `{n, hash}` (an empty block matches only an empty one). */
    blockIs(i, k, block) {
      spend(budget, 1);
      return block.n === k && i >= 0 && i + k <= n && (k === 0 || blockHash(i, k) === block.hash);
    },
    /**
     * Ascending 0-based starts of the windows holding exactly `want` (normalised lines, at least one): the occurrences
     * of its rarest line, each kept when its window's hash is `want`'s (equal text, but for a 64-bit collision).
     */
    windows(want) {
      const L = want.length;
      spend(budget, L);
      let rare = null;
      for (const [j, l] of want.entries()) {
        const occ = at.get(l);
        if (!occ) return [];
        if (!rare || occ.length < rare.occ.length) rare = { j, occ };
      }
      let t1 = 0;
      let t2 = 0;
      for (const l of want) {
        const [a, b] = lineHashes(l);
        t1 = (Math.imul(t1, B1) + a) >>> 0;
        t2 = (Math.imul(t2, B2) + b) >>> 0;
      }
      spend(budget, rare.occ.length);
      const out = [];
      for (const q of rare.occ) {
        const i = q - rare.j;
        if (i < 0 || i + L > n) continue;
        if (((P1[i + L] - Math.imul(P1[i], W1[L])) >>> 0) === t1 && ((P2[i + L] - Math.imul(P2[i], W2[L])) >>> 0) === t2) out.push(i);
      }
      return out;
    },
  };
}

// First index of ascending `xs` whose value is at least `v`.
function lowerBound(xs, v) {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] < v) lo = m + 1; else hi = m; }
  return lo;
}

// The 0-based ranges placed so far, disjoint and sorted.
function takenRanges() {
  const S = [];
  const E = [];
  return {
    /** Whether [s, e) overlaps a taken range; a zero-width place overlaps a range it lies strictly inside. */
    overlaps(s, e) {
      const k = lowerBound(S, s === e ? s : e) - 1;
      return k >= 0 && E[k] > s;
    },
    add(s, e) {
      if (s === e) return;
      const k = lowerBound(S, s);
      S.splice(k, 0, s);
      E.splice(k, 0, e);
    },
  };
}


/**
 * How many of `now`'s first lines the user added before `old` (a region's recorded lines, `now` its lines from an open
 * side): the latest place `old`'s first line can take in a longest alignment of the two, so a repeat of that line
 * added before it counts as added. 0 when `old`'s first line is not kept (changed or deleted: the lines before it are
 * not told apart from its edit), or past MAX_LCS_CELLS.
 */
function leadingAdded(old, now, budget) {
  const n = old.length;
  const m = now.length;
  const cells = (n + 1) * (m + 1);
  if (!n || !m || cells > MAX_LCS_CELLS) return 0;
  spend(budget, Math.ceil(cells / CELLS_PER_STEP));
  const w = m + 1;
  const t = new Uint32Array(cells); // t[i*w + j]: LCS of old[i..] and now[j..]
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) t[i * w + j] = old[i] === now[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  }
  for (let q = m - 1; q >= 0; q--) if (now[q] === old[0] && t[w + q + 1] + 1 === t[0]) return q;
  return 0;
}

/**
 * Where each `lines` region of one file is now (`anchors`, the regions' recorded anchors; `lines`, the file's lines),
 * spending `budget` (OverBudget past it): `{live, startLine, endLine}` per anchor (a zero-width place has
 * `endLine = startLine - 1`), or `{live: 'lost'}`. Linear in the file's lines, plus a search per region from its
 * recorded place.
 * - `unchanged`: its recorded lines, at any offset. A region's exact matches are its text's windows; it takes the nearest
 *   free one with both its context blocks beside it, else the nearest free one; two as near on either side: none.
 *   Regions take theirs best first (full context, then nearer); two equally good over the same lines: neither.
 *   A match that is not the region's recorded place, or lacks its context, loses to a strictly nearer placement by
 *   context (below) that holds about the recorded length (`aboutAsLong`): a copy elsewhere does not draw a region off
 *   its own, edited, lines, while a block moved away (its context now closed up, or far shorter or longer) is found
 *   where it went.
 * - `edited`: else the lines between its context blocks, at most 4·len + MAX_REGION_GROWTH of them, none included and
 *   none placed already. Before-blocks are looked for outward from the recorded place; the first with an after-block
 *   ends there, at the after-block leaving a gap nearest the recorded length (two equally near: no end). Two as near
 *   on either side: lost. A block cut short by the file's edge is found like any other. A side with no recorded block
 *   is open: the region starts (ends) at the file's edge, then gives up the lines before (after) its recorded first
 *   (last) line, when that line is still there (`leadingAdded`); when the user changed or deleted that line itself, the
 *   lines next to it stay in.
 * - A region open on both sides held the whole file: it is the whole file now (no exact phase, no trimming, no length
 *   bound), `unchanged` only while the file is its recorded lines. A file one hunk covers can't be split, so any line the
 *   user adds there shows in the region's edit.
 * - `lost`: neither.
 */
export function locateRegions(anchors, lines, budget = locateBudget()) {
  const idx = fileIndex(lines, budget);
  const N = idx.length;
  const wants = anchors.map((a) => a.lines.map(trimEnd));
  const taken = takenRanges();
  const windows = new Map();
  const windowsOf = (r) => {
    const key = wants[r].join('\n');
    if (!windows.has(key)) windows.set(key, idx.windows(wants[r]));
    return windows.get(key);
  };
  const full = (a, i, L) => {
    const before = Math.min(CONTEXT_LINES, i);
    const after = Math.min(CONTEXT_LINES, N - i - L);
    return idx.blockIs(i - before, before, a.ctxBefore) && idx.blockIs(i + L, after, a.ctxAfter);
  };
  const wholeFile = (r) => anchors[r].ctxBefore.n === 0 && anchors[r].ctxAfter.n === 0;
  const verify = (r, i) => {
    spend(budget, Math.ceil(wants[r].length / 8));
    return wants[r].every((l, k) => idx.norm[i + k] === l);
  };

  // Region r's exact match among the free ones: {i, e, dist, full}, null, or {tie: true}.
  function exactFor(r) {
    const L = wants[r].length;
    if (!L || wholeFile(r)) return null;
    const ps = windowsOf(r);
    const p0 = anchors[r].startLine - 1;
    let right = lowerBound(ps, p0);
    let left = right - 1;
    let best = null; // nearest free full-context match
    let near = null; // nearest free match
    while (left >= 0 || right < ps.length) {
      const k = right >= ps.length || (left >= 0 && p0 - ps[left] <= ps[right] - p0) ? left-- : right++;
      const i = ps[k];
      const dist = Math.abs(i - p0);
      if (best && dist > best.dist) break;
      spend(budget, 1);
      if (taken.overlaps(i, i + L) || !verify(r, i)) continue;
      const c = { i, e: i + L, dist, full: full(anchors[r], i, L) };
      if (c.full) {
        if (best) return { tie: true };
        best = c;
      }
      if (!near) near = c;
      else if (near.dist === dist && !near.tie && near.i !== i) near.tie = true;
    }
    if (best) return best;
    return near?.tie ? { tie: true } : near;
  }

  // Region r placed by its context blocks: {live, s, e, dist} or {live: 'lost'}.
  function byContext(r) {
    const a = anchors[r];
    const len = a.lines.length;
    const { ctxBefore: cb, ctxAfter: ca } = a;
    const whole = wholeFile(r);
    const most = 4 * len + MAX_REGION_GROWTH;
    const endFor = (s) => {
      if (ca.n === 0) return whole || N - s <= most ? N : null;
      const hi = Math.min(N - ca.n, s + most);
      const t = s + len;
      for (let d = Math.max(0, t - hi); t - d >= s || t + d <= hi; d++) {
        const lo = t - d >= s && t - d <= hi && idx.blockIs(t - d, ca.n, ca);
        const up = d > 0 && t + d <= hi && idx.blockIs(t + d, ca.n, ca);
        if (lo && up) return null;
        if (lo || up) return lo ? t - d : t + d;
      }
      return null;
    };
    const place = (j) => {
      if (!idx.blockIs(j, cb.n, cb)) return null;
      const s = j + cb.n;
      const e = endFor(s);
      return e === null || taken.overlaps(s, e) ? null : { s, e };
    };
    let found = null;
    if (cb.n === 0) found = place(0);
    else {
      const p0 = a.startLine - 1 - cb.n;
      const maxJ = N - cb.n;
      for (let d = Math.max(0, p0 - maxJ, -p0 - maxJ); p0 - d >= 0 || p0 + d <= maxJ; d++) {
        const lo = p0 - d >= 0 && p0 - d <= maxJ ? place(p0 - d) : null;
        const up = d > 0 && p0 + d >= 0 && p0 + d <= maxJ ? place(p0 + d) : null;
        if (lo && up) return { live: 'lost' };
        if (lo || up) { found = lo ?? up; break; }
      }
    }
    if (!found) return { live: 'lost' };
    let { s, e } = found;
    if (cb.n === 0 && !whole) s += leadingAdded(wants[r], idx.norm.slice(s, e), budget);
    if (ca.n === 0 && !whole) e -= leadingAdded([...wants[r]].reverse(), idx.norm.slice(s, e).reverse(), budget);
    const same = e - s === len && wants[r].every((l, k) => idx.norm[s + k] === l);
    return { live: same ? 'unchanged' : 'edited', s, e, dist: Math.abs(s - (a.startLine - 1)) };
  }

  const out = anchors.map(() => null);
  const settle = (r, live, s, e) => {
    out[r] = { live, startLine: s + 1, endLine: e };
    taken.add(s, e);
  };
  // Exact matches, best first; equally good ones over the same lines go to their context instead.
  const firsts = [];
  const passed = new Set();
  anchors.forEach((_, r) => {
    const c = exactFor(r);
    if (c?.tie) passed.add(r);
    else if (c) firsts.push({ r, c });
  });
  const better = (x, y) => (y.c.full ? 1 : 0) - (x.c.full ? 1 : 0) || x.c.dist - y.c.dist;
  firsts.sort((x, y) => better(x, y) || x.c.i - y.c.i);
  for (let k = 1; k < firsts.length; k++) {
    const [x, y] = [firsts[k - 1], firsts[k]];
    if (better(x, y) === 0 && y.c.i < x.c.e) { passed.add(x.r); passed.add(y.r); }
  }
  for (const { r, c: first } of firsts) {
    if (passed.has(r)) continue;
    const c = taken.overlaps(first.i, first.e) ? exactFor(r) : first;
    if (!c || c.tie) continue;
    if (c.dist > 0 || !c.full) {
      const ctx = byContext(r);
      if (ctx.live !== 'lost' && ctx.dist < c.dist && aboutAsLong(ctx.e - ctx.s, wants[r].length)) { settle(r, ctx.live, ctx.s, ctx.e); continue; }
    }
    settle(r, 'unchanged', c.i, c.e);
  }
  anchors.forEach((_, r) => {
    if (out[r]) return;
    const ctx = byContext(r);
    if (ctx.live === 'lost') out[r] = { live: 'lost' };
    else settle(r, ctx.live, ctx.s, ctx.e);
  });
  return out;
}

// Whether a context placement of `gap` lines reads as the region edited in place (`len` its recorded lines): not emptied,
// and within half the recorded length of it.
const aboutAsLong = (gap, len) => gap > 0 && Math.abs(gap - len) <= len / 2;

// Proposed → yours rows of an edited region, numbered as file lines: the proposed side as the worker left it, yours as now.
function editRows(anchor, lines, at, budget) {
  const now = lines.slice(at.startLine - 1, at.endLine);
  spend(budget, Math.ceil(lineDiffCells(anchor.lines, now) / CELLS_PER_STEP));
  return lineDiff(anchor.lines, now).map((row) => ({
    ...row, oldN: row.oldN && row.oldN + anchor.startLine - 1, newN: row.newN && row.newN + at.startLine - 1,
  }));
}

/**
 * The places a hunk changes, as new-side line numbers: an added line at its own number, a deleted line at the number of
 * the new-side line after it (`del: true`).
 */
export function changedLines(h) {
  const out = [];
  if (h.kind !== 'text') return out;
  let next = h.newLines > 0 ? h.newStart : h.newStart + 1;
  for (const l of h.lines) {
    if (l.t === 'del') out.push({ at: next, del: true });
    else {
      if (l.t === 'add') out.push({ at: l.new, del: false });
      next = l.new + 1;
    }
  }
  return out;
}

// A changed place inside a located region: an addition on one of its lines; a deletion there or just past its end.
const inside = (c, r) => c.at >= r.startLine && c.at <= r.endLine + (c.del ? 1 : 0);

const fileRegion = (r, live, byFile) => ({ hunkId: r.hunkId, file: r.file, kind: 'file', byFile, live, startLine: null, endLine: null, edit: null });

/**
 * Attributes a round under review. `files`: the live Round view; `proposals`: the round's, each `{id, hunks, regions}`;
 * `linesOf(path)`: working-tree lines of a file holding a `lines` region (null when absent, a BY_FILE reason when the
 * caller did not read it); `budgetFor(path)`: that file's locating budget (default `locateBudget()`, one per file, so
 * no file spends another's). Returns `{proposals: {[id]: {live, regions, liveHunks, entangledWith}}, userChanges}`:
 * - each region `{hunkId, file, kind, byFile, live, startLine, endLine, edit, liveHunkIds}`, `edit` the proposed → yours rows of
 *   an edited `lines` region (else null), numbered as file lines (proposed: as readied; yours: now). A file's `lines`
 *   regions are found together (`locateRegions`).
 * - a `file` region (a file-level or deleted file's hunk) is unchanged while the view still has its hunk id, edited
 *   while its file is in the view with other hunks, else lost;
 * - a `lines` region whose file was not read (`byFile`: the reason), or whose locating would pass its file's budget
 *   (`tooLarge`), and a `file` region recorded for a text hunk (its file was too large to read at ready_round:
 *   `tooLarge`), is shown as a `file` region: lost when its file left the view, unchanged while its own hunk is live
 *   and every live hunk of its file is a frozen proposal hunk, else edited (the user changed that file);
 * - a proposal is lost if any region is, else edited if any is, else unchanged;
 * - a live hunk belongs to every located `lines` region one of its changed lines falls in. In none: to the region of
 *   the proposal whose frozen hunk has its id (that region's `hunkId`), else to every found `file` region of its file.
 *   Hunk ids number identical changes by occurrence, so an id can move to another such change: a located region
 *   outranks it. Each region lists the live hunks it holds (`liveHunkIds`, in view order); a proposal owns the hunks its
 *   regions hold (`liveHunks`). A hunk that belongs to two or more proposals entangles them (`entangledWith`); one that
 *   belongs to none is a user change (new untracked files included).
 */
export function attribute({ files, proposals, linesOf, budgetFor = () => locateBudget() }) {
  const frozen = new Map(proposals.flatMap((p) => p.hunks.map((h) => [h.id, p.id])));
  const viewOf = (path) => files.find((x) => x.path === path);
  const coarse = (r, why) => {
    const f = viewOf(r.file);
    if (!f) return fileRegion(r, 'lost', why);
    const ids = f.hunks.map((h) => h.id);
    return fileRegion(r, ids.includes(r.hunkId) && ids.every((id) => frozen.has(id)) ? 'unchanged' : 'edited', why);
  };
  const found = new Map(); // region → its live form
  const byPath = new Map();
  for (const p of proposals) {
    for (const r of p.regions) {
      // A text hunk of a file still there got a `file` region only because its file was too large to read at ready_round.
      const h = r.kind === 'file' && p.hunks.find((x) => x.id === r.hunkId);
      if (h && h.kind === 'text' && h.fileStatus !== 'deleted') found.set(r, coarse(r, 'tooLarge'));
      else if (r.kind === 'file') {
        const f = viewOf(r.file);
        found.set(r, fileRegion(r, !f ? 'lost' : f.hunks.some((h) => h.id === r.fileHunkId) ? 'unchanged' : 'edited', null));
      } else if (byPath.has(r.file)) byPath.get(r.file).push(r);
      else byPath.set(r.file, [r]);
    }
  }
  for (const [path, regions] of byPath) {
    const lines = linesOf(path);
    if (BY_FILE.includes(lines)) { for (const r of regions) found.set(r, coarse(r, lines)); continue; }
    if (lines === null) { for (const r of regions) found.set(r, { ...fileRegion(r, 'lost', null), kind: 'lines' }); continue; }
    if (!Array.isArray(lines)) throw new Error(`linesOf(${path}) answered ${lines}: lines, null or a BY_FILE reason`);
    const budget = budgetFor(path);
    try {
      const at = locateRegions(regions.map((r) => r.anchor), lines, budget);
      const placed = regions.map((r, k) => ({
        hunkId: r.hunkId, file: r.file, kind: 'lines', byFile: null, live: at[k].live, startLine: at[k].startLine ?? null, endLine: at[k].endLine ?? null,
        edit: at[k].live === 'edited' ? editRows(r.anchor, lines, at[k], budget) : null,
      }));
      regions.forEach((r, k) => found.set(r, placed[k]));
    } catch (e) {
      if (!(e instanceof OverBudget)) throw e;
      for (const r of regions) found.set(r, coarse(r, 'tooLarge'));
    }
  }
  const located = proposals.map((p) => ({ p, regions: p.regions.map((r) => ({ ...found.get(r), liveHunkIds: [] })) }));
  const owned = new Map(proposals.map((p) => [p.id, []]));
  const tangled = new Map(proposals.map((p) => [p.id, new Set()]));
  const userChanges = [];
  // Per file: its located `lines` regions by start (disjoint but for zero-width places), and its found `file` regions.
  const lineRegions = new Map();
  const fileRegions = new Map();
  for (const { p, regions } of located) {
    for (const r of regions) {
      if (r.live === 'lost') continue;
      const into = r.kind === 'lines' ? lineRegions : fileRegions;
      if (!into.has(r.file)) into.set(r.file, []);
      into.get(r.file).push({ id: p.id, r });
    }
  }
  for (const rs of lineRegions.values()) rs.sort((x, y) => x.r.startLine - y.r.startLine);
  // The located regions holding change `c` ({id, r} pairs): from the last region starting at or before it, back while
  // one could still reach it.
  const holding = (rs, c, into) => {
    let lo = 0;
    let hi = rs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (rs[m].r.startLine <= c.at) lo = m + 1; else hi = m; }
    for (let k = lo - 1; k >= 0 && rs[k].r.endLine + 1 >= c.at - 1; k--) if (inside(c, rs[k].r)) into.add(rs[k]);
  };
  // The proposal whose frozen hunk has id `hid`, with that hunk's own region (none before its regions are recorded).
  const byId = (hid) => {
    const at = located.find((x) => x.p.id === frozen.get(hid));
    return { id: at.p.id, r: at.regions.find((r) => r.hunkId === hid) ?? null };
  };
  for (const f of files) {
    const rs = lineRegions.get(f.path) ?? [];
    for (const h of f.hunks) {
      const holders = new Set();
      for (const c of changedLines(h)) holding(rs, c, holders);
      if (!holders.size && frozen.has(h.id)) holders.add(byId(h.id));
      if (!holders.size) for (const x of fileRegions.get(f.path) ?? []) holders.add(x);
      const hunk = withFile(f, h);
      if (!holders.size) userChanges.push(hunk);
      for (const x of holders) x.r?.liveHunkIds.push(h.id);
      const owners = new Set([...holders].map((x) => x.id));
      for (const id of owners) {
        owned.get(id).push(hunk);
        for (const other of owners) if (other !== id) tangled.get(id).add(other);
      }
    }
  }
  const out = {};
  for (const { p, regions } of located) {
    const live = regions.some((r) => r.live === 'lost') ? 'lost' : regions.some((r) => r.live === 'edited') ? 'edited' : 'unchanged';
    out[p.id] = { live, regions, liveHunks: owned.get(p.id), entangledWith: [...tangled.get(p.id)].sort(byProposalId) };
  }
  return { proposals: out, userChanges };
}

/** Orders proposal ids `p<n>` by n. */
export const byProposalId = (a, b) => Number(a.slice(1)) - Number(b.slice(1));
