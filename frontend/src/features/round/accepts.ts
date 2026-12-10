import type { FileHunk, Proposal, Region } from '@/lib/types';

/** A displayed hunk's accept state: every region holding it accepted, none, or some (an edit joined them). */
export type AcceptState = 'accepted' | 'open' | 'mixed';

/**
 * The accept unit of one displayed live hunk of `p`: the regions of `p` holding it (`liveHunkIds`), whose frozen hunk
 * ids an accept sends (`hunkIds`); `key` is their sorted ids plus the live hunk's old-side start (stable across polls,
 * where live hunk ids are not, and while sibling hunks of the same regions come and go; unique when one region holds
 * several, since a file's hunks never share an old-side start);
 * `edited` when one of them holds the user's edit. A region is accepted when the proposal is approved or its hunk is
 * in `accepted`.
 */
export interface HunkAccept { key: string; hunkIds: string[]; regions: Region[]; state: AcceptState; edited: boolean }

/** Each displayed live hunk's accept unit (`HunkAccept`), by live hunk id; a hunk no region of `p` holds has none. */
export function acceptUnits(p: Proposal): Map<string, HunkAccept> {
  const out = new Map<string, HunkAccept>();
  if (!p.attribution) return out;
  const holding = new Map<string, Region[]>();
  for (const r of p.attribution.regions) {
    for (const id of r.liveHunkIds) {
      if (!holding.has(id)) holding.set(id, []);
      holding.get(id)!.push(r);
    }
  }
  const accepted = new Set(p.accepted);
  const sets = new Map<string, string>(); // region set in region order → its sorted key, built once per set
  for (const h of p.attribution.liveHunks) {
    const regions = holding.get(h.id);
    if (!regions) continue;
    const hunkIds = regions.map((r) => r.hunkId);
    const inOrder = hunkIds.join(',');
    if (!sets.has(inOrder)) sets.set(inOrder, [...hunkIds].sort().join(','));
    const n = hunkIds.filter((id) => p.verdict === 'approved' || accepted.has(id)).length;
    out.set(h.id, {
      key: `${sets.get(inOrder)}@${h.kind === 'text' ? h.oldStart : h.kind}`, hunkIds, regions,
      state: n === hunkIds.length ? 'accepted' : n ? 'mixed' : 'open',
      edited: regions.some((r) => r.live === 'edited'),
    });
  }
  return out;
}

/** A hunk's added and deleted line counts. */
export function lineCounts(h: FileHunk): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const l of h.lines) if (l.t === 'add') add++; else if (l.t === 'del') del++;
  return { add, del };
}

/** Whether new-side line `n` is one of a text hunk's lines. */
export const onHunk = (h: FileHunk, n: number) => h.kind === 'text' && n >= h.newStart && n < h.newStart + h.newLines;
