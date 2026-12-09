import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { App } from './App';
import { parseRoute } from './lib/route';
import { TOKEN_CLASS } from './core/lib/highlight';
import type { DiffFile, FileEntry } from './core/lib/types';
import type { SessionDetail, SessionSummary } from './lib/types';
import { installBridge } from './core/test/fakeBridge';
import { FakeEventSource, installFakeEventSource } from './core/test/fakeEventSource';
import { stubFetch } from './core/test/stubFetch';

const src = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.dirname(src);

const SHA = 'c'.repeat(40);
const summary = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: 's-0123456789', title: 'Validate the port', project: 'app', worktree: 'pair', branch: 'pair', baseBranch: 'main', worker: 'w1', conductor: 'c1',
  status: 'active', outcome: null, round: { n: 1, state: 'drafting' }, specVersion: 1, turn: 'worker', lastSubmission: null,
  counts: { threads: { open: 0, resolved: 0, outdated: 0 } }, createdAt: '2026-01-01T00:00:00.000Z', lastActivityAt: '2026-01-01T00:00:00.000Z', link: 'http://cc.internal/#plugin/code-together/?session=s-0123456789', ...over,
});
const entry = (p: string, over: Partial<FileEntry> = {}): FileEntry => ({ path: p, oldPath: null, status: 'modified', binary: false, tooLarge: false, additions: 1, deletions: 1, hunkIds: ['h1'], sig: `sig-${p}`, ...over });
const fileDiff = (p: string, text: string): DiffFile => ({
  ...entry(p), lineCount: { old: 1, new: 1 },
  hunks: [{ id: 'h1', kind: 'text', header: '@@ -1 +1 @@', oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [{ t: 'del', old: 1, new: null, text: 'old' }, { t: 'add', old: null, new: 1, text }] }],
});
const detail = (over: Partial<SessionDetail> = {}): SessionDetail => ({
  ok: true, session: summary(),
  spec: { version: 1, text: '# Port check\n\n- `--port` is an integer\n', by: { kind: 'session', sessionId: 'c1', role: 'conductor' }, at: '2026-01-01T00:00:00.000Z', note: null, diff: null },
  views: {
    round: { files: [entry('a.js')], hunks: 1 },
    staged: { files: [entry('b.js')], hunks: 1 },
    whole: { files: [entry('a.js'), entry('b.js')], hunks: 2, commits: [{ sha: SHA, short: SHA.slice(0, 7), subject: 'first step' }] },
  },
  viewError: null,
  proposals: [], userChanges: [], rounds: [], submissions: [],
  unproposed: [{ ...fileDiff('a.js', 'round:a.js').hunks[0], file: 'a.js', fileStatus: 'modified' }],
  threads: [],
  ...over,
});

/** The backend of one session: its detail, per-view file diffs (text `<view>:<path>`) and one commit's listing (`commitFiles`). */
function sessionWorld(d = detail(), commitFiles = ['c.js']) {
  installFakeEventSource();
  return stubFetch([
    [/^GET api\/sessions\?status=open$/, { ok: true, sessions: [d.session] }],
    [/^GET api\/sessions\/s-0123456789$/, d],
    [/^GET api\/sessions\/s-0123456789\/diff\?/, (u: URL) => {
      const view = u.searchParams.get('view')!; const p = u.searchParams.get('path'); const commit = u.searchParams.get('commit');
      if (!p) return { ok: true, view, commit: { sha: SHA, subject: 'first step' }, readOnly: true, files: commitFiles.map((f) => ({ ...fileDiff(f, 'x'), lineCount: null })) };
      return { ok: true, view, commit: null, readOnly: !!commit, files: [fileDiff(p, `${commit ? 'commit' : view}:${p}`)] };
    }],
  ]);
}

/** A diff line's text cell (highlighting splits the text into token spans). */
const code = (text: string) => screen.findByText((_, el) => el?.getAttribute('role') === 'gridcell' && el.textContent === text);

