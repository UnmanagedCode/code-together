import { CONTEXT_LINES, linesHash, locate, makeAnchor } from './core/anchor.js';
import { lineDiff } from './lineDiff.js';

// Who changed what in a round under review. While a round is in review the worker's turn has ended, so every change
// to the working tree is the user's; `ready_round` records, per proposal hunk, the working-tree lines it covers (its
// region), and every read finds those regions again and attributes the live Round hunks to them. Pure: the caller
// passes the working-tree lines.

/** How many lines a region found by its context alone may hold beyond four times its recorded length. */
export const MAX_REGION_GROWTH = 40;

/** A hunk as views list it, with its file's path and status beside it. */
export const withFile = (f, h) => ({ file: f.path, fileStatus: f.status, ...h });

/**
 * The regions of a proposal's hunks, as `ready_round` records them from the working tree (`linesOf(path)`: the file's
 * lines, or null when it is absent). A text hunk covers its new-side lines, context included (a pure deletion with no
 * context: the zero-width place after line `newStart`); a file-level hunk, or a hunk whose file the working tree no
 * longer has (a deletion), is a `file` region that follows the hunk id.
 */
export function regionsOf(hunks, linesOf, round) {
  return hunks.map((h) => {
    const fileLines = h.kind === 'text' ? linesOf(h.file) : null;
    if (!fileLines) return { hunkId: h.id, file: h.file, kind: 'file', fileHunkId: h.id };
    const startLine = h.newLines > 0 ? h.newStart : h.newStart + 1;
    const endLine = h.newStart + h.newLines - (h.newLines > 0 ? 1 : 0);
    const anchor = makeAnchor({ file: h.file, side: 'new', startLine, endLine, round, fileLines, hunks: [h] });
    return { hunkId: h.id, file: h.file, kind: 'lines', anchor };
  });
}

// 0-based starts of `block` (n lines with `hash`) in `lines`; `edge` keeps only the one at that edge of the file.
function blockStarts(lines, { n, hash }, edge) {
  const out = [];
  for (let i = 0; i + n <= lines.length; i++) if (linesHash(lines.slice(i, i + n)) === hash) out.push(i);
  if (edge === 'start') return out.filter((i) => i === 0);
  if (edge === 'end') return out.filter((i) => i + n === lines.length);
  return out;
}

/**
 * Where a `lines` region is in the working tree now: `{live, startLine, endLine}` (a zero-width place has
 * `endLine = startLine - 1`), or `{live: 'lost'}`.
 * - `unchanged`: its recorded lines, at any offset (core `locate`, exact).
 * - `edited`: else the lines between its context blocks, at most 4·len + MAX_REGION_GROWTH of them, none included.
 *   A block cut short by the file's edge must still sit at that edge; an empty one is the edge itself. Of several
 *   placements the one nearest the recorded place wins; a tie is lost.
 * - `lost`: neither, or the file is gone.
 */
export function locateRegion(anchor, lines) {
  if (!lines) return { live: 'lost' };
  const len = anchor.lines.length;
  if (len > 0) {
    const hit = locate(anchor, lines, 'volatile'); // exact only: no context fallback
    if (hit) return { live: 'unchanged', startLine: hit.startLine, endLine: hit.endLine };
  }
  const { ctxBefore, ctxAfter } = anchor;
  const starts = ctxBefore.n === 0 ? [0]
    : blockStarts(lines, ctxBefore, ctxBefore.n < CONTEXT_LINES ? 'start' : null).map((i) => i + ctxBefore.n);
  const ends = ctxAfter.n === 0 ? [lines.length] : blockStarts(lines, ctxAfter, ctxAfter.n < CONTEXT_LINES ? 'end' : null);
  const most = 4 * len + MAX_REGION_GROWTH;
  const fits = [];
  for (const s of starts) for (const e of ends) if (e - s >= 0 && e - s <= most) fits.push({ s, e, dist: Math.abs(s + 1 - anchor.startLine) });
  if (!fits.length) return { live: 'lost' };
  fits.sort((x, y) => x.dist - y.dist);
  if (fits.length > 1 && fits[1].dist === fits[0].dist) return { live: 'lost' };
  const { s, e } = fits[0];
  return { live: len === 0 && e === s ? 'unchanged' : 'edited', startLine: s + 1, endLine: e };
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

/**
 * Attributes a round under review. `files`: the live Round view; `proposals`: the round's, each `{id, hunks, regions}`;
 * `linesOf(path)`: working-tree lines (null when absent) of every file holding a `lines` region. Returns
 * `{proposals: {[id]: {live, regions, liveHunks, entangledWith}}, userChanges}`:
 * - each region `{hunkId, file, kind, live, startLine, endLine, edit}`, `edit` the proposed → yours rows of an edited
 *   `lines` region (else null), numbered as file lines (proposed: as readied; yours: now); a `file` region is unchanged while the view still has its hunk id, edited while its
 *   file is still in the view with other hunks, else lost;
 * - a proposal is lost if any region is, else edited if any is, else unchanged;
 * - a live hunk with a proposal hunk's id is that proposal's; any other belongs to every found region one of its
 *   changed lines falls in (and to a found `file` region of its file). One that belongs to two or more proposals
 *   entangles them (`entangledWith`); one that belongs to none is a user change (new untracked files included).
 */
export function attribute({ files, proposals, linesOf }) {
  const located = proposals.map((p) => ({
    p,
    regions: p.regions.map((r) => {
      if (r.kind === 'file') {
        const f = files.find((x) => x.path === r.file);
        const live = !f ? 'lost' : f.hunks.some((h) => h.id === r.fileHunkId) ? 'unchanged' : 'edited';
        return { hunkId: r.hunkId, file: r.file, kind: 'file', live, startLine: null, endLine: null, edit: null };
      }
      const lines = linesOf(r.file);
      const at = locateRegion(r.anchor, lines);
      const edit = at.live === 'edited' ? editRows(r.anchor, lines, at) : null;
      return { hunkId: r.hunkId, file: r.file, kind: 'lines', live: at.live, startLine: at.startLine ?? null, endLine: at.endLine ?? null, edit };
    }),
  }));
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
