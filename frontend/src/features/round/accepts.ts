import type { FileHunk, Proposal, Region } from '@/lib/types';

/** A displayed hunk's accept state: every region holding it accepted, none, or some (an edit joined them). */
export type AcceptState = 'accepted' | 'open' | 'mixed';

/**
 * The accept unit of one displayed live hunk of `p`: the regions of `p` holding it (`liveHunkIds`), whose frozen hunk
 * ids an accept sends (`hunkIds`) and whose sorted ids are its `key` (stable across polls, where live hunk ids are not);
 * `edited` when one of them holds the user's edit. A region is accepted when the proposal is approved or its hunk is
 * in `accepted`. Null when no region of `p` holds the hunk.
 */
export interface HunkAccept { key: string; hunkIds: string[]; regions: Region[]; state: AcceptState; edited: boolean }

export function hunkAccept(p: Proposal, h: FileHunk): HunkAccept | null {
  const regions = (p.attribution?.regions ?? []).filter((r) => r.liveHunkIds.includes(h.id));
  if (!regions.length) return null;
  const hunkIds = regions.map((r) => r.hunkId);
  const accepted = hunkIds.filter((id) => p.verdict === 'approved' || p.accepted.includes(id)).length;
  return {
    key: [...hunkIds].sort().join(','), hunkIds, regions,
    state: accepted === hunkIds.length ? 'accepted' : accepted ? 'mixed' : 'open',
    edited: regions.some((r) => r.live === 'edited'),
  };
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
