// One deterministic world for the visual harness: a temp repo with a dirty `pair` worktree (two branch commits, a staged
// change, the worker's unstaged draft and an untracked file), a fake cc, a temp store, a booted server and one session
// opened over MCP whose round is in review: the worker proposed every change, readied the round, and the user then edited
// the files (one proposal edited, one lost, a change of their own). A second session, on worktree `draft`,
// is still drafting, with a comment of the user's held for the conductor and one whose send to the worker failed; a third has max-length unbroken project, worktree, branch, title and commit-subject names, and a
// change of the user's own on its deep path. A fourth, on worktree `hist`, has round 1 submitted (Commit, with a message
// whose body is one unbroken token), staged and committed by its worker, and round 2 in review with an approved
// proposal the user's edit then lost, another approved, one without a verdict, and a new file of the user's own. A
// fifth, on worktree `tangle`, is in review with two proposals the user's edit joined into one change. A sixth, on
// worktree `empty`, has round 1's one proposal approved, submitted with Continue and staged by its worker, and round 2
// readied empty. A seventh, on worktree `landed`, is `empty`'s world with round 2 then submitted with Commit and committed by its worker.
// An eighth, on worktree `held`, is in review with a comment on the spec, submitted: its notice reached
// the conductor, so the round is held for it. (`hist` was held too, by its note; the conductor released it.) A ninth,
// on worktree `partial`, is in review with one proposal of three hunks, the first of them accepted over REST. The long
// session's deep-path change is approved, so its hunk shows collapsed. A tenth, on worktree `space`, is in review with one
// proposal of a hunk that only re-indents a line and one that really changes another. An eleventh, on worktree `reopen`,
// has round 1 approved, reopened by its worker with a reason, readied again (its approval carried back), submitted with
// Continue and staged; and round 2 approved, then reopened: drafting under the reopened banner.
// Threads (seeded over REST and MCP as the user and worker would): on the pair session, a replied line thread, one the
// user's later edit re-anchored, one it outdated, a spec thread, one a later spec version outdated, a proposal thread and a resolved session thread; on the
// long session, threads with max-length unbroken bodies on its deep path.
// Reuses the backend test helpers, so there is one implementation of the fixture world.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER } from './resolve.mjs';
import { bindRepo } from '../../tests/_git.js';
import { conductor, editLines, worker, world } from '../../tests/_world.js';

const { bootServer } = await import(BROWSER);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const SPEC = `# Validate the port

The server must refuse a \`--port\` it cannot bind instead of crashing at listen.

## Scope

- \`--port\` must be an integer in **1..65535**; anything else exits with code 2 and a one-line message
- the default port stays 8080
- nothing else in argument parsing changes

## Done when

1. \`parsePort\` has unit tests for the edges (0, 1, 65535, 65536, \`abc\`)
2. the existing tests still pass
`;

// The worker's v2: loopback only. Its v3 (after the threads are seeded) drops the "nothing else" line.
const SPEC_V2 = SPEC.replace('- the default port stays 8080\n', '- the default port stays 8080\n- the server listens on 127.0.0.1 only\n');
const SPEC_V3 = SPEC_V2.replace('- nothing else in argument parsing changes\n', '');

const PORT_V1 = `export const DEFAULT_PORT = 8080;

export function parsePort(raw) {
  if (raw === undefined) return DEFAULT_PORT;
  return Number(raw);
}
`;
const PORT_V2 = `export const DEFAULT_PORT = 8080;
const MAX_PORT = 65535;

/** The port to listen on: the default when absent, else an integer in 1..MAX_PORT. */
export function parsePort(raw) {
  if (raw === undefined) return DEFAULT_PORT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_PORT) throw new RangeError(\`invalid port: \${raw}\`);
  return n;
}
`;
const PORT_WT = PORT_V2.replace('throw new RangeError(`invalid port: ${raw}`);', 'throw new RangeError(`--port must be an integer in 1..${MAX_PORT}, got ${raw}`);');
const MAIN = (catchBlock) => `import { parsePort } from './port.js';
import { serve } from './serve.js';

const args = process.argv.slice(2);
const at = args.indexOf('--port');
${catchBlock}
serve(port);
`;
const SERVE = (listen, notFound, health = "if (req.url === '/health') {") => `import http from 'node:http';

/** Starts the server on \`port\`. */
export function serve(port) {
  const server = http.createServer(handle);
  ${listen}
  return server;
}

function handle(req, res) {
  ${health}
    res.end('ok');
    return;
  }
  res.statusCode = 404;
  ${notFound}
}
`;
const SERVE_BASE = ['server.listen(port);', "res.end('not found');"];
const SERVE_DRAFT = ["server.listen(port, '127.0.0.1');", 'res.end(`no route for ${req.url}`);'];
// The user's rewrite of the port test, in their editor: the worker's lines around '0' are gone.
const TEST_MINE = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePort, DEFAULT_PORT } from '../src/port.js';

