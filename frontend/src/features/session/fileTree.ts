import type { FileEntry } from '@/core/lib/types';

/**
 * A view's files as a folder tree. Keys are `d:<path>` for folders and `f:<path>` for files: one diff can hold a deleted
 * file `a` and an added `a/b.js`, so a file and a folder can share a path.
 */
export type TreeNode =
  | { kind: 'dir'; key: string; path: string; label: string; children: TreeNode[] }
  | { kind: 'file'; key: string; path: string; label: string; entry: FileEntry };

/** A visible row of the tree, with what the ARIA tree pattern needs to place it. */
export interface Row { node: TreeNode; level: number; setSize: number; posInSet: number; parentKey: string | null; expanded?: boolean }

interface Folder { dirs: Map<string, Folder>; files: Map<string, FileEntry> }
const folder = (): Folder => ({ dirs: new Map(), files: new Map() });
// Code-unit order: deterministic, and the order git lists paths in.
const byName = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);

function toNodes(f: Folder, prefix: string): TreeNode[] {
  const dirs = [...f.dirs].sort(byName).map(([name, sub]): TreeNode => {
    let path = prefix + name;
    let label = name;
    // A folder whose only child is a folder merges with it into one row.
    while (sub.files.size === 0 && sub.dirs.size === 1) {
      const [[next, inner]] = sub.dirs;
      path += `/${next}`;
      label += `/${next}`;
      sub = inner;
    }
    return { kind: 'dir', key: `d:${path}`, path, label, children: toNodes(sub, `${path}/`) };
  });
  const files = [...f.files].sort(byName).map(([name, entry]): TreeNode => ({ kind: 'file', key: `f:${entry.path}`, path: entry.path, label: name, entry }));
  return [...dirs, ...files];
}

/** The tree of `files` by path: in each folder its sub-folders, then its files, each sorted; single-folder chains compacted. */
export function buildTree(files: FileEntry[]): TreeNode[] {
  const root = folder();
  for (const entry of files) {
    const parts = entry.path.split('/');
    const name = parts.pop()!;
    let at = root;
    for (const part of parts) {
      let next = at.dirs.get(part);
      if (!next) at.dirs.set(part, (next = folder()));
      at = next;
    }
    at.files.set(name, entry);
  }
  return toNodes(root, '');
}

/** The rows a reader sees, in order: a pre-order walk that skips the children of folders whose path is in `collapsed`. */
export function visibleRows(tree: TreeNode[], collapsed: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const walk = (nodes: TreeNode[], level: number, parentKey: string | null) => {
    nodes.forEach((node, i) => {
      const base = { node, level, setSize: nodes.length, posInSet: i + 1, parentKey };
      if (node.kind === 'file') { rows.push(base); return; }
      const expanded = !collapsed.has(node.path);
      rows.push({ ...base, expanded });
      if (expanded) walk(node.children, level + 1, node.key);
    });
  };
  walk(tree, 1, null);
  return rows;
}

/** The path of the first file in tree order, collapse ignored. */
export function firstFile(tree: TreeNode[]): string | undefined {
  for (const node of tree) {
    const found = node.kind === 'file' ? node.path : firstFile(node.children);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Every folder above `path` (`a/b/c.js` → `a`, `a/b`): a compacted folder's key is always one of them. */
export function folderPrefixes(path: string): string[] {
  const parts = path.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
}
