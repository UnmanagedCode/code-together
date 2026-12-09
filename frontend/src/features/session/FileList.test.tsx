import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { expect, test } from 'vitest';
import type { FileEntry } from '@/core/lib/types';
import { navigate, parseRoute, useRoute } from '@/lib/route';
import { FileList } from './FileList';

const entry = (p: string, over: Partial<FileEntry> = {}): FileEntry => ({ path: p, oldPath: null, status: 'modified', binary: false, tooLarge: false, additions: 2, deletions: 1, hunkIds: [], sig: p, ...over });
const FILES = [entry('z.md', { status: 'added', additions: 4, deletions: 0 }), entry('src/a.js'), entry('src/lib/x.js', { status: 'deleted', additions: 0, deletions: 7 }), entry('test/t.js')];

/**
 * FileList as the session page holds it: collapse in state; the selected file is the route's, else a default (the wide
 * screen's tree-first file); only the route's file reveals.
 */
function Page({ files = FILES, initial = new Set<string>(), fallback, collapse }: { files?: FileEntry[]; initial?: ReadonlySet<string>; fallback?: string; collapse?: string }) {
  const route = useRoute();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(initial);
  // A collapse made from outside the tree (the page's state changing under it).
  useEffect(() => { if (collapse !== undefined) setCollapsed((c) => new Set([...c, collapse])); }, [collapse]);
  return <FileList files={files} selected={route.file ?? fallback} reveal={route.file} label="Whole worktree files" collapsed={collapsed} onCollapsedChange={setCollapsed} />;
}
const tree = () => screen.getByRole('tree', { name: 'Whole worktree files' });
const item = (name: string | RegExp) => within(tree()).getByRole('treeitem', { name });
const labels = () => within(tree()).getAllByRole('treeitem').map((r) => r.textContent);
const focused = () => document.activeElement?.textContent;

test('the tree is named by its label; file rows keep status, counts and full path; the open file is selected', () => {
  // Invariant: a file row says what changed (status letter and its name, +/−), carries its full path, and only the route's file is selected.
  history.replaceState(null, '', '?file=src/lib/x.js');
  render(<Page />);
  expect(labels()).toEqual(['src', 'lib', expect.stringContaining('x.js'), expect.stringContaining('a.js'), 'test', expect.stringContaining('t.js'), expect.stringContaining('z.md')]);
  const x = item(/x\.js/);
  expect(within(x).getByLabelText('deleted').textContent).toBe('D');
  expect(x.textContent).toContain('+0');
  expect(x.textContent).toContain('−7');
  expect(within(x).getByTitle('src/lib/x.js')).toBeTruthy();
  expect(x.getAttribute('aria-selected')).toBe('true');
  expect(x.getAttribute('aria-level')).toBe('3');
  expect(within(tree()).getAllByRole('treeitem').filter((r) => r.getAttribute('aria-selected') === 'true')).toEqual([x]);
  expect(item('src').getAttribute('aria-expanded')).toBe('true');
});

test('clicking a file opens it; clicking a folder collapses and expands it', async () => {
  // Invariant: a file row's click routes to `file=`; a folder row's click toggles its subtree and its aria-expanded.
  render(<Page />);
  const user = userEvent.setup();
  await user.click(item(/t\.js/));
  expect(parseRoute(location.search)).toEqual({ file: 'test/t.js' });
  await user.click(item('src'));
  expect(item('src').getAttribute('aria-expanded')).toBe('false');
  expect(labels()).toEqual(['src', 'test', expect.stringContaining('t.js'), expect.stringContaining('z.md')]);
  await user.click(item('src'));
  expect(item('src').getAttribute('aria-expanded')).toBe('true');
  expect(within(tree()).queryByRole('treeitem', { name: /x\.js/ })).toBeTruthy();
});