test('the default port', () => assert.equal(parsePort(undefined), DEFAULT_PORT));
test('ports out of range', () => {
  for (const bad of ['0', '-1', '65536', '1e9', 'abc']) assert.throws(() => parsePort(bad), RangeError, bad);
});
`;
const TEST = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePort } from '../src/port.js';

test('the edges of the port range', () => {
  assert.equal(parsePort('1'), 1);
  assert.equal(parsePort('65535'), 65535);
  for (const bad of ['0', '65536', 'abc']) assert.throws(() => parsePort(bad), RangeError);
});
`;

// Max-length unbroken names for the layout checks: a project, a worktree (and so its branch), a title and a commit subject.
export const LONG = {
  project: 'enterprisepaymentsorchestrationplatformwithanamethatneverends',
  worktree: 'pairontheportvalidationandargumentparsingrefactorbranchoftheenterprisepaymentsplatform',
  title: 'T'.repeat(120),
  subject: 'S'.repeat(160),
  // Folders in the Whole worktree's deep, uncompactable file tree.
  treeDepth: 17,
};
const LONG_SPEC = `# ${LONG.title}\n\nA token that never breaks: ${'x'.repeat(220)}\n`;

/** A second project (the same repo under a long name) with a long-named worktree, its live worker and a session on it. */
async function longWorld(w, call, mcp) {
  w.cc.state.projects.push({ name: LONG.project, path: w.repo.dir, system: 'local' });
  const dir = path.join(path.dirname(w.repo.dir), 'wt-long');
  w.repo.worktreeAdd(dir, LONG.worktree, 'main');
  const real = fs.realpathSync(dir);
  w.cc.state.worktrees[LONG.project] = [{
    worktreeName: LONG.worktree, worktreePath: real, branch: LONG.worktree, baseBranch: 'main', baseSha: w.repo.git('rev-parse', 'main'), parentPath: w.repo.dir,
  }];
  const wt = bindRepo(real, () => {});
  // A data file over the per-file read cap (MAX_FILE_BYTES): attributed as a whole, so the user's edit there is not shown by line.
  const big = (edits) => Array.from({ length: 100_000 }, (_, i) => edits[i + 1] ?? `row ${String(i + 1).padStart(6, '0')}`).join('\n') + '\n';
  // A folder tree with a file at every level (d0/s.js … d0/…/d16/s.js): nothing compacts, so the file tree renders it at full depth.
  const deepTree = Object.fromEntries(Array.from({ length: LONG.treeDepth }, (_, i) => [`${Array.from({ length: i + 1 }, (_, j) => `d${j}`).join('/')}/s.js`, `level ${i}\n`]));
  wt.commit({ [`src/${'deeply/nested/'.repeat(6)}port.js`]: PORT_V2, 'data/big.txt': big({}), ...deepTree }, LONG.subject);
  const deep = `src/${'deeply/nested/'.repeat(6)}port.js`;
  wt.write('a.js', 'changed\n');
  wt.write('data/big.txt', big({ 10: 'row ten, corrected' }));
  wt.write(deep, `// ${'w'.repeat(160)}\n${PORT_V2}`);
  w.session('w-long', { project: LONG.project, worktree: LONG.worktree });
  const { session } = await mcp('open_session', { project: LONG.project, worktree: LONG.worktree, worker: 'w-long', spec: LONG_SPEC, title: LONG.title }, conductor());
  const files = (await mcp('get_session', { session: session.id }, worker('w-long'))).views.round.files;
  const hunks = (p) => files.find((f) => f.path === p).hunkIds;
  await mcp('propose', {
    session: session.id,
    proposals: [
      { title: LONG.title, why: `A token that never breaks: ${'y'.repeat(220)}`, hunks: hunks('a.js'), spec: LONG.subject },
      { title: 'Correct row ten', why: 'The data had a typo.', hunks: hunks('data/big.txt') },
      { title: 'Head the deep file', why: 'An unbroken heading line.', hunks: hunks(deep) },
    ],
  }, worker('w-long'));
  await mcp('ready_round', { session: session.id }, worker('w-long'));
  const { proposals } = await call('GET', `sessions/${session.id}`);
  await call('PUT', `sessions/${session.id}/proposals/${proposals.find((p) => p.title === 'Head the deep file').id}/verdict`, { verdict: 'approved' });
  wt.write('data/big.txt', big({ 10: 'row ten, corrected', 50_000: 'row 50000, mine' }));
  wt.write(deep, `// ${'w'.repeat(160)}\n${PORT_V2}// the user's note\n`);
  return session;
}