test('the list shows each open session with its turn; a row opens the session', async () => {
  // Invariant: the list names the session, its checkout and whose move it is, and a row's click routes to it.
  sessionWorld();
  render(<App />);
  const row = await screen.findByRole('link', { name: /Validate the port/ });
  expect(row.textContent).toContain('Worker drafting');
  expect(row.textContent).toContain('app/pair');
  await userEvent.setup().click(row);
  expect(parseRoute(location.search)).toEqual({ session: 's-0123456789' });
  expect(await screen.findByRole('heading', { level: 2, name: 'Validate the port' })).toBeTruthy();
});

test('with no session the list says how to start one', async () => {
  installFakeEventSource();
  stubFetch({ 'GET api/sessions': { ok: true, sessions: [] } });
  render(<App />);
  expect(await screen.findByText('No pairing sessions. Ask the conductor to pair on a change.')).toBeTruthy();
});

test('a session shows its spec and Round\'s changes; the tabs switch the view and its file list', async () => {
  // Invariant: each tab reads its own view (`view=` on the diff request) and lists that view's files.
  const api = sessionWorld();
  history.replaceState(null, '', '?session=s-0123456789');
  render(<App />);
  expect(await screen.findByRole('heading', { level: 1, name: 'Port check' })).toBeTruthy();
  expect(await code('round:a.js')).toBeTruthy();
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: /Staged/ }));
  expect(parseRoute(location.search)).toEqual({ session: 's-0123456789', view: 'staged' });
  expect(within(screen.getByRole('tree', { name: 'Staged files' })).getAllByRole('treeitem').map((b) => b.textContent)).toEqual([expect.stringContaining('b.js')]);
  expect(await code('staged:b.js')).toBeTruthy();
  expect(api.calls.some((c) => c.url.searchParams.get('view') === 'staged' && c.url.searchParams.get('path') === 'b.js')).toBe(true);
});

test('Whole worktree drills into a commit read-only and back to all changes', async () => {
  // Invariant: a commit of the session lists its own files and serves them with `commit=`; All changes returns to the live view.
  sessionWorld();
  history.replaceState(null, '', '?session=s-0123456789&view=whole');
  render(<App />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /first step/ }));
  expect(parseRoute(location.search)).toEqual({ session: 's-0123456789', view: 'whole', commit: SHA });
  expect(await code('commit:c.js')).toBeTruthy();
  expect(screen.getByText(/read-only/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /All changes/ }));
  expect(await code('whole:a.js')).toBeTruthy();
});

test('a collapsed folder stays collapsed across a refetch, an opened file and tab switches, the default file\'s folder included; each file view keeps its own', async () => {
  // Invariant: collapse is session-page state per file view; only a file named in the route opens folders, never the wide default.
  const d = detail();
  d.views!.whole.files = [entry('README.md'), entry('src/x.js'), entry('test/y.js')];
  d.views!.staged.files = [entry('lib/s.js')];
  const api = sessionWorld(d);
  history.replaceState(null, '', '?session=s-0123456789&view=whole');
  render(<App />);
  const user = userEvent.setup();
  const tree = (name: string) => screen.getByRole('tree', { name });
  const expanded = (name: string, label: string) => within(tree(name)).getByRole('treeitem', { name: label }).getAttribute('aria-expanded');
  // `src` holds the wide default, src/x.js: every return to the tab below opens that file again with no `file=`.
  await code('whole:src/x.js');
  await user.click(within(tree('Whole worktree files')).getByRole('treeitem', { name: 'src' }));
  expect(expanded('Whole worktree files', 'src')).toBe('false');
  const before = api.count('GET api/sessions/s-0123456789');
  act(() => FakeEventSource.last!.emit({ id: 's-0123456789', rev: 2 }));
  await waitFor(() => expect(api.count('GET api/sessions/s-0123456789')).toBe(before + 1));
  expect(expanded('Whole worktree files', 'src')).toBe('false');
  await user.click(screen.getByRole('tab', { name: /Threads/ }));
  await user.click(screen.getByRole('tab', { name: /Whole/ }));
  expect(await code('whole:src/x.js')).toBeTruthy();
  expect(expanded('Whole worktree files', 'src')).toBe('false');
  await user.click(screen.getByRole('tab', { name: /Staged/ }));
  expect(await code('staged:lib/s.js')).toBeTruthy();
  expect(expanded('Staged files', 'lib')).toBe('true');
  await user.click(within(tree('Staged files')).getByRole('treeitem', { name: 'lib' }));
  await user.click(screen.getByRole('tab', { name: /Whole/ }));
  expect(await code('whole:src/x.js')).toBeTruthy();
  expect(expanded('Whole worktree files', 'src')).toBe('false');
  expect(within(tree('Whole worktree files')).queryByRole('treeitem', { name: /x\.js/ })).toBeNull();
  await user.click(within(tree('Whole worktree files')).getByRole('treeitem', { name: /README\.md/ }));
  expect(await code('whole:README.md')).toBeTruthy();
  expect(expanded('Whole worktree files', 'src')).toBe('false');
  await user.click(screen.getByRole('tab', { name: /Staged/ }));
  expect(await code('staged:lib/s.js')).toBeTruthy();
  expect(expanded('Staged files', 'lib')).toBe('false');
});