test('the arrow keys, Home and End move focus through the visible rows without opening anything; Enter and Space act', async () => {
  // Invariant: the APG tree keys move a single roving tab stop; only Enter/Space (or a click) open a file or toggle a folder.
  render(<Page />);
  const user = userEvent.setup();
  const stops = () => within(tree()).getAllByRole('treeitem').filter((r) => r.tabIndex === 0);
  expect(stops()).toEqual([item('src')]);
  await user.tab();
  expect(focused()).toBe('src');
  await user.keyboard('{ArrowDown}');
  expect(focused()).toBe('lib');
  await user.keyboard('{ArrowLeft}');
  expect(item('lib').getAttribute('aria-expanded')).toBe('false');
  expect(focused()).toBe('lib');
  await user.keyboard('{ArrowRight}');
  expect(item('lib').getAttribute('aria-expanded')).toBe('true');
  expect(focused()).toBe('lib');
  await user.keyboard('{ArrowRight}');
  expect(focused()).toContain('x.js');
  await user.keyboard('{ArrowLeft}');
  expect(focused()).toBe('lib');
  await user.keyboard('{ArrowUp}');
  expect(focused()).toBe('src');
  await user.keyboard('{End}');
  expect(focused()).toContain('z.md');
  await user.keyboard('{Home}');
  expect(focused()).toBe('src');
  expect(stops()).toEqual([item('src')]);
  expect(parseRoute(location.search)).toEqual({});
  await user.keyboard(' ');
  expect(item('src').getAttribute('aria-expanded')).toBe('false');
  await user.keyboard('{Enter}');
  expect(item('src').getAttribute('aria-expanded')).toBe('true');
  await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
  expect(focused()).toContain('a.js');
  expect(stops()).toEqual([item(/a\.js/)]);
  expect(parseRoute(location.search)).toEqual({});
  await user.keyboard('{Enter}');
  expect(parseRoute(location.search)).toEqual({ file: 'src/a.js' });
});

test('selecting a file inside a collapsed folder opens its folders; the user can collapse them again', async () => {
  // Invariant: a jump or link to a file always lands on a visible row, and reveal happens on a change of the route's file only.
  render(<Page initial={new Set(['src', 'src/lib'])} />);
  expect(within(tree()).queryByRole('treeitem', { name: /x\.js/ })).toBeNull();
  act(() => navigate({ file: 'src/lib/x.js' }));
  expect(item(/x\.js/).getAttribute('aria-selected')).toBe('true');
  expect(item('src').getAttribute('aria-expanded')).toBe('true');
  await userEvent.setup().click(item('src'));
  expect(item('src').getAttribute('aria-expanded')).toBe('false');
  expect(within(tree()).queryByRole('treeitem', { name: /x\.js/ })).toBeNull();
});

test('a file opened from a cold link inside a collapsed folder is revealed on mount', () => {
  // Invariant: a FileList mounted with a selected file shows that file's row.
  history.replaceState(null, '', '?file=test/t.js');
  render(<Page initial={new Set(['test'])} />);
  expect(item(/t\.js/).getAttribute('aria-selected')).toBe('true');
});

test('names that look like markup render as text', () => {
  // Invariant: a path reaches the DOM as text only, never as elements.
  const evil = '<img src=x onerror=alert(1)>/<b>x</b>.js';
  render(<Page files={[entry(evil)]} />);
  expect(tree().querySelector('img, b')).toBeNull();
  expect(tree().textContent).toContain('<img src=x onerror=alert(1)>');
  expect(within(tree()).getByTitle(evil)).toBeTruthy();
});

test('a selected default the route does not name never opens its folders', () => {
  // Invariant: the reveal follows the route's file only; a default file (no `file=`) leaves the user's collapse alone.
  render(<Page initial={new Set(['src'])} fallback="src/a.js" />);
  expect(item('src').getAttribute('aria-expanded')).toBe('false');
  expect(within(tree()).queryByRole('treeitem', { name: /a\.js/ })).toBeNull();
});

test('Space on a file row opens it', async () => {
  // Invariant: Space acts like Enter and a click on a file: it routes to `file=`.
  render(<Page />);
  const user = userEvent.setup();
  await user.tab();
  await user.keyboard('{End}');
  await user.keyboard(' ');
  expect(parseRoute(location.search)).toEqual({ file: 'z.md' });
});