/** The pair session's round 1: every change proposed, the round readied, then the user's edits in their own editor. */
async function reviewRound(w, mcp, id) {
  const files = (await mcp('get_session', { session: id }, worker())).views.round.files;
  const h = (p) => files.find((f) => f.path === p).hunkIds;
  await mcp('update_spec', { session: id, spec: SPEC_V2, base: 1, note: 'loopback only' }, conductor());
  await mcp('propose', {
    session: id,
    proposals: [
      { title: 'Say which ports are valid', why: 'A bare `invalid port` leaves the user guessing; the message now names the **range**.', hunks: h('src/port.js'), spec: 'Scope: one-line message' },
      { title: 'Exit 2 on a bad port', why: '`parsePort` throws; `main` turns that into exit code 2 and the message, as the spec asks.', hunks: [...h('src/main.js'), ...h('test/main.test.js')], spec: 'Scope: exits with code 2' },
      { title: 'Listen on loopback only', why: 'Binding every interface was never intended; the spec now says so.', hunks: [h('src/serve.js')[0]], spec: 'Scope: 127.0.0.1 only' },
      { title: 'Name the unknown route', why: 'A 404 that names the route is easier to debug.', hunks: [h('src/serve.js')[1]] },
      { title: 'Test port 0', why: 'Port 0 is the lower edge the spec lists.', hunks: h('test/port.test.js'), spec: 'Done when: unit tests for the edges' },
    ],
  }, worker());
  await mcp('ready_round', { session: id }, worker());
  // The user, in their own editor: inside "Say which ports are valid", across the two serve.js proposals, over the
  // lines around "Test port 0", and README.md (outside every proposal).
  w.wt.write('src/port.js', PORT_WT.replace('--port must be an integer in 1..${MAX_PORT}', '--port must be a whole number from 1 to ${MAX_PORT}'));
  w.wt.write('src/serve.js', SERVE(...SERVE_DRAFT, "if (req.url === '/health' || req.url === '/healthz') {"));
  w.wt.write('test/port.test.js', TEST_MINE);
  w.wt.write('README.md', '# app\n\nRun `node src/main.js --port 8080`; the port must be in 1..65535.\n\nThe server listens on 127.0.0.1.\n');
}

/** The pair session's threads: every anchor kind, open, replied, resolved, re-anchored and outdated. Returns their ids by name. */
async function pairThreads(w, call, mcp, id) {
  const start = async (anchor, body) => (await call('POST', `sessions/${id}/threads`, { anchor, body })).thread.id;
  const proposals = (await call('GET', `sessions/${id}`)).proposals;
  const pid = (title) => proposals.find((p) => p.title === title).id;
  const replied = await start({ kind: 'lines', file: 'src/port.js', startLine: 8, endLine: 8 }, 'Should the message say **whole number** or *integer*? The spec says integer.');
  await mcp('reply', { session: id, thread: replied, body: 'The spec wins: I will say `integer` and quote the range.' }, worker());
  const drifted = await start({ kind: 'lines', file: 'src/serve.js', startLine: 15, endLine: 15 }, 'Should an unknown route log anything?');
  const outdated = await start({ kind: 'lines', file: 'README.md', startLine: 5, endLine: 5 }, 'Say why loopback only.');
  const spec = await start({ kind: 'spec', version: 2, startLine: 9, endLine: 9 }, 'Is IPv6 loopback in scope too?');
  const specOutdated = await start({ kind: 'spec', version: 2, startLine: 10, endLine: 10 }, 'Does the help text count as argument parsing?');
  const proposal = await start({ kind: 'proposal', proposalId: pid('Exit 2 on a bad port') }, 'Exit code 2 matches the spec; can the message go to stderr?');
  await mcp('reply', { session: id, thread: proposal, body: 'It already does: `console.error`.' }, worker());
  const session = await start({ kind: 'session' }, 'Thanks for keeping the round small.');
  await call('PATCH', `sessions/${id}/threads/${session}`, { status: 'resolved' });
  // The user's later edits: one rewrites the commented line in place (its neighbours hold, so it re-anchors), the
  // other rewrites the README around its thread's line (it goes outdated on the next read).
  w.wt.write('src/serve.js', SERVE(...SERVE_DRAFT, "if (req.url === '/health' || req.url === '/healthz') {").replace('res.statusCode = 404;', 'res.statusCode = 404; // no such route'));
  w.wt.write('README.md', '# app\n\nUsage: `node src/main.js --port <1..65535>`.\n');
  // The conductor trims the spec: the line under specOutdated goes, so that thread goes outdated (spec stays on its line, now v3).
  await mcp('update_spec', { session: id, spec: SPEC_V3, base: 2, note: 'scope trimmed' }, conductor());
  return { replied, drifted, outdated, spec, specOutdated, proposal, session };
}