test('the commit drill-down shares Whole worktree\'s collapsed folders both ways', async () => {
  // Invariant: a commit's file tree reads and writes Whole worktree's collapse set.
  const d = detail();
  d.views!.whole.files = [entry('README.md'), entry('src/x.js')];
  sessionWorld(d, ['src/c.js']);
  history.replaceState(null, '', '?session=s-0123456789&view=whole');
  render(<App />);
  const user = userEvent.setup();
  const src = () => within(screen.getByRole('tree', { name: 'Whole worktree files' })).getByRole('treeitem', { name: 'src' });
  await code('whole:src/x.js');
  await user.click(src());
  await user.click(screen.getByRole('button', { name: /first step/ }));
  expect(await code('commit:src/c.js')).toBeTruthy();
  expect(src().getAttribute('aria-expanded')).toBe('false');
  await user.click(src());
  expect(src().getAttribute('aria-expanded')).toBe('true');
  await user.click(screen.getByRole('button', { name: /All changes/ }));
  expect(await code('whole:src/x.js')).toBeTruthy();
  expect(src().getAttribute('aria-expanded')).toBe('true');
  expect(within(screen.getByRole('tree', { name: 'Whole worktree files' })).getByRole('treeitem', { name: /x\.js/ })).toBeTruthy();
});

test('on a wide screen with no file chosen, the tree\'s first file opens', async () => {
  // Invariant: the default open file is the top file row of the tree (folders first), not the listing's first entry.
  const d = detail();
  d.views!.whole.files = [entry('README.md'), entry('src/x.js')];
  sessionWorld(d);
  history.replaceState(null, '', '?session=s-0123456789&view=whole');
  render(<App />);
  expect(await code('whole:src/x.js')).toBeTruthy();
  expect(within(screen.getByRole('tree', { name: 'Whole worktree files' })).getByRole('treeitem', { name: /x\.js/ }).getAttribute('aria-selected')).toBe('true');
});

test('Open in editor appears on Whole worktree files, and Open L… on each of their hunks, only with the cc bridge', async () => {
  // Invariant: the open links name the session's project, worktree and the repo-relative path (a hunk's also its new-side line); standalone there are none, and Staged and a commit never have hunk links.
  sessionWorld();
  history.replaceState(null, '', '?session=s-0123456789&view=whole');
  const { unmount } = render(<App />);
  await code('whole:a.js');
  expect(screen.queryByRole('link', { name: 'Open in editor' })).toBeNull();
  expect(screen.queryByRole('link', { name: /^Open L/ })).toBeNull();
  unmount();
  installBridge();
  render(<App />);
  const link = await screen.findByRole('link', { name: 'Open in editor' });
  expect(link.getAttribute('href')).toBe('http://cc.internal/#open/file/?project=app&worktree=pair&path=a.js');
  expect((await screen.findByRole('link', { name: /^Open L1 of a.js/ })).getAttribute('href')).toBe('http://cc.internal/#open/file/?project=app&worktree=pair&path=a.js&line=1');
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /first step/ }));
  await code('commit:c.js');
  expect(screen.queryByRole('link', { name: /^Open L/ })).toBeNull();
  await user.click(screen.getByRole('tab', { name: /Staged/ }));
  await code('staged:b.js');
  expect(screen.queryByRole('link', { name: /^Open L/ })).toBeNull();
});

