// Attribution of a round under review, on the stored shapes: proposal hunks and regions as `propose` and `ready_round`
// store them, live Round files as the views parse them. The hunks come from real `git diff` runs (index → working
// tree) so they carry git's own -U3 hunking; the attribution itself is pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo, lines } from './_git.js';
import { parseDiff } from '../src/core/diff.js';
import { DIFF_FLAGS, splitLines } from '../src/core/git.js';
import { attribute, locateBudget, regionsOf, withFile } from '../src/attribution.js';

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
    const split = new Map();
    const linesAt = (which) => (p) => {
      if (files[p]?.[which] == null) return null;
      if (!split.has(`${which}:${p}`)) split.set(`${which}:${p}`, splitLines(files[p][which]));
      return split.get(`${which}:${p}`);
    };
    const hunk = (p, i) => withFile(draft.find((f) => f.path === p), draft.find((f) => f.path === p).hunks[i]);
    const props = proposals.map((group, n) => {
      const hunks = group.map(([p, i]) => hunk(p, i));
      return { id: `p${n + 1}`, hunks, regions: regionsOf(hunks, linesAt('draft'), 1) };
    });
    return { draft, live, proposals: props, linesOf: linesAt('now'), result: attribute({ files: live, proposals: props, linesOf: linesAt('now') }) };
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
  // Invariant: an added file's region held the whole file, so it is the whole file now: every line the user changed
  // or appended there (all in the one hunk approval would stage) shows in its proposed → yours rows.
  const draft = lines(5, 'n');
  const r = round({ 'n.js': { base: null, draft, now: `${edit(draft, { 3: 'N3' })}n6\n` } }, [[['n.js', 0]]]);
  const { p1 } = r.result.proposals;
  assert.equal(p1.live, 'edited');
  assert.deepEqual([p1.regions[0].startLine, p1.regions[0].endLine], [1, 6]);
  assert.deepEqual(changedRows(p1.regions[0]), ['del n3', 'add N3', 'add n6']);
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
  // Invariant: a file past the read caps (linesOf answers a reason) degrades to file-level attribution instead of
  // failing the read: a region recorded without its lines follows its hunk id; a `lines` region whose file is no longer
  // read carries that reason (`byFile`), holds every other hunk of its file, is unchanged only while its file's live hunks are
  // all frozen proposal hunks with its own among them, edited otherwise, and lost when its file left the view.
  const r = round({ 'a.js': { ...two['a.js'], now: edit(two['a.js'].draft, { 20: 'twenty' }) } }, [[['a.js', 0]], [['a.js', 1]]]);
  assert.deepEqual(regionsOf(r.proposals[0].hunks, () => 'tooLarge', 1).map((x) => x.kind), ['file']);
  const got = attribute({ files: r.live, proposals: r.proposals, linesOf: () => 'tooLarge' });
  const { p1 } = got.proposals;
  assert.deepEqual([p1.live, p1.regions[0].kind, p1.regions[0].byFile, p1.regions[0].startLine, p1.entangledWith], ['edited', 'file', 'tooLarge', null, ['p2']]);
  assert.deepEqual(got.userChanges, []);
  const same = round({ 'a.js': { ...two['a.js'], now: two['a.js'].draft } }, [[['a.js', 0]], [['a.js', 1]]]);
  assert.deepEqual(['p1', 'p2'].map((id) => attribute({ files: same.live, proposals: same.proposals, linesOf: () => 'tooLarge' }).proposals[id].live), ['unchanged', 'unchanged']);
  const inside = round({ 'a.js': { ...two['a.js'], now: edit(two['a.js'].draft, { 10: 'TEN' }) } }, [[['a.js', 0]], [['a.js', 1]]]);
  assert.equal(attribute({ files: inside.live, proposals: inside.proposals, linesOf: () => 'tooLarge' }).proposals.p1.live, 'edited');
  assert.equal(attribute({ files: [], proposals: inside.proposals, linesOf: () => 'tooLarge' }).proposals.p1.live, 'lost');
});

