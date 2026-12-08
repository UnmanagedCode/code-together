import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { world, conductor, worker, editLines, SPEC } from './_world.js';
import { handle, _toolNames } from '../src/mcpTools.js';
import { validate } from './_schema.js';

const manifest = JSON.parse(fs.readFileSync(new URL('../conductor.plugin.json', import.meta.url), 'utf8'));
const schemaOf = (tool) => manifest.mcp.tools.find((t) => t.name === tool).outputSchema;

let w;
afterEach(() => { w?.cleanup(); w = null; });

/** Calls `tool` in json and checks the structured reply against its outputSchema, as cc does on every typed reply. */
async function typed(tool, args, caller) {
  const { status, body } = await handle({ tool, arguments: args, caller, format: 'json' });
  assert.equal(status, 200);
  assert.ok(body.structured, `${tool}: ${JSON.stringify(body)}`);
  assert.deepEqual(validate(schemaOf(tool), JSON.parse(JSON.stringify(body.structured))), [], tool);
  return body.structured;
}

test('every tool\'s json reply validates against its outputSchema, readable views and viewError alike', async () => {
  w = await world();
  w.wt.commit({ 'a.js': editLines({ 2: 'two' }) }, 'c');
  w.wt.write('b.js', 'x\n');
  w.wt.write('n.txt', 'n\n');
  const { session } = await typed('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor());
  const got = await typed('get_session', { session: session.id }, worker());
  assert.equal(got.views.whole.commits.length, 1);
  assert.equal('sig' in got.views.round.files[0], false, 'json drops the UI-only sig');
  w.repo.git('worktree', 'remove', '--force', w.wt.dir);
  assert.equal((await typed('get_session', { session: session.id }, worker())).viewError.code, 'CHECKOUT_GONE');
  await typed('close_session', { session: session.id, outcome: 'landed' }, conductor());
});

test('text replies carry the summary lines and the link; get_session lists each view', async () => {
  w = await world();
  w.wt.write('b.js', 'x\n');
  const text = async (tool, args, caller) => (await handle({ tool, arguments: args, caller, format: 'text' })).body.text;
  const opened = await text('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor());
  const id = opened.match(/^opened session (s-[0-9a-f]{10})$/m)[1];
  assert.match(opened, new RegExp(`link: http://cc.internal/#plugin/code-together/\\?session=${id}`));
  const got = await text('get_session', { session: id }, worker());
  assert.match(got, /^round \(index → working tree\): 1 files, 1 hunks$/m);
  assert.match(got, /^ {2}b\.js {2}modified {2}\+1 -10 {2}hunks 1$/m);
  assert.match(await text('close_session', { session: id, outcome: 'abandoned' }, conductor()), /^closed session .*\n.*closed \(abandoned\)/);
});

test('a refusal is {error, code} with its extra fields under details, in both formats; an unknown tool is TOOL_UNKNOWN', async () => {
  w = await world();
  const args = { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC };
  const id = (await typed('open_session', args, conductor())).session.id;
  for (const format of ['json', 'text']) {
    const { body } = await handle({ tool: 'open_session', arguments: args, caller: conductor(), format });
    assert.deepEqual(Object.keys(body).sort(), ['code', 'details', 'error']);
    assert.deepEqual([body.code, body.details], ['SESSION_EXISTS', { id }]);
  }
  assert.equal((await handle({ tool: 'nope', arguments: {}, format: 'json' })).body.code, 'TOOL_UNKNOWN');
  assert.equal((await handle({ tool: 'get_session', arguments: {}, format: 'xml' })).status, 400);
});

test('the tools this backend implements are exactly the manifest\'s', () => {
  assert.deepEqual(_toolNames().sort(), manifest.mcp.tools.map((t) => t.name).sort());
});
