import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { world, worker, conductor } from './_world.js';
import { mcp, ok, openPair, roundHunks, draft, reviewRound, threeHunkRound, world40, a40 } from './_pair.js';
import { lines } from './_git.js';
import { getSession } from '../src/detail.js';
import { proposalState, regionJudge, setAccepted, setVerdict, MAX_WHY_CHARS } from '../src/proposals.js';
import * as store from '../src/core/store.js';
import { MAX_FILE_BYTES } from '../src/core/git.js';
import { MAX_ATTRIBUTED_LINES, readyLines } from '../src/rounds.js';

let w;
afterEach(() => { w?.cleanup(); w = null; });

async function drafted() {
  w = await world();
  world40(w);
  const id = await openPair();
  draft(w.wt);
  return { id, h: await roundHunks(id) };
}

test('propose replaces the round\'s list: the same hunk set keeps its id, a new one takes the next id, and the uncovered hunks come back', async () => {
  // Invariant: `propose` is the round's whole list (a dropped proposal is gone) and ids are stable for an unchanged hunk set.
  const { id, h } = await drafted();
  const first = await ok('propose', { session: id, proposals: [{ title: 'Ten', why: 'w', hunks: [h['a.js'][0]] }, { title: 'Thirty', why: 'w', hunks: [h['a.js'][1]] }] }, worker());
  assert.deepEqual(first.proposals.map((p) => [p.id, p.kept]), [['p1', false], ['p2', false]]);
  assert.deepEqual(first.unproposed.sort(), [...h['b.js'], ...h['n.txt']].sort());
  const second = await ok('propose', {
    session: id,
    proposals: [
      { title: 'Ten, renamed', why: 'w2', hunks: [h['a.js'][0]], spec: '§1 range' },
      { title: 'Rest', why: 'w', hunks: [h['a.js'][1], ...h['b.js']] },
      { title: 'New', why: 'w', hunks: h['n.txt'] },
    ],
  }, worker());
  assert.deepEqual(second.proposals.map((p) => [p.id, p.kept]), [['p1', true], ['p3', false], ['p4', false]]);
  assert.deepEqual(second.unproposed, []);
  const round = await ok('get_round', { session: id }, worker());
  assert.deepEqual(round.proposals.map((p) => [p.id, p.title, p.specRef, p.state]), [
    ['p1', 'Ten, renamed', '§1 range', 'proposed'], ['p3', 'Rest', null, 'proposed'], ['p4', 'New', null, 'proposed'],
  ]);
  assert.deepEqual(round.unproposed, []);
});

test('propose refuses unknown, repeated and empty hunk lists and malformed items, and writes nothing', async () => {
  const { id, h } = await drafted();
  const rev = store.read(id).rev;
  const call = (proposals) => mcp('propose', { session: id, proposals }, worker());
  const unknown = await call([{ title: 't', why: 'w', hunks: ['nope'] }]);
  assert.deepEqual([unknown.code, unknown.details], ['HUNK_UNKNOWN', { hunks: ['nope'] }]);
  const twice = await call([{ title: 't', why: 'w', hunks: h['b.js'] }, { title: 'u', why: 'w', hunks: h['b.js'] }]);
  assert.deepEqual([twice.code, twice.details], ['HUNK_TWICE', { hunks: h['b.js'] }]);
  assert.equal((await call([{ title: 't', why: 'w', hunks: [] }])).code, 'PROPOSAL_EMPTY');
  for (const bad of ['x', [{ why: 'w', hunks: h['b.js'] }], [{ title: 't', why: ' ', hunks: h['b.js'] }], [{ title: 't', why: 'w', hunks: 'x' }]]) {
    assert.equal((await call(bad)).code, 'INVALID_ARGUMENT', JSON.stringify(bad));
  }
  assert.equal((await call([{ title: 't', why: 'x'.repeat(MAX_WHY_CHARS + 1), hunks: h['b.js'] }])).code, 'BODY_TOO_LARGE');
  assert.equal(store.read(id).rev, rev);
});

