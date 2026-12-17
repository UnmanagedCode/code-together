import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { world, conductor, worker, editLines, SPEC } from './_world.js';
import { draft, openPair, reviewRound, roundHunks, threeHunkRound, world40, a40 } from './_pair.js';
import { handle, _toolNames } from '../src/mcpTools.js';
import { validate } from './_schema.js';
import { setThreadStatus, startThread } from '../src/threads.js';
import { execFileSync } from 'node:child_process';
import { setAccepted, setVerdict } from '../src/proposals.js';
import { composeSubmission, recordResult } from '../src/submit.js';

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

test('the round tools\' json replies validate while drafting and in review with an edited, a lost and an entangled proposal and a user change', async () => {
  w = await world();
  world40(w);
  const open = async () => (await typed('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor())).session.id;
  const id = await open();
  await typed('update_spec', { session: id, spec: `${SPEC}more\n`, base: 1, note: 'more' }, conductor());
  assert.equal((await typed('update_spec', { session: id, spec: `${SPEC}more\n`, base: 2 }, conductor())).spec.unchanged, true);
  draft(w.wt);
  const h = await roundHunks(id);
  await typed('propose', { session: id, proposals: [{ title: 'Ten', why: 'w', hunks: [h['a.js'][0]] }] }, worker());
  assert.equal((await typed('get_session', { session: id }, worker())).views.round.unproposed.length, 3);
  assert.equal((await typed('get_round', { session: id }, worker())).unproposed.length, 3);
  await typed('propose', { session: id, proposals: [{ title: 'All', why: 'w', hunks: Object.values(h).flat() }] }, worker());
  await typed('ready_round', { session: id }, worker());

  // p1 (a.js@10 with the rest) lost: its context rewritten; the user's own file.
  w.wt.write('a.js', a40({ ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => [5 + i, `gone ${i}`])), 30: 'THIRTY' }));
  w.wt.write('mine.txt', 'mine\n');
  const lost = await typed('get_round', { session: id }, worker());
  assert.equal(lost.proposals[0].lost, true);
  assert.ok(lost.userChanges.some((u) => u.file === 'mine.txt'));
  assert.ok((await typed('get_session', { session: id }, worker())).views.round.userChanges.length > 0);
  await typed('close_session', { session: id, outcome: 'abandoned' }, conductor());

  // A fresh round: p2 edited, then p1 and p2 entangled.
  w.wt.write('a.js', a40());
  w.wt.write('b.js', 'b1\nb2\nb3\nb4\nb5\nb6\nb7\nb8\nb9\nb10\n');
  w.wt.remove('n.txt');
  w.wt.remove('mine.txt');
  const id2 = await open();
  await reviewRound(w, id2);
  w.wt.write('a.js', a40({ 10: 'ten', 30: 'THIRTY' }));
  const edited = await typed('get_round', { session: id2 }, worker());
  assert.equal(edited.proposals.find((p) => p.id === 'p2').edited, true);
  w.wt.write('a.js', a40({ 10: 'ten', 14: 'j', 18: 'j', 22: 'j', 26: 'j', 30: 'thirty' }));
  assert.deepEqual((await typed('get_round', { session: id2 }, worker())).proposals.find((p) => p.id === 'p1').entangledWith, ['p2']);
});

