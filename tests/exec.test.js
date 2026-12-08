// Copied from code-review tests/exec.test.js; adapted: the guard test only, walking src/ and its core/ copy
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('no backend module spawns processes, and only the store touches the filesystem', () => {
  // Invariant: every git read goes through cc's /api/exec; only the store and the operator log write files.
  const dir = new URL('../src/', import.meta.url);
  const files = fs.readdirSync(dir, { recursive: true }).filter((n) => n.endsWith('.js'));
  assert.ok(files.includes(path.join('core', 'git.js')));
  for (const name of files) {
    const src = fs.readFileSync(new URL(name, dir), 'utf8');
    assert.doesNotMatch(src, /node:child_process|from 'child_process'/, name);
    if (![path.join('core', 'store.js'), path.join('core', 'opsLog.js')].includes(name)) assert.doesNotMatch(src, /from 'node:fs'|from 'fs'|node:fs\/promises/, name);
  }
});
