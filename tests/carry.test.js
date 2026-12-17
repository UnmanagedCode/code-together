// The carry of a reopened round, pure: its content key, what a reopen keeps, and how ready_round applies it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCarry, carryKey, carryOf } from '../src/carry.js';
import { normalizeVerdict } from '../src/proposals.js';

/** A text hunk whose changed lines are `changed` (`+x`/`-x`; a trailing `\` marks no final newline), between context. */
const text = (id, changed) => ({
  id, kind: 'text',
  lines: [{ t: 'ctx', text: `before ${id}` }, ...changed.map((c) => ({ t: c[0] === '+' ? 'add' : 'del', text: c.slice(1).replace(/\\$/, ''), ...(c.endsWith('\\') && { noEol: true }) })), { t: 'ctx', text: `after ${id}` }],
});
const fileHunk = (id) => ({ id, kind: 'file', lines: [] });
const verdict = (value) => (value ? { value, seq: 1, at: 'x' } : null);
/** A proposal of the round as reopen reads it: its verdict and accepted hunks (by frozen id). */
const proposal = (id, v = null, accepted = []) => ({ id, verdict: verdict(v), accepted });
/** An attribution whose proposals' regions each hold the live hunks given: {pid: [[frozenHunkId, [liveHunkId]]]}. */
const attribution = (held) => ({
  proposals: Object.fromEntries(Object.entries(held).map(([pid, rs]) => [pid, { regions: rs.map(([hunkId, liveHunkIds]) => ({ hunkId, liveHunkIds })) }])),
  userChanges: [],
});
const asMap = (carry) => Object.fromEntries(carry.map((c) => [c.key, c.verdict]));

test('carryKey: the same changed lines key alike wherever they sit and whatever their context', () => {
  // Invariant: the key has no occurrence index and no context, so an unchanged change keeps its key when others move.
  const a = text('h1', ['-x', '+y']);
  const b = { ...text('h2', ['-x', '+y']), lines: [{ t: 'ctx', text: 'other' }, ...a.lines.slice(1, -1)] };
  assert.equal(carryKey('a.js', a), carryKey('a.js', b));
});

test('carryKey: another file, another changed line or a final-newline flip keys apart', () => {
  // Invariant: a change differing in anything git applies is a different change and carries nothing of the other's.
  const k = carryKey('a.js', text('h1', ['-x', '+y']));
  assert.notEqual(carryKey('b.js', text('h1', ['-x', '+y'])), k);
  assert.notEqual(carryKey('a.js', text('h1', ['-x', '+z'])), k);
  assert.notEqual(carryKey('a.js', text('h1', ['-x', '+y\\'])), k);
});

test('carryKey: a file-level hunk keys by its id (its content hash)', () => {
  // Invariant: a file-level change carries while its blobs, modes and status are the same, and not after.
  assert.equal(carryKey('n.bin', fileHunk('f1')), carryKey('n.bin', fileHunk('f1')));
  assert.notEqual(carryKey('n.bin', fileHunk('f1')), carryKey('n.bin', fileHunk('f2')));
});

const h1 = text('h1', ['+one']);
const h2 = text('h2', ['+two']);
const h3 = text('h3', ['+three']);
const h4 = text('h4', ['+four']);
const files = [{ path: 'a.js', hunks: [h1, h2, h3, h4] }];
const key = (h) => carryKey('a.js', h);

test('carryOf: an approved, a rejected and an accepted hunk carry their judgement; a rejected proposal\'s other hunks carry rejected', () => {
  // Invariant: each live hunk carries what its region's proposal decided for it (`regionJudge`).
  const ps = [proposal('p1', 'approved'), proposal('p2', 'rejected', ['h3']), proposal('p3', null, [])];
  const got = asMap(carryOf(attribution({ p1: [['h1', ['h1']]], p2: [['h2', ['h2']], ['h3', ['h3']]], p3: [['h4', ['h4']]] }), files, ps));
  assert.deepEqual(got, { [key(h1)]: 'approved', [key(h2)]: 'rejected', [key(h3)]: 'approved' });
});

test('carryOf: unjudged hunks and the user\'s changes carry nothing', () => {
  // Invariant: only a decision the user made carries; no verdict, or a hunk no region holds, is never a verdict.
  const got = carryOf(attribution({ p1: [['h1', ['h1']]] }), files, [proposal('p1')]);
  assert.deepEqual(got, []);
});

test('carryOf: two identical changes judged differently drop their key', () => {
  // Invariant: ambiguity is lost, never guessed: one key can't tell the two apart once re-proposed.
  const twin = text('h5', ['+one']);
  const fs = [{ path: 'a.js', hunks: [h1, twin] }];
  const got = carryOf(attribution({ p1: [['h1', ['h1']]], p2: [['h5', ['h5']]] }), fs, [proposal('p1', 'approved'), proposal('p2', 'rejected')]);
  assert.deepEqual(got, []);
  const alike = carryOf(attribution({ p1: [['h1', ['h1']]], p2: [['h5', ['h5']]] }), fs, [proposal('p1', 'approved'), proposal('p2', 'approved')]);
  assert.deepEqual(asMap(alike), { [key(h1)]: 'approved' }, 'judged alike, the key carries');
});

test('carryOf: a judged change identical to an unjudged one drops its key', () => {
  // Invariant: an unjudged twin (a user change, or a proposal without a verdict) makes the key ambiguous.
  const twin = text('h5', ['+one']);
  const got = carryOf(attribution({ p1: [['h1', ['h1']]] }), [{ path: 'a.js', hunks: [h1, twin] }], [proposal('p1', 'approved')]);
  assert.deepEqual(got, []);
});

