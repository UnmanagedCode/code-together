import { CONTEXT_LINES, linesHash, makeAnchor } from './core/anchor.js';
import { lineDiff } from './lineDiff.js';

// Who changed what in a round under review. While a round is in review the worker's turn has ended, so every change
// to the working tree is the user's; `ready_round` records, per proposal hunk, the working-tree lines it covers (its
// region), and every read finds those regions again and attributes the live Round hunks to them. Pure: the caller
// passes the working-tree lines. Finding regions is linear in a file's lines (no window is hashed per offset), so it
// stays cheap on every poll; the caller bounds which files are read at all.

/** How many lines a region found by its context alone may hold beyond four times its recorded length. */
export const MAX_REGION_GROWTH = 40;

/** A hunk as views list it, with its file's path and status beside it. */
export const withFile = (f, h) => ({ file: f.path, fileStatus: f.status, ...h });

/**
 * The regions of a proposal's hunks, as `ready_round` records them from the working tree (`linesOf(path)`: the file's
 * lines; null when it is absent, undefined when it was not read). A text hunk covers its new-side lines, context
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

const trimEnd = (l) => l.replace(/[ \t\r]+$/, ''); // linesHash's normalisation, per line
const B1 = 0x01000193;
const B2 = 0x5bd1e995;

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

// The rolling hash of a window of per-line hashes, as a key.
function windowKey(h1, h2) {
  let t1 = 0;
  let t2 = 0;
  for (let k = 0; k < h1.length; k++) {
    t1 = (Math.imul(t1, B1) + h1[k]) >>> 0;
    t2 = (Math.imul(t2, B2) + h2[k]) >>> 0;
  }
  return `${t1}:${t2}`;
}

/**
 * A file's lines prepared for locating, each pass over the file shared by all its regions: normalised lines with
 * per-line hashes; per context-block length, every block's linesHash (one sha per distinct block text) and where each
 * hash occurs; per region length, where each wanted window occurs (one rolling-hash pass).
 */
function fileIndex(lines) {
  const norm = lines.map(trimEnd);
  const h1 = new Uint32Array(norm.length);
  const h2 = new Uint32Array(norm.length);
  norm.forEach((l, i) => { [h1[i], h2[i]] = lineHashes(l); });
  const blocks = [];
  const blockIndex = (n) => {
    if (!blocks[n]) {
      const seen = new Map();
      const at = new Map();
      const hashes = Array.from({ length: Math.max(0, norm.length - n + 1) }, (_, i) => {
        const key = norm.slice(i, i + n).join('\n');
        let h = seen.get(key);
        if (h === undefined) seen.set(key, (h = linesHash(norm.slice(i, i + n))));
        if (at.has(h)) at.get(h).push(i); else at.set(h, [i]);
        return h;
      });
      blocks[n] = { hashes, at };
    }
    return blocks[n];
  };
  return {
    norm,
    length: norm.length,
    /** Whether the `n` lines at `i` are a context block `{n, hash}` (an empty block matches only an empty one). */
    blockIs: (i, n, block) => block.n === n && (n === 0 || blockIndex(n).hashes[i] === block.hash),
    /** Ascending 0-based starts of a context block `{n, hash}` (n ≥ 1). */
    blockAt: ({ n, hash }) => blockIndex(n).at.get(hash) ?? [],
    /**
     * For each of `wants` (normalised windows of one length L ≥ 1), the 0-based starts whose window has its rolling
     * hash: candidates, confirmed by `verify`.
     */
    windowsAt(L, wants) {
      const keys = wants.map((w) => { const hs = w.map(lineHashes); return windowKey(hs.map((x) => x[0]), hs.map((x) => x[1])); });
      const out = new Map(keys.map((k) => [k, []]));
      if (L > norm.length) return keys.map((k) => out.get(k));
      let p1 = 1;
      let p2 = 1;
      for (let k = 1; k < L; k++) { p1 = Math.imul(p1, B1) >>> 0; p2 = Math.imul(p2, B2) >>> 0; }
      let w1 = 0;
      let w2 = 0;
      for (let i = 0; i < norm.length; i++) {
        if (i >= L) {
          w1 = (w1 - Math.imul(h1[i - L], p1)) >>> 0;
          w2 = (w2 - Math.imul(h2[i - L], p2)) >>> 0;
        }
        w1 = (Math.imul(w1, B1) + h1[i]) >>> 0;
        w2 = (Math.imul(w2, B2) + h2[i]) >>> 0;
        if (i >= L - 1) out.get(`${w1}:${w2}`)?.push(i - L + 1);
      }
      return keys.map((k) => out.get(k));
    },
  };
}

const verify = (idx, want, i) => want.every((l, k) => idx.norm[i + k] === l);
// Whether 0-based [s, e) overlaps a taken range; a zero-width place overlaps a range it lies strictly inside.
const overlaps = (s, e, taken) => taken.some((t) => (s === e ? t.s < s && s < t.e : s < t.e && t.s < e));
const rank = (x, y) => y.score - x.score || x.dist - y.dist;
// First index of ascending `xs` whose value is at least `v`.
function lowerBound(xs, v) {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] < v) lo = m + 1; else hi = m; }
  return lo;
}