test('ready_round refuses with a live hunk in no proposal (none proposed included) or a proposed hunk no longer live', async () => {
  // Invariant: a round goes to review only when its proposals cover exactly the live Round hunks, an empty round included.
  const { id, h } = await drafted();
  const none = await mcp('ready_round', { session: id }, worker());
  assert.equal(none.code, 'UNPROPOSED_HUNKS');
  assert.deepEqual(none.details.hunks.map((x) => x.file).sort(), ['a.js', 'a.js', 'b.js', 'n.txt']);
  await ok('propose', { session: id, proposals: [{ title: 'A', why: 'w', hunks: h['a.js'] }, { title: 'B', why: 'w', hunks: h['b.js'] }] }, worker());
  const unproposed = await mcp('ready_round', { session: id }, worker());
  assert.equal(unproposed.code, 'UNPROPOSED_HUNKS');
  assert.deepEqual(unproposed.details.hunks.map((x) => [x.id, x.file]), [[h['n.txt'][0], 'n.txt']]);
  await ok('propose', { session: id, proposals: [{ title: 'A', why: 'w', hunks: h['a.js'] }, { title: 'B', why: 'w', hunks: h['b.js'] }, { title: 'N', why: 'w', hunks: h['n.txt'] }] }, worker());
  w.wt.write('b.js', lines(10, 'b').replace('b5\n', 'FIVE\n'));
  const stale = await mcp('ready_round', { session: id }, worker());
  assert.deepEqual([stale.code, stale.details.proposals], ['STALE_PROPOSALS', [{ id: 'p2', hunks: h['b.js'] }]]);
  assert.equal(store.read(id).rounds[0].state, 'drafting');
});

test('ready_round moves the round to review, records each hunk\'s region on the working tree and hands the turn to the human', async () => {
  w = await world();
  world40(w);
  const id = await openPair();
  w.wt.remove('b.js');
  w.wt.write('a.js', a40({ 10: 'ten' }));
  const h = await roundHunks(id);
  await ok('propose', { session: id, proposals: [{ title: 'A', why: 'w', hunks: h['a.js'] }, { title: 'Drop b', why: 'w', hunks: h['b.js'] }] }, worker());
  const ready = await ok('ready_round', { session: id }, worker());
  assert.deepEqual(ready.round, { n: 1, state: 'review' });
  assert.match(ready.link, new RegExp(`session=${id}`));
  const s = store.read(id);
  const [a, b] = ['p1', 'p2'].map((pid) => s.proposals.find((p) => p.id === pid).regions[0]);
  assert.deepEqual([a.kind, a.anchor.startLine, a.anchor.endLine, a.anchor.lines[3]], ['lines', 7, 13, 'ten']);
  assert.deepEqual([b.kind, b.fileHunkId], ['file', h['b.js'][0]]);
  const detail = await getSession(id);
  assert.equal(detail.session.turn, 'human');
  assert.equal((await mcp('propose', { session: id, proposals: [] }, worker())).code, 'ROUND_NOT_DRAFTING');
  assert.equal((await mcp('ready_round', { session: id }, worker())).code, 'ROUND_NOT_DRAFTING');
});

test('in review the detail attributes the user\'s edits: inside a region it is that proposal\'s edit, outside every region a user change, across two an entanglement', async () => {
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  w.wt.write('a.js', a40({ 10: 'TEN', 20: 'mine', 30: 'thirty' }));
  let detail = await getSession(id);
  const by = (pid) => detail.proposals.find((p) => p.id === pid);
  assert.deepEqual([by('p1').edited, by('p2').edited, by('p3').edited], [true, false, false]);
  assert.deepEqual(by('p1').attribution.regions[0].edit.filter((r) => r.kind !== 'ctx').map((r) => `${r.kind} ${r.text}`), ['del ten', 'add TEN']);
  assert.deepEqual(detail.userChanges.map((u) => [u.file, u.lines.filter((l) => l.t === 'add').map((l) => l.text)]), [['a.js', ['mine']]]);
  assert.deepEqual(detail.unproposed, []);

  w.wt.write('a.js', a40({ 10: 'ten', 14: 'j', 18: 'j', 22: 'j', 26: 'j', 30: 'thirty' }));
  detail = await getSession(id);
  assert.deepEqual([by('p1').entangled, by('p1').attribution.entangledWith, by('p2').attribution.entangledWith], [true, ['p2'], ['p1']]);
  const round = await ok('get_round', { session: id }, worker());
  assert.deepEqual(round.proposals.find((p) => p.id === 'p1').entangledWith, ['p2']);
});

