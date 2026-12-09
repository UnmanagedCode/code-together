// Threads: the human opens them on working-tree lines, the spec, a proposal or the session; the worker and the conductor
// reply; only the human resolves or reopens; line threads follow the working tree and spec threads the spec, going
// outdated (never deleted) when their lines cannot be found.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { world, conductor, worker, editLines, SPEC } from './_world.js';
import { lines } from './_git.js';
import { mcp, ok, openPair, reviewRound, world40, a40 } from './_pair.js';
import { HUMAN } from '../src/actors.js';
import { getSession } from '../src/detail.js';
import { updateSpec } from '../src/spec.js';
import { MAX_BODY_CHARS, reply, roundThreads, setThreadStatus, startThread } from '../src/threads.js';
import * as store from '../src/core/store.js';

let w;
afterEach(() => { w?.cleanup(); w = null; });

const human = () => HUMAN;
const detail = async (id) => {
  const d = await getSession(id);
  assert.equal(d.ok, true, JSON.stringify(d));
  return d;
};
const threadOf = async (id, tid) => (await detail(id)).threads.find((t) => t.id === tid);
const start = async (id, anchor, body = 'Why this?') => {
  const res = await startThread(id, { anchor, body });
  assert.equal(res.ok, true, JSON.stringify(res));
  return res.thread;
};

test('the human opens a thread on each anchor kind; each is open, by the human, with its first message and its place', async () => {
  // Invariant: lines (working-tree lines of a Round or Whole file), spec (lines of the current version), proposal and
  // session anchors are stored as the API shows them; ids count up per session; the summary counts the open threads.
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  const lines1 = await start(id, { kind: 'lines', file: 'a.js', startLine: 9, endLine: 11 });
  assert.deepEqual([lines1.id, lines1.status, lines1.outdated, lines1.openedBy], ['t1', 'open', null, { kind: 'human' }]);
  assert.deepEqual(lines1.anchor, { kind: 'lines', file: 'a.js', startLine: 9, endLine: 11, round: 1, linesHash: lines1.anchor.linesHash, drifted: false });
  assert.deepEqual(lines1.quote, ['l9', 'ten', 'l11']);
  assert.deepEqual(lines1.messages.map((m) => [m.author, m.body, m.round]), [[{ kind: 'human' }, 'Why this?', 1]]);
  const spec = await start(id, { kind: 'spec', version: 1, startLine: 3 });
  assert.deepEqual([spec.anchor.kind, spec.anchor.version, spec.anchor.startLine, spec.anchor.endLine, spec.quote], ['spec', 1, 3, 3, ['- `--port` must be an integer in 1..65535']]);
  const onP = await start(id, { kind: 'proposal', proposalId: 'p2' });
  assert.deepEqual([onP.anchor, onP.quote], [{ kind: 'proposal', proposalId: 'p2' }, null]);
  const whole = await start(id, { kind: 'session' }, 'Overall fine');
  assert.deepEqual([whole.id, whole.anchor], ['t4', { kind: 'session' }]);
  const d = await detail(id);
  assert.deepEqual(d.threads.map((t) => t.id), ['t1', 't2', 't3', 't4']);
  assert.deepEqual(d.session.counts.threads, { open: 4, resolved: 0, outdated: 0 });
  assert.deepEqual(d.proposals.map((p) => [p.id, p.commented]), [['p1', false], ['p2', true], ['p3', false], ['p4', false]]);
});