test('when the focused row disappears, focus moves to the selected file\'s row, else the first row', async () => {
  // Invariant: keyboard focus inside the tree never falls to the page when its row leaves the listing.
  const user = userEvent.setup();
  history.replaceState(null, '', '?file=test/t.js');
  const { rerender } = render(<Page />);
  await user.tab();
  await user.keyboard('{End}');
  expect(focused()).toContain('z.md');
  rerender(<Page files={FILES.filter((f) => f.path !== 'z.md')} />);
  expect(document.activeElement).toBe(item(/t\.js/));
  // With no selected file in sight, the first row takes it.
  rerender(<Page files={FILES.filter((f) => f.path !== 'z.md' && f.path !== 'test/t.js')} />);
  expect(document.activeElement).toBe(item('src'));
});

test('when the focused row is hidden by a collapse, focus moves to the selected file\'s row', async () => {
  // Invariant: a row hidden under a collapsed folder while focused hands focus to the fallback row, not the page.
  const user = userEvent.setup();
  history.replaceState(null, '', '?file=test/t.js');
  const { rerender } = render(<Page />);
  await user.tab();
  await user.keyboard('{Home}{ArrowDown}{ArrowDown}');
  expect(focused()).toContain('x.js');
  rerender(<Page collapse="src/lib" />);
  expect(within(tree()).queryByRole('treeitem', { name: /x\.js/ })).toBeNull();
  expect(document.activeElement).toBe(item(/t\.js/));
});

test('a row disappearing while focus is outside the tree leaves focus where it is', async () => {
  // Invariant: the tree takes focus back only from itself, never from the rest of the page.
  const user = userEvent.setup();
  const { rerender } = render(<><Page /><button type="button">outside</button></>);
  await user.tab();
  await user.keyboard('{End}');
  await user.tab();
  const outside = screen.getByRole('button', { name: 'outside' });
  expect(document.activeElement).toBe(outside);
  rerender(<><Page files={FILES.filter((f) => f.path !== 'z.md')} /><button type="button">outside</button></>);
  expect(document.activeElement).toBe(outside);
  // A click away onto nothing focusable, then the row going: focus stays off the tree.
  await user.click(item(/t\.js/));
  await act(async () => { (document.activeElement as HTMLElement).blur(); });
  rerender(<><Page files={FILES.filter((f) => f.path !== 'z.md' && f.path !== 'test/t.js')} /><button type="button">outside</button></>);
  expect(within(tree()).queryAllByRole('treeitem').includes(document.activeElement as HTMLElement)).toBe(false);
});

test('invisible format characters (Unicode Cf) in a name show as visible codes; plain names and the tooltip are untouched', () => {
  // Invariant: no displayed name carries an invisible format character, so bidi marks, controls or zero-width characters
  // cannot make one path look like another.
  const names = ['evil\u2066/\u202Egnp.js', 'deploy\u200F12\u200F34.sh', 'a\u061C12\u061C34.sh', 'report\u200B.pdf', 'plain-name_1.(2).js'];
  render(<Page files={names.map((n) => entry(n))} />);
  // The row whose tooltip is this raw path (or folder path).
  const shown = (title: string) => within(tree()).getByTitle(title).closest('[role="treeitem"]')!.textContent;
  expect(shown(names[0])).toContain('⟨U+202E⟩gnp.js');
  expect(shown('evil\u2066')).toBe('evil⟨U+2066⟩');
  expect(shown(names[1])).toContain('deploy⟨U+200F⟩12⟨U+200F⟩34.sh');
  expect(shown(names[2])).toContain('a⟨U+061C⟩12⟨U+061C⟩34.sh');
  expect(shown(names[3])).toContain('report⟨U+200B⟩.pdf');
  expect(shown(names[4])).toContain('plain-name_1.(2).js');
  expect(tree().textContent).not.toMatch(/\p{Cf}/u);
});
