// Attribution of a round under review, on the stored shapes: proposal hunks and regions as `propose` and `ready_round`
// store them, live Round files as the views parse them. The hunks come from real `git diff` runs (index → working
// tree) so they carry git's own -U3 hunking; the attribution itself is pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo, lines } from './_git.js';
import { parseDiff } from '../src/core/diff.js';
import { DIFF_FLAGS, splitLines } from '../src/core/git.js';
import { attribute, regionsOf, withFile } from '../src/attribution.js';

const A40 = lines(40);
const edit = (text, edits) => splitLines(text).map((l, i) => (i + 1 in edits ? edits[i + 1] : l)).filter((l) => l !== null).join('\n') + '\n';

/**
 * A round: `files` maps a path to {base, draft, now} contents (null: absent). `base` is committed (the index), `draft`
 * is the working tree when the worker readied the round, `now` the working tree after the user's edits. `proposals`
 * groups the draft's hunks (by [path, index]) into proposals p1, p2, …; their regions are recorded on the draft.
 */
function round(files, proposals) {
  const repo = makeRepo();
  try {
    const write = (which) => {
      for (const [p, v] of Object.entries(files)) if (v[which] === null) repo.remove(p); else repo.write(p, v[which]);
      const fresh = Object.entries(files).filter(([, v]) => v.base === null && v[which] !== null).map(([p]) => p);
      if (fresh.length) repo.git('add', '-N', '--', ...fresh);
    };
    const snap = () => ({ files: parseDiff(repo.git(...DIFF_FLAGS)) });
    repo.commit(Object.fromEntries(Object.entries(files).filter(([, v]) => v.base !== null).map(([p, v]) => [p, v.base])), 'base');
    write('draft');
    const draft = snap().files;
    repo.git('reset', '-q'); // forget intent-to-add entries: `now` decides again what is new
    write('now');
    const live = snap().files;
    const linesAt = (which) => (p) => (files[p]?.[which] == null ? null : splitLines(files[p][which]));
    const hunk = (p, i) => withFile(draft.find((f) => f.path === p), draft.find((f) => f.path === p).hunks[i]);
    const props = proposals.map((group, n) => {
      const hunks = group.map(([p, i]) => hunk(p, i));
      return { id: `p${n + 1}`, hunks, regions: regionsOf(hunks, linesAt('draft'), 1) };
    });
    return { draft, live, proposals: props, result: attribute({ files: live, proposals: props, linesOf: linesAt('now') }) };
  } finally {
    repo.cleanup();
  }
}

const two = { 'a.js': { base: A40, draft: edit(A40, { 10: 'ten', 30: 'thirty' }) } };
const ids = (hunks) => hunks.map((h) => h.id);
const changedRows = (region) => region.edit.filter((row) => row.kind !== 'ctx').map((row) => `${row.kind} ${row.text}`);

test('an unchanged region at a shifted offset is unchanged; the lines added above it are a user change', () => {
  const r = round({ 'a.js': { ...two['a.js'], now: `x\ny\nz\n${two['a.js'].draft}` } }, [[['a.js', 0]], [['a.js', 1]]]);
  const p1 = r.result.proposals.p1;
  assert.equal(p1.live, 'unchanged');
  assert.deepEqual([p1.regions[0].startLine, p1.regions[0].endLine], [10, 16]);
  assert.deepEqual(ids(p1.liveHunks), ids(r.proposals[0].hunks));
  assert.equal(r.result.userChanges.length, 1);
  assert.deepEqual(r.result.userChanges[0].lines.filter((l) => l.t === 'add').map((l) => l.text), ['x', 'y', 'z']);
});

test('an edit inside a region is that proposal\'s edit, with proposed → yours rows', () => {
  const now = edit(two['a.js'].draft, { 10: 'TEN!', 12: 'twelve' });
  const r = round({ 'a.js': { ...two['a.js'], now } }, [[['a.js', 0]], [['a.js', 1]]]);
  const { p1, p2 } = r.result.proposals;
  assert.equal(p1.live, 'edited');
  assert.equal(p2.live, 'unchanged');
  const changed = p1.regions[0].edit.filter((row) => row.kind !== 'ctx').map((row) => `${row.kind} ${row.text}`);
  assert.deepEqual(changed, ['del ten', 'add TEN!', 'del l12', 'add twelve']);
  const at = (text) => p1.regions[0].edit.find((row) => row.text === text);
  assert.deepEqual([at('ten').oldN, at('TEN!').newN, at('l7').oldN, at('l7').newN], [10, 10, 7, 7], 'rows carry file line numbers');
  assert.equal(p1.liveHunks.length, 1);
  assert.deepEqual(p1.liveHunks[0].lines.filter((l) => l.t === 'add').map((l) => l.text), ['TEN!', 'twelve']);
  assert.deepEqual(r.result.userChanges, []);
});