/**
 * Where each `lines` region of one file is now (`anchors`, the regions' recorded anchors; `lines`, the file's lines):
 * `{live, startLine, endLine}` per anchor (a zero-width place has `endLine = startLine - 1`), or `{live: 'lost'}`.
 * Linear in the file's lines per distinct region length and context-block length, plus a search per region.
 * - `unchanged`: its recorded lines, at any offset. Exact matches are ranked by how many of the region's context
 *   blocks still sit beside them, then by distance from the recorded place; the file's regions take them best first,
 *   and a match overlapping one already taken is not a match. A region whose best free match ties with another goes on.
 * - `edited`: else the lines between its context blocks, at most 4·len + MAX_REGION_GROWTH of them, none included and
 *   none of an unchanged region's: from each place its before-block is, up to the after-block that leaves a gap nearest
 *   the recorded length (two equally near: no end from there). A context block may be anywhere (a block cut short by
 *   the file's edge too); of the starts with an end, the one nearest the recorded place wins, a tie is lost. A side
 *   with no recorded block is open: the region starts (ends) where the lines it shares with its recorded lines start
 *   (end), so lines added past the file's edge stay out of it.
 * - `lost`: neither.
 */
export function locateRegions(anchors, lines) {
  const idx = fileIndex(lines);
  const out = anchors.map(() => null);
  const taken = [];
  const hits = [];
  const wants = anchors.map((a) => a.lines.map(trimEnd));
  const byLength = new Map();
  wants.forEach((w, r) => { if (w.length) byLength.set(w.length, [...(byLength.get(w.length) ?? []), r]); });
  for (const [L, rs] of byLength) {
    idx.windowsAt(L, rs.map((r) => wants[r])).forEach((starts, k) => {
      const r = rs[k];
      const a = anchors[r];
      for (const i of starts) {
        const before = Math.min(CONTEXT_LINES, i);
        const after = Math.min(CONTEXT_LINES, idx.length - i - L);
        const score = (idx.blockIs(i - before, before, a.ctxBefore) ? 1 : 0) + (idx.blockIs(i + L, after, a.ctxAfter) ? 1 : 0);
        hits.push({ r, i, e: i + L, score, dist: Math.abs(i + 1 - a.startLine) });
      }
    });
  }
  hits.sort(rank);
  const passed = new Set();
  for (const [k, h] of hits.entries()) {
    if (out[h.r] || passed.has(h.r) || overlaps(h.i, h.e, taken) || !verify(idx, wants[h.r], h.i)) continue;
    // An equally ranked free match, of this region elsewhere or of another region here: no exact answer.
    let rival = null;
    for (let j = k + 1; j < hits.length && rank(hits[j], h) === 0 && !rival; j++) {
      const x = hits[j];
      if (x.r === h.r ? !overlaps(x.i, x.e, taken) : !out[x.r] && !passed.has(x.r) && x.i < h.e && h.i < x.e) rival = x;
    }
    if (rival) {
      passed.add(h.r);
      if (rival.r !== h.r) passed.add(rival.r);
      continue;
    }
    out[h.r] = { live: 'unchanged', startLine: h.i + 1, endLine: h.e };
    taken.push({ s: h.i, e: h.e });
  }
  return anchors.map((a, r) => out[r] ?? byContext(a, idx, taken));
}

// The context path of `locateRegions` for one anchor.
function byContext(anchor, idx, taken) {
  const len = anchor.lines.length;
  const { ctxBefore, ctxAfter } = anchor;
  // Region starts: after each before-block (ascending), or the file's start when that side is open.
  const blockStarts = ctxBefore.n === 0 ? [0] : idx.blockAt(ctxBefore);
  const startOf = (k) => blockStarts[k] + ctxBefore.n;
  const ends = ctxAfter.n === 0 ? [idx.length] : idx.blockAt(ctxAfter); // ascending
  const most = 4 * len + MAX_REGION_GROWTH;
  // The after-block for start `s`: the one leaving a gap nearest the recorded length (within `most`), null when none
  // or two are equally near.
  const endFor = (s) => {
    const k = lowerBound(ends, s + len);
    const near = [ends[k - 1], ends[k]].filter((e) => e !== undefined && e >= s && e - s <= most);
    if (near.length === 2) {
      const [a, b] = near.map((e) => Math.abs(e - s - len));
      return a === b ? null : a < b ? near[0] : near[1];
    }
    return near[0] ?? null;
  };
  // The start nearest the recorded place with an end, searched outward from that place; one as near on the other side: a tie.
  const dist = (k) => Math.abs(startOf(k) + 1 - anchor.startLine);
  let right = lowerBound(blockStarts, anchor.startLine - 1 - ctxBefore.n);
  let left = right - 1;
  let best = null;
  let bestDist = Infinity;
  while ((left >= 0 && dist(left) <= bestDist) || (right < blockStarts.length && dist(right) <= bestDist)) {
    const k = right >= blockStarts.length || (left >= 0 && dist(left) <= dist(right)) ? left-- : right++;
    const s = startOf(k);
    const e = endFor(s);
    if (e === null || overlaps(s, e, taken)) continue;
    if (best) return { live: 'lost' }; // as near as the best: only nearer-or-equal ones are visited once one is found
    best = { s, e };
    bestDist = dist(k);
  }
  if (!best) return { live: 'lost' };
  let { s, e } = best;
  if (ctxBefore.n === 0 || ctxAfter.n === 0) {
    // An open side ends where the region's own lines do: rows the user added beyond them are not the region's.
    const rows = lineDiff(anchor.lines.map(trimEnd), idx.norm.slice(s, e));
    let head = 0;
    let tail = 0;
    if (ctxBefore.n === 0) while (head < rows.length && rows[head].kind === 'add') head++;
    if (ctxAfter.n === 0) while (tail < rows.length - head && rows[rows.length - 1 - tail].kind === 'add') tail++;
    if (rows.some((row) => row.kind !== 'add')) { s += head; e -= tail; }
  }
  const same = e - s === len && anchor.lines.every((l, k) => trimEnd(l) === idx.norm[s + k]);
  return { live: same ? 'unchanged' : 'edited', startLine: s + 1, endLine: e };
}