test('carryOf: a hunk two proposals hold (entangled) judged apart is dropped; judged alike it carries', () => {
  // Invariant: a live hunk carries only a judgement every region holding it agrees on.
  const apart = carryOf(attribution({ p1: [['h1', ['h1']]], p2: [['h2', ['h1']]] }), [{ path: 'a.js', hunks: [h1] }], [proposal('p1', 'approved'), proposal('p2', 'rejected')]);
  assert.deepEqual(apart, []);
  const alike = carryOf(attribution({ p1: [['h1', ['h1']]], p2: [['h2', ['h1']]] }), [{ path: 'a.js', hunks: [h1] }], [proposal('p1', 'approved'), proposal('p2', 'approved')]);
  assert.deepEqual(asMap(alike), { [key(h1)]: 'approved' });
});

test('carryOf: a live hunk joining an accepted and a not-accepted region of one proposal is dropped', () => {
  // Invariant: a joined hunk (one region accepted, the other not) has no single judgement to carry.
  const got = carryOf(attribution({ p1: [['h1', ['h1']], ['h2', ['h1']]] }), [{ path: 'a.js', hunks: [h1] }], [proposal('p1', null, ['h1'])]);
  assert.deepEqual(got, []);
});

test('carryOf: a file-level hunk whose content is not hashed (tooLarge, or no blob) carries nothing; one with its blobs carries', () => {
  // Invariant: a verdict never carries onto content the user may not have reviewed: a synthesized file-level hunk's id
  // hashes only its path and status, so a rewrite of the file keeps the id.
  const judge = (f) => carryOf(attribution({ p1: [['f1', ['f1']]] }), [{ path: f.path, ...f, hunks: [fileHunk('f1')] }], [proposal('p1', 'approved')]);
  assert.deepEqual(judge({ path: 'big.bin', tooLarge: true }), [], 'tooLarge');
  assert.deepEqual(judge({ path: 'big.bin', tooLarge: true, newBlob: 'abc1234' }), [], 'tooLarge with a blob');
  assert.deepEqual(judge({ path: 'moved.bin' }), [], 'no blob named');
  assert.deepEqual(asMap(judge({ path: 'n.bin', newBlob: 'abc1234' })), { [carryKey('n.bin', fileHunk('f1'))]: 'approved' }, 'hashed by its blobs');
});

/** A proposal as ready_round re-reads it: its live hunks, with their file. */
const ready = (hunks) => ({ id: 'p9', verdict: null, accepted: [], hunks: hunks.map((h) => ({ ...h, file: 'a.js' })) });
const carryOfAll = (pairs) => pairs.map(([h, v]) => ({ key: key(h), verdict: v }));
const form = (p) => [p.verdict?.value ?? null, p.accepted];

test('applyCarry: every hunk carried approved is an approved proposal with nothing listed accepted', () => {
  // Invariant: the result is normalizeVerdict's form: approval accepts every hunk.
  const p = ready([h1, h2]);
  applyCarry(p, carryOfAll([[h1, 'approved'], [h2, 'approved']]), 7, 'now');
  assert.deepEqual(form(p), ['approved', []]);
  assert.deepEqual([p.verdict.seq, p.verdict.at], [7, 'now']);
});

test('applyCarry: every hunk judged with one rejected is rejected with the approved ones accepted (Reject rest)', () => {
  // Invariant: a proposal the user fully decided comes back decided.
  const p = ready([h1, h2, h3]);
  applyCarry(p, carryOfAll([[h1, 'approved'], [h2, 'rejected'], [h3, 'approved']]), 7, 'now');
  assert.deepEqual(form(p), ['rejected', ['h1', 'h3']]);
  const all = ready([h1, h2]);
  applyCarry(all, carryOfAll([[h1, 'rejected'], [h2, 'rejected']]), 7, 'now');
  assert.deepEqual(form(all), ['rejected', []]);
});

test('applyCarry: a hunk the carry does not know leaves the proposal without a verdict, its approved hunks accepted', () => {
  // Invariant: a new or changed hunk is never judged for the user.
  const p = ready([h1, h2, h4]);
  applyCarry(p, carryOfAll([[h1, 'approved'], [h2, 'rejected']]), 7, 'now');
  assert.deepEqual(form(p), [null, ['h1']]);
});

test('applyCarry: nothing matched is no verdict and nothing accepted', () => {
  // Invariant: a proposal of changes all new to the user is as unjudged as any fresh one.
  const p = { ...ready([h1]), verdict: verdict('approved'), accepted: ['h1'] };
  applyCarry(p, [], 7, 'now');
  assert.deepEqual(form(p), [null, []]);
});

test('applyCarry: the result is always normalizeVerdict\'s normal form', () => {
  // Invariant: whatever the carry, the stored form is one setVerdict/setAccepted could have written.
  const hs = [h1, h2, h3];
  for (const vs of [['approved', 'approved', 'approved'], ['approved', null, 'rejected'], ['rejected', 'approved', null], [null, null, null], ['approved', 'rejected', 'rejected']]) {
    const p = ready(hs);
    applyCarry(p, carryOfAll(hs.map((h, i) => [h, vs[i]]).filter(([, v]) => v)), 7, 'now');
    const n = normalizeVerdict(p, p.verdict?.value ?? null, p.accepted);
    assert.deepEqual(form(p), [n.verdict, n.accepted], vs.join(','));
  }
});
