// The read-only invariant over REST and MCP: the plugin never writes the checkout, the working tree or git. On a dirty
// linked worktree, every read route, every MCP tool in both formats and the store-only writes leave the whole tree —
// working files, directories, `.git` and the common git dir — byte- and mtime-identical, and leave nothing in TMPDIR.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { world, conductor, worker, editLines, SPEC } from './_world.js';
import { makeRepo } from './_git.js';
import { treeSig } from './_sig.js';
import { start } from '../server.js';

let server;
let base;
let dist;
let w;
const cleanups = [];
before(async () => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ro-dist-'));
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html>');
  server = await start({ port: 0, distDir: dist });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(dist, { recursive: true, force: true });
});
afterEach(() => { w?.cleanup(); w = null; while (cleanups.length) cleanups.pop()(); });

const call = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json();
  assert.ok(res.status < 300, `${method} ${url}: ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
  return json;
};
const mcp = async (tool, args, caller, format) => {
  const out = await call('POST', '/mcp', { tool, arguments: args, caller, format });
  assert.ok(!out.error && (format === 'json' ? out.structured : typeof out.text === 'string'), `${tool} ${format}: ${JSON.stringify(out).slice(0, 300)}`);
  return out;
};

/** The worktree dirty in every way the views read: a commit, a staged hunk, an unstaged hunk, an `rm --cached` path, an untracked file, a stat-dirty file. */
function dirty(wt) {
  wt.commit({ 'a.js': editLines({ 2: 'two' }), 'r.txt': 'r1\n', 'c.txt': 'c1\nc2\n' }, 'first');
  wt.write('b.js', 'b-staged\n');
  wt.git('add', 'b.js');
  wt.write('a.js', editLines({ 2: 'two', 12: 'twelve' }));
  wt.git('rm', '--cached', '-q', 'r.txt');
  wt.write('r.txt', 'r2\n');
  wt.write('u1.txt', 'u1\n');
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(wt.dir, 'c.txt'), future, future);
}

/** Every REST read of a session, its diff and file routes per view (and a commit), and the list. */
async function readAll(id, commit) {
  await call('GET', '/sessions');
  await call('GET', '/sessions?status=all');
  const detail = await call('GET', `/sessions/${id}`);
  assert.ok(detail.views, `views readable: ${JSON.stringify(detail.viewError)}`);
  for (const view of ['round', 'staged', 'whole']) {
    const { files } = await call('GET', `/sessions/${id}/diff?view=${view}`);
    for (const f of files) {
      await call('GET', `/sessions/${id}/diff?view=${view}&path=${encodeURIComponent(f.path)}`);
      for (const side of ['old', 'new']) {
        if ((side === 'old' && f.status === 'added') || (side === 'new' && f.status === 'deleted')) continue;
        await call('GET', `/sessions/${id}/file?view=${view}&path=${encodeURIComponent(f.path)}&side=${side}`);
      }
    }
  }
  await call('GET', `/sessions/${id}/diff?view=whole&commit=${commit}`);
  await call('GET', `/sessions/${id}/diff?view=whole&commit=${commit}&path=a.js`);
  await call('GET', `/sessions/${id}/file?view=whole&commit=${commit}&path=a.js&side=old&start=1&end=3`);
  await call('GET', `/sessions/${id}/file?view=whole&commit=${commit}&path=a.js&side=new`);
}

test('every read route, every MCP tool in both formats and the store-only writes leave the worktree, .git, the common git dir and TMPDIR untouched', async () => {
  w = await world();
  dirty(w.wt);
  const commit = w.wt.git('rev-parse', 'HEAD');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ro-tmp-'));
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  w.cc.state.execEnv = { TMPDIR: tmp };
  const roots = [w.repo.dir, w.wt.dir];
  const before = roots.map(treeSig);

  const open = (format) => mcp('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor(), format);
  const first = (await open('json')).structured.session.id;
  await readAll(first, commit);
  await mcp('get_session', { session: first }, worker(), 'json');
  await mcp('get_session', { session: first }, worker(), 'text');
  await mcp('close_session', { session: first, outcome: 'abandoned' }, conductor(), 'text');
  await open('text');
  const second = (await call('GET', '/sessions')).sessions[0].id;
  await readAll(second, commit);
  await mcp('close_session', { session: second, outcome: 'landed' }, conductor(), 'json');

  assert.deepEqual(roots.map(treeSig), before);
  assert.deepEqual(fs.readdirSync(tmp), [], 'no private dir left in TMPDIR');
});

test('git location and trace variables in the target\'s environment make no read write a file or read another repo', async () => {
  // Invariant: every command unsets git's location variables and the GIT_TRACE* / GIT_TRACE2* family first, so an
  // inherited GIT_DIR / GIT_INDEX_FILE / alternate never points a read at another repo and a trace target never turns a read into a write.
  w = await world();
  dirty(w.wt);
  const other = makeRepo();
  cleanups.push(() => other.cleanup());
  other.commit({ 'elsewhere.txt': 'x\n' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ro-tmp-'));
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const traces = { GIT_TRACE: path.join(w.repo.dir, 'trace.log'), GIT_TRACE2_EVENT: path.join(w.wt.dir, 'trace2.json'), GIT_TRACE_PERFORMANCE: path.join(tmp, 'perf.log') };
  w.cc.state.execEnv = {
    TMPDIR: tmp, ...traces,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(w.repo.dir, '.git', 'objects'),
    GIT_INDEX_FILE: path.join(other.dir, '.git', 'index'),
    GIT_DIR: path.join(other.dir, '.git'),
  };
  const roots = [w.repo.dir, w.wt.dir, other.dir];
  const before = roots.map(treeSig);
  const id = (await mcp('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor(), 'json')).structured.session.id;
  const detail = await call('GET', `/sessions/${id}`);
  assert.deepEqual(detail.views.staged.files.map((f) => f.path).sort(), ['b.js', 'r.txt'], 'the worktree\'s own index was read');
  await readAll(id, w.wt.git('rev-parse', 'HEAD'));
  assert.deepEqual(roots.map(treeSig), before);
  for (const f of Object.values(traces)) assert.equal(fs.existsSync(f), false, f);
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test('a split index (core.splitIndex) is read without refreshing its shared index file', async () => {
  // Invariant: reading a split index makes git touch its `sharedindex.*` file; the private index is made whole in a
  // shadow git dir first, so the real shared index keeps its bytes and mtime and no new one is written.
  w = await world();
  dirty(w.wt);
  w.wt.git('config', 'core.splitIndex', 'true');
  w.wt.git('update-index', '--split-index');
  const gitDir = w.wt.git('rev-parse', '--absolute-git-dir');
  assert.ok(fs.readdirSync(gitDir).some((n) => n.startsWith('sharedindex.')), 'the fixture index is split');
  const past = new Date(Date.now() - 60_000);
  for (const n of fs.readdirSync(gitDir).filter((x) => x.startsWith('sharedindex.') || x === 'index')) fs.utimesSync(path.join(gitDir, n), past, past);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ro-tmp-'));
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  w.cc.state.execEnv = { TMPDIR: tmp };
  const roots = [w.repo.dir, w.wt.dir];
  const before = roots.map(treeSig);
  const id = (await mcp('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor(), 'json')).structured.session.id;
  const detail = await call('GET', `/sessions/${id}`);
  assert.deepEqual(detail.views.staged.files.map((f) => f.path).sort(), ['b.js', 'r.txt'], 'the split index was read');
  await readAll(id, w.wt.git('rev-parse', 'HEAD'));
  assert.deepEqual(roots.map(treeSig), before);
  assert.deepEqual(fs.readdirSync(tmp), []);
});

/** Splits the worktree's index (`core.splitIndex`), so reads take the shadow-dir path; returns its git dir. */
function splitIndex(wt) {
  wt.git('config', 'core.splitIndex', 'true');
  wt.git('update-index', '--split-index');
  const gitDir = wt.git('rev-parse', '--absolute-git-dir');
  assert.ok(fs.readdirSync(gitDir).some((n) => n.startsWith('sharedindex.')), 'the fixture index is split');
  return gitDir;
}

for (const where of ['.git/hooks', 'core.hooksPath']) {
  test(`no read runs the repo's post-index-change hook (${where}), on a split index or a restage`, async () => {
    // Invariant: hooks are off for every git command the plugin runs, so neither the shadow-dir unsplit nor FINISH's
    // restage (`update-index`, which writes an index) runs a hook from the common dir or from core.hooksPath.
    w = await world();
    dirty(w.wt);
    w.wt.git('rm', '--cached', '-q', 'a.js'); // a merge-base path the index drops: FINISH restages it
    splitIndex(w.wt);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ro-tmp-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const marker = path.join(tmp, 'hook-ran');
    const hookDir = where === '.git/hooks' ? path.join(w.repo.dir, '.git', 'hooks') : path.join(w.wt.dir, '.githooks');
    if (where === 'core.hooksPath') w.wt.git('config', 'core.hooksPath', '.githooks');
    fs.mkdirSync(hookDir, { recursive: true });
    fs.writeFileSync(path.join(hookDir, 'post-index-change'), `#!/bin/sh\necho ran >> '${marker}'\n`, { mode: 0o755 });
    w.wt.git('update-index', '--force-write-index');
    assert.ok(fs.existsSync(marker), 'the fixture hook runs on an index write');
    fs.rmSync(marker);
    const execTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ro-tmp-'));
    cleanups.push(() => fs.rmSync(execTmp, { recursive: true, force: true }));
    w.cc.state.execEnv = { TMPDIR: execTmp };
    const id = (await mcp('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor(), 'json')).structured.session.id;
    const detail = await call('GET', `/sessions/${id}`);
    assert.ok(detail.views.whole.files.some((f) => f.path === 'a.js' && f.status === 'modified'), 'the dropped path was restaged');
    await readAll(id, w.wt.git('rev-parse', 'HEAD'));
    assert.equal(fs.existsSync(marker), false, 'the hook never ran');
  });
}