test('a single proposal in a file too large to read reads edited once the user changes anything in that file', () => {
  // Invariant: a file-level region never hides the user's edit behind `unchanged`: any live hunk of the file that is no
  // frozen proposal hunk makes it edited (its card then asks before a reject and says the edit is not shown by line).
  const one = { 'a.js': { base: A40, draft: edit(A40, { 10: 'ten' }) } };
  const r = round({ 'a.js': { ...one['a.js'], now: edit(one['a.js'].draft, { 30: 'mine' }) } }, [[['a.js', 0]]]);
  const { p1 } = attribute({ files: r.live, proposals: r.proposals, linesOf: () => 'tooLarge' }).proposals;
  assert.deepEqual([p1.live, p1.regions[0].byFile, p1.regions[0].edit, p1.liveHunks.length], ['edited', 'tooLarge', null, 2]);
});

test('past its locating budget a file is attributed by file instead of failing the read', () => {
  // Invariant: a file's locating budget bounds the work; a file that would exceed it degrades to file-level attribution
  // (`byFile: tooLarge`, by the file-level rules), and the read still answers.
  const r = round({ 'a.js': { ...two['a.js'], now: edit(two['a.js'].draft, { 10: 'TEN' }) } }, [[['a.js', 0]], [['a.js', 1]]]);
  const got = attribute({ files: r.live, proposals: r.proposals, linesOf: r.linesOf, budgetFor: () => locateBudget(1) });
  assert.deepEqual(['p1', 'p2'].map((id) => [got.proposals[id].live, got.proposals[id].regions[0].byFile, got.proposals[id].entangledWith]), [['edited', 'tooLarge', ['p2']], ['edited', 'tooLarge', ['p1']]]);
  const same = round({ 'a.js': { ...two['a.js'], now: two['a.js'].draft } }, [[['a.js', 0]], [['a.js', 1]]]);
  assert.equal(attribute({ files: same.live, proposals: same.proposals, linesOf: same.linesOf }).proposals.p1.regions[0].byFile, null);
});

test('one file past its own locating budget or read limit leaves the other files of the read attributed by line', () => {
  // Invariant: budgets are per file: a file that spends past its own budget, or is not read, degrades alone, with its
  // own reason; a small file beside it keeps line attribution, so the user's edit elsewhere in it stays a user change.
  const files = {
    'a.txt': { base: A40, draft: edit(A40, { 10: 'ten', 30: 'thirty' }) },
    'b.txt': { base: lines(20), draft: edit(lines(20), { 5: 'five' }) },
  };
  files['b.txt'].now = edit(files['b.txt'].draft, { 17: 'mine' });
  files['a.txt'].now = files['a.txt'].draft;
  const r = round(files, [[['a.txt', 0], ['a.txt', 1]], [['b.txt', 0]]]);
  for (const [why, opts] of [['tooLarge', { budgetFor: (path) => locateBudget(path === 'a.txt' ? 1 : undefined) }], ['readLimit', { linesOf: (path) => (path === 'a.txt' ? 'readLimit' : r.linesOf(path)) }]]) {
    const got = attribute({ files: r.live, proposals: r.proposals, linesOf: r.linesOf, ...opts });
    const { p1, p2 } = got.proposals;
    assert.deepEqual(p1.regions.map((x) => [x.kind, x.byFile]), [['file', why], ['file', why]], why);
    assert.deepEqual([p2.live, p2.regions[0].kind, p2.regions[0].byFile, p2.regions[0].startLine, p2.regions[0].endLine], ['unchanged', 'lines', null, 2, 8], why);
    assert.deepEqual(got.userChanges.map((h) => [h.file, h.lines.filter((l) => l.t === 'add').map((l) => l.text)]), [['b.txt', ['mine']]], why);
  }
});

test('a block moved away whole, its context closing up behind it, is found unchanged where it went', () => {
  // Invariant: a context placement overrides an exact match only when it holds about the recorded length: context
  // closed up behind a cut block (an empty gap) does not read as the region emptied; the pasted block is the region,
  // unchanged, and its hunk the proposal's.
  const draft = splitLines(edit(A40, { 10: 'ten' }));
  const block = draft.slice(6, 13);
  const rest = [...draft.slice(0, 6), ...draft.slice(13)];
  const now = [...rest.slice(0, 25), ...block, ...rest.slice(25)].join('\n') + '\n';
  const r = round({ 'a.js': { base: A40, draft: draft.join('\n') + '\n', now } }, [[['a.js', 0]]]);
  const { p1 } = r.result.proposals;
  assert.deepEqual([p1.live, p1.regions[0].startLine, p1.regions[0].endLine], ['unchanged', 26, 32]);
  assert.ok(p1.liveHunks.some((h) => h.lines.some((l) => l.t === 'add' && l.text === 'ten')), 'the pasted block is the proposal\'s');
  assert.ok(r.result.userChanges.every((h) => h.lines.every((l) => l.t !== 'add')), 'only the cut is a user change');
});

