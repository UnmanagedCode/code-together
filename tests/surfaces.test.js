// The system-prompt surfaces (the conductor convention, the worker skill) and the round prompt name only tools that exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateOf, renderNotice, renderPrompt, renderUpdate, renderUpdateNotice } from '../src/prompt.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const manifest = JSON.parse(read('conductor.plugin.json'));
const OURS = new Set(manifest.mcp.tools.map((t) => t.name));
// cc's own conductor tools these texts call (code-conductor docs/features/mcp.md); tests never import cc's tree.
const CC_TOOLS = new Set(['spawn_instance', 'send_prompt', 'sync_worktree', 'merge_worktree', 'kill_instance', 'delete_worktree']);

const convention = manifest.conventions.find((c) => c.slug === 'pair-in-code-together');
const conventionText = read(convention.file);
const skillText = read('skills/pair-session/SKILL.md');
const front = skillText.match(/^---\nname: (.+)\ndescription: (.+)\n---\n/);

/** Tool-shaped names in a text: `code-together__x`, and snake_case words with an underscore (in code spans or calls). */
function toolNames(text) {
  const prefixed = [...text.matchAll(/code-together__([a-z_]+)/g)].map((m) => m[1]);
  const bare = [...text.matchAll(/\b([a-z]+(?:_[a-z]+)+)\b/g)].map((m) => m[1]);
  return { prefixed, bare: [...new Set(bare)] };
}

for (const [what, text] of [['the conductor convention', () => conventionText], ['the worker skill', () => skillText], ['the held notice', () => notice()], ['the update prompt', () => updatePrompt()], ['the update notice', () => updateNotice()], ['the round prompt', () => renderPrompt({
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
    assert.ok([...prefixed, ...bare].some((n) => OURS.has(n)), 'it names at least one of this plugin\'s tools');
  });
}

const UPDATE_ROWS = [{ id: 't1', place: 'a.js#L2', outdated: false, status: 'open', line: 'q' }];
const updatePrompt = (finishing = false) => renderUpdate({ session: { id: 's-0123456789', project: 'p', worktree: 'w', worker: 'w1' }, round: 2, threads: UPDATE_ROWS, spec: { from: 1, to: 2 }, finishing });
const updateNotice = () => renderUpdateNotice({
  session: { id: 's-0123456789', project: 'p', worktree: 'w', worker: 'w1' }, round: 2, finishing: true,
  gate: gateOf({ spec: null, threads: [{ id: 't1', place: 'on the session', line: 'q' }] }, null),
});

test('neither the worker skill, the round prompt nor the update prompt names a conductor-only tool', () => {
  // Invariant: the worker is never told to call a tool the backend refuses it.
  const conductorOnly = new Set(manifest.mcp.tools.filter((t) => t.audience === 'conductor').map((t) => t.name));
  const prompt = renderPrompt({
    session: { id: 's-0123456789', project: 'p', worktree: 'w', worker: 'w1' }, round: 1, proposals: [], userChanges: [],
    choice: { mode: 'continue', message: null, finish: false }, spec: { from: 1, to: 2 }, threads: [], note: null,
  });
  for (const text of [skillText, prompt, updatePrompt(), updatePrompt(true)]) {
    const { prefixed, bare } = toolNames(text);
    assert.deepEqual([...prefixed, ...bare].filter((n) => conductorOnly.has(n)), []);
  }
});

test('the worker skill names reopen_round, a tool offered to the worker', () => {
  // Invariant: the hands-off rule's one exit (changing a round in review on the user's request) is a tool the worker has.
  assert.match(skillText, /`reopen_round`/);
  assert.equal(manifest.mcp.tools.find((t) => t.name === 'reopen_round').audience, 'worker');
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

const SESSION = { id: 's-0123456789', project: 'p', worktree: 'w', worker: 'w1' };
const notice = () => renderNotice({
  session: SESSION, round: 2, choice: { mode: 'commit', message: null, finish: true },
  gate: gateOf({ spec: { from: 1, to: 2 }, threads: [{ id: 't1', place: 'on the session', line: 'q' }] }, { id: 't2', body: 'n' }),
});

test('a submitted round and an update are delivered by the plugin: no line asks anyone to relay them, and both held notices name release_round', () => {
  // Invariant: the convention carries no relay instruction and the worker prompt asks the worker for none; both
  // messages open "Code Together s-", so the convention's skill loads on the conductor's notice and on a quote of the prompt.
  const prompt = renderPrompt({
    session: SESSION, round: 2, proposals: [], userChanges: [],
    choice: { mode: 'commit', message: null, finish: true }, spec: null, threads: [], note: null,
  });
  assert.match(prompt, /^Code Together s-0123456789 · round 2 submitted/);
  assert.doesNotMatch(prompt, /relay|send_prompt/i);
  assert.match(notice(), /^Code Together s-0123456789 · round 2 held for you/);
  assert.match(notice(), /code-together__release_round \{session: "s-0123456789"\}/);
  assert.match(updatePrompt(), /^Code Together s-0123456789 · the user commented/);
  assert.doesNotMatch(updatePrompt(), /relay|send_prompt/i);
  assert.match(updateNotice(), /^Code Together s-0123456789 · round 2 comments held for you/);
  assert.match(updateNotice(), /code-together__release_round \{session: "s-0123456789"\}/);
  const marker = conventionText.split('\n').find((l) => l.startsWith('<!-- cc:skill'));
  assert.ok(marker.includes('starts or quotes "Code Together s-"'), marker);
  assert.doesNotMatch(conventionText, /relay/i);
  assert.equal(conventionText.match(/send_prompt/g).length, 1, 'only the worker\'s round 1 is sent by the conductor');
  assert.match(conventionText, /release_round/);
});

test('the convention\'s spawn line carries the playbook and stage; the worker is told only its session, not the spec', () => {
  const spawn = conventionText.split('\n').find((l) => l.includes('spawn_instance('));
  assert.match(spawn, /playbook: "freeform"/);
  assert.match(spawn, /stage: "freeform"/);
  assert.match(spawn, /createWorktree: true/);
  assert.match(conventionText, /Don't paste the spec/);
});

test('the convention\'s finishing step raises open threads before syncing', () => {
  // Invariant: the conductor asks the user about open threads before the merge, which can't be undone.
  const step = conventionText.split('\n').find((l) => l.includes('finishing') && l.includes('sync_worktree'));
  assert.ok(step, 'the finishing bullet');
  const sync = step.indexOf('sync_worktree');
  assert.ok(step.indexOf('still open') !== -1 && step.indexOf('still open') < sync, step);
  assert.ok(step.indexOf('get_round') !== -1 && step.indexOf('get_round') < sync, step);
});

test('the worker skill is a Claude Code skill named after its directory', () => {
  assert.ok(front, 'frontmatter with name and description');
  assert.equal(front[1], 'pair-session');
  assert.equal(manifest.claudePlugin, '.');
});

test('the conductor\'s round-1 prompt names the worker skill by its plugin-qualified name', () => {
  // Invariant: the worker loads the step contract from round 1: the convention's send_prompt line names the skill as
  // `<plugin id>:<skill name>`, so renaming either breaks this test rather than the session.
  const send = conventionText.split('\n').find((l) => l.includes('send_prompt'));
  assert.ok(front, 'frontmatter with name and description');
  assert.ok(send, 'the send_prompt line');
  assert.ok(send.includes(`\`${manifest.id}:${front[1]}\``), send);
});