test('verdicts are the human\'s, on the current round in review only; a lost proposal cannot be approved; the same verdict twice writes nothing', async () => {
  // Invariant: a verdict is recorded only while its round is under review, and approval needs the proposal's lines to be findable.
  w = await world();
  world40(w);
  const id = await openPair();
  draft(w.wt);
  const h = await roundHunks(id);
  await ok('propose', { session: id, proposals: [{ title: 'Ten', why: 'w', hunks: [h['a.js'][0]] }, { title: 'Rest', why: 'w', hunks: [h['a.js'][1], ...h['b.js'], ...h['n.txt']] }] }, worker());
  assert.equal((await setVerdict(id, 'p1', 'approved')).code, 'ROUND_NOT_IN_REVIEW');
  await ok('ready_round', { session: id }, worker());
  assert.equal((await setVerdict(id, 'p9', 'approved')).code, 'PROPOSAL_UNKNOWN');
  assert.equal((await setVerdict(id, 'p1', 'maybe')).code, 'INVALID_ARGUMENT');
  assert.deepEqual(await setVerdict(id, 'p1', 'approved'), { ok: true, proposal: { id: 'p1', verdict: 'approved', accepted: [] } });
  const { rev, humanSeq } = store.read(id);
  await setVerdict(id, 'p1', 'approved');
  assert.equal(store.read(id).rev, rev, 'unchanged');
  assert.equal((await getSession(id)).proposals.find((p) => p.id === 'p1').state, 'approved');
  await setVerdict(id, 'p1', null);
  assert.equal((await getSession(id)).proposals.find((p) => p.id === 'p1').state, 'proposed');
  assert.ok(store.read(id).humanSeq > humanSeq);

  // Rewrite the lines around p1 beyond recognition: it is lost.
  w.wt.write('a.js', a40({ ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => [5 + i, `gone ${i}`])), 30: 'thirty' }));
  const detail = await getSession(id);
  assert.equal(detail.proposals.find((p) => p.id === 'p1').lost, true);
  assert.equal((await setVerdict(id, 'p1', 'approved')).code, 'PROPOSAL_LOST');
  assert.equal((await setVerdict(id, 'p1', 'rejected')).proposal.verdict, 'rejected');
  await ok('close_session', { session: id, outcome: 'abandoned' }, conductor());
  assert.equal((await setVerdict(id, 'p2', 'approved')).code, 'SESSION_CLOSED');
});

test('a region file past the prefetch size cap is recorded and attributed by file, with no read of its own beside the snapshot', async () => {
  // Invariant: working-tree reads for attribution are the snapshot's bounded prefetch only: a file over MAX_FILE_BYTES
  // is never read whole (no third exec call), the read still answers, and its region follows its hunk id, reading
  // edited (byFile: tooLarge) once the user changes that file, in the detail and in get_round's json and text.
  w = await world();
  const big = Array.from({ length: Math.ceil(MAX_FILE_BYTES / 12) + 1000 }, (_, i) => `line ${String(i).padStart(6, '0')}`);
  const text = (edits) => big.map((l, i) => edits[i + 1] ?? l).join('\n') + '\n';
  w.repo.commit({ 'big.txt': text({}) }, 'big');
  w.wt.git('merge', '-q', '--ff-only', 'main');
  const id = await openPair();
  w.wt.write('big.txt', text({ 10: 'ten' }));
  const h = await roundHunks(id);
  await ok('propose', { session: id, proposals: [{ title: 'Ten', why: 'w', hunks: h['big.txt'] }] }, worker());
  await ok('ready_round', { session: id }, worker());
  assert.equal(store.read(id).proposals[0].regions[0].kind, 'file');
  w.wt.write('big.txt', text({ 10: 'ten', 5000: 'mine' }));
  const before = w.cc.state.execCalls.length;
  const got = await getSession(id);
  assert.equal(got.ok, true);
  assert.equal(w.cc.state.execCalls.length - before, 2, 'the scan and the finish, nothing else');
  const { attribution } = got.proposals[0];
  assert.deepEqual([attribution.live, attribution.regions[0].kind, attribution.regions[0].byFile, attribution.liveHunks.length], ['edited', 'file', 'tooLarge', 2]);
  assert.deepEqual(got.userChanges, []);
  const round = await ok('get_round', { session: id }, worker());
  assert.deepEqual([round.proposals[0].state, round.proposals[0].edited, round.proposals[0].regions[0].byFile], ['proposed', true, 'tooLarge']);
  assert.match((await mcp('get_round', { session: id }, worker(), 'text')).text, /its file is too large to compare by line/);
});