test('a region that held the whole file is the whole file: a line added among repeats shows in its edit', () => {
  // Invariant: a region open on both sides is compared with the whole file, so a line the user adds to a file one hunk
  // covers is never hidden behind an unchanged region elsewhere in it (approving would stage it unseen).
  const r = round({ 'a.txt': { base: null, draft: 'x\nx\nx\n', now: 'x\ny\nx\nx\nx\nx\n' } }, [[['a.txt', 0]]]);
  const { p1 } = r.result.proposals;
  assert.deepEqual([p1.live, p1.regions[0].startLine, p1.regions[0].endLine], ['edited', 1, 6]);
  assert.ok(changedRows(p1.regions[0]).includes('add y'));
  assert.deepEqual([p1.liveHunks.length, r.result.userChanges.length], [1, 0]);
  const same = round({ 'a.txt': { base: null, draft: 'x\nx\nx\n', now: 'x\nx\nx\n' } }, [[['a.txt', 0]]]);
  assert.deepEqual([same.result.proposals.p1.live, same.result.proposals.p1.regions[0].startLine, same.result.proposals.p1.regions[0].endLine], ['unchanged', 1, 3]);
});

test('a line prepended identical to the region\'s first line stays out of a region open at the file\'s start', () => {
  // Invariant: at an open side, lines the user adds past the edge stay out even when they repeat the region's edge line.
  const top = { base: A40, draft: edit(A40, { 4: 'four' }) };
  const r = round({ 'a.js': { ...top, now: `l1\n${edit(top.draft, { 6: 'SIX' })}` } }, [[['a.js', 0]]]);
  const { p1 } = r.result.proposals;
  assert.deepEqual([p1.live, p1.regions[0].startLine, p1.regions[0].endLine], ['edited', 2, 8]);
  assert.deepEqual(changedRows(p1.regions[0]), ['del l6', 'add SIX']);
});

test('identical changes: editing the first of two or three blocks leaves each later proposal its own hunk', () => {
  // Invariant: hunk ids number identical changes by occurrence, so a frozen id can move to another block's hunk; a hunk
  // inside a located region belongs to that region's proposal, whatever its id.
  const block = lines(10, 'b');
  for (const n of [2, 3]) {
    const base = Array.from({ length: n }, (_, k) => `${lines(5, `pad${k}-`)}${block}`).join('') + lines(5, 'tail');
    const draft = edit(base, Object.fromEntries(Array.from({ length: n }, (_, k) => [k * 15 + 9, 'B4'])));
    const r = round({ 'a.js': { base, draft, now: edit(draft, { 10: 'mine' }) } }, Array.from({ length: n }, (_, k) => [['a.js', k]]));
    const ps = Array.from({ length: n }, (_, k) => r.result.proposals[`p${k + 1}`]);
    assert.deepEqual(ps.map((p) => p.live), ['edited', ...Array(n - 1).fill('unchanged')], `${n} blocks`);
    assert.deepEqual(ps.map((p) => p.liveHunks.length), Array(n).fill(1), `${n} blocks: one hunk each`);
    assert.ok(ps[0].liveHunks[0].lines.some((l) => l.text === 'mine'));
    ps.forEach((p, k) => {
      const [h] = p.liveHunks;
      assert.ok(h.newStart >= p.regions[0].startLine && h.newStart <= p.regions[0].endLine, `${n} blocks: p${k + 1} holds the hunk in its own region`);
    });
    assert.deepEqual(r.result.userChanges, []);
  }
});

test('an exact copy elsewhere does not pull a proposal off its own edited lines', () => {
  // Invariant: an exact match far from the recorded place loses to a nearer placement between the region's own
  // context blocks, so the user's edit there stays the proposal's.
  const block = (v) => ['k1', 'k2', 'k3', 'k4', v, 'k6', 'k7', 'k8', 'k9', 'k10'].join('\n') + '\n';
  const pad = lines(5, 'pad').replace(/pad\d+/g, 'pad');
  const base = `${pad}${block('VALUE')}${pad}${block('value')}${pad}`;
  const draft = edit(base, { 25: 'VALUE' });
  const r = round({ 'a.js': { base, draft, now: edit(draft, { 25: 'MINE' }) } }, [[['a.js', 0]]]);
  const { p1 } = r.result.proposals;
  assert.deepEqual([p1.live, p1.regions[0].startLine, p1.regions[0].endLine], ['edited', 22, 28]);
  assert.deepEqual(changedRows(p1.regions[0]), ['del VALUE', 'add MINE']);
  assert.deepEqual(r.result.userChanges, []);
});

