import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { world, worker, conductor, SPEC } from './_world.js';
import { mcp, ok, openPair } from './_pair.js';
import { HUMAN } from '../src/actors.js';
import { updateSpec, getSpecVersion, MAX_SPEC_CHARS } from '../src/spec.js';
import { lineDiff } from '../src/lineDiff.js';
import { splitLines } from '../src/core/git.js';
import { composeSubmission, recordResult } from '../src/submit.js';
import { getSession } from '../src/detail.js';
import * as store from '../src/core/store.js';

let w;
afterEach(() => { w?.cleanup(); w = null; });

const V2 = SPEC.replace('- everything else stays\n', '- everything else stays\n- the default port is 8080\n');

test('a spec write adds a version by its author, in the current round, with its note; the detail shows its diff from the one before', async () => {
  // Invariant: versions are append-only and attributed: a conductor or the human writes as themselves.
  w = await world();
  const id = await openPair();
  assert.deepEqual((await ok('update_spec', { session: id, spec: V2, base: 1, note: 'default port' }, conductor())).spec.version, 2);
  assert.deepEqual((await ok('update_spec', { session: id, spec: `${V2}more\n`, base: 2 }, conductor('c9'))).spec.version, 3);
  assert.equal((await updateSpec(id, { text: V2, base: 3 }, () => HUMAN)).spec.version, 4);
  const s = store.read(id);
  assert.deepEqual(s.spec.map((v) => [v.v, v.by, v.round, v.note]), [
    [1, { kind: 'session', sessionId: 'c1', role: 'conductor' }, 1, null],
    [2, { kind: 'session', sessionId: 'c1', role: 'conductor' }, 1, 'default port'],
    [3, { kind: 'session', sessionId: 'c9', role: 'conductor' }, 1, null],
    [4, HUMAN, 1, null],
  ]);
  const detail = await getSession(id);
  assert.deepEqual([detail.session.specVersion, detail.spec.version, detail.spec.text], [4, 4, V2]);
  assert.deepEqual(detail.spec.diff.filter((r) => r.kind !== 'ctx').map((r) => `${r.kind} ${r.text}`), ['del more']);
  const v2 = await getSpecVersion(id, '2');
  assert.deepEqual(v2.spec.diff.filter((r) => r.kind !== 'ctx').map((r) => `${r.kind} ${r.text}`), ['add - the default port is 8080']);
  assert.equal((await getSpecVersion(id, '1')).spec.diff, null);
  assert.equal((await getSpecVersion(id, '5')).code, 'INVALID_ARGUMENT');
});

test('a write from a stale base refuses SPEC_CONFLICT with the current version; an identical text writes nothing', async () => {
  // Invariant: no spec edit silently overwrites a version its writer never saw.
  w = await world();
  const id = await openPair();
  await ok('update_spec', { session: id, spec: V2, base: 1 }, conductor());
  const stale = await mcp('update_spec', { session: id, spec: `${SPEC}x\n`, base: 1 }, conductor());
  assert.deepEqual([stale.code, stale.details], ['SPEC_CONFLICT', { version: 2 }]);
  const { rev } = store.read(id);
  assert.deepEqual((await ok('update_spec', { session: id, spec: V2, base: 2 }, conductor())).spec.unchanged, true);
  assert.equal(store.read(id).rev, rev);
});

test('only a conductor writes the spec over MCP, the session\'s own worker not; a closed session, a blank or oversized spec is refused', async () => {
  w = await world();
  const id = await openPair();
  assert.equal((await mcp('update_spec', { session: id, spec: V2, base: 1 }, worker())).code, 'NOT_CONDUCTOR');
  assert.equal((await mcp('update_spec', { session: id, spec: V2, base: 1 }, worker('stranger'))).code, 'NOT_CONDUCTOR');
  assert.equal((await mcp('update_spec', { session: id, spec: V2, base: 1 }, undefined)).code, 'CALLER_UNKNOWN');
  assert.equal((await mcp('update_spec', { session: id, spec: ' ', base: 1 }, conductor())).code, 'INVALID_ARGUMENT');
  assert.equal((await mcp('update_spec', { session: id, spec: V2 }, conductor())).code, 'INVALID_ARGUMENT');
  assert.equal((await mcp('update_spec', { session: id, spec: 'x'.repeat(MAX_SPEC_CHARS + 1), base: 1 }, conductor())).code, 'BODY_TOO_LARGE');
  await ok('close_session', { session: id, outcome: 'abandoned' }, conductor());
  assert.equal((await updateSpec(id, { text: V2, base: 1 }, () => HUMAN)).code, 'SESSION_CLOSED');
  assert.equal(store.read(id).spec.length, 1);
});

const CONTINUE = { mode: 'continue', message: null, finish: false };

/** Readies the current (empty) round, submits it with Continue and records its delivery: the next round opens drafting. */
async function submitEmptyRound(id) {
  await ok('ready_round', { session: id }, worker());
  const c = await composeSubmission(id, { choice: CONTINUE });
  assert.equal(c.submission.recipient, 'w1', JSON.stringify(c));
  assert.equal((await recordResult(id, c.submission.id, { ok: true })).submission.status, 'delivered');
}

test('get_round shows a round\'s own spec change and says when it made none', async () => {
  // Invariant: a diff is labelled as a round's change only when that round wrote the version.
  w = await world();
  const id = await openPair();
  await ok('update_spec', { session: id, spec: V2, base: 1 }, conductor());
  await submitEmptyRound(id);
  await ok('ready_round', { session: id }, worker());
  const r2 = await ok('get_round', { session: id, round: 2 }, worker());
  assert.deepEqual(r2.spec, { version: 2, change: null });
  const t2 = (await mcp('get_round', { session: id, round: 2 }, worker(), 'text')).text;
  assert.match(t2, /· spec v2, unchanged in round 2$/m);
  assert.doesNotMatch(t2, /^spec changes/m);
  const r1 = await ok('get_round', { session: id, round: 1 }, worker());
  assert.deepEqual([r1.spec.change.from, r1.spec.change.to], [1, 2]);
  assert.deepEqual(r1.spec.change.diff.filter((r) => r.kind !== 'ctx').map((r) => `${r.kind} ${r.text}`), ['add - the default port is 8080']);
  assert.match((await mcp('get_round', { session: id, round: 1 }, worker(), 'text')).text, /^spec changes in round 1 \(v1 → v2\):$/m);
});

test('two versions in one round diff from before the first to the last; a later round\'s version is not an earlier round\'s change', async () => {
  // Invariant: the diff spans the round's whole change, and is not affected by later rounds.
  w = await world();
  const id = await openPair();
  const V3 = `${V2}- logs go to stderr\n`;
  await ok('update_spec', { session: id, spec: V2, base: 1 }, conductor());
  await ok('update_spec', { session: id, spec: V3, base: 2 }, conductor());
  await submitEmptyRound(id);
  await ok('update_spec', { session: id, spec: `${V3}- v4\n`, base: 3 }, conductor());
  const r1 = await ok('get_round', { session: id, round: 1 }, worker());
  assert.equal(r1.spec.version, 4);
  assert.deepEqual([r1.spec.change.from, r1.spec.change.to], [1, 3]);
  assert.deepEqual(r1.spec.change.diff, lineDiff(splitLines(SPEC), splitLines(V3)));
});