/** The long session's threads: max-length unbroken bodies on its deep path and on the session. */
async function longThreads(call, id) {
  const deep = `src/${'deeply/nested/'.repeat(6)}port.js`;
  const unbroken = `A token that never breaks: ${'z'.repeat(220)}`;
  await call('POST', `sessions/${id}/threads`, { anchor: { kind: 'lines', file: deep, startLine: 4, endLine: 6 }, body: unbroken });
  await call('POST', `sessions/${id}/threads`, { anchor: { kind: 'session' }, body: unbroken });
}

/**
 * A second worktree `draft` whose worker is still drafting: one change proposed, one not yet. The user commented while
 * it drafts: on the session (an update held for the conductor, its notice recorded) and on a line (an update to the
 * worker whose send failed).
 */
async function draftingSession(w, call, mcp) {
  const wt = w.addWorktree('draft');
  w.session('w-draft', { worktree: 'draft' });
  wt.write('src/port.js', PORT_V2);
  wt.write('README.md', '# app\n\nRun `node src/main.js --port 8080`.\n\nPorts: 1..65535.\n');
  const { session } = await mcp('open_session', { project: 'app', worktree: 'draft', worker: 'w-draft', spec: SPEC, title: 'Validate the port (second try)' }, conductor());
  const files = (await mcp('get_session', { session: session.id }, worker('w-draft'))).views.round.files;
  await mcp('propose', { session: session.id, proposals: [{ title: 'Check the port range', why: 'The range the spec names.', hunks: files.find((f) => f.path === 'src/port.js').hunkIds }] }, worker('w-draft'));
  const asked = await call('POST', `sessions/${session.id}/threads`, { anchor: { kind: 'session' }, body: 'Could the README list the valid range too?' });
  await call('POST', `sessions/${session.id}/submissions/${asked.update.id}/result`, { ok: true });
  const line = await call('POST', `sessions/${session.id}/threads`, { anchor: { kind: 'lines', file: 'src/port.js', startLine: 2, endLine: 2 }, body: 'Name this constant after the range.' });
  await call('POST', `sessions/${session.id}/submissions/${line.update.id}/result`, { ok: false, code: 'SEND_FAILED' });
  return { ...session, threads: { held: asked.thread.id, failed: line.thread.id } };
}

/** The commit message of `hist`'s round 1: a plain subject, then a body that is one unbroken token. */
export const HIST_MESSAGE = `Validate the port range\n\n${LONG.subject}`;

/**
 * Worktree `hist`: round 1 submitted, staged and committed (the worker's part played as the skill says: `git apply` of
 * each `get_round` patch, mark_staged, commit, mark_committed), then round 2 readied and reviewed. Returns the session
 * and its proposal ids by role.
 */