test('the line cap is per file: a file over it is attributed by file as too large, a small file beside it still by line', async () => {
  // Invariant: MAX_ATTRIBUTED_LINES holds each region file alone: a file one line over it degrades by itself, with
  // its own size as the reason, and a 20-line file after it in path order keeps line attribution, so the user's edit to
  // another line there is a user change, not folded into its proposal.
  w = await world();
  const longText = (edits) => Array.from({ length: MAX_ATTRIBUTED_LINES + 1 }, (_, i) => edits[i + 1] ?? 'x').join('\n') + '\n';
  const small = (edits) => lines(20).split('\n').slice(0, 20).map((l, i) => edits[i + 1] ?? l).join('\n') + '\n';
  w.repo.commit({ 'a.txt': longText({}), 'b.txt': small({}) }, 'files');
  w.wt.git('merge', '-q', '--ff-only', 'main');
  const id = await openPair();
  w.wt.write('a.txt', longText({ 10: 'ten' }));
  w.wt.write('b.txt', small({ 5: 'five' }));
  const h = await roundHunks(id);
  await ok('propose', { session: id, proposals: [{ title: 'A', why: 'w', hunks: h['a.txt'] }, { title: 'B', why: 'w', hunks: h['b.txt'] }] }, worker());
  await ok('ready_round', { session: id }, worker());
  assert.deepEqual(store.read(id).proposals.map((p) => p.regions[0].kind), ['file', 'lines']);
  w.wt.write('b.txt', small({ 5: 'five', 17: 'mine' }));
  const got = await getSession(id);
  const [a, b] = got.proposals.map((p) => p.attribution);
  assert.deepEqual([a.live, a.regions[0].byFile], ['unchanged', 'tooLarge']);
  assert.deepEqual([b.live, b.regions[0].kind, b.regions[0].byFile, b.liveHunks.length], ['unchanged', 'lines', null, 1]);
  assert.deepEqual(got.userChanges.map((x) => x.file), ['b.txt']);
});

test('ready_round reads on its own a file the prefetch skipped for its byte total, so a recorded file region always means too large', async () => {
  // Invariant: at ready_round a 'readLimit' skip is read whole (once, by the file alone) and held to the line cap; a
  // 'tooLarge' skip is never read; read files pass through. So a `file` region recorded for a text hunk means its file
  // was too large, and the reads show that reason truthfully.
  const asked = [];
  const prefetch = { 'r.txt': 'readLimit', 'long.txt': 'readLimit', 'big.txt': 'tooLarge', 'ok.txt': ['a'], 'gone.txt': null };
  const disk = { 'r.txt': ['x', 'y'], 'long.txt': Array(MAX_ATTRIBUTED_LINES + 1).fill('x') };
  const snap = { prefetchedLines: (f) => prefetch[f], worktreeLines: async (f) => { asked.push(f); return disk[f]; } };
  const linesOf = await readyLines(snap, Object.keys(prefetch));
  assert.deepEqual(Object.keys(prefetch).map((f) => { const l = linesOf(f); return Array.isArray(l) ? l.length : l; }), [2, 'tooLarge', 'tooLarge', 1, null]);
  assert.deepEqual(asked, ['r.txt', 'long.txt']);
});

test('proposalState: the outcome, else the verdict, else proposed; the flags come from the live attribution', () => {
  const p = (over) => ({ verdict: null, outcome: null, ...over });
  const live = (over) => ({ live: 'unchanged', entangledWith: [], ...over });
  const rows = [
    [p({}), null, { state: 'proposed', edited: false, lost: false, entangled: false }],
    [p({ verdict: { value: 'approved' } }), live({ live: 'edited' }), { state: 'approved', edited: true, lost: false, entangled: false }],
    [p({ verdict: { value: 'rejected' } }), live({ live: 'lost' }), { state: 'rejected', edited: false, lost: true, entangled: false }],
    [p({ verdict: { value: 'approved' }, outcome: { value: 'staged' } }), live({ entangledWith: ['p2'] }), { state: 'staged', edited: false, lost: false, entangled: true }],
    [p({ verdict: { value: 'approved' }, outcome: { value: 'committed' } }), null, { state: 'committed', edited: false, lost: false, entangled: false }],
  ];
  for (const [prop, att, want] of rows) assert.deepEqual(proposalState(prop, att), want);
});