test('a lines thread needs a working-tree file of Round or Whole worktree with those lines; bad anchors and bodies are refused', async () => {
  // Invariant: the anchor is checked before anything is written: FILE_NOT_IN_VIEW (not listed, or deleted), BINARY_FILE,
  // INVALID_ARGUMENT (range, kind, keys), SPEC_CONFLICT (an old spec version), PROPOSAL_UNKNOWN, BODY_TOO_LARGE.
  w = await world();
  w.wt.commit({ 'c.js': lines(5, 'c'), 'gone.js': 'g\n' }, 'branch commit');
  w.wt.write('bin.dat', Buffer.from([0, 1, 2, 0, 255]));
  w.wt.remove('gone.js');
  w.wt.write('b.js', lines(10, 'b').replace('b5\n', 'five\n'));
  const id = await openPair();
  await updateSpec(id, { text: `${SPEC}v2\n`, base: 1 }, human);
  const refused = async (anchor, code, body = 'x') => {
    const res = await startThread(id, { anchor, body });
    assert.equal(res.code, code, `${JSON.stringify(anchor)}: ${JSON.stringify(res)}`);
    return res;
  };
  await refused({ kind: 'lines', file: 'a.js', startLine: 1 }, 'FILE_NOT_IN_VIEW'); // unchanged: in no view
  await refused({ kind: 'lines', file: 'gone.js', startLine: 1 }, 'FILE_NOT_IN_VIEW'); // deleted
  await refused({ kind: 'lines', file: 'bin.dat', startLine: 1 }, 'BINARY_FILE');
  await refused({ kind: 'lines', file: 'b.js', startLine: 11 }, 'INVALID_ARGUMENT');
  await refused({ kind: 'lines', file: 'b.js', startLine: 4, endLine: 3 }, 'INVALID_ARGUMENT');
  await refused({ kind: 'lines', file: 'b.js', startLine: 1, side: 'old' }, 'INVALID_ARGUMENT');
  await refused({ kind: 'lines', startLine: 1 }, 'INVALID_ARGUMENT');
  await refused({ kind: 'file', file: 'b.js' }, 'INVALID_ARGUMENT');
  await refused(null, 'INVALID_ARGUMENT');
  assert.deepEqual((await refused({ kind: 'spec', version: 1, startLine: 1 }, 'SPEC_CONFLICT')).version, 2);
  await refused({ kind: 'spec', version: 2, startLine: 99 }, 'INVALID_ARGUMENT');
  await refused({ kind: 'proposal', proposalId: 'p9' }, 'PROPOSAL_UNKNOWN');
  await refused({ kind: 'session' }, 'INVALID_ARGUMENT', '   ');
  await refused({ kind: 'session' }, 'BODY_TOO_LARGE', 'x'.repeat(MAX_BODY_CHARS + 1));
  assert.equal(store.read(id).threads.length, 0, 'nothing was written');
  assert.equal((await start(id, { kind: 'lines', file: 'c.js', startLine: 2, endLine: 5 })).anchor.file, 'c.js', 'a Whole worktree file (committed on the branch)');
  assert.equal((await start(id, { kind: 'lines', file: 'b.js', startLine: 5 })).quote[0], 'five', 'a Round file');
});

test('the worker and the conductor reply; another agent may not; replies carry author and round and bump the change counter', async () => {
  // Invariant: `reply` is the session's agents' (NOT_SESSION_AGENT, CALLER_UNKNOWN otherwise); the human replies over REST.
  w = await world();
  w.wt.write('b.js', 'x\n');
  const id = await openPair();
  const t = await start(id, { kind: 'session' }, 'Question');
  const seq = store.read(id).seq;
  const byWorker = await ok('reply', { session: id, thread: t.id, body: 'Answer' }, worker());
  assert.deepEqual(byWorker.thread.messages.at(-1).author, { kind: 'session', sessionId: 'w1', role: 'worker' });
  const byConductor = await ok('reply', { session: id, thread: t.id, body: 'Noted' }, conductor('c9'));
  assert.deepEqual(byConductor.thread.messages.at(-1).author, { kind: 'session', sessionId: 'c9', role: 'conductor' });
  assert.equal((await mcp('reply', { session: id, thread: t.id, body: 'x' }, worker('w2'))).code, 'NOT_SESSION_AGENT');
  assert.equal((await mcp('reply', { session: id, thread: t.id, body: 'x' }, undefined)).code, 'CALLER_UNKNOWN');
  assert.equal((await mcp('reply', { session: id, thread: 't9', body: 'x' }, worker())).code, 'THREAD_UNKNOWN');
  assert.equal((await mcp('reply', { session: id, thread: t.id, body: 'x'.repeat(MAX_BODY_CHARS + 1) }, worker())).code, 'BODY_TOO_LARGE');
  const mine = await reply(id, t.id, { body: 'Thanks' }, human);
  assert.deepEqual(mine.thread.messages.map((m) => [m.author.kind, m.body, m.round]), [['human', 'Question', 1], ['session', 'Answer', 1], ['session', 'Noted', 1], ['human', 'Thanks', 1]]);
  const stored = store.read(id);
  assert.deepEqual([stored.seq, stored.humanSeq, stored.agentSeq], [seq + 3, seq + 3, seq + 2]);
  assert.deepEqual(stored.threads[0].messages.map((m) => m.id), ['m' + (seq), 'm' + (seq + 1), 'm' + (seq + 2), 'm' + (seq + 3)]);
});