async function historySession(w, call, mcp) {
  const wt = w.addWorktree('hist');
  const me = worker('w-hist');
  w.session('w-hist', { worktree: 'hist' });
  wt.write('src/port.js', PORT_V2);
  wt.write('src/serve.js', SERVE(...SERVE_DRAFT));
  const { session } = await mcp('open_session', { project: 'app', worktree: 'hist', worker: 'w-hist', spec: SPEC, title: 'Tidy the server' }, conductor());
  const id = session.id;
  const files = async () => (await mcp('get_session', { session: id }, me)).views.round.files;
  let f = await files();
  const h = (p) => f.find((x) => x.path === p).hunkIds;
  await mcp('propose', { session: id, proposals: [
    { title: 'Check the port range', why: 'The range the spec names.', hunks: h('src/port.js'), spec: 'Scope: 1..65535' },
    { title: 'Loopback and a named 404', why: 'Two small server changes.', hunks: h('src/serve.js') },
  ] }, me);
  await mcp('ready_round', { session: id }, me);
  // The user: an edit inside the first proposal, a change of their own, a comment, the verdicts and the submission.
  wt.write('src/port.js', PORT_V2.replace('invalid port', 'bad port'));
  wt.write('README.md', '# app\n\nRun `node src/main.js --port 8080`.\n\nPorts: 1..65535.\n');
  // The detail lists proposals in file → line order: pick them by title.
  const pid = async (title) => (await call('GET', `sessions/${id}`)).proposals.find((p) => p.title === title).id;
  const p1 = await pid('Check the port range');
  const p2 = await pid('Loopback and a named 404');
  await call('POST', `sessions/${id}/threads`, { anchor: { kind: 'proposal', proposalId: p1 }, body: 'Say **bad port**: shorter.' });
  await call('PUT', `sessions/${id}/proposals/${p1}/verdict`, { verdict: 'approved' });
  await call('PUT', `sessions/${id}/proposals/${p2}/verdict`, { verdict: 'rejected' });
  const { submission } = await call('POST', `sessions/${id}/submissions`, { choice: { mode: 'commit', message: HIST_MESSAGE, finish: false }, note: 'Nice and small.' });
  await call('POST', `sessions/${id}/submissions/${submission.id}/result`, { ok: true });
  // The note held the round: the conductor settles it and releases it to the worker.
  await mcp('release_round', { session: id }, conductor());
  // The worker: stage the approved patch, revert the rejected one, report, commit, report.
  const round = await mcp('get_round', { session: id }, me);
  const apply = (patch, ...args) => execFileSync('git', ['-C', wt.dir, 'apply', ...args], { input: patch });
  apply(round.proposals.find((p) => p.id === p1).patch, '--cached');
  apply(round.proposals.find((p) => p.id === p2).patch, '-R');
  await mcp('mark_staged', { session: id, proposals: [p1] }, me);
  wt.git('commit', '-q', '-m', HIST_MESSAGE);
  await mcp('mark_committed', { session: id, sha: wt.git('rev-parse', 'HEAD') }, me);
  // Round 2: a new test file and an exit code, and the user's README change proposed as the skill asks.
  wt.write('test/port.test.js', TEST);
  wt.write('src/main.js', MAIN(`let port;
try {
  port = parsePort(at < 0 ? undefined : args[at + 1]);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}`));
  f = await files();
  await mcp('propose', { session: id, proposals: [
    { title: 'Test the port edges', why: 'The edges the spec lists.', hunks: h('test/port.test.js'), spec: 'Done when: unit tests' },
    { title: 'Exit 2 on a bad port', why: 'As the spec asks.', hunks: h('src/main.js') },
    { title: 'Document the port range', why: 'Your change from round 1.', hunks: h('README.md') },
  ] }, me);
  await mcp('ready_round', { session: id }, me);
  const p3 = await pid('Test the port edges');
  const p4 = await pid('Exit 2 on a bad port');
  const p5 = await pid('Document the port range');
  await call('PUT', `sessions/${id}/proposals/${p3}/verdict`, { verdict: 'approved' });
  await call('PUT', `sessions/${id}/proposals/${p4}/verdict`, { verdict: 'approved' });
  // The user rewrites main.js wholesale (the approved p4 is lost) and adds a file of their own.
  wt.write('src/main.js', "import { serve } from './serve.js';\n\nserve(Number(process.env.PORT ?? 8080));\n");
  wt.write('NOTES.md', '# Notes\n\n- try IPv6 later\n');
  return { session, proposals: { approved: p3, lost: p4, open: p5 } };
}

