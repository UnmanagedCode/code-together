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
  seed('s-000000000b', { rounds: [{ ...rounds[0], record: null }], proposals: [{ id: 'p1' }], nextProposal: 2, submissions: [], nextSubmission: 1 });
  await migrateStore(STEPS);
  const a = store.read('s-000000000a');
  assert.deepEqual([a.proposals, a.nextProposal, a.rounds[0].record, a.rev], [[], 1, null, 4]);
  const b = store.read('s-000000000b');
  assert.deepEqual([b.proposals, b.nextProposal, b.rev], [[{ id: 'p1' }], 2, 3], 'a current session is not written');
  await migrateStore(STEPS);
  assert.equal(store.read('s-000000000a').rev, 4, 'idempotent');
});