const timed = (fn) => { const t = performance.now(); const v = fn(); return [v, performance.now() - t]; };

test('locating stays linear on a file of one repeated line with a long region', () => {
  // Invariant: finding a region costs O(file lines), not O(file lines × region lines): a 200k-line file of identical
  // lines with a 10k-line region, unchanged and edited inside, attributes in a bounded number of steps and well under
  // 2 s (hashing the region's window at every offset takes far longer).
  const n = 200_000;
  const base = 'x\n'.repeat(n);
  const draft = edit(base, Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [90_000 + i, 'y'])));
  for (const [now, live] of [[draft, 'unchanged'], [edit(draft, { 95_000: 'mine' }), 'edited']]) {
    const r = round({ 'a.js': { base, draft, now } }, [[['a.js', 0]]]);
    const budget = locateBudget();
    const [got, ms] = timed(() => attribute({ files: r.live, proposals: r.proposals, linesOf: r.linesOf, budgetFor: () => budget }));
    const { p1 } = got.proposals;
    assert.deepEqual([p1.live, p1.regions[0].byFile, p1.regions[0].startLine, p1.regions[0].endLine], [live, null, 89_997, 100_002]);
    assert.ok(budget.used < 4 * n, `steps ${budget.used}`);
    assert.ok(ms < 2000, `${ms} ms`);
  }
});

test('many identical regions (a bulk edit) are each found at their own place in linear work', () => {
  // Invariant: R regions with the same text cost O(R log N), not O(R²): 5,000 identical records each changed alike
  // attribute in a bounded number of steps and well under 2 s, each proposal at its own record, the user's edit to one
  // record that record's proposal's.
  const record = (z) => ['alpha one', 'bravo two', 'charlie 3', z ? 'zulu four' : 'delta four', 'echo five', 'foxtrot 6', 'golf seven', 'hotel 8', 'india nine', 'juliet 10'].join('\n') + '\n';
  const R = 5000;
  const base = record(false).repeat(R);
  const draft = record(true).repeat(R);
  const r = round({ 'a.js': { base, draft, now: edit(draft, { [2500 * 10 + 5]: 'MINE' }) } }, Array.from({ length: R }, (_, k) => [['a.js', k]]));
  const budget = locateBudget();
  const [got, ms] = timed(() => attribute({ files: r.live, proposals: r.proposals, linesOf: r.linesOf, budgetFor: () => budget }));
  const states = Object.entries(got.proposals).filter(([, p]) => p.live !== 'unchanged' || p.liveHunks.length !== 1 || p.regions[0].byFile !== null);
  assert.deepEqual(states.map(([id, p]) => [id, p.live]), [['p2501', 'edited']]);
  assert.deepEqual([got.proposals.p2501.regions[0].startLine, got.proposals.p2501.liveHunks.length], [25_001, 1]);
  assert.deepEqual(got.userChanges, []);
  assert.ok(budget.used < 40 * 10 * R, `steps ${budget.used}`);
  assert.ok(ms < 2000, `${ms} ms`);
});

test('regions of many distinct lengths cost no pass over the file each', () => {
  // Invariant: locating is not O(file lines × distinct region lengths): 200 regions of lengths 7…206 in a 300k-line
  // file attribute in a bounded number of steps and well under 2 s.
  const N = 300_000;
  const base = Array.from({ length: N }, (_, i) => String(i % 97));
  const d = [...base];
  for (let k = 0; k < 200; k++) for (let j = 0; j <= k; j++) d[1000 + k * 1400 + j] = 'zz';
  const draft = d.join('\n') + '\n';
  const r = round({ 'a.js': { base: base.join('\n') + '\n', draft, now: edit(draft, { [1000 + 199 * 1400 + 50]: 'mine' }) } }, Array.from({ length: 200 }, (_, k) => [['a.js', k]]));
  const budget = locateBudget();
  const [got, ms] = timed(() => attribute({ files: r.live, proposals: r.proposals, linesOf: r.linesOf, budgetFor: () => budget }));
  const live = Object.values(got.proposals).map((p) => p.live);
  assert.deepEqual([live.filter((x) => x === 'unchanged').length, live[199]], [199, 'edited']);
  assert.ok(Object.values(got.proposals).every((p) => p.regions[0].byFile === null));
  assert.ok(budget.used < 4 * N, `steps ${budget.used}`);
  assert.ok(ms < 2000, `${ms} ms`);
});