test('a FIFO or a symlink among the sharedindex.* files is never opened; a non-regular index, or a split index with no regular shared index, refuses INDEX_UNREADABLE', async () => {
  // Invariant: SCAN copies only regular files and follows no link: a stray FIFO cannot stall a read, a symlink cannot
  // pull a host file into the private dir, and an index that is not a regular file is a fast, named refusal.
  w = await world();
  dirty(w.wt);
  const gitDir = splitIndex(w.wt);
  const secret = path.join(path.dirname(w.repo.dir), 'outside-secret');
  fs.writeFileSync(secret, 'not git data\n');
  execFileSync('mkfifo', [path.join(gitDir, 'sharedindex.fifo')]);
  fs.symlinkSync(secret, path.join(gitDir, 'sharedindex.link'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ro-tmp-'));
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  w.cc.state.execEnv = { TMPDIR: tmp };
  const started = Date.now();
  const id = (await mcp('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor(), 'json')).structured.session.id;
  const detail = await call('GET', `/sessions/${id}`);
  assert.ok(detail.views, `views readable past the stray entries: ${JSON.stringify(detail.viewError)}`);
  assert.ok(Date.now() - started < 5000, 'no stall on the FIFO');
  assert.deepEqual(fs.readdirSync(tmp), []);

  const index = path.join(gitDir, 'index');
  fs.renameSync(index, `${index}.real`);
  fs.symlinkSync(`${index}.real`, index);
  const linked = await call('GET', `/sessions/${id}`);
  assert.equal(linked.viewError?.code, 'INDEX_UNREADABLE');
  fs.rmSync(index);
  execFileSync('mkfifo', [index]);
  const fifo = await call('GET', `/sessions/${id}`);
  assert.equal(fifo.viewError?.code, 'INDEX_UNREADABLE');

  // The split index's own shared index replaced by a symlink: no regular one is left to make it whole.
  fs.rmSync(index);
  fs.renameSync(`${index}.real`, index);
  const shared = fs.readdirSync(gitDir).find((n) => /^sharedindex\.[0-9a-f]{40}$/.test(n));
  fs.rmSync(path.join(gitDir, shared));
  fs.symlinkSync(secret, path.join(gitDir, shared));
  const orphan = await call('GET', `/sessions/${id}`);
  assert.equal(orphan.viewError?.code, 'INDEX_UNREADABLE');
  const res = await fetch(`${base}/sessions/${id}/diff?view=round`);
  const body = await res.json();
  assert.deepEqual([res.status, body.code], [409, 'INDEX_UNREADABLE']);
  for (const reason of [orphan.viewError.reason, body.reason]) assert.ok(!reason.includes(tmp) && !reason.includes('ct-index-'), reason);
  assert.deepEqual(fs.readdirSync(tmp), []);
});

/** Every proposal-flow read and write of a session in review, over REST and MCP in both formats. */
async function reviewAll(id) {
  for (const format of ['json', 'text']) {
    await mcp('get_session', { session: id }, worker(), format);
    await mcp('get_round', { session: id }, worker(), format);
    await mcp('get_round', { session: id, round: 1 }, conductor(), format);
    await mcp('update_spec', { session: id, spec: `${SPEC}\n${format}\n`, base: (await call('GET', `/sessions/${id}`)).spec.version }, conductor(), format);
  }
  await call('PUT', `/sessions/${id}/spec`, { text: `${SPEC}\nhuman\n`, base: (await call('GET', `/sessions/${id}`)).spec.version, note: 'mine' });
  await call('GET', `/sessions/${id}/spec/1`);
  await call('GET', `/sessions/${id}/spec/2`);
  for (const verdict of ['approved', 'rejected', null]) for (const pid of ['p1', 'p2', 'p3']) await call('PUT', `/sessions/${id}/proposals/${pid}/verdict`, { verdict });
  // Accepts read the working tree to refuse a lost proposal; get_round then splits the accepted patches.
  const hunks = (await call('GET', `/sessions/${id}`)).proposals.find((p) => p.id === 'p1').hunks.map((h) => h.id);
  for (const accepted of [true, false]) {
    await call('PUT', `/sessions/${id}/proposals/p1/accepted`, { hunks, accepted });
    for (const format of ['json', 'text']) await mcp('get_round', { session: id }, worker(), format);
  }
}

/**
 * Every thread write and read of a session: a thread of each anchor kind opened by the human, replies by the human and,
 * in both formats, the worker and the conductor, resolve and reopen; then the reads that follow them.
 */
async function threadsAll(id, file) {
  const spec = (await call('GET', `/sessions/${id}`)).spec.version;
  const anchors = [{ kind: 'lines', file, startLine: 1, endLine: 2 }, { kind: 'spec', version: spec, startLine: 1 }, { kind: 'proposal', proposalId: 'p1' }, { kind: 'session' }];
  const ids = [];
  for (const anchor of anchors) ids.push((await call('POST', `/sessions/${id}/threads`, { anchor, body: `on ${anchor.kind}` })).thread.id);
  for (const tid of ids) {
    await call('POST', `/sessions/${id}/threads/${tid}/messages`, { body: 'and' });
    for (const format of ['json', 'text']) {
      await mcp('reply', { session: id, thread: tid, body: `worker ${format}` }, worker(), format);
      await mcp('reply', { session: id, thread: tid, body: `conductor ${format}` }, conductor(), format);
    }
    await call('PATCH', `/sessions/${id}/threads/${tid}`, { status: 'resolved' });
    await call('PATCH', `/sessions/${id}/threads/${tid}`, { status: 'open' });
  }
  for (const format of ['json', 'text']) await mcp('get_round', { session: id }, worker(), format);
  return ids;
}

test('proposing, readying and reviewing a round, with the user editing inside a region and outside every one, leave the checkout, git and TMPDIR untouched', async () => {
  // Invariant: the round tools and the routes the review uses only read the working tree, its index and git, whatever the user did to the files.
  w = await world();
  dirty(w.wt);
  const commit = w.wt.git('rev-parse', 'HEAD');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ro-tmp-'));
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  w.cc.state.execEnv = { TMPDIR: tmp };
  const roots = [w.repo.dir, w.wt.dir];
  const sig = () => roots.map(treeSig);
  const before = sig();

  // Two sessions in turn on the same draft: one proposes and readies in json, the other in text.
  const ids = [];
  for (const format of ['json', 'text']) {
    const opened = await mcp('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor(), 'json');
    const id = opened.structured.session.id;
    ids.push(id);
    const { views } = (await mcp('get_session', { session: id }, worker(), 'json')).structured;
    const hunks = views.round.files.flatMap((f) => f.hunkIds);
    await mcp('propose', { session: id, proposals: [{ title: 'one', why: 'w', hunks: hunks.slice(0, 1) }] }, worker(), format);
    await mcp('get_round', { session: id }, worker(), format);
    await mcp('propose', { session: id, proposals: hunks.map((h, i) => ({ title: `p${i}`, why: 'w', hunks: [h] })) }, worker(), format);
    await mcp('ready_round', { session: id }, worker(), format);
    assert.deepEqual(sig(), before, `${format}: proposing and readying`);
    if (format === 'json') await mcp('close_session', { session: id, outcome: 'abandoned' }, conductor(), 'json');
  }
  const id = ids[1];

  // The user, in their editor: inside the a.js region and a file of their own.
  w.wt.write('a.js', editLines({ 2: 'two', 12: 'TWELVE', 13: 'thirteen' }));
  w.wt.write('mine.txt', 'mine\n');
  const edited = sig();
  const detail = await call('GET', `/sessions/${id}`);
  assert.ok(detail.proposals.some((p) => p.edited), 'a proposal is edited');
  assert.ok(detail.userChanges.some((u) => u.file === 'mine.txt'), 'the user\'s file is a user change');
  await readAll(id, commit);
  await reviewAll(id);
  assert.deepEqual(sig(), edited);
  assert.deepEqual(fs.readdirSync(tmp), [], 'no private dir left in TMPDIR');
});

test('opening, replying to, resolving and following threads of every kind, while the user moves and rewrites their lines, leave the checkout, git and TMPDIR untouched', async () => {
  // Invariant: threads are store-only: following a line thread through the user's edits (moved, outdated) only reads the
  // working tree, and no thread write or read touches the checkout or git.
  w = await world();
  dirty(w.wt);
  const commit = w.wt.git('rev-parse', 'HEAD');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ro-tmp-'));
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  w.cc.state.execEnv = { TMPDIR: tmp };
  const roots = [w.repo.dir, w.wt.dir];
  const sig = () => roots.map(treeSig);
  const id = (await mcp('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor(), 'json')).structured.session.id;
  const { views } = (await mcp('get_session', { session: id }, worker(), 'json')).structured;
  await mcp('propose', { session: id, proposals: views.round.files.flatMap((f) => f.hunkIds).map((h, i) => ({ title: `p${i}`, why: 'w', hunks: [h] })) }, worker(), 'json');
  await mcp('ready_round', { session: id }, worker(), 'json');
  const before = sig();
  const [onLines] = await threadsAll(id, 'a.js');
  await readAll(id, commit);
  assert.deepEqual(sig(), before, 'threads opened, answered and resolved');

  // The user moves the commented lines down, then rewrites the file: the thread moves, then goes outdated.
  w.wt.write('a.js', `top\n${editLines({ 2: 'two', 12: 'twelve' })}`);
  const moved = sig();
  const d = await call('GET', `/sessions/${id}`);
  assert.equal(d.threads.find((t) => t.id === onLines).anchor.startLine, 2, 'followed');
  await readAll(id, commit);
  await threadsAll(id, 'a.js');
  assert.deepEqual(sig(), moved);
  w.wt.write('a.js', 'all\nnew\n');
  const rewritten = sig();
  assert.ok((await call('GET', `/sessions/${id}`)).threads.find((t) => t.id === onLines).outdated, 'outdated');
  await readAll(id, commit);
  assert.deepEqual(sig(), rewritten);
  assert.deepEqual(fs.readdirSync(tmp), [], 'no private dir left in TMPDIR');
});

test('submitting rounds (a failed send, its re-send check, a re-compose, delivery, a Finish), the worker\'s get_round patches and marks, and History leave the checkout, git and TMPDIR untouched by the plugin', async () => {
  // Invariant: the submission surface writes the store only: around every plugin call (REST and MCP in both formats),
  // between the worker's own git writes, the whole tree is byte- and mtime-identical, and no private dir is left.
  w = await world();
  dirty(w.wt);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-ro-tmp-'));
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  w.cc.state.execEnv = { TMPDIR: tmp };
  const roots = [w.repo.dir, w.wt.dir];
  const sig = () => roots.map(treeSig);
  const still = async (what, fn) => { const before = sig(); const out = await fn(); assert.deepEqual(sig(), before, what); return out; };
  const raw = async (tool, args, caller, format) => (await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool, arguments: args, caller, format }) })).json();
  const apply = (patch, ...args) => execFileSync('git', ['-C', w.wt.dir, 'apply', ...args], { input: patch });
  const roundReads = async (id) => {
    for (const format of ['json', 'text']) {
      await mcp('get_round', { session: id }, worker(), format);
      await mcp('get_round', { session: id, round: 1 }, conductor(), format);
      await mcp('get_session', { session: id }, worker(), format);
    }
  };

  const id = await still('open, propose and ready', async () => {
    const sid = (await mcp('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor(), 'json')).structured.session.id;
    const { views } = (await mcp('get_session', { session: sid }, worker(), 'json')).structured;
    await mcp('propose', { session: sid, proposals: views.round.files.map((f) => ({ title: f.path, why: 'w', hunks: f.hunkIds })) }, worker(), 'json');
    await mcp('ready_round', { session: sid }, worker(), 'text');
    return sid;
  });
  const ids = Object.fromEntries((await call('GET', `/sessions/${id}`)).proposals.map((p) => [p.title, p.id]));
  // The user, in their editor: inside the a.js region and a file of their own.
  w.wt.write('a.js', editLines({ 2: 'two', 12: 'TWELVE', 13: 'thirteen' }));
  w.wt.write('mine.txt', 'mine\n');
  const commit = w.wt.git('rev-parse', 'HEAD');
  await still('verdicts, preview, a failed send, its re-send check, a re-compose and delivery', async () => {
    await call('PUT', `/sessions/${id}/proposals/${ids['a.js']}/verdict`, { verdict: 'approved' });
    await call('PUT', `/sessions/${id}/proposals/${ids['r.txt']}/verdict`, { verdict: 'rejected' });
    const choice = { mode: 'commit', message: 'Twelve', finish: false };
    await call('POST', `/sessions/${id}/submissions/preview`, { choice, note: 'note' });
    const first = (await call('POST', `/sessions/${id}/submissions`, { choice })).submission;
    await call('POST', `/sessions/${id}/submissions/${first.id}/result`, { ok: false, code: 'SEND_FAILED' });
    assert.equal((await call('POST', `/sessions/${id}/submissions/${first.id}/check`, {})).submission.id, first.id); // reads the checkout for the fingerprint
    const second = (await call('POST', `/sessions/${id}/submissions`, { choice })).submission;
    await call('POST', `/sessions/${id}/submissions/${second.id}/result`, { ok: true });
    await readAll(id, commit);
    await call('GET', `/sessions/${id}/rounds/1`);
    await roundReads(id);
  });
  const round = (await mcp('get_round', { session: id }, worker(), 'json')).structured;
  const patch = Object.fromEntries(round.proposals.map((p) => [p.id, p.patch]));
  apply(patch[ids['a.js']], '--cached'); // the worker stages the approved one, the user's edit included
  apply(patch[ids['r.txt']], '-R'); // and reverts the rejected one
  await still('mark_staged', async () => {
    await mcp('mark_staged', { session: id, proposals: [ids['a.js']] }, worker(), 'json');
    await mcp('mark_staged', { session: id, proposals: [ids['a.js']] }, worker(), 'text');
    await roundReads(id);
  });
  w.wt.git('commit', '-q', '-m', 'Twelve');
  const sha = w.wt.git('rev-parse', 'HEAD');
  await still('mark_committed', async () => {
    await mcp('mark_committed', { session: id, sha }, worker(), 'json');
    assert.equal((await raw('mark_committed', { session: id, sha }, worker(), 'text')).code, 'NOTHING_STAGED');
    await readAll(id, sha);
    await call('GET', `/sessions/${id}/rounds/1`);
  });
  // Round 2: the worker drafts a file and proposes it with the user's own change.
  w.wt.write('d.txt', 'd\n');
  await still('round 2 readied, approved and finished; History; close', async () => {
    const { views } = (await mcp('get_session', { session: id }, worker(), 'json')).structured;
    const made = (await mcp('propose', { session: id, proposals: views.round.files.map((f) => ({ title: f.path, why: 'w', hunks: f.hunkIds })) }, worker(), 'json')).structured;
    await mcp('ready_round', { session: id }, worker(), 'json');
    for (const p of made.proposals) await call('PUT', `/sessions/${id}/proposals/${p.id}/verdict`, { verdict: 'approved' });
    const choice = { mode: 'commit', message: null, finish: true };
    await call('POST', `/sessions/${id}/submissions/preview`, { choice });
    const sub = (await call('POST', `/sessions/${id}/submissions`, { choice })).submission;
    await call('POST', `/sessions/${id}/submissions/${sub.id}/result`, { ok: true });
    assert.equal((await call('GET', `/sessions/${id}`)).session.status, 'finishing');
    await call('GET', `/sessions/${id}/rounds/2`);
    await roundReads(id);
    await mcp('close_session', { session: id, outcome: 'landed' }, conductor(), 'text');
  });
  assert.deepEqual(fs.readdirSync(tmp), [], 'no private dir left in TMPDIR');
});
