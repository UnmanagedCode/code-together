import { expect, test } from 'vitest';
import { installBridge } from '@/core/test/fakeBridge';
import { openFileLink } from './openLink';

const params = (link: string | null) => {
  expect(link).toMatch(/^http:\/\/cc\.internal\/#open\/file\/\?/);
  return [...new URLSearchParams(link!.split('?')[1]).entries()];
};

test('no link renders without the cc bridge', () => {
  // Invariant: standalone, cc.internal is a dead host, so no open link is offered.
  expect(openFileLink({ project: 'app', worktree: 'pair', path: 'a.js', line: 3 })).toBeNull();
});

test('the link carries project, worktree, path, line and endLine in that order', () => {
  // Invariant: the link is cc's `#open/file/` format with only its known params.
  installBridge();
  expect(params(openFileLink({ project: 'app', worktree: 'pair', path: 'src/a.js', line: 3, endLine: 9 })))
    .toEqual([['project', 'app'], ['worktree', 'pair'], ['path', 'src/a.js'], ['line', '3'], ['endLine', '9']]);
});

test('a `+` and a space in the path survive the round trip', () => {
  // Invariant: `+` is percent-encoded, so cc's URLSearchParams never reads it as a space.
  installBridge();
  const link = openFileLink({ project: 'app', worktree: 'pair', path: 'docs/a b+c.md' })!;
  expect(link).toContain('path=docs%2Fa+b%2Bc.md');
  expect(params(link)).toEqual([['project', 'app'], ['worktree', 'pair'], ['path', 'docs/a b+c.md']]);
});

test('endLine is sent only with line, and not when it equals line', () => {
  // Invariant: cc refuses endLine without line.
  installBridge();
  expect(params(openFileLink({ project: 'app', worktree: 'pair', path: 'a.js', endLine: 9 })).map(([k]) => k)).toEqual(['project', 'worktree', 'path']);
  expect(params(openFileLink({ project: 'app', worktree: 'pair', path: 'a.js', line: 4, endLine: 4 })).map(([k]) => k)).toEqual(['project', 'worktree', 'path', 'line']);
});
