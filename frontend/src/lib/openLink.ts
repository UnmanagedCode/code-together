import { getBridge } from '@/core/lib/bridge';

/** Where cc's open links live: the bridge catches clicks on this host (cc docs/plugin-ui.md, Open links). */
const OPEN_FILE = 'http://cc.internal/#open/file/';

export interface OpenTarget { project: string; worktree: string; path: string; line?: number; endLine?: number }

/**
 * The link that opens `path` (repo-relative) of a worktree in the user's editor, at `line`..`endLine` when given. Null
 * without the cc bridge: standalone, `cc.internal` is a dead host. `endLine` is dropped without `line` (cc refuses it).
 */
export function openFileLink({ project, worktree, path, line, endLine }: OpenTarget): string | null {
  if (!getBridge()) return null;
  const p = new URLSearchParams({ project, worktree, path });
  if (line !== undefined) {
    p.set('line', String(line));
    if (endLine !== undefined && endLine !== line) p.set('endLine', String(endLine));
  }
  return `${OPEN_FILE}?${p}`;
}
