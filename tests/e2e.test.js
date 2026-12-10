// The pairing flow end to end over the real server: the conductor (MCP), the worker (MCP plus real git) and the user
// (REST, and editing worktree files as their editor would). Every plugin call is checked to leave the checkout and git
// as it found them: only the test's own git and file writes change them.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { world, conductor, worker, SPEC } from './_world.js';
import { world40, a40 } from './_pair.js';
import { lines } from './_git.js';
import { treeSig } from './_sig.js';
import { start } from '../server.js';

let server;
let base;
let dist;
let w;
let tmp;
before(async () => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-e2e-dist-'));
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html>');
  server = await start({ port: 0, distDir: dist });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(dist, { recursive: true, force: true });
});
afterEach(() => { w?.cleanup(); w = null; if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); });

/** The checkout's signature (every file and dir of the repo, its worktree and git dirs); compared around each plugin call. */
const sig = () => [w.repo.dir, w.wt.dir].map(treeSig);
/** Runs one plugin call and asserts it changed nothing in the checkout. */
async function plugin(fn) {
  const before = sig();
  const out = await fn();
  assert.deepEqual(sig(), before, 'a plugin call changed the checkout');
  return out;
}
async function rest(method, url, body) {
  return plugin(async () => {
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await res.json();
    assert.ok(res.status < 300, `${method} ${url}: ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
    return json;
  });
}
async function tool(name, args, caller) {
  const out = await rest('POST', '/mcp', { tool: name, arguments: args, caller, format: 'json' });
  assert.ok(out.structured, `${name}: ${JSON.stringify(out).slice(0, 300)}`);
  return out.structured;
}
const apply = (patch, ...args) => execFileSync('git', ['-C', w.wt.dir, 'apply', ...args], { input: patch });
const read = (rel) => fs.readFileSync(path.join(w.wt.dir, rel), 'utf8');
const b10 = (edits = {}) => lines(10, 'b').split('\n').slice(0, 10).map((l, i) => edits[i + 1] ?? l).join('\n') + '\n';

test('two rounds and a Finish: the user edits in their editor, approves, comments and finishes; the worker stages, commits and answers', async () => {
  w = await world();
  world40(w);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-e2e-tmp-'));
  w.cc.state.execEnv = { TMPDIR: tmp };
  const W = worker();
  const C = conductor();

  // 1. The conductor opens the session with the agreed spec.
  const id = (await tool('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, C)).session.id;

  // 2. The worker drafts two places and proposes them.
  w.wt.write('a.js', a40({ 10: 'ten' }));
  w.wt.write('b.js', b10({ 5: 'five' }));
  let files = (await tool('get_session', { session: id }, W)).views.round.files;
  const hunks = Object.fromEntries(files.map((f) => [f.path, f.hunkIds]));
  await tool('propose', { session: id, proposals: [{ title: 'Ten', why: 'spec item 1', hunks: hunks['a.js'] }, { title: 'Five', why: 'spec item 2', hunks: hunks['b.js'] }] }, W);
  await tool('ready_round', { session: id }, W);

  // 3. The user rewrites a line inside p2 on disk, adds one of their own elsewhere, approves both and comments on p1.
  w.wt.write('b.js', b10({ 5: 'five', 6: 'SIX' }));
  let detail = await rest('GET', `/sessions/${id}`);
  const p2 = detail.proposals.find((p) => p.id === 'p2');
  assert.equal(p2.edited, true);
  assert.deepEqual(p2.attribution.regions[0].edit.filter((r) => r.kind !== 'ctx').map((r) => `${r.kind} ${r.text}`), ['del b6', 'add SIX']);
  w.wt.write('a.js', a40({ 10: 'ten', 35: 'mine' }));
  detail = await rest('GET', `/sessions/${id}`);
  assert.deepEqual(detail.userChanges.map((h) => [h.file, h.lines.filter((l) => l.t === 'add').map((l) => l.text)]), [['a.js', ['mine']]]);
  await rest('PUT', `/sessions/${id}/proposals/p1/verdict`, { verdict: 'approved' });
  await rest('PUT', `/sessions/${id}/proposals/p2/verdict`, { verdict: 'approved' });
  const thread = (await rest('POST', `/sessions/${id}/threads`, { anchor: { kind: 'proposal', proposalId: 'p1' }, body: 'Why ten?' })).thread.id;

  // 4. Submit with Continue: the comment on p1 holds the round for the conductor, who settles it and releases it to the worker.
  const continueChoice = { mode: 'continue', message: null, finish: false };
  const sub = (await rest('POST', `/sessions/${id}/submissions`, { choice: continueChoice })).submission;
  assert.equal(sub.recipient, 'c1');
  assert.match(sub.text, new RegExp(`^Code Together ${id} · round 1 held for you`));
  assert.match(sub.text, new RegExp(`^- \\[${thread}\\] on p1: Why ten\\?$`, 'm'));
  assert.match(sub.prompt, /^- Stage \(approved\): p1 "Ten" · a\.js L7-L13; p2 "Five" · b\.js L2-L8 \(with the user's edit\)$/m);
  assert.match(sub.prompt, /^- The user's own changes outside every proposal: keep them, never revert them, and propose them next round: a\.js L35$/m);
  assert.match(sub.prompt, /^Continue: do not commit\.$/m);
  await rest('POST', `/sessions/${id}/submissions/${sub.id}/result`, { ok: true });
  assert.equal((await rest('GET', `/sessions/${id}`)).session.turn, 'conductor');
  assert.equal(w.cc.state.sends.length, 0, 'nothing reaches the worker before the release');
  await tool('release_round', { session: id }, C);
  assert.equal(w.cc.state.sends.length, 1);
  assert.equal(w.cc.state.sends[0].sessionId, 'w1');
  assert.match(w.cc.state.sends[0].text, /^- Stage \(approved\): p1 "Ten"/m);
  assert.match(w.cc.state.sends[0].text, new RegExp(`^- \\[${thread}\\] on p1: Why ten\\?$`, 'm'));
  const history1 = await rest('GET', `/sessions/${id}/rounds/1`);
  assert.ok(history1.proposals.find((p) => p.id === 'p2').attribution.regions[0].edit.some((r) => r.kind === 'add' && r.text === 'SIX'));

  // 5. The worker works the round from get_round: stages both patches, answers, moves the spec, drafts round 2.
  const r1 = await tool('get_round', { session: id }, W);
  assert.equal(r1.round.n, 1);
  for (const p of r1.proposals) apply(p.patch, '--cached');
  await tool('mark_staged', { session: id, proposals: ['p1', 'p2'] }, W);
  await tool('reply', { session: id, thread, body: 'The spec asks for it.' }, W);
  await tool('update_spec', { session: id, spec: `${SPEC}- and log it\n`, base: 1 }, C);

  // 5b. While the worker drafts round 2, the user comments on a line: each comment comes back as an update to the worker,
  // which the page sends and records.
  const opened = await rest('POST', `/sessions/${id}/threads`, { anchor: { kind: 'lines', file: 'a.js', startLine: 12 }, body: 'Keep this short' });
  assert.deepEqual([opened.update.kind, opened.update.recipient, opened.update.gate], ['update', 'w1', null]);
  const more = await rest('POST', `/sessions/${id}/threads/${opened.thread.id}/messages`, { body: 'and name it well' });
  assert.deepEqual([more.update.recipient, more.update.threads], ['w1', [opened.thread.id]]);
  assert.match(more.update.text, new RegExp(`^- \\[${opened.thread.id}\\] a\\.js#L12: and name it well$`, 'm'));
  assert.equal((await rest('POST', `/sessions/${id}/submissions/${more.update.id}/result`, { ok: true })).submission.status, 'delivered');
  assert.equal((await rest('GET', `/sessions/${id}`)).session.turn, 'worker', 'an update never changes whose turn it is');
  await tool('reply', { session: id, thread: opened.thread.id, body: 'Done.' }, W);
  w.wt.write('c.js', 'export const log = () => {};\n');
  files = (await tool('get_session', { session: id }, W)).views.round.files;
  const h2 = Object.fromEntries(files.map((f) => [f.path, f.hunkIds]));
  assert.deepEqual(Object.keys(h2).sort(), ['a.js', 'c.js'], 'what is left: the user\'s line and the new draft');
  const made = await tool('propose', {
    session: id,
    proposals: [{ title: 'Log', why: 'spec v2', hunks: h2['c.js'] }, { title: 'Mine', why: 'The user\'s change, adopted.', hunks: h2['a.js'] }],
  }, W);
  assert.deepEqual(made.proposals.map((p) => p.id), ['p3', 'p4']);
  await tool('ready_round', { session: id }, W);

  // 6. The staged set is p1 and p2 as the user left them; the user's own line is still unstaged, now p4.
  assert.equal(w.wt.git('show', ':a.js'), a40({ 10: 'ten' }).trimEnd());
  assert.equal(w.wt.git('show', ':b.js'), b10({ 5: 'five', 6: 'SIX' }).trimEnd());
  assert.equal(read('a.js'), a40({ 10: 'ten', 35: 'mine' }));
  detail = await rest('GET', `/sessions/${id}`);
  assert.deepEqual(detail.proposals.map((p) => [p.id, p.hunks.map((h) => h.file)]), [['p4', ['a.js']], ['p3', ['c.js']]]);
  const t = detail.threads.find((x) => x.id === thread);
  assert.deepEqual(t.messages.map((m) => m.author.kind), ['human', 'session']);
  assert.ok(detail.spec.version === 2 && detail.spec.diff.some((r) => r.kind === 'add' && r.text === '- and log it'));
  const history1Again = await rest('GET', `/sessions/${id}/rounds/1`);
  assert.deepEqual(history1Again.proposals.find((p) => p.id === 'p2').attribution, history1.proposals.find((p) => p.id === 'p2').attribution, 'History is frozen');
  assert.deepEqual(history1Again.proposals.map((p) => p.state), ['staged', 'staged']);

  // 7. The user approves both and finishes, committing with a message; the worker stages, commits and reports.
  await rest('PUT', `/sessions/${id}/proposals/p3/verdict`, { verdict: 'approved' });
  await rest('PUT', `/sessions/${id}/proposals/p4/verdict`, { verdict: 'approved' });
  const finish = { mode: 'commit', message: 'Validate the port and log', finish: true };
  const recap = (await rest('POST', `/sessions/${id}/submissions/preview`, { choice: { ...finish, mode: 'continue', message: null } })).recap;
  assert.deepEqual([recap.canCommit, recap.blockers.map((b) => b.code)], [true, ['FINISH_NEEDS_COMMIT']]);
  const last = (await rest('POST', `/sessions/${id}/submissions`, { choice: finish })).submission;
  assert.equal(last.recipient, 'w1');
  assert.match(last.text, /^Commit: commit the staged set with this message: "Validate the port and log"\. Then mark_committed with the sha\.$/m);
  assert.match(last.text, /\nFinish: draft nothing more\./);
  await rest('POST', `/sessions/${id}/submissions/${last.id}/result`, { ok: true });
  const r2 = await tool('get_round', { session: id }, W);
  assert.equal(r2.round.n, 2);
  for (const p of r2.proposals) apply(p.patch, '--cached');
  await tool('mark_staged', { session: id, proposals: ['p3', 'p4'] }, W);
  w.wt.git('commit', '-q', '-m', 'Validate the port and log');
  const sha = w.wt.git('rev-parse', 'HEAD');
  await tool('mark_committed', { session: id, sha }, W);

  // 8. One commit on the branch with that message, Staged empty, Whole lists it, every proposal committed, finishing.
  assert.equal(w.wt.git('log', '-1', '--format=%s'), 'Validate the port and log');
  detail = await rest('GET', `/sessions/${id}`);
  assert.deepEqual(detail.views.staged.files, []);
  assert.deepEqual(detail.views.round.files, []);
  assert.deepEqual(detail.views.whole.commits.map((c) => c.sha), [sha]);
  assert.equal(detail.session.status, 'finishing');
  const committed = await Promise.all([1, 2].map((n) => rest('GET', `/sessions/${id}/rounds/${n}`)));
  assert.deepEqual(committed.flatMap((h) => h.proposals.map((p) => [p.id, p.state, p.outcome.sha])).sort(), [['p1', 'committed', sha], ['p2', 'committed', sha], ['p3', 'committed', sha], ['p4', 'committed', sha]]);
  assert.deepEqual(committed[1].round.commit, { sha, subject: 'Validate the port and log' });
  assert.equal((await tool('close_session', { session: id, outcome: 'landed' }, C)).session.status, 'closed');
  assert.deepEqual(fs.readdirSync(tmp), [], 'no private dir left in TMPDIR');
});

test('a partly accepted proposal: the worker stages its accepted hunks, must propose the rest again, and Staged holds exactly the accepted hunks', async () => {
  // Invariant: accepting 2 of 3 hunks over HTTP and submitting Continue makes the worker stage `acceptedPatch` alone;
  // mark_staged passes with the rest still unstaged, ready_round refuses UNPROPOSED_HUNKS until the rest is proposed
  // again under a new id, and no plugin call touches the checkout.
  w = await world();
  world40(w);
  const W = worker();
  const id = (await tool('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor())).session.id;
  w.wt.write('a.js', a40({ 10: 'ten', 30: 'thirty' }));
  w.wt.write('b.js', b10({ 5: 'five' }));
  const files = (await tool('get_session', { session: id }, W)).views.round.files;
  const h = Object.fromEntries(files.map((f) => [f.path, f.hunkIds]));
  await tool('propose', { session: id, proposals: [{ title: 'Three', why: 'three places', hunks: [...h['a.js'], ...h['b.js']] }] }, W);
  await tool('ready_round', { session: id }, W);

  // 1. The user accepts a.js@10 and b.js, leaves a.js@30 undecided, and submits Continue.
  const put = await rest('PUT', `/sessions/${id}/proposals/p1/accepted`, { hunks: [h['a.js'][0], ...h['b.js']], accepted: true });
  assert.deepEqual(put.proposal, { id: 'p1', verdict: null, accepted: [h['a.js'][0], ...h['b.js']] });
  const recap = (await rest('POST', `/sessions/${id}/submissions/preview`, { choice: { mode: 'continue', message: null, finish: false } })).recap;
  assert.equal(recap.counts.partial, 1);
  const sub = (await rest('POST', `/sessions/${id}/submissions`, { choice: { mode: 'continue', message: null, finish: false } })).submission;
  assert.equal(sub.recipient, 'w1');
  assert.match(sub.text, /^- Stage \(approved\): p1 "Three" \(accepted hunks only: acceptedPatch\) · a\.js L7-L13, b\.js L2-L8$/m);
  assert.match(sub.text, /^- Keep or revise, then propose again \(no verdict\): p1 "Three" \(the rest of a partly accepted proposal\) · a\.js L27-L33$/m);
  await rest('POST', `/sessions/${id}/submissions/${sub.id}/result`, { ok: true });

  // 2. The worker stages acceptedPatch and marks p1 staged; the rest stays in the working tree.
  const r1 = await tool('get_round', { session: id }, W);
  apply(r1.proposals[0].acceptedPatch, '--cached');
  assert.deepEqual((await tool('mark_staged', { session: id, proposals: ['p1'] }, W)).proposals, [{ id: 'p1', state: 'staged' }]);

  // 3. ready_round refuses until the rest is proposed again, under a new id.
  const refused = await rest('POST', '/mcp', { tool: 'ready_round', arguments: { session: id }, caller: W, format: 'json' });
  assert.equal(refused.code, 'UNPROPOSED_HUNKS');
  const left = (await tool('get_session', { session: id }, W)).views.round.files;
  assert.deepEqual(left.map((f) => [f.path, f.hunkIds]), [['a.js', [h['a.js'][1]]]]);
  const again = await tool('propose', { session: id, proposals: [{ title: 'Thirty', why: 'the rest', hunks: [h['a.js'][1]] }] }, W);
  assert.deepEqual(again.proposals.map((p) => p.id), ['p2']);
  await tool('ready_round', { session: id }, W);

  // 4. Staged holds exactly the accepted hunks.
  assert.equal(w.wt.git('show', ':a.js'), a40({ 10: 'ten' }).trimEnd());
  assert.equal(w.wt.git('show', ':b.js'), b10({ 5: 'five' }).trimEnd());
  assert.equal(read('a.js'), a40({ 10: 'ten', 30: 'thirty' }));
  const history = await rest('GET', `/sessions/${id}/rounds/1`);
  assert.deepEqual([history.round.tally.partial, history.proposals[0].accepted, history.proposals[0].state], [1, [h['a.js'][0], ...h['b.js']], 'staged']);
});