test('a region the user emptied is edited (a gap of none) and keeps the hunk that empties it', () => {
  const now = edit(two['a.js'].draft, { 7: null, 8: null, 9: null, 10: null, 11: null, 12: null, 13: null });
  const r = round({ 'a.js': { ...two['a.js'], now } }, [[['a.js', 0]], [['a.js', 1]]]);
  const { p1 } = r.result.proposals;
  assert.equal(p1.live, 'edited');
  assert.deepEqual([p1.regions[0].startLine, p1.regions[0].endLine], [7, 6]);
  assert.ok(p1.regions[0].edit.every((row) => row.kind === 'del'));
  assert.equal(p1.liveHunks.length, 1);
  assert.deepEqual(r.result.userChanges, []);
});

test('an added file the user edited stays attributed to its proposal', () => {
  const draft = lines(5, 'n');
  const r = round({ 'n.js': { base: null, draft, now: `${edit(draft, { 3: 'N3' })}n6\n` } }, [[['n.js', 0]]]);
  const { p1 } = r.result.proposals;
  assert.equal(p1.live, 'edited');
  assert.deepEqual([p1.regions[0].startLine, p1.regions[0].endLine], [1, 5], 'the line appended past its end is not the region\'s');
  assert.deepEqual(changedRows(p1.regions[0]), ['del n3', 'add N3']);
  assert.equal(p1.liveHunks.length, 1);
  assert.deepEqual(r.result.userChanges, []);
});

test('a file-level hunk (binary) whose id changed is edited; gone from the view it is lost', () => {
  const bin = (s) => `\u0000${s}\u0000`;
  const edited = round({ 'b.bin': { base: bin('a'), draft: bin('b'), now: bin('c') } }, [[['b.bin', 0]]]);
  assert.equal(edited.draft[0].hunks[0].kind, 'file');
  assert.equal(edited.result.proposals.p1.live, 'edited');
  assert.equal(edited.result.proposals.p1.regions[0].kind, 'file');
  assert.equal(edited.result.proposals.p1.liveHunks.length, 1);
  const reverted = round({ 'b.bin': { base: bin('a'), draft: bin('b'), now: bin('a') } }, [[['b.bin', 0]]]);
  assert.equal(reverted.result.proposals.p1.live, 'lost');
});

test('a deleted file is a file region: unchanged while still deleted, edited when the user brings it back changed', () => {
  const del = round({ 'd.js': { base: lines(5, 'd'), draft: null, now: null } }, [[['d.js', 0]]]);
  assert.deepEqual([del.proposals[0].regions[0].kind, del.result.proposals.p1.live], ['file', 'unchanged']);
  const back = round({ 'd.js': { base: lines(5, 'd'), draft: null, now: edit(lines(5, 'd'), { 2: 'D2' }) } }, [[['d.js', 0]]]);
  assert.equal(back.result.proposals.p1.live, 'edited');
  assert.equal(back.result.proposals.p1.liveHunks.length, 1);
});

test('a change outside every region is a user change; the proposals stay unchanged', () => {
  const r = round({ 'a.js': { ...two['a.js'], now: edit(two['a.js'].draft, { 20: 'twenty' }) } }, [[['a.js', 0]], [['a.js', 1]]]);
  assert.deepEqual([r.result.proposals.p1.live, r.result.proposals.p2.live], ['unchanged', 'unchanged']);
  assert.equal(r.result.userChanges.length, 1);
  assert.deepEqual(r.result.userChanges[0].lines.filter((l) => l.t === 'add').map((l) => l.text), ['twenty']);
});

test('a new untracked file is a user change', () => {
  const r = round({ ...{ 'a.js': { ...two['a.js'], now: two['a.js'].draft } }, 'u.txt': { base: null, draft: null, now: 'mine\n' } }, [[['a.js', 0], ['a.js', 1]]]);
  assert.equal(r.result.proposals.p1.live, 'unchanged');
  assert.deepEqual(r.result.userChanges.map((h) => [h.file, h.fileStatus]), [['u.txt', 'added']]);
});