test('only the human resolves and reopens; the same status writes nothing; a closed session refuses every thread write', async () => {
  // Invariant: status changes are REST (human) only, recorded with their seq; SESSION_CLOSED stops opening, replying and status.
  w = await world();
  w.wt.write('b.js', 'x\n');
  const id = await openPair();
  const t = await start(id, { kind: 'session' });
  const resolved = await setThreadStatus(id, t.id, { status: 'resolved' });
  assert.equal(resolved.thread.status, 'resolved');
  const rev = store.read(id).rev;
  await setThreadStatus(id, t.id, { status: 'resolved' });
  assert.equal(store.read(id).rev, rev, 'no write');
  assert.equal(store.read(id).threads[0].statusSeq, store.read(id).seq);
  assert.equal((await setThreadStatus(id, t.id, { status: 'closed' })).code, 'INVALID_ARGUMENT');
  assert.equal((await setThreadStatus(id, 't9', { status: 'open' })).code, 'THREAD_UNKNOWN');
  assert.equal((await detail(id)).session.counts.threads.resolved, 1);
  assert.equal((await setThreadStatus(id, t.id, { status: 'open' })).thread.status, 'open');
  await ok('close_session', { session: id, outcome: 'abandoned' }, conductor());
  assert.equal((await startThread(id, { anchor: { kind: 'session' }, body: 'x' })).code, 'SESSION_CLOSED');
  assert.equal((await mcp('reply', { session: id, thread: t.id, body: 'x' }, worker())).code, 'SESSION_CLOSED');
  assert.equal((await setThreadStatus(id, t.id, { status: 'resolved' })).code, 'SESSION_CLOSED');
});

test('a line thread follows its lines through the user\'s edits; a read persists the move once; lines rewritten make it outdated, never deleted', async () => {
  // Invariant: every snapshot follows line threads on the working tree. A read that moved one writes that move (and only
  // once: the next read finds it in place); one whose lines and context are gone gets `outdated` with its last place and
  // lines, keeps its status, and is not followed again even when the lines come back.
  w = await world();
  w.wt.write('a.js', editLines({ 10: 'ten' }));
  const id = await openPair();
  const t = await start(id, { kind: 'lines', file: 'a.js', startLine: 10, endLine: 11 });
  w.wt.write('a.js', `added 1\nadded 2\n${editLines({ 10: 'ten' })}`);
  const moved = await threadOf(id, t.id);
  assert.deepEqual([moved.anchor.startLine, moved.anchor.endLine, moved.outdated, moved.quote], [12, 13, null, ['ten', 'l11']]);
  assert.equal(store.read(id).threads[0].anchor.startLine, 12, 'the read persisted the move');
  const rev = store.read(id).rev;
  await detail(id);
  await ok('get_round', { session: id }, worker());
  assert.equal(store.read(id).rev, rev, 'reads finding it in place write nothing');

  w.wt.write('a.js', lines(30, 'rewritten '));
  const gone = await threadOf(id, t.id);
  assert.deepEqual([gone.status, gone.outdated.round, gone.anchor.startLine, gone.quote], ['open', 1, 12, ['ten', 'l11']]);
  w.wt.write('a.js', editLines({ 10: 'ten' }));
  const back = await threadOf(id, t.id);
  assert.deepEqual([back.anchor.startLine, Boolean(back.outdated)], [12, true], 'an outdated thread stays where it last was');
  assert.deepEqual((await detail(id)).session.counts.threads, { open: 1, resolved: 0, outdated: 1 });
});

