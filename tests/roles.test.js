import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { world, conductor, worker, SPEC } from './_world.js';
import { handle } from '../src/mcpTools.js';
import { openPair, reviewRound, world40, deliverRound } from './_pair.js';
import { startThread } from '../src/threads.js';
import { recordResult } from '../src/submit.js';
import { MAX_SPEC_CHARS } from '../src/spec.js';
import * as store from '../src/core/store.js';
import fs from 'node:fs';

const manifest = JSON.parse(fs.readFileSync(new URL('../conductor.plugin.json', import.meta.url), 'utf8'));

let w;
afterEach(() => { w?.cleanup(); w = null; });

const call = async (tool, args, caller) => (await handle({ tool, arguments: args, caller, format: 'json' })).body;
const OPEN = { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC };

test('open_session and close_session are the conductor\'s; a call with no session refuses CALLER_UNKNOWN', async () => {
  // Invariant: the backend enforces the roles (cc's `audience` only filters what it offers): only a `.conduct` caller opens or closes.
  w = await world();
  assert.equal((await call('open_session', OPEN, worker())).code, 'NOT_CONDUCTOR');
  assert.equal((await call('open_session', OPEN, { project: '.conduct' })).code, 'CALLER_UNKNOWN');
  assert.equal((await call('open_session', OPEN, undefined)).code, 'CALLER_UNKNOWN');
  const { session } = (await call('open_session', OPEN, conductor())).structured;
  assert.equal(session.conductor, 'c1');
  assert.equal((await call('close_session', { session: session.id, outcome: 'landed' }, worker())).code, 'NOT_CONDUCTOR');
  assert.equal((await call('close_session', { session: session.id, outcome: 'landed' }, conductor('c2'))).structured.session.status, 'closed', 'any conductor session may close it');
  assert.equal((await call('close_session', { session: session.id, outcome: 'landed' }, conductor())).code, 'SESSION_CLOSED');
});

test('get_session answers any caller, a session-less one included', async () => {
  w = await world();
  const id = (await call('open_session', OPEN, conductor())).structured.session.id;
  for (const caller of [worker(), conductor(), worker('stranger'), undefined]) {
    assert.equal((await call('get_session', { session: id }, caller)).structured.session.id, id);
  }
  assert.equal((await call('get_session', { session: 's-0000000000' }, worker())).code, 'SESSION_UNKNOWN');
});

test('the worker must be a live session in that project and worktree: WORKER_UNKNOWN otherwise', async () => {
  // Invariant: `/api/instances` decides; an unknown, exited or crashed session, or one elsewhere, is refused.
  w = await world();
  w.session('dead', { worktree: 'pair', status: 'exited' });
  w.session('crashed', { worktree: 'pair', status: 'crashed' });
  w.session('main-one', { worktree: null });
  for (const id of ['nobody', 'dead', 'crashed', 'main-one', 'c1']) {
    assert.equal((await call('open_session', { ...OPEN, worker: id }, conductor())).code, 'WORKER_UNKNOWN', id);
  }
});

test('unknown project or worktree refuses PROJECT_UNKNOWN or CHECKOUT_UNKNOWN; a missing field INVALID_ARGUMENT; a long spec BODY_TOO_LARGE', async () => {
  w = await world();
  assert.equal((await call('open_session', { ...OPEN, project: 'nope' }, conductor())).code, 'PROJECT_UNKNOWN');
  assert.equal((await call('open_session', { ...OPEN, worktree: 'nope' }, conductor())).code, 'CHECKOUT_UNKNOWN');
  assert.equal((await call('open_session', { ...OPEN, worker: '' }, conductor())).code, 'INVALID_ARGUMENT');
  assert.equal((await call('open_session', { ...OPEN, spec: '   ' }, conductor())).code, 'INVALID_ARGUMENT');
  assert.equal((await call('open_session', { ...OPEN, spec: 'x'.repeat(MAX_SPEC_CHARS + 1) }, conductor())).code, 'BODY_TOO_LARGE');
  assert.equal((await call('close_session', { session: 's-0000000000', outcome: 'won' }, conductor())).code, 'INVALID_ARGUMENT');
});