test('reopen_round validates its outputSchema in json, and its text names the round, the reason, what to propose and the threads', async () => {
  // Invariant: cc checks every typed reply against the tool's outputSchema; the text tells the worker its next steps.
  w = await world();
  world40(w);
  const text = async (tool, args, caller) => (await handle({ tool, arguments: args, caller, format: 'text' })).body.text;
  const id = await openPair();
  await reviewRound(w, id);
  await startThread(id, { anchor: { kind: 'lines', file: 'a.js', startLine: 12 }, body: 'why this?' });
  w.wt.write('c.txt', 'mine\n');
  const json = await typed('reopen_round', { session: id, reason: 'rename five' }, worker());
  assert.deepEqual([json.round, json.unproposed.length, json.threads.length], [{ n: 1, state: 'drafting' }, 1, 1]);
  await typed('propose', { session: id, proposals: [{ title: 'All', why: 'w', hunks: Object.values(await roundHunks(id)).flat() }] }, worker());
  await typed('ready_round', { session: id }, worker());
  const out = await text('reopen_round', { session: id, reason: 'again' }, worker());
  assert.match(out, /^round 1 reopened, drafting: again\nPropose the round's whole list again .*ready_round/);
  assert.match(out, /^every live hunk is proposed$/m);
  assert.match(out, /^threads the user spoke last on: 1\n {2}\[t1\] a\.js#L12 · open: why this\?$/m);
});

test('the round tools\' text replies name the proposals, the regions and what is left over', async () => {
  w = await world();
  world40(w);
  const text = async (tool, args, caller) => (await handle({ tool, arguments: args, caller, format: 'text' })).body.text;
  const id = (await typed('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor())).session.id;
  draft(w.wt);
  const h = await roundHunks(id);
  assert.match(await text('propose', { session: id, proposals: [{ title: 'Ten', why: 'w', hunks: [h['a.js'][0]] }] }, worker()),
    /^round 1 drafting: 1 proposals\n {2}p1 "Ten" · hunks [0-9a-f]{12}\nunproposed hunks \(propose or revert them before ready_round\): /);
  assert.match(await text('get_round', { session: id }, worker()), /^unproposed hunks: 3$/m);
  assert.match(await text('update_spec', { session: id, spec: `${SPEC}x\n`, base: 1 }, conductor()), /^spec v2 written$/);
  w.wt.write('a.js', a40());
  w.wt.write('b.js', 'b1\nb2\nb3\nb4\nb5\nb6\nb7\nb8\nb9\nb10\n');
  w.wt.remove('n.txt');
  w.wt.write('a.js', a40({ 10: 'ten' }));
  assert.match(await text('ready_round', { session: id }, worker()), /^round 1 is in review: .*\nlink: http:\/\/cc\.internal\//);
  w.wt.write('a.js', a40({ 10: 'TEN' }));
  const round = await text('get_round', { session: id }, worker());
  assert.match(round, /^ {2}p1 "Ten" · proposed · edited by the user · hunks /m);
  assert.match(round, /^ {4}a\.js L7-L13 · edited\n {6}proposed → yours:\n(.*\n)* {6}-ten\n {6}\+TEN$/m);
  assert.match(await text('get_session', { session: id }, worker()), /^proposals of round 1: 1\n {2}p1 "Ten" · proposed · edited by the user/m);
});

test('reply and get_round validate with a thread of every anchor kind, resolved and outdated ones included, and a round with and without a spec change; the summary carries the counts', async () => {
  // Invariant: the Thread schema (each anchor kind, quote, outdated, messages by each author), get_round's spec (both
  // branches of `change`) and SessionSummary.counts describe what the tools answer.
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  const anchors = [{ kind: 'lines', file: 'a.js', startLine: 9, endLine: 11 }, { kind: 'spec', version: 1, startLine: 3 }, { kind: 'proposal', proposalId: 'p1' }, { kind: 'session' }];
  const tids = [];
  for (const anchor of anchors) tids.push((await startThread(id, { anchor, body: anchor.kind })).thread.id);
  await setThreadStatus(id, tids[3], { status: 'resolved' });
  for (const tid of tids) await typed('reply', { session: id, thread: tid, body: 'ok' }, worker());
  await typed('reply', { session: id, thread: tids[0], body: 'also' }, conductor());
  assert.equal((await typed('get_round', { session: id }, worker())).spec.change, null);
  await typed('update_spec', { session: id, spec: '# Other\n', base: 1 }, conductor()); // the spec thread goes outdated
  w.wt.write('a.js', a40({ 7: 'x', 8: 'x', 9: 'x', 10: 'x', 11: 'x', 12: 'x', 13: 'x', 30: 'thirty' })); // so does the lines thread
  const round = await typed('get_round', { session: id }, worker());
  assert.deepEqual([round.spec.change.from, round.spec.change.to], [1, 2]);
  assert.deepEqual(round.threads.map((t) => [t.anchor.kind, t.status, Boolean(t.outdated)]), [['lines', 'open', true], ['spec', 'open', true], ['proposal', 'open', false], ['session', 'resolved', false]]);
  const got = await typed('get_session', { session: id }, worker());
  assert.deepEqual(got.session.counts.threads, { open: 3, resolved: 1, outdated: 2 });
  assert.equal('threads' in got, false, 'get_session leaves the threads to get_round');
  await typed('close_session', { session: id, outcome: 'abandoned' }, conductor());
});

test('the tools this backend implements are exactly the manifest\'s', () => {
  assert.deepEqual(_toolNames().sort(), manifest.mcp.tools.map((t) => t.name).sort());
});

test('the submitted round\'s tools validate: get_round with patches and frozen flags, mark_staged and mark_committed, in json; their text names the patch and the marks', async () => {
  // Invariant: the json of get_round (a submitted round, `patch` string or null), mark_staged and mark_committed matches
  // the manifest; text get_round carries each patch in a fence an agent can feed to git apply as it stands.
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  w.wt.write('a.js', a40({ 10: 'TEN', 30: 'thirty' }));
  await setVerdict(id, 'p1', 'approved');
  const sub = (await composeSubmission(id, { choice: { mode: 'commit', message: null, finish: false } })).submission;
  await recordResult(id, sub.id, { ok: true });
  const round = await typed('get_round', { session: id }, worker());
  assert.deepEqual([round.round.n, round.round.state, round.proposals[0].edited], [1, 'submitted', true]);
  const text = (await handle({ tool: 'get_round', arguments: { session: id }, caller: worker(), format: 'text' })).body.text;
  const fenced = text.match(/^ {4}patch \(git apply --cached stages it; git apply -R reverts it\):\n```diff\n([\s\S]*?)\n```$/m);
  assert.ok(fenced, text);
  assert.equal(`${fenced[1]}\n`, round.proposals[0].patch);
  execFileSync('git', ['-C', w.wt.dir, 'apply', '--cached'], { input: round.proposals[0].patch });
  assert.deepEqual(await typed('mark_staged', { session: id, proposals: ['p1'] }, worker()), { proposals: [{ id: 'p1', state: 'staged' }] });
  w.wt.git('commit', '-q', '-m', 'Ten');
  const sha = w.wt.git('rev-parse', 'HEAD');
  assert.deepEqual(await typed('mark_committed', { session: id, sha }, worker()), { commit: { sha, subject: 'Ten' }, proposals: ['p1'] });
  assert.equal((await typed('get_round', { session: id }, worker())).proposals[0].state, 'committed');
  assert.match((await handle({ tool: 'mark_committed', arguments: { session: id, sha }, caller: worker(), format: 'text' })).body.error, /no proposal is marked staged/);
});

test('release_round validates in json and its text names the round and the worker and quotes the prompt', async () => {
  // Invariant: the answer is what tells the conductor what the worker received.
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  const sub = (await composeSubmission(id, { choice: { mode: 'continue', message: null, finish: false }, note: 'n' })).submission;
  await recordResult(id, sub.id, { ok: true });
  const text = (await handle({ tool: 'release_round', arguments: { session: id }, caller: conductor(), format: 'text' })).body.text;
  assert.match(text, /^round 1 released to worker w1; it received:\n\nCode Together s-\S+ · round 1 submitted/);
  assert.ok(text.endsWith(w.cc.state.sends[0].text));
});

test('release_round json validates its outputSchema', async () => {
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  const sub = (await composeSubmission(id, { choice: { mode: 'continue', message: null, finish: false }, note: 'n' })).submission;
  await recordResult(id, sub.id, { ok: true });
  const out = await typed('release_round', { session: id }, conductor());
  assert.deepEqual([out.round, out.worker], [1, 'w1']);
  assert.equal(out.prompt, w.cc.state.sends[0].text);
});

test('get_round with a partly accepted proposal validates, in review and submitted; its text names the accepted hunks and fences acceptedPatch and restPatch', async () => {
  // Invariant: the manifest describes `accepted`, `hunks[].accepted`, `regions[].accepted`, `acceptedPatch` and
  // `restPatch`; the text gives each part in a fence an agent can feed to git apply as it stands.
  w = await world();
  world40(w);
  const id = await openPair();
  const h = await threeHunkRound(w, id);
  await setAccepted(id, 'p1', { hunks: [h['a.js'][0]], accepted: true });
  await setVerdict(id, 'p1', 'rejected');
  const live = await typed('get_round', { session: id }, worker());
  assert.deepEqual(live.proposals.find((p) => p.id === 'p1').accepted, [h['a.js'][0]]);
  assert.equal(live.proposals.find((p) => p.id === 'p2').acceptedPatch, null);
  const sub = (await composeSubmission(id, { choice: { mode: 'continue', message: null, finish: false } })).submission;
  await recordResult(id, sub.id, { ok: true });
  const round = await typed('get_round', { session: id }, worker());
  const p1 = round.proposals.find((p) => p.id === 'p1');
  const text = (await handle({ tool: 'get_round', arguments: { session: id }, caller: worker(), format: 'text' })).body.text;
  assert.match(text, new RegExp(`^ {2}p1 "Three" · rejected · partly accepted: hunks ${h['a.js'][0]} · hunks `, 'm'));
  const fence = (label) => text.match(new RegExp(`^ {4}${label}:\\n\`\`\`diff\\n([\\s\\S]*?)\\n\`\`\`$`, 'm'))?.[1];
  assert.equal(`${fence('acceptedPatch, its accepted hunks \\(git apply --cached stages it\\)')}\n`, p1.acceptedPatch);
  assert.equal(`${fence('restPatch, the rest \\(git apply -R reverts it\\)')}\n`, p1.restPatch);
  assert.equal(fence('patch \\(git apply --cached stages it; git apply -R reverts it\\)') !== undefined, true, 'p2 keeps its whole patch');
});
