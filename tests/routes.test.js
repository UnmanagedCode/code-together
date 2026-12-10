import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { world, conductor, SPEC } from './_world.js';
import { world40, reviewRound, threeHunkRound, a40 } from './_pair.js';
import { openSession } from '../src/sessions.js';
import { start, CSP } from '../server.js';
import { MAX_BODY_BYTES } from '../src/routes.js';
import { MAX_SPEC_CHARS } from '../src/spec.js';

let server;
let base;
let dist;
let w;
before(async () => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-routes-dist-'));
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html>');
  server = await start({ port: 0, distDir: dist });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(dist, { recursive: true, force: true });
});
afterEach(() => { w?.cleanup(); w = null; });

test('a refusal maps to its HTTP status with {ok:false, code, reason}', async () => {
  w = await world();
  const id = (await openSession({ project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor())).session.id;
  const get = async (p) => { const res = await fetch(base + p); return [res.status, (await res.json()).code]; };
  assert.deepEqual(await get('/api/sessions/s-0000000000'), [404, 'SESSION_UNKNOWN']);
  assert.deepEqual(await get(`/api/sessions/${id}/diff?view=round&path=nope.js`), [404, 'FILE_NOT_IN_VIEW']);
  assert.deepEqual(await get(`/api/sessions/${id}/diff?view=round&view=staged`), [400, 'INVALID_ARGUMENT']);
  assert.deepEqual(await get('/api/sessions?status=closed'), [400, 'INVALID_ARGUMENT']);
  assert.deepEqual(await get('/api/nope'), [404, undefined]);
});

test('a mutating request that is not JSON is refused 415 before it runs', async () => {
  const res = await fetch(`${base}/api/mcp`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  assert.deepEqual([res.status, (await res.json()).code], [415, 'UNSUPPORTED_MEDIA_TYPE']);
});

test('the event stream announces every session write as `event: session` with its id and rev', async () => {
  w = await world();
  const got = await new Promise((resolve, reject) => {
    const req = http.get(`${base}/api/events`, (res) => {
      let buf = '';
      res.on('data', (c) => {
        buf += c;
        if (buf.includes(': connected')) openSession({ project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor()).catch(reject);
        const m = buf.match(/event: session\ndata: (.*)\n\n/);
        if (m) { req.destroy(); resolve(JSON.parse(m[1])); }
      });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
  });
  assert.match(got.id, /^s-[0-9a-f]{10}$/);
  assert.equal(got.rev, 1);
});

test('the UI is served with the CSP; /health answers', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.headers.get('content-security-policy'), CSP);
  assert.deepEqual(await (await fetch(`${base}/health`)).json(), { ok: true });
});

test('an unbuilt UI answers its entry pages 503 and every other path 404', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-routes-empty-'));
  const s = await start({ port: 0, distDir: empty });
  try {
    const at = `http://127.0.0.1:${s.address().port}`;
    assert.equal((await fetch(`${at}/`)).status, 503);
    assert.equal((await fetch(`${at}/pluginBridge.js`)).status, 404);
    assert.equal((await fetch(`${at}/health`)).status, 200);
  } finally {
    s.close();
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('the human\'s writes: the spec (SPEC_CONFLICT 409 with the version) and a verdict (PROPOSAL_UNKNOWN 404, a missing verdict 400); spec versions read back', async () => {
  w = await world();
  const id = (await openSession({ project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor())).session.id;
  const send = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return [res.status, await res.json()];
  };
  const [status, put] = await send('PUT', `/api/sessions/${id}/spec`, { text: `${SPEC}x\n`, base: 1 });
  assert.deepEqual([status, put.spec.version], [200, 2]);
  const [conflict, body] = await send('PUT', `/api/sessions/${id}/spec`, { text: `${SPEC}y\n`, base: 1 });
  assert.deepEqual([conflict, body.code, body.version], [409, 'SPEC_CONFLICT', 2]);
  const v2 = await (await fetch(`${base}/api/sessions/${id}/spec/2`)).json();
  assert.deepEqual([v2.spec.version, v2.spec.by], [2, { kind: 'human' }]);
  assert.deepEqual((await send('PUT', `/api/sessions/${id}/proposals/p1/verdict`, { verdict: 'approved' }))[1].code, 'PROPOSAL_UNKNOWN');
  assert.deepEqual((await send('PUT', `/api/sessions/${id}/proposals/p1/verdict`, {}))[0], 400);
  const res = await fetch(`${base}/api/sessions/${id}/spec`, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'x' });
  assert.equal(res.status, 415);
});

test('a body as large as the documented field limits is accepted; one over MAX_BODY_BYTES is refused 413 BODY_TOO_LARGE', async () => {
  // Invariant: the JSON body limit never refuses a payload the field limits allow (a MAX_SPEC_CHARS spec of 3-byte
  // characters), and an oversized body answers the documented refusal, not INTERNAL.
  w = await world();
  const id = (await openSession({ project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor())).session.id;
  const put = (body) => fetch(`${base}/api/sessions/${id}/spec`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body });
  const full = await put(JSON.stringify({ text: '€'.repeat(MAX_SPEC_CHARS), base: 1 }));
  assert.deepEqual([full.status, (await full.json()).spec.version], [200, 2]);
  const over = await put(JSON.stringify({ text: 'x'.repeat(MAX_BODY_BYTES), base: 2 }));
  assert.deepEqual([over.status, (await over.json()).code], [413, 'BODY_TOO_LARGE']);
});

test('the thread routes: open, reply and resolve as the human; refusals map to their statuses', async () => {
  // Invariant: POST …/threads, POST …/threads/:tid/messages and PATCH …/threads/:tid are the human's thread writes over
  // REST, answering {ok, thread}; each refuses with its code's HTTP status and needs a JSON body.
  w = await world();
  w.wt.write('b.js', 'x\ny\n');
  const id = (await openSession({ project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor())).session.id;
  const send = async (method, p, body, type = 'application/json') => {
    const res = await fetch(`${base}/api/sessions/${id}${p}`, { method, headers: { 'content-type': type }, body: JSON.stringify(body) });
    return [res.status, await res.json()];
  };
  const [made, opened] = await send('POST', '/threads', { anchor: { kind: 'lines', file: 'b.js', startLine: 2 }, body: 'y?' });
  assert.deepEqual([made, opened.thread.id, opened.thread.quote], [200, 't1', ['y']]);
  const [replied, r] = await send('POST', '/threads/t1/messages', { body: 'more' });
  assert.deepEqual([replied, r.thread.messages.map((m) => m.author.kind)], [200, ['human', 'human']]);
  const [patched, p] = await send('PATCH', '/threads/t1', { status: 'resolved' });
  assert.deepEqual([patched, p.thread.status], [200, 'resolved']);
  const code = async (...a) => { const [status, body] = await send(...a); return [status, body.code]; };
  assert.deepEqual(await code('POST', '/threads', { anchor: { kind: 'lines', file: 'nope.js', startLine: 1 }, body: 'x' }), [404, 'FILE_NOT_IN_VIEW']);
  assert.deepEqual(await code('POST', '/threads', { anchor: { kind: 'spec', version: 3, startLine: 1 }, body: 'x' }), [409, 'SPEC_CONFLICT']);
  assert.deepEqual(await code('POST', '/threads/t9/messages', { body: 'x' }), [404, 'THREAD_UNKNOWN']);
  assert.deepEqual(await code('PATCH', '/threads/t1', { status: 'gone' }), [400, 'INVALID_ARGUMENT']);
  assert.deepEqual(await code('PATCH', '/threads/t1', { status: 'open' }, 'text/plain'), [415, 'UNSUPPORTED_MEDIA_TYPE']);
  const [, after] = await send('GET', '', undefined);
  assert.deepEqual(after.threads.map((t) => [t.id, t.status, t.messages.length]), [['t1', 'resolved', 2]]);
});

test('the submission routes: preview, compose and the bridge result as the human, and a submitted round\'s history; refusals map to their statuses', async () => {
  // Invariant: POST …/submissions/preview, POST …/submissions, POST …/submissions/:sid/check, POST …/submissions/:sid/result
  // and GET …/rounds/:n are the UI's submission surface, answering {ok, recap | submission | round…} and refusing with each
  // code's HTTP status.
  w = await world();
  world40(w);
  const id = (await openSession({ project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor())).session.id;
  const send = async (method, p, body, type = 'application/json') => {
    const res = await fetch(`${base}/api/sessions/${id}${p}`, { method, headers: { 'content-type': type }, body: body === undefined ? undefined : JSON.stringify(body) });
    return [res.status, await res.json()];
  };
  const code = async (...a) => { const [status, body] = await send(...a); return [status, body.code]; };
  const choice = { mode: 'continue', message: null, finish: false };
  assert.deepEqual(await code('POST', '/submissions', { choice }), [409, 'ROUND_NOT_IN_REVIEW']);
  await reviewRound(w, id);
  await send('PUT', '/proposals/p1/verdict', { verdict: 'approved' });
  assert.deepEqual(await code('POST', '/submissions/preview', { choice: { mode: 'continue', finish: true } }), [200, undefined], 'a preview lists blockers, it does not refuse them');
  const [ps, preview] = await send('POST', '/submissions/preview', { choice });
  assert.deepEqual([ps, preview.recap.counts.approved, typeof preview.recap.prompt, preview.recap.noteId], [200, 1, 'object', 't1']);
  assert.deepEqual(await code('POST', '/submissions', { choice: { mode: 'continue', finish: true } }), [409, 'FINISH_NEEDS_COMMIT']);
  assert.deepEqual(await code('POST', '/submissions', { choice: 'x' }), [400, 'INVALID_ARGUMENT']);
  assert.deepEqual(await code('POST', '/submissions', { choice }, 'text/plain'), [415, 'UNSUPPORTED_MEDIA_TYPE']);
  const [cs, composed] = await send('POST', '/submissions', { choice });
  assert.deepEqual([cs, composed.submission.status], [200, 'pending']);
  const sid = composed.submission.id;
  assert.deepEqual(await code('POST', `/submissions/${sid}/check`, {}), [200, undefined]);
  w.wt.write('a.js', a40({ 10: 'ten', 12: 'more', 30: 'thirty' }));
  assert.deepEqual(await code('POST', `/submissions/${sid}/check`, {}), [409, 'ROUND_MOVED']);
  assert.deepEqual(await code('POST', '/submissions/s9/check', {}), [404, 'SUBMISSION_UNKNOWN']);
  assert.deepEqual(await code('POST', `/submissions/${sid}/result`, { ok: false, code: 'WHAT' }), [400, 'INVALID_ARGUMENT']);
  assert.deepEqual(await code('POST', '/submissions/s9/result', { ok: true }), [404, 'SUBMISSION_UNKNOWN']);
  assert.deepEqual(await code('GET', '/rounds/1'), [404, 'ROUND_UNKNOWN']);
  const [rs, recorded] = await send('POST', `/submissions/${sid}/result`, { ok: true });
  assert.deepEqual([rs, recorded.submission.status], [200, 'delivered']);
  assert.deepEqual(await code('POST', `/submissions/${sid}/result`, { ok: true }), [409, 'SUBMISSION_NOT_PENDING']);
  const [hs, history] = await send('GET', '/rounds/1');
  assert.deepEqual([hs, history.round.state, history.proposals.map((p) => p.state), history.submission.id], [200, 'submitted', ['approved', 'proposed', 'proposed', 'proposed'], sid]);
  const [, detail] = await send('GET', '');
  assert.deepEqual([detail.rounds.map((r) => r.state), detail.submissions.map((s) => s.status)], [['submitted', 'drafting'], ['delivered']]);
});

test('the accepted route takes {hunks, accepted} as the human and answers the proposal\'s verdict and accepts; a malformed body is 400, an unknown hunk 404', async () => {
  // Invariant: PUT …/accepted is setAccepted over HTTP: its body fields reach it as sent, its refusals map to their statuses.
  w = await world();
  world40(w);
  const id = (await openSession({ project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor())).session.id;
  const h = await threeHunkRound(w, id);
  const put = async (body) => {
    const res = await fetch(`${base}/api/sessions/${id}/proposals/p1/accepted`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return [res.status, await res.json()];
  };
  assert.deepEqual(await put({ hunks: [h['a.js'][1]], accepted: true }), [200, { ok: true, proposal: { id: 'p1', verdict: null, accepted: [h['a.js'][1]] } }]);
  assert.deepEqual((await put({ hunks: [h['a.js'][1]], accepted: false }))[1].proposal.accepted, []);
  assert.deepEqual((await put({ hunks: [h['a.js'][1]] }))[0], 400);
  assert.deepEqual((await put({}))[0], 400);
  const [status, body] = await put({ hunks: ['nope'], accepted: true });
  assert.deepEqual([status, body.code, body.hunks], [404, 'HUNK_UNKNOWN', ['nope']]);
});