test('hunks are accepted and un-accepted one at a time, each change bumping the human\'s seq and an unchanged one writing nothing', async () => {
  // Invariant: `accepted` holds the accepted frozen hunk ids in the proposal's hunk order, while the verdict stays as
  // it was; accepting what is already accepted (or un-accepting what is not) writes nothing.
  w = await world();
  world40(w);
  const id = await openPair();
  const h = await threeHunkRound(w, id);
  const [h10, h30] = h['a.js'];
  const p1 = () => store.read(id).proposals.find((p) => p.id === 'p1');
  assert.deepEqual(await setAccepted(id, 'p1', { hunks: [h30], accepted: true }), { ok: true, proposal: { id: 'p1', verdict: null, accepted: [h30] } });
  const { rev, humanSeq } = store.read(id);
  assert.deepEqual((await setAccepted(id, 'p1', { hunks: [h10], accepted: true })).proposal.accepted, [h10, h30], 'hunk order, not press order');
  assert.ok(store.read(id).humanSeq > humanSeq);
  const after = store.read(id).rev;
  await setAccepted(id, 'p1', { hunks: [h10], accepted: true });
  await setAccepted(id, 'p1', { hunks: h['b.js'], accepted: false });
  assert.equal(store.read(id).rev, after, 'unchanged');
  assert.ok(after > rev);
  assert.deepEqual((await setAccepted(id, 'p1', { hunks: [h10], accepted: false })).proposal, { id: 'p1', verdict: null, accepted: [h30] });
  assert.deepEqual([p1().verdict, p1().accepted], [null, [h30]]);
  const detail = await getSession(id);
  assert.deepEqual([detail.proposals.find((p) => p.id === 'p1').accepted, detail.proposals.find((p) => p.id === 'p1').state], [[h30], 'proposed']);
});

test('the normal form: accepting the last hunk is approval, un-accepting one of an approved proposal accepts the others, Approve clears the accepts', async () => {
  // Invariant: whole approval is the one form of "every hunk accepted" (`accepted` empty), so every approved path is
  // unchanged; the two forms convert into each other at the edges.
  w = await world();
  world40(w);
  const id = await openPair();
  const h = await threeHunkRound(w, id);
  const all = [...h['a.js'], ...h['b.js']];
  await setAccepted(id, 'p1', { hunks: all.slice(0, 2), accepted: true });
  assert.deepEqual((await setAccepted(id, 'p1', { hunks: [all[2]], accepted: true })).proposal, { id: 'p1', verdict: 'approved', accepted: [] });
  assert.deepEqual((await setAccepted(id, 'p1', { hunks: [all[1]], accepted: false })).proposal, { id: 'p1', verdict: null, accepted: [all[0], all[2]] });
  assert.deepEqual((await setVerdict(id, 'p1', 'approved')).proposal, { id: 'p1', verdict: 'approved', accepted: [] });
  assert.deepEqual((await setVerdict(id, 'p1', null)).proposal, { id: 'p1', verdict: null, accepted: [] }, 'pressing Approve again reopens every hunk');
  assert.deepEqual((await setAccepted(id, 'p1', { hunks: all, accepted: true })).proposal, { id: 'p1', verdict: 'approved', accepted: [] }, 'all at once too');
});

test('Reject with hunks accepted rejects the rest only: the accepts stay, and clearing the verdict keeps them too', async () => {
  // Invariant: "Reject rest" never touches an accepted hunk: the verdict is `rejected` with `accepted` intact, and
  // pressing Reject again clears the verdict alone.
  w = await world();
  world40(w);
  const id = await openPair();
  const h = await threeHunkRound(w, id);
  const [h10] = h['a.js'];
  await setAccepted(id, 'p1', { hunks: [h10], accepted: true });
  assert.deepEqual((await setVerdict(id, 'p1', 'rejected')).proposal, { id: 'p1', verdict: 'rejected', accepted: [h10] });
  assert.deepEqual((await setVerdict(id, 'p1', null)).proposal, { id: 'p1', verdict: null, accepted: [h10] });
  await setVerdict(id, 'p1', 'rejected');
  assert.deepEqual((await setAccepted(id, 'p1', { hunks: h['b.js'], accepted: true })).proposal, { id: 'p1', verdict: 'rejected', accepted: [h10, ...h['b.js']] }, 'accepting more keeps the rest rejected');
});