test('at most one session that is not closed per worktree: SESSION_EXISTS names it, and a closed one frees the worktree', async () => {
  w = await world();
  const first = (await call('open_session', OPEN, conductor())).structured.session.id;
  const again = await call('open_session', OPEN, conductor());
  assert.deepEqual([again.code, again.details], ['SESSION_EXISTS', { id: first }]);
  w.addWorktree('other');
  w.session('w2', { worktree: 'other' });
  assert.ok((await call('open_session', { ...OPEN, worktree: 'other', worker: 'w2' }, conductor())).structured, 'another worktree is free');
  await call('close_session', { session: first, outcome: 'abandoned' }, conductor());
  assert.ok((await call('open_session', OPEN, conductor())).structured, 'a closed session frees its worktree');
});

test('a new session holds the spec as v1 by the conductor and round 1 drafting; the title defaults to the spec\'s first line', async () => {
  w = await world();
  const { session } = (await call('open_session', OPEN, conductor())).structured;
  assert.deepEqual([session.title, session.specVersion, session.round, session.turn, session.status, session.outcome, session.baseBranch, session.branch],
    ['Validate the port', 1, { n: 1, state: 'drafting' }, 'worker', 'active', null, 'main', 'pair']);
  const got = (await call('get_session', { session: session.id }, worker())).structured;
  assert.deepEqual([got.spec.version, got.spec.text, got.spec.by], [1, SPEC, { kind: 'session', sessionId: 'c1', role: 'conductor' }]);
  w.addWorktree('other');
  w.session('w2', { worktree: 'other' });
  const titled = await call('open_session', { ...OPEN, worktree: 'other', worker: 'w2', title: '  Short  ' }, conductor());
  assert.equal(titled.structured.session.title, 'Short');
});

test('propose and ready_round are the session worker\'s alone', async () => {
  // Invariant: the backend checks the caller against the session's own worker, whatever cc offered the tool to.
  w = await world();
  const id = (await call('open_session', OPEN, conductor())).structured.session.id;
  w.wt.write('b.js', 'x\n');
  for (const caller of [conductor(), worker('w2')]) {
    assert.equal((await call('propose', { session: id, proposals: [] }, caller)).code, 'NOT_SESSION_WORKER');
    assert.equal((await call('ready_round', { session: id }, caller)).code, 'NOT_SESSION_WORKER');
  }
  assert.equal((await call('propose', { session: id, proposals: [] }, undefined)).code, 'CALLER_UNKNOWN');
  assert.ok((await call('propose', { session: id, proposals: [] }, worker())).structured);
});

test('reopen_round is the session worker\'s alone, checked before anything else', async () => {
  // Invariant: only the worker takes a round back from review; a conductor or a stranger is refused before the
  // reason or the round state is looked at, and a session-less call is CALLER_UNKNOWN.
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  for (const caller of [conductor(), worker('stranger')]) assert.equal((await call('reopen_round', { session: id, reason: '' }, caller)).code, 'NOT_SESSION_WORKER');
  assert.equal((await call('reopen_round', { session: id, reason: 'r' }, undefined)).code, 'CALLER_UNKNOWN');
  assert.equal(store.read(id).rounds[0].state, 'review');
  assert.equal((await call('reopen_round', { session: id, reason: 'r' }, worker())).structured.round.state, 'drafting');
});

test('update_spec is the conductor\'s alone', async () => {
  // Invariant: only a conductor writes the spec over MCP, and the manifest offers the tool to conductors only.
  w = await world();
  const id = (await call('open_session', OPEN, conductor())).structured.session.id;
  for (const caller of [worker(), worker('w2')]) assert.equal((await call('update_spec', { session: id, spec: 'x', base: 1 }, caller)).code, 'NOT_CONDUCTOR');
  assert.equal((await call('update_spec', { session: id, spec: 'x', base: 1 }, undefined)).code, 'CALLER_UNKNOWN');
  assert.equal(store.read(id).spec.length, 1);
  assert.ok((await call('update_spec', { session: id, spec: 'x', base: 1 }, conductor('c2'))).structured);
  assert.equal(store.read(id).spec[1].by.role, 'conductor');
  assert.equal(manifest.mcp.tools.find((t) => t.name === 'update_spec').audience, 'conductor');
});