// Proposed → yours rows of an edited region, numbered as file lines: the proposed side as the worker left it, yours as now.
const editRows = (anchor, lines, at) => lineDiff(anchor.lines, lines.slice(at.startLine - 1, at.endLine)).map((row) => ({
  ...row, oldN: row.oldN && row.oldN + anchor.startLine - 1, newN: row.newN && row.newN + at.startLine - 1,
}));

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

/** The live state of a region found by its hunk id alone: while its hunk is live, while its file has other hunks, or neither. */
function byHunkId(r, files, id) {
  const f = files.find((x) => x.path === r.file);
  const live = !f ? 'lost' : f.hunks.some((h) => h.id === id) ? 'unchanged' : 'edited';
  return { hunkId: r.hunkId, file: r.file, kind: 'file', live, startLine: null, endLine: null, edit: null };
}

/**
 * Attributes a round under review. `files`: the live Round view; `proposals`: the round's, each `{id, hunks, regions}`;
 * `linesOf(path)`: working-tree lines of a file holding a `lines` region (null when absent, undefined when the caller
 * did not read it). Returns `{proposals: {[id]: {live, regions, liveHunks, entangledWith}}, userChanges}`:
 * - each region `{hunkId, file, kind, live, startLine, endLine, edit}`, `edit` the proposed → yours rows of an edited
 *   `lines` region (else null), numbered as file lines (proposed: as readied; yours: now). A file's `lines` regions are
 *   found together (`locateRegions`). A `file` region, and a `lines` region whose file was not read (shown as `file`),
 *   is unchanged while the view still has its hunk id, edited while its file is still in the view with other hunks,
 *   else lost;
 * - a proposal is lost if any region is, else edited if any is, else unchanged;
 * - a live hunk with a proposal hunk's id is that proposal's; any other belongs to every found region one of its
 *   changed lines falls in (and to a found `file` region of its file). One that belongs to two or more proposals
 *   entangles them (`entangledWith`); one that belongs to none is a user change (new untracked files included).
 */
export function attribute({ files, proposals, linesOf }) {
  const found = new Map(); // region → its live form
  const byPath = new Map();
  for (const p of proposals) {
    for (const r of p.regions) {
      if (r.kind === 'file') found.set(r, byHunkId(r, files, r.fileHunkId));
      else byPath.set(r.file, [...(byPath.get(r.file) ?? []), r]);
    }
  }
  for (const [path, regions] of byPath) {
    const lines = linesOf(path);
    if (lines === undefined) { for (const r of regions) found.set(r, byHunkId(r, files, r.hunkId)); continue; }
    const at = lines === null ? regions.map(() => ({ live: 'lost' })) : locateRegions(regions.map((r) => r.anchor), lines);
    regions.forEach((r, k) => {
      const edit = at[k].live === 'edited' ? editRows(r.anchor, lines, at[k]) : null;
      found.set(r, { hunkId: r.hunkId, file: r.file, kind: 'lines', live: at[k].live, startLine: at[k].startLine ?? null, endLine: at[k].endLine ?? null, edit });
    });
  }
  const located = proposals.map((p) => ({ p, regions: p.regions.map((r) => found.get(r)) }));
  const frozen = new Map(proposals.flatMap((p) => p.hunks.map((h) => [h.id, p.id])));
  const owned = new Map(proposals.map((p) => [p.id, []]));
  const tangled = new Map(proposals.map((p) => [p.id, new Set()]));
  const userChanges = [];
  for (const f of files) {
    for (const h of f.hunks) {
      const owners = new Set();
      if (frozen.has(h.id)) owners.add(frozen.get(h.id));
      else {
        const changes = changedLines(h);
        for (const { p, regions } of located) {
          for (const r of regions) {
            if (r.file !== f.path || r.live === 'lost') continue;
            if (r.kind === 'file' || changes.some((c) => inside(c, r))) owners.add(p.id);
          }
        }
      }
      const hunk = withFile(f, h);
      if (!owners.size) userChanges.push(hunk);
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