test('an unreadable worktree shows its reason instead of the views; the spec stays', async () => {
  sessionWorld(detail({ views: null, viewError: { code: 'CHECKOUT_GONE', reason: 'gone' } }));
  history.replaceState(null, '', '?session=s-0123456789');
  render(<App />);
  expect(await screen.findByText('The worktree was removed, so its changes can’t be read')).toBeTruthy();
  expect(screen.getByRole('heading', { level: 1, name: 'Port check' })).toBeTruthy();
});

test('a session event refetches the open session', async () => {
  // Invariant: the backend's `session` event for this id invalidates the detail, so a change made over MCP shows without a reload.
  const api = sessionWorld();
  history.replaceState(null, '', '?session=s-0123456789');
  render(<App />);
  await code('round:a.js');
  const before = api.count('GET api/sessions/s-0123456789');
  act(() => FakeEventSource.last!.emit({ id: 's-0123456789', rev: 2 }));
  await waitFor(() => expect(api.count('GET api/sessions/s-0123456789')).toBe(before + 1));
});

/** Every .ts, .tsx, .js, .jsx, .mjs and .html file under frontend/ (public scripts and index.html included), minus dist/, node_modules/, test/ dirs and *.test.* files. CSS is not scanned. */
function frontendSources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) return ['dist', 'node_modules', 'test'].includes(name) ? [] : frontendSources(p);
    return /\.(tsx?|jsx?|mjs|html)$/.test(name) && !/\.test\./.test(name) ? [p] : [];
  });
}
const all = frontendSources(frontend);
const offenders = (re: RegExp, files = all) => files.filter((f) => re.test(readFileSync(f, 'utf8'))).map((f) => path.relative(frontend, f));