test('a line thread follows its file outside every diff, and goes outdated when the file is deleted', async () => {
  // Invariant: a lines anchor follows the working-tree file whether or not any view lists it; a file gone outdates it.
  w = await world();
  w.wt.write('a.js', editLines({ 10: 'ten' }));
  const id = await openPair();
  const t = await start(id, { kind: 'lines', file: 'a.js', startLine: 3, endLine: 4 });
  w.wt.write('a.js', `top\n${lines(20)}`); // a.js changed elsewhere, l3..l4 one line down
  assert.equal((await threadOf(id, t.id)).anchor.startLine, 4);
  w.wt.write('a.js', lines(20)); // back to the base: in no view
  const quiet = await detail(id);
  assert.equal(quiet.views.whole.files.some((f) => f.path === 'a.js'), false);
  assert.deepEqual([quiet.threads[0].anchor.startLine, quiet.threads[0].outdated], [3, null]);
  w.wt.remove('a.js');
  assert.equal((await threadOf(id, t.id)).outdated.round, 1);
});

test('spec threads follow every new spec version, by the human or an agent, and go outdated when their lines are gone', async () => {
  // Invariant: `update_spec` and the spec PUT follow spec threads to the new version (`version` names it), else outdate them.
  w = await world();
  w.wt.write('b.js', 'x\n');
  const id = await openPair();
  const t = await start(id, { kind: 'spec', version: 1, startLine: 4 }); // "- everything else stays"
  await ok('update_spec', { session: id, spec: `# Validate the port\n\nWhy: users pass junk.\n\n${SPEC.split('\n').slice(2).join('\n')}`, base: 1 }, conductor());
  const moved = await threadOf(id, t.id);
  assert.deepEqual([moved.anchor.version, moved.anchor.startLine, moved.quote], [2, 6, ['- everything else stays']]);
  await updateSpec(id, { text: '# Something else entirely\n', base: 2 }, human);
  const gone = await threadOf(id, t.id);
  assert.deepEqual([gone.outdated.round, gone.anchor.version, gone.quote], [1, 2, ['- everything else stays']]);
});

test('get_round names each proposal\'s threads and lists the round\'s: open ones and ones written in it', async () => {
  // Invariant: a proposal's `threads` are those anchored on it (`commented` when one is open); the round's `threads` are
  // every open thread and every one with a message in that round, with their messages and quotes.
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  const onP1 = await start(id, { kind: 'proposal', proposalId: 'p1' }, 'Rename it');
  const resolved = await start(id, { kind: 'proposal', proposalId: 'p2' }, 'Fine');
  await setThreadStatus(id, resolved.id, { status: 'resolved' });
  const round = await ok('get_round', { session: id }, worker());
  const p = Object.fromEntries(round.proposals.map((x) => [x.id, x]));
  assert.deepEqual([p.p1.threads, p.p1.commented, p.p2.threads, p.p2.commented, p.p3.threads], [[onP1.id], true, [resolved.id], false, []]);
  assert.deepEqual(round.threads.map((x) => [x.id, x.status, x.messages[0].body]), [[onP1.id, 'open', 'Rename it'], [resolved.id, 'resolved', 'Fine']]);
  const text = (await mcp('get_round', { session: id }, worker(), 'text')).text;
  assert.match(text, /^ {2}p1 "Ten" · proposed · commented · hunks /m);
  assert.match(text, /^\[t1\] proposal p1 · open\n {2}the user \(round 1\):\n {4}Rename it$/m);
});

