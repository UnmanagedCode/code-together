import { expect, test } from 'vitest';
import type { FileEntry } from '@/core/lib/types';
import { buildTree, firstFile, folderPrefixes, visibleRows, type TreeNode } from './fileTree';

const entry = (p: string, over: Partial<FileEntry> = {}): FileEntry => ({ path: p, oldPath: null, status: 'modified', binary: false, tooLarge: false, additions: 1, deletions: 0, hunkIds: [], sig: p, ...over });
const files = (...paths: string[]) => paths.map((p) => entry(p));
/** A tree as nested `[label, children]` / `label` shapes: what the reader sees, in order. */
type Shape = string | [string, Shape[]];
const shape = (nodes: TreeNode[]): Shape[] => nodes.map((n) => (n.kind === 'dir' ? [n.label, shape(n.children)] : n.label));

test('folders come before files in each folder, each sorted, whatever order the listing arrives in', () => {
  // Invariant: the tree's order depends only on the paths, never on the listing's order (untracked files arrive last).
  const tree = buildTree(files('z.js', 'src/b.js', 'a.md', 'test/t.js', 'src/a.js', 'src/lib/x.js', 'B.md'));
  expect(shape(tree)).toEqual([['src', [['lib', ['x.js']], 'a.js', 'b.js']], ['test', ['t.js']], 'B.md', 'a.md', 'z.js']);
  expect(shape(buildTree([...files('src/lib/x.js', 'a.md', 'test/t.js', 'B.md', 'src/a.js', 'z.js', 'src/b.js')]))).toEqual(shape(tree));
});

test('a chain of folders each holding only one folder is one node keyed by its deepest folder; a folder holding a file is not merged into it', () => {
  // Invariant: compaction merges folder into folder only, and a compacted node's key and path name its deepest folder.
  const tree = buildTree(files('src/core/x/a.js', 'src/core/x/b.js', 'docs/only.md'));
  expect(shape(tree)).toEqual([['docs', ['only.md']], ['src/core/x', ['a.js', 'b.js']]]);
  const src = tree[1];
  expect(src).toMatchObject({ kind: 'dir', key: 'd:src/core/x', path: 'src/core/x', label: 'src/core/x' });
  // A folder with a sibling file under it stops the chain there.
  expect(shape(buildTree(files('a/b/c/d.js', 'a/b/e.js')))).toEqual([['a/b', [['c', ['d.js']], 'e.js']]]);
});

test('files and folders keep their full paths and the file its entry; root-level files sit at level 1', () => {
  // Invariant: a row's path is the repo path the route and the diff use, whatever its label; the top of the tree is level 1.
  const renamed = entry('src/new.js', { status: 'renamed', oldPath: 'old/old.js' });
  const tree = buildTree([renamed, entry('README.md')]);
  const rows = visibleRows(tree, new Set());
  expect(rows.map((r) => [r.node.key, r.node.label, r.level])).toEqual([['d:src', 'src', 1], ['f:src/new.js', 'new.js', 2], ['f:README.md', 'README.md', 1]]);
  expect(rows[1].node.kind === 'file' && rows[1].node.entry).toBe(renamed);
});

test('a deleted file and an added folder of the same path stay two distinct nodes', () => {
  // Invariant: a file and a folder sharing a path never collide: their keys differ by kind.
  const tree = buildTree([entry('a', { status: 'deleted' }), entry('a/b.js', { status: 'added' })]);
  expect(visibleRows(tree, new Set()).map((r) => r.node.key)).toEqual(['d:a', 'f:a/b.js', 'f:a']);
});

test('visibleRows hides only the descendants of collapsed folders, with level, set size, position and parent of each row', () => {
  // Invariant: collapse hides exactly a folder's subtree; the ARIA position fields describe the visible tree.
  const tree = buildTree(files('src/lib/x.js', 'src/a.js', 'test/t.js', 'z.js'));
  const all = visibleRows(tree, new Set());
  expect(all.map((r) => [r.node.key, r.level, r.setSize, r.posInSet, r.parentKey, r.expanded])).toEqual([
    ['d:src', 1, 3, 1, null, true],
    ['d:src/lib', 2, 2, 1, 'd:src', true],
    ['f:src/lib/x.js', 3, 1, 1, 'd:src/lib', undefined],
    ['f:src/a.js', 2, 2, 2, 'd:src', undefined],
    ['d:test', 1, 3, 2, null, true],
    ['f:test/t.js', 2, 1, 1, 'd:test', undefined],
    ['f:z.js', 1, 3, 3, null, undefined],
  ]);
  const some = visibleRows(tree, new Set(['src/lib', 'test']));
  expect(some.map((r) => [r.node.key, r.expanded])).toEqual([['d:src', true], ['d:src/lib', false], ['f:src/a.js', undefined], ['d:test', false], ['f:z.js', undefined]]);
  // Collapsing an ancestor hides the whole subtree; a stale key does nothing.
  expect(visibleRows(tree, new Set(['src', 'gone'])).map((r) => r.node.key)).toEqual(['d:src', 'd:test', 'f:test/t.js', 'f:z.js']);
});

test('firstFile is the first file in tree order, not in listing order', () => {
  // Invariant: the default file is the tree's top file row (folders sort first).
  expect(firstFile(buildTree(files('README.md', 'src/x.js')))).toBe('src/x.js');
  expect(firstFile(buildTree(files('b.js', 'a.js')))).toBe('a.js');
  expect(firstFile([])).toBeUndefined();
});

test('folderPrefixes names every folder above a path, so it covers every compacted key on the way', () => {
  // Invariant: removing a file's folderPrefixes from the collapsed set reveals the file, compacted folders included.
  expect(folderPrefixes('a/b/c/d.js')).toEqual(['a', 'a/b', 'a/b/c']);
  expect(folderPrefixes('top.js')).toEqual([]);
  const tree = buildTree(files('a/b/c/d.js', 'a/e.js'));
  const keys = visibleRows(tree, new Set()).filter((r) => r.node.kind === 'dir').map((r) => r.node.path);
  expect(keys).toEqual(['a', 'a/b/c']);
  const collapsed = new Set(keys);
  folderPrefixes('a/b/c/d.js').forEach((p) => collapsed.delete(p));
  expect(visibleRows(tree, collapsed).map((r) => r.node.key)).toContain('f:a/b/c/d.js');
});

test('an empty listing is an empty tree; a single file is one root row', () => {
  // Invariant: the edges of the listing build without folders or rows that are not there.
  expect(buildTree([])).toEqual([]);
  expect(visibleRows([], new Set())).toEqual([]);
  const one = buildTree(files('only.js'));
  expect(visibleRows(one, new Set()).map((r) => [r.node.key, r.level, r.setSize, r.posInSet, r.parentKey])).toEqual([['f:only.js', 1, 1, 1, null]]);
  const nested = buildTree(files('a/b/c.js'));
  expect(visibleRows(nested, new Set()).map((r) => [r.node.key, r.node.label, r.level])).toEqual([['d:a/b', 'a/b', 1], ['f:a/b/c.js', 'c.js', 2]]);
});