test('an edit joining two regions entangles both proposals', () => {
  const base = { 'a.js': { base: A40, draft: edit(A40, { 10: 'ten', 20: 'twenty' }) } };
  const r = round({ 'a.js': { ...base['a.js'], now: edit(base['a.js'].draft, { 15: 'fifteen' }) } }, [[['a.js', 0]], [['a.js', 1]]]);
  const { p1, p2 } = r.result.proposals;
  assert.deepEqual([p1.entangledWith, p2.entangledWith], [['p2'], ['p1']]);
  assert.deepEqual(ids(p1.liveHunks), ids(p2.liveHunks), 'the one merged hunk belongs to both');
  assert.deepEqual(r.result.userChanges, []);
});

test('an edit that destroys a region\'s context makes its proposal lost and its hunk a user change', () => {
  const now = edit(two['a.js'].draft, Object.fromEntries(Array.from({ length: 11 }, (_, i) => [5 + i, `rewritten ${i}`])));
  const r = round({ 'a.js': { ...two['a.js'], now } }, [[['a.js', 0]], [['a.js', 1]]]);
  const { p1, p2 } = r.result.proposals;
  assert.deepEqual([p1.live, p1.regions[0].startLine, p1.liveHunks], ['lost', null, []]);
  assert.equal(p2.live, 'unchanged');
  assert.equal(r.result.userChanges.length, 1);
  assert.ok(r.result.userChanges[0].lines.some((l) => l.text === 'rewritten 0'));
});

test('a live hunk with a proposal hunk\'s id is that proposal\'s, wherever its regions are', () => {
  const r = round({ 'a.js': { ...two['a.js'], now: two['a.js'].draft } }, [[['a.js', 0]], [['a.js', 1]]]);
  const props = r.proposals.map((p) => ({ ...p, regions: [] }));
  const got = attribute({ files: r.live, proposals: props, linesOf: () => null });
  assert.deepEqual(ids(got.proposals.p1.liveHunks), ids(r.proposals[0].hunks));
  assert.deepEqual(ids(got.proposals.p2.liveHunks), ids(r.proposals[1].hunks));
  assert.deepEqual(got.userChanges, []);
});

test('a region whose short context block sits at the file start is found again after the user prepends a line', () => {
  // Invariant: a context block cut short by the file's start bounds the region wherever it is now, not only at the edge.
  const base = { base: A40, draft: edit(A40, { 6: 'six' }) };
  const r = round({ 'a.js': { ...base, now: `top\n${edit(base.draft, { 6: 'SIX!' })}` } }, [[['a.js', 0]]]);
  assert.equal(r.proposals[0].regions[0].anchor.ctxBefore.n, 2);
  const { p1 } = r.result.proposals;
  assert.equal(p1.live, 'edited');
  assert.deepEqual([p1.regions[0].startLine, p1.regions[0].endLine], [4, 10]);
  assert.deepEqual(changedRows(p1.regions[0]), ['del six', 'add SIX!']);
  assert.equal(p1.liveHunks.length, 1);
  assert.ok(!r.result.userChanges.some((h) => h.lines.some((l) => l.text === 'SIX!')), 'the edit is the proposal\'s, not a user change');
});

test('a region starting or ending at the file\'s edge never takes in lines the user adds past that edge', () => {
  // Invariant: a region with no recorded context on one side is not stretched to the file's edge: lines the user
  // prepends or appends there stay out of its range and its proposed → yours rows.
  const top = { base: A40, draft: edit(A40, { 4: 'four' }) };
  const head = round({ 'a.js': { ...top, now: `top\n${edit(top.draft, { 6: 'SIX' })}` } }, [[['a.js', 0]]]);
  assert.equal(head.proposals[0].regions[0].anchor.ctxBefore.n, 0);
  const h = head.result.proposals.p1;
  assert.equal(h.live, 'edited');
  assert.deepEqual([h.regions[0].startLine, h.regions[0].endLine], [2, 8]);
  assert.deepEqual(changedRows(h.regions[0]), ['del l6', 'add SIX']);
  const bottom = { base: A40, draft: edit(A40, { 37: 'thirty-seven' }) };
  const tail = round({ 'a.js': { ...bottom, now: `${edit(bottom.draft, { 35: 'X' })}tail\n` } }, [[['a.js', 0]]]);
  assert.equal(tail.proposals[0].regions[0].anchor.ctxAfter.n, 0);
  const t = tail.result.proposals.p1;
  assert.equal(t.live, 'edited');
  assert.deepEqual([t.regions[0].startLine, t.regions[0].endLine], [34, 40]);
  assert.deepEqual(changedRows(t.regions[0]), ['del l35', 'add X']);
});