test('a round\'s threads are every open thread, whatever round it was written in, and every one with a message in that round', () => {
  // Invariant (`roundThreads`, which get_round and the next round's relay read): a thread still open belongs to every
  // round, even with no message in it; a resolved one belongs only to the rounds it has a message in.
  const t = (id, status, rounds) => ({ id, status, messages: rounds.map((round) => ({ round })) });
  const session = { threads: [t('t1', 'open', [1]), t('t2', 'resolved', [1]), t('t3', 'resolved', [1, 2]), t('t4', 'open', [2])] };
  assert.deepEqual(roundThreads(session, 2).map((x) => x.id), ['t1', 't3', 't4']);
  assert.deepEqual(roundThreads(session, 3).map((x) => x.id), ['t1', 't4']);
  assert.deepEqual(roundThreads(session, 1).map((x) => x.id), ['t1', 't2', 't3', 't4']);
});

test('a reply and a status change answer the thread where its lines are now, persisting the follow', async () => {
  // Invariant: the write path follows line threads before it answers, so `reply` (MCP and REST) and the status PATCH
  // report the thread's current place (moved, or outdated) and store it in the same write.
  w = await world();
  w.wt.write('a.js', editLines({ 10: 'ten' }));
  const id = await openPair();
  const t = await start(id, { kind: 'lines', file: 'a.js', startLine: 10, endLine: 11 });
  w.wt.write('a.js', `added\n${editLines({ 10: 'ten' })}`);
  const replied = await reply(id, t.id, { body: 'moved?' }, human);
  assert.deepEqual([replied.ok, replied.thread.anchor.startLine, replied.thread.outdated], [true, 11, null]);
  assert.equal(store.read(id).threads[0].anchor.startLine, 11, 'the reply stored the follow');
  w.wt.write('a.js', lines(30, 'rewritten '));
  const resolved = await setThreadStatus(id, t.id, { status: 'resolved' });
  assert.deepEqual([resolved.thread.status, resolved.thread.outdated?.round, resolved.thread.anchor.startLine], ['resolved', 1, 11]);
  assert.equal(store.read(id).threads[0].outdated?.round, 1, 'the status change stored the outdating');
  const agent = await ok('reply', { session: id, thread: t.id, body: 'noted' }, worker());
  assert.equal(agent.thread.outdated.round, 1);
});

test('a reply and a status change never fail because the worktree can\'t be read: they answer the stored place', async () => {
  // Invariant: following on the write path is best effort. With the checkout gone (CHECKOUT_GONE) a reply and a
  // status flip still succeed and are stored, answering the thread's last stored place; nothing is outdated by it.
  w = await world();
  w.wt.write('a.js', editLines({ 10: 'ten' }));
  const id = await openPair();
  const t = await start(id, { kind: 'lines', file: 'a.js', startLine: 10, endLine: 11 });
  w.cc.state.worktrees.app = [];
  const replied = await reply(id, t.id, { body: 'still there?' }, human);
  assert.deepEqual([replied.ok, replied.thread.anchor.startLine, replied.thread.outdated, replied.thread.messages.length], [true, 10, null, 2]);
  const resolved = await setThreadStatus(id, t.id, { status: 'resolved' });
  assert.deepEqual([resolved.ok, resolved.thread.status, resolved.thread.anchor.startLine, resolved.thread.outdated], [true, 'resolved', 10, null]);
  assert.deepEqual([store.read(id).threads[0].status, store.read(id).threads[0].messages.length], ['resolved', 2]);
});