/** Worktree `tangle`: two proposals in a.js, readied, then joined by the user's edit of the lines between them. */
async function tangledSession(w, call, mcp) {
  const wt = w.addWorktree('tangle');
  const me = worker('w-tangle');
  w.session('w-tangle', { worktree: 'tangle' });
  wt.write('a.js', editLines({ 3: 'three', 15: 'fifteen' }));
  const { session } = await mcp('open_session', { project: 'app', worktree: 'tangle', worker: 'w-tangle', spec: SPEC, title: 'Name two lines' }, conductor());
  const [a, b] = (await mcp('get_session', { session: session.id }, me)).views.round.files.find((f) => f.path === 'a.js').hunkIds;
  await mcp('propose', { session: session.id, proposals: [
    { title: 'Name line three', why: 'Words read better.', hunks: [a] },
    { title: 'Name line fifteen', why: 'Words read better.', hunks: [b] },
  ] }, me);
  await mcp('ready_round', { session: session.id }, me);
  wt.write('a.js', editLines({ 3: 'three', 9: 'nine', 15: 'fifteen' }));
  const { proposals } = await call('GET', `sessions/${session.id}`);
  if (!proposals.every((p) => p.entangled)) throw new Error('seed: the tangle session\'s proposals are not entangled');
  return { session, proposals: proposals.map((p) => p.id) };
}

/** Worktree `empty`: round 1's only proposal approved and submitted with Continue, staged by the worker; round 2 readied empty. */
async function emptySession(call, w, mcp, { worktree = 'empty', title = 'Nothing left' } = {}) {
  const wt = w.addWorktree(worktree);
  const me = worker(`w-${worktree}`);
  w.session(`w-${worktree}`, { worktree });
  wt.write('src/port.js', PORT_V2);
  const { session } = await mcp('open_session', { project: 'app', worktree, worker: `w-${worktree}`, spec: SPEC, title }, conductor());
  const id = session.id;
  const hunks = (await mcp('get_session', { session: id }, me)).views.round.files.find((f) => f.path === 'src/port.js').hunkIds;
  await mcp('propose', { session: id, proposals: [{ title: 'Check the port range', why: 'The range the spec names.', hunks }] }, me);
  await mcp('ready_round', { session: id }, me);
  await call('PUT', `sessions/${id}/proposals/p1/verdict`, { verdict: 'approved' });
  const { submission } = await call('POST', `sessions/${id}/submissions`, { choice: { mode: 'continue', message: null, finish: false } });
  await call('POST', `sessions/${id}/submissions/${submission.id}/result`, { ok: true });
  const round = await mcp('get_round', { session: id }, me);
  execFileSync('git', ['-C', wt.dir, 'apply', '--cached'], { input: round.proposals[0].patch });
  await mcp('mark_staged', { session: id, proposals: ['p1'] }, me);
  await mcp('ready_round', { session: id }, me);
  return { session, wt, me };
}

/** Worktree `landed`: the `empty` world, then round 2 submitted with Commit and committed by its worker, so round 1 (Continue) carries round 2's commit. */
async function landedSession(call, w, mcp) {
  const { session, wt, me } = await emptySession(call, w, mcp, { worktree: 'landed', title: 'Land the port check' });
  const { submission } = await call('POST', `sessions/${session.id}/submissions`, { choice: { mode: 'commit', message: 'Check the port range', finish: false } });
  await call('POST', `sessions/${session.id}/submissions/${submission.id}/result`, { ok: true });
  wt.git('commit', '-q', '-m', 'Check the port range');
  await mcp('mark_committed', { session: session.id, sha: wt.git('rev-parse', 'HEAD') }, me);
  return { session };
}

/** Worktree `held`: a comment on the spec, submitted and its notice delivered: the round is held for the conductor. */
async function heldSession(call, w, mcp) {
  const wt = w.addWorktree('held');
  const me = worker('w-held');
  w.session('w-held', { worktree: 'held' });
  wt.write('src/port.js', PORT_V2);
  const { session } = await mcp('open_session', { project: 'app', worktree: 'held', worker: 'w-held', spec: SPEC, title: 'Waiting on the conductor' }, conductor());
  const id = session.id;
  const hunks = (await mcp('get_session', { session: id }, me)).views.round.files.find((f) => f.path === 'src/port.js').hunkIds;
  await mcp('propose', { session: id, proposals: [{ title: 'Check the port range', why: 'The range the spec names.', hunks }] }, me);
  await mcp('ready_round', { session: id }, me);
  await call('POST', `sessions/${id}/threads`, { anchor: { kind: 'spec', version: 1, startLine: 7 }, body: 'Should 0 be allowed, to let the OS pick a port?' });
  await call('PUT', `sessions/${id}/proposals/p1/verdict`, { verdict: 'approved' });
  const { submission } = await call('POST', `sessions/${id}/submissions`, { choice: { mode: 'continue', message: null, finish: false } });
  await call('POST', `sessions/${id}/submissions/${submission.id}/result`, { ok: true });
  return { session };
}