test('each region lists the live hunks it holds: by a changed line, by its own hunk id, by its file; a hunk joining two regions of one proposal is under both', () => {
  // Invariant: `liveHunkIds` says which of a proposal's regions holds which of its live hunks, by the same rules that
  // give the proposal the hunk (changed line first, then the frozen id's own region, then every file region of the
  // file): every owned hunk is under at least one of its regions, and under none of another proposal's unless shared.
  const held = (att) => Object.fromEntries(Object.entries(att.proposals).map(([pid, x]) => [pid, x.regions.map((g) => g.liveHunkIds)]));
  const owned = (att) => Object.fromEntries(Object.entries(att.proposals).map(([pid, x]) => [pid, ids(x.liveHunks)]));
  const sameOwners = (att) => {
    for (const [pid, x] of Object.entries(att.proposals)) assert.deepEqual([...new Set(x.regions.flatMap((g) => g.liveHunkIds))].sort(), ids(x.liveHunks).sort(), pid);
  };

  // By a changed line: one proposal of two hunks, the user editing inside the first region.
  const one = round({ 'a.js': { ...two['a.js'], now: edit(two['a.js'].draft, { 11: 'eleven' }) } }, [[['a.js', 0], ['a.js', 1]]]);
  const [first, second] = one.live[0].hunks.map((h) => h.id);
  assert.deepEqual(held(one.result), { p1: [[first], [second]] });
  sameOwners(one.result);

  // An edit joining both regions of one proposal: the one merged hunk is under both.
  const base = { base: A40, draft: edit(A40, { 10: 'ten', 20: 'twenty' }) };
  const joined = round({ 'a.js': { ...base, now: edit(base.draft, { 15: 'fifteen' }) } }, [[['a.js', 0], ['a.js', 1]]]);
  assert.equal(joined.live[0].hunks.length, 1);
  const merged = joined.live[0].hunks[0].id;
  assert.deepEqual(held(joined.result), { p1: [[merged], [merged]] });

  // Two proposals joined by an edit: each holds the shared hunk under its own region.
  const tangled = round({ 'a.js': { ...base, now: edit(base.draft, { 15: 'fifteen' }) } }, [[['a.js', 0]], [['a.js', 1]]]);
  assert.deepEqual(held(tangled.result), { p1: [[merged]], p2: [[merged]] });

  // By its own hunk id: regions read by file (`tooLarge`) whose hunks are still live hold their own hunk only.
  const same = round({ 'a.js': { ...two['a.js'], now: two['a.js'].draft } }, [[['a.js', 0], ['a.js', 1]]]);
  const props = same.proposals.map((p) => ({ ...p, regions: p.regions.map((g) => ({ hunkId: g.hunkId, file: g.file, kind: 'file', fileHunkId: g.hunkId })) }));
  const byFileId = attribute({ files: same.live, proposals: props.map((p) => ({ ...p, hunks: p.hunks.map((h) => ({ ...h, kind: 'binary' })) })), linesOf: () => null });
  assert.deepEqual(held(byFileId), { p1: [[same.live[0].hunks[0].id], [same.live[0].hunks[1].id]] });
  sameOwners(byFileId);

  // By its file: a region read by file holds every hunk of its file no other region claims, the user's new one included.
  const coarse = round({ 'a.js': { ...two['a.js'], now: edit(two['a.js'].draft, { 20: 'twenty' }) } }, [[['a.js', 0]], [['a.js', 1]]]);
  const att = attribute({ files: coarse.live, proposals: coarse.proposals, linesOf: () => 'tooLarge' });
  const [h10, h20, h30] = coarse.live[0].hunks.map((h) => h.id);
  assert.deepEqual(held(att), { p1: [[h10, h20]], p2: [[h20, h30]] });
  assert.deepEqual(owned(att), { p1: [h10, h20], p2: [h20, h30] });
  sameOwners(att);
});