// Content must reach the DOM as text, never markup: a model reply rendered raw is script with cc's API.
// This scan is a backstop over literal source text, not a security boundary.
test('UI source uses no raw-markup or dynamic-code escape hatch', () => {
  const banned = /dangerouslySetInnerHTML|\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(|setHTMLUnsafe|parseHTMLUnsafe|createContextualFragment|DOMParser/;
  expect(offenders(banned)).toEqual([]);
});

test('the source-text guards actually see the sources it is meant to cover', () => {
  const seen = all.map((f) => path.relative(frontend, f));
  expect(seen.length).toBeGreaterThan(30);
  for (const must of ['src/App.tsx', 'index.html', 'public/theme-init.js', 'src/core/diff/FileDiff.tsx', 'src/lib/route.ts', 'src/components/ui/button.tsx',
    'src/core/lib/splitRows.ts', 'src/core/diff/SplitRow.tsx', 'src/core/diff/HunkHeader.tsx', 'src/core/lib/highlight/prism.ts', 'src/core/diff/CodeLine.tsx',
    'src/core/threads/Markdown.tsx', 'src/features/session/SessionView.tsx']) expect(seen).toContain(must);
  expect(seen.some((f) => f.startsWith('dist') || f.includes('node_modules'))).toBe(false);
});

// Prism's token tree is data; its markup builders (and auto-highlighting, off via prismManual.ts) write HTML. The only
// sanitisation boundary is highlightLines → CodeLine's React text, so prismjs stays behind core/lib/highlight/prism.ts.
const PRISM_IMPORT = /(?:\bfrom|\bimport\s*\(?|\brequire\s*\()\s*(['"`])prismjs(?:\/[^'"`]*)?\1/;
const MARKUP_BUILDER = /\.highlight(?:Element|All|AllUnder)?\s*\(|\.stringify\s*\(/;
const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const codeOffenders = (re: RegExp, files = all) => files.filter((f) => re.test(withoutComments(readFileSync(f, 'utf8')))).map((f) => path.relative(frontend, f));
test('prismjs is imported only by core/lib/highlight/prism.ts, and Prism\'s markup builders are never referenced', () => {
  // The patterns catch every import form and quote style, and ignore commented-out code.
  for (const form of ["import Prism from 'prismjs';", 'import Prism from "prismjs";', "import 'prismjs/components/prism-go';", 'import "prismjs";',
    "await import('prismjs')", 'import("prismjs")', 'import(`prismjs`)', "require('prismjs')", 'require("prismjs/components/x")', "export { x } from 'prismjs';"]) {
    expect(PRISM_IMPORT.test(withoutComments(form)), form).toBe(true);
  }
  for (const not of ["// import 'prismjs';", "/* require('prismjs') */", "import x from 'prismjs-extra';", "const url = 'https://x/'; // import 'prismjs'"]) {
    expect(PRISM_IMPORT.test(withoutComments(not)), not).toBe(false);
  }
  expect(['Prism.highlight(a)', 'Prism.highlightAll()', 'el.highlightElement (x)', 'Token.stringify(t)'].every((c) => MARKUP_BUILDER.test(c))).toBe(true);
  expect(codeOffenders(PRISM_IMPORT)).toEqual([path.join('src', 'core', 'lib', 'highlight', 'prism.ts')]);
  expect(codeOffenders(MARKUP_BUILDER, all.filter((f) => f.includes(path.join('src', 'core', 'lib', 'highlight'))))).toEqual([]);
});

test('UI source never assigns location.hash', () => {
  expect(offenders(/location\.hash\s*=[^=]/)).toEqual([]);
});

test('localStorage is used only by core/lib/storage.ts', () => {
  expect(offenders(/localStorage/)).toEqual([path.join('src', 'core', 'lib', 'storage.ts')]);
});

test('no root-relative fetch or EventSource URL (it would reach cc, not this plugin)', () => {
  expect(offenders(/(?:fetch|EventSource)\(\s*['"`]\//)).toEqual([]);
});

test('colours come from tokens: no literal colours and no Tailwind palette colour classes', () => {
  expect(offenders(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(/)).toEqual([]);
  const palette = '(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)';
  expect(offenders(new RegExp(`\\b(?:bg|text|border|ring|fill|stroke|from|to|via|outline|divide)-${palette}-\\d`))).toEqual([]);
});

// Syntax token colours are plugin-specific fixed hues per theme: defined in index.css's own :root and .dark, never in the
// copied host palette.
test('syntax token colours are index.css properties, in both themes, and back every token class', () => {
  const css = readFileSync(path.join(src, 'core', 'index.css'), 'utf8');
  const block = (sel: string) => css.match(new RegExp(`^${sel.replace('.', '\\.')} \\{([^}]*)\\}`, 'm'))?.[1] ?? '';
  const props = (body: string) => Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
  const light = props(block(':root'));
  const dark = props(block('.dark'));
  const used = [...new Set(Object.values(TOKEN_CLASS).flatMap((c) => c.split(' ')).filter((c) => c.startsWith('text-')))].map((c) => c.slice('text-'.length));
  expect(used.every((u) => u.startsWith('token-'))).toBe(true);
  const names = used.map((u) => `--ct-${u}`).sort();
  // Exactly the token properties, in both themes: index.css's own blocks add no palette token.
  expect(Object.keys(light).sort()).toEqual(names);
  expect(Object.keys(dark).sort()).toEqual(names);
  const literal = /^oklch\(0?\.\d+ 0?\.\d+ \d+(?:\.\d+)?\)$/;
  for (const v of [...Object.values(light), ...Object.values(dark)]) expect(v).toMatch(literal);
  for (const u of used) expect(css).toContain(`--color-${u}: var(--ct-${u});`);
  expect(readFileSync(path.join(src, 'core', 'cc-theme-fallback.css'), 'utf8')).not.toMatch(/--ct-|token-/);
});

test('the UI has no theme toggle of its own', () => {
  // public/theme-init.js is exempt: it is the standalone-only script that follows the OS scheme (no user control), and it must set the dark class.
  const files = all.filter((f) => path.relative(frontend, f) !== path.join('public', 'theme-init.js'));
  expect(offenders(/toggle[-_ ]?theme|theme[-_ ]?toggle|setTheme|classList\.(?:toggle|add)\(\s*['"]dark/i, files)).toEqual([]);
});

test('the Toaster follows the page theme', () => {
  expect(readFileSync(path.join(src, 'main.tsx'), 'utf8')).toMatch(/<Toaster theme=\{useTheme\(\)\}/);
});