/** Worktree `partial`: one proposal of three hunks (a.js L3 and L15, b.js L5) in review, its a.js L3 hunk accepted. */
async function partialSession(call, w, mcp) {
  const wt = w.addWorktree('partial');
  const me = worker('w-partial');
  w.session('w-partial', { worktree: 'partial' });
  wt.write('a.js', editLines({ 3: 'three', 15: 'fifteen' }));
  wt.write('b.js', 'b1\nb2\nb3\nb4\nfive\nb6\nb7\nb8\nb9\nb10\n');
  const { session } = await mcp('open_session', { project: 'app', worktree: 'partial', worker: 'w-partial', spec: SPEC, title: 'Name three lines' }, conductor());
  const files = (await mcp('get_session', { session: session.id }, me)).views.round.files;
  const hunks = (p) => files.find((f) => f.path === p).hunkIds;
  await mcp('propose', { session: session.id, proposals: [{ title: 'Name three lines', why: 'Words read better than numbers.', hunks: [...hunks('a.js'), ...hunks('b.js')] }] }, me);
  await mcp('ready_round', { session: session.id }, me);
  await call('PUT', `sessions/${session.id}/proposals/p1/accepted`, { hunks: [hunks('a.js')[0]], accepted: true });
  return { session, hunks: { a: hunks('a.js'), b: hunks('b.js') } };
}

/** Worktree `space`: one proposal of two hunks in review: b.js L3 only re-indented, a.js L15 really changed. */
async function spaceSession(w, mcp) {
  const wt = w.addWorktree('space');
  const me = worker('w-space');
  w.session('w-space', { worktree: 'space' });
  wt.write('a.js', editLines({ 15: 'fifteen' }));
  wt.write('b.js', 'b1\nb2\n  b3\nb4\nb5\nb6\nb7\nb8\nb9\nb10\n');
  const { session } = await mcp('open_session', { project: 'app', worktree: 'space', worker: 'w-space', spec: SPEC, title: 'Indent one line' }, conductor());
  const files = (await mcp('get_session', { session: session.id }, me)).views.round.files;
  const hunks = (p) => files.find((f) => f.path === p).hunkIds;
  await mcp('propose', { session: session.id, proposals: [{ title: 'Indent one line, name another', why: 'One line only moves; one is renamed.', hunks: [...hunks('a.js'), ...hunks('b.js')] }] }, me);
  await mcp('ready_round', { session: session.id }, me);
  return { session };
}

/** The reasons the `reopen` session's worker gave, round 1's then round 2's. */
export const REOPEN_REASONS = [
  'You asked in chat to name the upper bound MAX_PORT.',
  'You asked in chat for a named 404 as well, so I am splitting the server change into loopback and not-found.',
];

/**
 * Worktree `reopen`: round 1 approved, reopened with a reason, readied again (the approval carried back), submitted with
 * Continue and staged; round 2 approved, then reopened: drafting.
 */
