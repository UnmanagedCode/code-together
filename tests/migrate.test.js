import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tempStore } from './_store.js';
import { migrateStore } from '../src/core/migrate.js';
import { STEPS } from '../src/migrations.js';
import { start } from '../server.js';
import * as store from '../src/core/store.js';

let s;
beforeEach(() => { s = tempStore(); });
afterEach(() => s.cleanup());

const fileOf = (id) => path.join(s.dir, 'sessions', `${id}.json`);
/** A hand-written stored session in an older shape: it lacks `extra`. */
function seed(id, fields = {}) {
  fs.mkdirSync(path.dirname(fileOf(id)), { recursive: true });
  fs.writeFileSync(fileOf(id), JSON.stringify({ id, rev: 3, status: 'active', ...fields }, null, 2));
}
const fill = (session) => { if (session.extra === undefined) session.extra = 'filled'; };

test('a step fills what an old shape lacks; a second run changes nothing (rev unchanged)', async () => {
  seed('s-000000000a');
  seed('s-000000000b', { extra: 'kept' });
  await migrateStore([fill]);
  assert.deepEqual([store.read('s-000000000a').extra, store.read('s-000000000a').rev], ['filled', 4]);
  assert.deepEqual([store.read('s-000000000b').extra, store.read('s-000000000b').rev], ['kept', 3], 'a session already current is not written');
  await migrateStore([fill]);
  assert.equal(store.read('s-000000000a').rev, 4, 'idempotent');
});

test('an unparsable or misfiled file is left byte-identical and the rest still migrate', async () => {
  fs.mkdirSync(path.join(s.dir, 'sessions'), { recursive: true });
  fs.writeFileSync(fileOf('s-00000000aa'), '{ not json');
  seed('s-00000000bb', { id: 's-00000000cc' }); // misfiled: the file names another session
  seed('s-00000000dd');
  const bytes = (id) => fs.readFileSync(fileOf(id));
  const before = [bytes('s-00000000aa'), bytes('s-00000000bb')];
  await migrateStore([fill]);
  assert.deepEqual([bytes('s-00000000aa'), bytes('s-00000000bb')], before);
  assert.equal(store.read('s-00000000dd').extra, 'filled');
});

test('an unconfigured store is a no-op', async () => {
  delete process.env.CONDUCTOR_PLUGIN_DATA_DIR;
  await migrateStore([fill]);
});

test('start() runs the migration steps before it listens', async () => {
  seed('s-000000000a');
  STEPS.push(fill);
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-mig-dist-'));
  let server;
  try {
    server = await start({ port: 0, distDir: dist });
    assert.equal(store.read('s-000000000a').extra, 'filled');
  } finally {
    STEPS.pop();
    server?.close();
    fs.rmSync(dist, { recursive: true, force: true });
  }
});

test('STEPS bring a session stored before proposals to the current shape, once', async () => {
  // Invariant: application code reads the current shape only: an older session gains `proposals`, `nextProposal` and each round's `record`.
  const rounds = [{ n: 1, state: 'drafting', openedAt: 'x', readyAt: null, submittedAt: null, specVersion: null, choice: null, snapshot: null, commit: null }];
  seed('s-000000000a', { rounds, submissions: [], nextSubmission: 1 });
  seed('s-000000000b', { rounds: [{ ...rounds[0], record: null, reopens: [] }], proposals: [{ id: 'p1', accepted: [] }], nextProposal: 2, threads: [], nextThread: 1, submissions: [], nextSubmission: 1 });
  await migrateStore(STEPS);
  const a = store.read('s-000000000a');
  assert.deepEqual([a.proposals, a.nextProposal, a.rounds[0].record, a.rev], [[], 1, null, 4]);
  const b = store.read('s-000000000b');
  assert.deepEqual([b.proposals, b.nextProposal, b.rev], [[{ id: 'p1', accepted: [] }], 2, 3], 'a current session is not written');
  await migrateStore(STEPS);
  assert.equal(store.read('s-000000000a').rev, 4, 'idempotent');
});