test('accepts refuse a malformed body, an unknown proposal or hunk, a round not in review, a lost proposal (accepting only) and a closed session, writing nothing', async () => {
  // Invariant: only the current round in review takes accepts, of that proposal's own frozen hunks; a lost proposal
  // can't gain an accepted hunk but can always lose one.
  w = await world();
  world40(w);
  const id = await openPair();
  draft(w.wt);
  const h = await roundHunks(id);
  await ok('propose', { session: id, proposals: [{ title: 'A', why: 'w', hunks: h['a.js'] }, { title: 'Rest', why: 'w', hunks: [...h['b.js'], ...h['n.txt']] }] }, worker());
  const [h10, h30] = h['a.js'];
  assert.equal((await setAccepted(id, 'p1', { hunks: [h10], accepted: true })).code, 'ROUND_NOT_IN_REVIEW');
  await ok('ready_round', { session: id }, worker());
  const rev = store.read(id).rev;
  for (const bad of [{}, { hunks: [], accepted: true }, { hunks: [h10] }, { hunks: [1], accepted: true }, { hunks: h10, accepted: true }, { hunks: [h10], accepted: 'yes' }]) {
    assert.equal((await setAccepted(id, 'p1', bad)).code, 'INVALID_ARGUMENT', JSON.stringify(bad));
  }
  assert.equal((await setAccepted(id, 'p9', { hunks: [h10], accepted: true })).code, 'PROPOSAL_UNKNOWN');
  const unknown = await setAccepted(id, 'p1', { hunks: [h10, h['b.js'][0]], accepted: true });
  assert.deepEqual([unknown.code, unknown.hunks], ['HUNK_UNKNOWN', [h['b.js'][0]]]);
  assert.equal(store.read(id).rev, rev);

  await setAccepted(id, 'p1', { hunks: [h30], accepted: true });
  w.wt.write('a.js', a40({ ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => [5 + i, `gone ${i}`])), 30: 'thirty' }));
  assert.equal((await setAccepted(id, 'p1', { hunks: [h10], accepted: true })).code, 'PROPOSAL_LOST');
  assert.deepEqual((await setAccepted(id, 'p1', { hunks: [h30], accepted: false })).proposal.accepted, [], 'un-accepting a lost proposal\'s hunk is allowed');
  await ok('close_session', { session: id, outcome: 'abandoned' }, conductor());
  assert.equal((await setAccepted(id, 'p1', { hunks: [h30], accepted: true })).code, 'SESSION_CLOSED');
});

test('accepts refuse a hunks list longer than the proposal\'s own hunks, writing nothing', async () => {
  // Invariant: one request names at most as many hunk ids as the proposal has (INVALID_ARGUMENT otherwise), so a
  // request's cost is bounded by the proposal it judges.
  w = await world();
  world40(w);
  const id = await openPair();
  const h = await threeHunkRound(w, id);
  const ids = [...h['a.js'], ...h['b.js']];
  const rev = store.read(id).rev;
  const long = await setAccepted(id, 'p1', { hunks: [...ids, ids[0]], accepted: true });
  assert.equal(long.code, 'INVALID_ARGUMENT');
  assert.equal(store.read(id).rev, rev);
  assert.deepEqual((await setAccepted(id, 'p1', { hunks: [ids[0], ids[0], ids[1]], accepted: true })).proposal.accepted, [ids[0], ids[1]], 'repeats within the cap are fine');
});

test('regionJudge: an approved proposal approves every region, an accepted hunk is approved, any other follows the verdict', () => {
  // Invariant: one rule says what happens to each region: submit, patches, mark_staged and release all read it.
  assert.equal(regionJudge({ verdict: 'approved', accepted: [] })('h1'), 'approved');
  assert.equal(regionJudge({ verdict: 'rejected', accepted: ['h1'] })('h1'), 'approved');
  assert.equal(regionJudge({ verdict: 'rejected', accepted: ['h1'] })('h2'), 'rejected');
  assert.equal(regionJudge({ verdict: null, accepted: ['h1'] })('h2'), null);
  assert.equal(regionJudge({ verdict: null, accepted: [] })('h1'), null);
});
