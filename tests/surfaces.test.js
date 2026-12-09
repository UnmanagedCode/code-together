// The system-prompt surfaces (the conductor convention, the worker skill) and the round prompt name only tools that exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPrompt } from '../src/prompt.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const manifest = JSON.parse(read('conductor.plugin.json'));
const OURS = new Set(manifest.mcp.tools.map((t) => t.name));
// cc's own conductor tools these texts call (code-conductor docs/features/mcp.md); tests never import cc's tree.
const CC_TOOLS = new Set(['spawn_instance', 'send_prompt', 'sync_worktree', 'merge_worktree', 'kill_instance', 'delete_worktree']);

const convention = manifest.conventions.find((c) => c.slug === 'pair-in-code-together');
const conventionText = read(convention.file);
const skillText = read('skills/pair-session/SKILL.md');

/** Tool-shaped names in a text: `code-together__x`, and snake_case words with an underscore (in code spans or calls). */
function toolNames(text) {
  const prefixed = [...text.matchAll(/code-together__([a-z_]+)/g)].map((m) => m[1]);
  const bare = [...text.matchAll(/\b([a-z]+(?:_[a-z]+)+)\b/g)].map((m) => m[1]);
  return { prefixed, bare: [...new Set(bare)] };
}

for (const [what, text] of [['the conductor convention', () => conventionText], ['the worker skill', () => skillText], ['the round prompt', () => renderPrompt({
  session: { id: 's-0123456789', project: 'p', worktree: 'w', worker: 'w1' }, round: 1,
  proposals: [{ id: 'p1', title: 't', verdict: 'approved', edited: false, lost: false, regions: [] }],
  userChanges: [], choice: { mode: 'commit', message: null, finish: false }, spec: null,
  threads: [{ id: 't1', place: 'on the session', outdated: false, status: 'open', line: 'q' }], note: null,
})]]) {
  test(`${what} names only tools that exist: this plugin's (prefixed or bare) or cc's`, () => {
    // Invariant: an agent following the text never calls a tool that is not there.
    const { prefixed, bare } = toolNames(text());
    for (const n of prefixed) assert.ok(OURS.has(n), `code-together__${n}`);
    const unknown = bare.filter((n) => !OURS.has(n) && !CC_TOOLS.has(n));
    assert.deepEqual(unknown, [], `unknown tool names: ${unknown.join(', ')}`);
    assert.ok(bare.some((n) => OURS.has(n)), 'it names at least one of this plugin\'s tools');
  });
}

test('neither the worker skill nor the round prompt names a conductor-only tool', () => {
  // Invariant: the worker is never told to call a tool the backend refuses it.
  const conductorOnly = new Set(manifest.mcp.tools.filter((t) => t.audience === 'conductor').map((t) => t.name));
  const prompt = renderPrompt({
    session: { id: 's-0123456789', project: 'p', worktree: 'w', worker: 'w1' }, round: 1, proposals: [], userChanges: [],
    choice: { mode: 'continue', message: null, finish: false }, spec: { from: 1, to: 2 }, threads: [], note: null,
  });
  for (const text of [skillText, prompt]) {
    const { prefixed, bare } = toolNames(text);
    assert.deepEqual([...prefixed, ...bare].filter((n) => conductorOnly.has(n)), []);
  }
});

test('the convention is a conductor convention whose skill part parses: one marker line at column 0, named as its inline line says', () => {
  // Invariant: cc splits the fragment at its `<!-- cc:skill … -->` line and names the skill cc-<scope>-<plugin id>:<slug>.
  assert.equal(convention.scope, 'conductor');
  const markers = conventionText.split('\n').filter((l) => l.startsWith('<!-- cc:skill'));
  assert.equal(markers.length, 1);
  assert.match(markers[0], /^<!-- cc:skill \S.* -->$/);
  const [inline, skill] = conventionText.split(markers[0]);
  assert.ok(inline.includes(`\`cc-${convention.scope}-${manifest.id}:${convention.slug}\``), inline);
  assert.ok(skill.trim().length > 0);
});

test('a submitted round relays itself: its prompt tells the conductor to send_prompt it unchanged, and the convention\'s skill loads on it', () => {
  // Invariant: the convention carries no relay instruction of its own, so the prompt's second line must, and the
  // skill (with its landing steps) must still trigger on a message starting "Code Together s-".
  const text = renderPrompt({
    session: { id: 's-0123456789', project: 'p', worktree: 'w', worker: 'w1' }, round: 2, proposals: [], userChanges: [],
    choice: { mode: 'commit', message: null, finish: true }, spec: null, threads: [], note: null,
  });
  const [first, second] = text.split('\n');
  assert.match(first, /^Code Together s-0123456789 · round 2 submitted/);
  assert.equal(second, 'Relay this message unchanged to the worker with send_prompt (sessionId w1).');
  const marker = conventionText.split('\n').find((l) => l.startsWith('<!-- cc:skill'));
  assert.ok(marker.includes('"Code Together s-"'), marker);
});

test('the convention\'s spawn line carries the playbook and stage; the worker is told only its session, not the spec', () => {
  const spawn = conventionText.split('\n').find((l) => l.includes('spawn_instance('));
  assert.match(spawn, /playbook: "freeform"/);
  assert.match(spawn, /stage: "freeform"/);
  assert.match(spawn, /createWorktree: true/);
  assert.match(conventionText, /Don't paste the spec/);
});

test('the worker skill is a Claude Code skill named after its directory', () => {
  const front = skillText.match(/^---\nname: (.+)\ndescription: (.+)\n---\n/);
  assert.ok(front, 'frontmatter with name and description');
  assert.equal(front[1], 'pair-session');
  assert.equal(manifest.claudePlugin, '.');
});