test('STEPS bring a session stored before threads to the current shape, once, keeping the threads a session has', async () => {
  // Invariant: an older session gains `threads: []` and `nextThread: 1`; one that has threads keeps them and its counter, unwritten.
  const rounds = [{ n: 1, state: 'review', openedAt: 'x', readyAt: 'y', submittedAt: null, specVersion: null, choice: null, snapshot: null, record: null, commit: null }];
  seed('s-000000000a', { rounds, proposals: [], nextProposal: 1, submissions: [], nextSubmission: 1 });
  const kept = [{ id: 't1', anchor: { kind: 'session' }, status: 'open', outdated: null, messages: [] }];
  seed('s-000000000b', { rounds: [{ ...rounds[0], reopens: [] }], proposals: [], nextProposal: 1, threads: kept, nextThread: 2, submissions: [], nextSubmission: 1 });
  await migrateStore(STEPS);
  const a = store.read('s-000000000a');
  assert.deepEqual([a.threads, a.nextThread, a.rev], [[], 1, 4]);
  const b = store.read('s-000000000b');
  assert.deepEqual([b.threads, b.nextThread, b.rev], [kept, 2, 3]);
  await migrateStore(STEPS);
  assert.equal(store.read('s-000000000a').rev, 4, 'idempotent');
});

test('STEPS give a submission stored before the gate its gate, worker prompt and held time, once, keeping any it has', async () => {
  // Invariant: an older submission gains `gate: null`, `prompt` (its text) and `heldAt: null`; a current one is not written.
  const old = { id: 's1', round: 1, recipient: 'c1', text: 'relay text', status: 'delivered', code: null };
  const current = { ...old, gate: { spec: null, note: null, threads: [] }, prompt: 'worker text', heldAt: 'x', kind: 'round' };
  const base = { rounds: [{ n: 1, record: null, reopens: [] }], proposals: [], nextProposal: 1, threads: [], nextThread: 1, nextSubmission: 2 };
  seed('s-000000000a', { ...base, submissions: [old] });
  seed('s-000000000b', { ...base, submissions: [current] });
  await migrateStore(STEPS);
  const a = store.read('s-000000000a');
  assert.deepEqual([a.submissions[0].gate, a.submissions[0].prompt, a.submissions[0].heldAt, a.rev], [null, 'relay text', null, 4]);
  const b = store.read('s-000000000b');
  assert.deepEqual([b.submissions[0], b.rev], [current, 3]);
  await migrateStore(STEPS);
  assert.equal(store.read('s-000000000a').rev, 4, 'idempotent');
});

test('STEPS give a submission stored before updates its kind `round`, once, keeping an update\'s kind', async () => {
  // Invariant: application code reads `kind` on every submission; every one stored before updates is a round's.
  const old = { id: 's1', round: 1, recipient: 'w1', text: 't', status: 'delivered', code: null, gate: null, prompt: 't', heldAt: null };
  const update = { ...old, id: 's2', kind: 'update' };
  const base = { rounds: [{ n: 1, record: null }], proposals: [], nextProposal: 1, threads: [], nextThread: 1, nextSubmission: 3 };
  seed('s-000000000a', { ...base, submissions: [old, update] });
  await migrateStore(STEPS);
  const a = store.read('s-000000000a');
  assert.deepEqual([a.submissions.map((x) => x.kind), a.rev], [['round', 'update'], 4]);
  await migrateStore(STEPS);
  assert.equal(store.read('s-000000000a').rev, 4, 'idempotent');
});