test('of two identical blocks changed alike, the user\'s edit to the second is the second proposal\'s', () => {
  // Invariant: a region's exact match is never one another proposal's region holds: p2 does not land on p1's
  // still-identical block and read unchanged while the user's edit to its own block goes unattributed.
  const block = lines(10, 'b');
  const base = `${lines(5, 'head')}${block}${lines(5, 'mid')}${block}${lines(5, 'tail')}`;
  const draft = edit(base, { 9: 'B4', 24: 'B4' });
  const r = round({ 'a.js': { base, draft, now: edit(draft, { 25: 'mine' }) } }, [[['a.js', 0]], [['a.js', 1]]]);
  const { p1, p2 } = r.result.proposals;
  assert.equal(p1.live, 'unchanged');
  assert.deepEqual([p1.regions[0].startLine, p1.regions[0].endLine], [6, 12]);
  assert.equal(p2.live, 'edited');
  assert.deepEqual([p2.regions[0].startLine, p2.regions[0].endLine], [21, 27]);
  assert.deepEqual(changedRows(p2.regions[0]), ['del b5', 'add mine']);
  assert.ok(p2.liveHunks.some((hk) => hk.lines.some((l) => l.text === 'mine')));
  assert.deepEqual(r.result.userChanges, []);
});

test('a region file the snapshot did not read is attributed by file: recorded so at ready_round, followed by hunk id after', () => {
  // Invariant: a file past the prefetch caps (linesOf answers undefined) degrades to file-level attribution instead of
  // failing the read: a region recorded without its lines follows its hunk id; a `lines` region whose file is no longer
  // read is unchanged while its hunk is live, edited once it is not, lost when its file left the view, and it holds
  // every other hunk of its file (two such regions in one file are entangled by any edit there).
  const r = round({ 'a.js': { ...two['a.js'], now: edit(two['a.js'].draft, { 20: 'twenty' }) } }, [[['a.js', 0]], [['a.js', 1]]]);
  assert.deepEqual(regionsOf(r.proposals[0].hunks, () => undefined, 1).map((x) => x.kind), ['file']);
  const got = attribute({ files: r.live, proposals: r.proposals, linesOf: () => undefined });
  const { p1 } = got.proposals;
  assert.deepEqual([p1.live, p1.regions[0].kind, p1.regions[0].startLine, p1.entangledWith], ['unchanged', 'file', null, ['p2']]);
  assert.deepEqual(got.userChanges, []);
  const inside = round({ 'a.js': { ...two['a.js'], now: edit(two['a.js'].draft, { 10: 'TEN' }) } }, [[['a.js', 0]], [['a.js', 1]]]);
  assert.deepEqual(['p1', 'p2'].map((id) => attribute({ files: inside.live, proposals: inside.proposals, linesOf: () => undefined }).proposals[id].live), ['edited', 'unchanged']);
  assert.equal(attribute({ files: [], proposals: inside.proposals, linesOf: () => undefined }).proposals.p1.live, 'lost');
});

test('locating stays linear on a file of one repeated line with a long region', { timeout: 20_000 }, () => {
  // Invariant: finding regions costs O(file lines), not O(file lines × region lines) or O(file lines²): a 200k-line
  // file of identical lines with a 1000-line region edited inside attributes within the timeout.
  const n = 200_000;
  const base = 'x\n'.repeat(n);
  const draft = edit(base, Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [100_000 + i, 'y'])));
  const r = round({ 'a.js': { base, draft, now: edit(draft, { 100_500: 'mine' }) } }, [[['a.js', 0]]]);
  const { p1 } = r.result.proposals;
  assert.equal(p1.live, 'edited');
  assert.deepEqual([p1.regions[0].startLine, p1.regions[0].endLine], [99_997, 101_002]);
  assert.deepEqual(changedRows(p1.regions[0]), ['del y', 'add mine']);
});