test('reply is the session worker\'s or a conductor\'s; opening and resolving threads have no MCP tool', async () => {
  // Invariant: the backend checks `reply`'s caller against the session; only the human (REST) opens, resolves or reopens.
  w = await world();
  w.wt.write('b.js', 'x\n');
  const id = (await call('open_session', OPEN, conductor())).structured.session.id;
  const { startThread } = await import('../src/threads.js');
  const tid = (await startThread(id, { anchor: { kind: 'session' }, body: 'q' })).thread.id;
  assert.equal((await call('reply', { session: id, thread: tid, body: 'a' }, worker('w2'))).code, 'NOT_SESSION_AGENT');
  assert.ok((await call('reply', { session: id, thread: tid, body: 'a' }, worker())).structured);
  assert.ok((await call('reply', { session: id, thread: tid, body: 'a' }, conductor('c2'))).structured);
  const manifest = (await import('../conductor.plugin.json', { with: { type: 'json' } })).default;
  const names = manifest.mcp.tools.map((t) => t.name);
  assert.ok(!names.some((n) => /thread|resolve|annotate/.test(n)), names.join(', '));
});

test('release_round is the conductor\'s alone: a worker and a session-less caller are refused before anything is read', async () => {
  // Invariant: only a conductor releases a held round; the role check precedes every other.
  w = await world();
  const id = (await call('open_session', OPEN, conductor())).structured.session.id;
  assert.equal((await call('release_round', { session: id }, worker())).code, 'NOT_CONDUCTOR');
  assert.equal((await call('release_round', { session: id }, { project: '.conduct' })).code, 'CALLER_UNKNOWN');
  assert.equal((await call('release_round', { session: id }, conductor())).code, 'ROUND_NOT_HELD', 'the conductor gets past the role check');
  const manifest = (await import('../conductor.plugin.json', { with: { type: 'json' } })).default;
  assert.equal(manifest.mcp.tools.find((t) => t.name === 'release_round').audience, 'conductor');
});

test('mark_staged and mark_committed are the session worker\'s alone', async () => {
  // Invariant: only the session's own worker reports what it staged or committed.
  w = await world();
  const id = (await call('open_session', OPEN, conductor())).structured.session.id;
  for (const caller of [conductor(), worker('w2')]) {
    assert.equal((await call('mark_staged', { session: id, proposals: ['p1'] }, caller)).code, 'NOT_SESSION_WORKER');
    assert.equal((await call('mark_committed', { session: id, sha: 'abcdef0' }, caller)).code, 'NOT_SESSION_WORKER');
  }
  assert.equal((await call('mark_staged', { session: id, proposals: ['p1'] }, undefined)).code, 'CALLER_UNKNOWN');
  assert.equal((await call('mark_staged', { session: id, proposals: ['p1'] }, worker())).code, 'PROPOSAL_UNKNOWN', 'the worker gets past the role check');
  assert.equal((await call('mark_committed', { session: id, sha: 'abcdef0' }, worker())).code, 'NOTHING_STAGED');
  const manifest = (await import('../conductor.plugin.json', { with: { type: 'json' } })).default;
  for (const n of ['mark_staged', 'mark_committed']) assert.equal(manifest.mcp.tools.find((t) => t.name === n).audience, 'worker', n);
});

test('close_session landed refuses UPDATE_HELD while comments are held, its reason naming release_round; abandoned closes regardless', async () => {
  // Invariant 5: nothing held at landing; the refusal's reason is the conductor's only channel for the remedy.
  const finishing = async () => {
    w?.cleanup();
    w = await world();
    world40(w);
    const id = await openPair();
    await reviewRound(w, id);
    await deliverRound(id, { mode: 'continue', message: null, finish: true });
    assert.equal(store.read(id).status, 'finishing');
    const { update } = await startThread(id, { anchor: { kind: 'spec', version: 1, startLine: 1 }, body: 'one more thing' });
    assert.match(update.text, /release_round \{session: "s-\S+"\}, before you land the session\.$/);
    assert.equal((await recordResult(id, update.id, { ok: true })).submission.status, 'held');
    return id;
  };
  let id = await finishing();
  const refused = await call('close_session', { session: id, outcome: 'landed' }, conductor());
  assert.equal(refused.code, 'UPDATE_HELD');
  assert.match(refused.error, /release_round/);
  assert.equal(store.read(id).status, 'finishing');
  assert.ok((await call('release_round', { session: id }, conductor())).structured);
  assert.match(w.cc.state.sends[0].text, /^Finish: draft nothing more; answer only\.$/m);
  assert.equal((await call('close_session', { session: id, outcome: 'landed' }, conductor())).structured.session.outcome, 'landed');
  id = await finishing();
  assert.equal((await call('close_session', { session: id, outcome: 'abandoned' }, conductor())).structured.session.outcome, 'abandoned');
});