test('STEPS give a session stored before per-hunk accepts every accepted list, live hunk list and frozen accept, once, keeping current ones', async () => {
  // Invariant: application code reads `accepted` on every proposal, record entry and frozen submission, `liveHunkIds`
  // on every record region, and `accepted`/`edited` on every frozen prompt input region; an old session gains them
  // all (nothing accepted; a region edited where its record says so), and a second run writes nothing.
  const region = (live) => ({ hunkId: 'h1', file: 'a.js', kind: 'lines', byFile: null, live, startLine: 1, endLine: 3, edit: null });
  const record = () => ({ proposals: { p1: { verdict: 'approved', live: 'edited', edited: true, entangledWith: [], regions: [region('edited'), region('unchanged')], liveHunks: [] } }, userChanges: [], threads: [] });
  const input = { round: 1, proposals: [{ id: 'p1', title: 'T', verdict: 'approved', edited: true, lost: false, regions: [{ file: 'a.js', startLine: 1, endLine: 3 }, { file: 'a.js', startLine: 5, endLine: 7 }] }] };
  const sub = { id: 's1', kind: 'round', round: 1, status: 'delivered', gate: null, prompt: 'x', heldAt: null, frozen: { input, verdicts: { p1: 'approved' }, record: record(), choice: null } };
  const update = { id: 's2', kind: 'update', round: 1, status: 'delivered', gate: null, prompt: 'x', heldAt: null, frozen: { threads: [] } };
  const base = { proposals: [{ id: 'p1', round: 1, verdict: null }], nextProposal: 2, threads: [], nextThread: 1, nextSubmission: 3 };
  seed('s-000000000a', { ...base, rounds: [{ n: 1, record: record() }], submissions: [sub, update] });
  await migrateStore(STEPS);
  const a = store.read('s-000000000a');
  assert.deepEqual(a.proposals[0].accepted, []);
  for (const rec of [a.rounds[0].record, a.submissions[0].frozen.record]) {
    assert.deepEqual(rec.proposals.p1.accepted, []);
    assert.deepEqual(rec.proposals.p1.regions.map((g) => g.liveHunkIds), [[], []]);
  }
  assert.deepEqual(a.submissions[0].frozen.accepted, { p1: [] });
  assert.deepEqual(a.submissions[0].frozen.input.proposals[0].regions.map((g) => [g.accepted, g.edited]), [[false, true], [false, false]]);
  assert.deepEqual(a.submissions[1].frozen, { threads: [] }, 'an update is left as it is');
  assert.equal(a.rev, 4);
  await migrateStore(STEPS);
  assert.equal(store.read('s-000000000a').rev, 4, 'idempotent');
});

test('STEPS migrate a session whose frozen prompt input lists a proposal without regions', async () => {
  // Invariant: a frozen input proposal missing `regions` (absent or null) does not abort the per-hunk step, so the rest
  // of the session still gains its accepted lists.
  const sub = (id, regions) => ({ id, kind: 'round', round: 1, status: 'delivered', gate: null, prompt: 'x', heldAt: null,
    frozen: { input: { round: 1, proposals: [{ id: 'p1', title: 'T', verdict: null, edited: false, lost: false, ...regions }] }, verdicts: { p1: null }, record: null, choice: null } });
  const base = { proposals: [{ id: 'p1', round: 1, verdict: null }], nextProposal: 2, threads: [], nextThread: 1, nextSubmission: 3, rounds: [{ n: 1, record: null }] };
  seed('s-000000000a', { ...base, submissions: [sub('s1', {}), sub('s2', { regions: null })] });
  await migrateStore(STEPS);
  const a = store.read('s-000000000a');
  assert.deepEqual([a.proposals[0].accepted, a.submissions.map((x) => x.frozen.accepted), a.rev], [[], [{ p1: [] }, { p1: [] }], 4]);
});

test('STEPS give every round stored before reopen_round an empty reopens list, once, keeping a round\'s reopens', async () => {
  // Invariant: application code reads `reopens` on every round (`readyRound`, `roundSummary`); an old round gains `[]`,
  // one that has reopens keeps them, and a second run writes nothing.
  const kept = [{ at: 'x', seq: 4, by: { kind: 'session', sessionId: 'w1', role: 'worker' }, reason: 'r', carry: [] }];
  const base = { proposals: [], nextProposal: 1, threads: [], nextThread: 1, submissions: [], nextSubmission: 1 };
  seed('s-000000000a', { ...base, rounds: [{ n: 1, record: null }, { n: 2, record: null, reopens: kept }] });
  await migrateStore(STEPS);
  const a = store.read('s-000000000a');
  assert.deepEqual([a.rounds.map((r) => r.reopens), a.rev], [[[], kept], 4]);
  await migrateStore(STEPS);
  assert.equal(store.read('s-000000000a').rev, 4, 'idempotent');
});