test('a random walk of edits, readings and thread writes never loses a thread', async () => {
  // Invariant: threads are never deleted: the count only grows and every id stays, whatever the working tree does.
  w = await world();
  w.wt.write('a.js', editLines({ 10: 'ten' }));
  const id = await openPair();
  let a = 0x2545f491;
  const r = (n) => { a ^= a << 13; a ^= a >>> 17; a ^= a << 5; return (a >>> 0) % n; };
  const seen = [];
  for (let step = 0; step < 40; step++) {
    const op = r(5);
    if (op === 0) {
      const content = Array.from({ length: 5 + r(25) }, (_, i) => (r(3) ? `l${i + 1}` : `x${r(4)}`));
      w.wt.write('a.js', `${content.join('\n')}\n`);
    } else if (op === 1) {
      const d = await detail(id);
      const f = d.views.whole.files.find((x) => x.path === 'a.js');
      if (f) {
        const n = (await import('node:fs')).readFileSync(`${w.wt.dir}/a.js`, 'utf8').split('\n').length - 1;
        const s = 1 + r(n);
        await start(id, { kind: 'lines', file: 'a.js', startLine: s, endLine: Math.min(n, s + r(3)) }, `step ${step}`);
      }
    } else if (op === 2 && seen.length) {
      await reply(id, seen[r(seen.length)], { body: `reply ${step}` }, human);
    } else {
      await detail(id);
    }
    const ids = store.read(id).threads.map((t) => t.id);
    assert.deepEqual(ids.slice(0, seen.length), seen, `step ${step}: every earlier thread is still there`);
    seen.splice(0, seen.length, ...ids);
  }
  assert.ok(seen.length > 3, `the walk opened threads: ${seen.length}`);
});

test('text replies: reply renders the thread; the summary counts threads', async () => {
  w = await world();
  w.wt.write('a.js', editLines({ 10: 'ten' }));
  const id = await openPair();
  const t = await start(id, { kind: 'lines', file: 'a.js', startLine: 10, endLine: 11 }, 'Is this right?');
  const text = (await mcp('reply', { session: id, thread: t.id, body: 'Yes:\nit is' }, worker(), 'text')).text;
  assert.equal(text, 'replied on t1\n[t1] a.js#L10-L11 · open\n  the user (round 1):\n    Is this right?\n  worker (round 1):\n    Yes:\n    it is');
  w.wt.write('a.js', lines(30, 'z'));
  assert.match((await mcp('get_round', { session: id }, worker(), 'text')).text, /^\[t1\] a\.js#L10-L11 · open · outdated since round 1: its lines can't be found; they were:\n {4}> ten\n {4}> l11$/m);
  assert.match((await mcp('get_session', { session: id }, worker(), 'text')).text, /· threads 1 open, 0 resolved, 1 outdated$/m);
});

test('a lines thread opened in review quotes the working tree as the user left it', async () => {
  // Invariant: a lines anchor is built on the working tree now, the user's own edits included, not on a proposal's draft.
  w = await world();
  world40(w);
  const id = await openPair();
  await reviewRound(w, id);
  w.wt.write('a.js', a40({ 10: 'TEN', 30: 'thirty' }));
  const t = await start(id, { kind: 'lines', file: 'a.js', startLine: 10 });
  assert.deepEqual(t.quote, ['TEN'], 'the user\'s own line, as the working tree has it');
});

test('close_session landed succeeds with a thread still open; its ack counts it', async () => {
  // Invariant: open threads never refuse the conductor's landing.
  w = await world();
  w.wt.write('a.js', editLines({ 10: 'ten' }));
  const id = await openPair();
  await start(id, { kind: 'lines', file: 'a.js', startLine: 10 }, 'still open');
  const text = (await mcp('close_session', { session: id, outcome: 'landed' }, conductor(), 'text')).text;
  assert.match(text, /threads 1 open/);
  const s = store.read(id);
  assert.deepEqual([s.status, s.threads[0].status], ['closed', 'open']);
});