async function reopenSession(call, w, mcp) {
  const wt = w.addWorktree('reopen');
  const me = worker('w-reopen');
  w.session('w-reopen', { worktree: 'reopen' });
  wt.write('src/port.js', PORT_V2);
  const { session } = await mcp('open_session', { project: 'app', worktree: 'reopen', worker: 'w-reopen', spec: SPEC, title: 'Redo on request' }, conductor());
  const id = session.id;
  const hunks = async (p) => (await mcp('get_session', { session: id }, me)).views.round.files.find((f) => f.path === p).hunkIds;
  await mcp('propose', { session: id, proposals: [{ title: 'Check the port range', why: 'The range the spec names.', hunks: await hunks('src/port.js') }] }, me);
  await mcp('ready_round', { session: id }, me);
  await call('PUT', `sessions/${id}/proposals/p1/verdict`, { verdict: 'approved' });
  await mcp('reopen_round', { session: id, reason: REOPEN_REASONS[0] }, me);
  await mcp('ready_round', { session: id }, me);
  if ((await call('GET', `sessions/${id}`)).proposals[0].verdict !== 'approved') throw new Error('seed: the reopen session\'s approval did not carry');
  const { submission } = await call('POST', `sessions/${id}/submissions`, { choice: { mode: 'continue', message: null, finish: false } });
  await call('POST', `sessions/${id}/submissions/${submission.id}/result`, { ok: true });
  const round = await mcp('get_round', { session: id }, me);
  execFileSync('git', ['-C', wt.dir, 'apply', '--cached'], { input: round.proposals[0].patch });
  await mcp('mark_staged', { session: id, proposals: ['p1'] }, me);
  wt.write('src/serve.js', SERVE(...SERVE_DRAFT));
  await mcp('propose', { session: id, proposals: [{ title: 'Loopback and a named 404', why: 'Two small server changes.', hunks: await hunks('src/serve.js') }] }, me);
  await mcp('ready_round', { session: id }, me);
  await call('PUT', `sessions/${id}/proposals/p2/verdict`, { verdict: 'approved' });
  await mcp('reopen_round', { session: id, reason: REOPEN_REASONS[1] }, me);
  return { session };
}

export async function seed() {
  const w = await world();
  let srv;
  try {
    w.repo.commit({ 'src/port.js': PORT_V1, 'src/main.js': MAIN('const port = parsePort(args[at + 1]);'), 'src/serve.js': SERVE(...SERVE_BASE), 'README.md': '# app\n\nRun `node src/main.js --port 8080`.\n' }, 'app');
    w.wt.git('merge', '-q', '--ff-only', 'main');
    w.wt.commit({ 'src/port.js': PORT_V2 }, 'Validate the port range');
    w.wt.commit({ 'test/port.test.js': TEST.replace("'0', ", '') }, 'Test the port edges');
    w.wt.write('README.md', '# app\n\nRun `node src/main.js --port 8080`; the port must be in 1..65535.\n');
    w.wt.git('add', 'README.md');
    w.wt.write('src/port.js', PORT_WT);
    w.wt.write('test/port.test.js', TEST);
    w.wt.write('src/main.js', MAIN(`let port;
try {
  port = parsePort(at < 0 ? undefined : args[at + 1]);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}`));
    w.wt.write('test/main.test.js', "import { test } from 'node:test';\n\ntest.todo('exits 2 on a bad port');\n");
    w.wt.write('src/serve.js', SERVE(...SERVE_DRAFT));

    // PROJECTS_ROOT: '' so nothing the child inherits points at a real projects root.
    srv = await bootServer({ cwd: projectRoot, entry: 'server.js', silent: true, env: { CONDUCTOR_PLUGIN_DATA_DIR: w.store.dir, PROJECTS_ROOT: '', CONDUCTOR_URL: process.env.CONDUCTOR_URL } });
    const call = async (method, p, body) => {
      const res = await fetch(`${srv.url}/api/${p}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const json = await res.json();
      if (json.ok === false || json.error) throw new Error(`${method} ${p}: ${JSON.stringify(json)}`);
      return json;
    };
    const mcp = async (tool, args, caller) => (await call('POST', 'mcp', { tool, arguments: args, caller, format: 'json' })).structured;
    const { session } = await mcp('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor());
    await reviewRound(w, mcp, session.id);
    const threads = await pairThreads(w, call, mcp, session.id);
    const commits = (await call('GET', `sessions/${session.id}`)).views.whole.commits;
    const drafting = await draftingSession(w, call, mcp);
    const long = await longWorld(w, call, mcp);
    await longThreads(call, long.id);
    const hist = await historySession(w, call, mcp);
    const tangle = await tangledSession(w, call, mcp);
    const empty = await emptySession(call, w, mcp);
    const landed = await landedSession(call, w, mcp);
    const held = await heldSession(call, w, mcp);
    const partial = await partialSession(call, w, mcp);
    const space = await spaceSession(w, mcp);
    const reopen = await reopenSession(call, w, mcp);
    return {
      url: srv.url, call, mcp, session, commits, drafting, long, threads, hist, tangle, empty, landed, held, partial, space, reopen, sends: () => w.cc.state.sends, worktrees: { pair: w.wt },
      async cleanup() {
        await srv.close();
        w.cleanup();
      },
    };
  } catch (e) {
    await srv?.close();
    w.cleanup();
    throw e;
  }
}
