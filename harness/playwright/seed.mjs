// One deterministic world for the visual harness: a temp repo with a dirty `pair` worktree (two branch commits, a staged
// change, the worker's unstaged draft and an untracked file), a fake cc, a temp store, a booted server and one session
// opened over MCP whose round is in review: the worker proposed every change, readied the round, and the user then edited
// the files (one proposal edited, two entangled, one lost, a change of their own). A second session, on worktree `draft`,
// is still drafting; a third has max-length unbroken project, worktree, branch, title and commit-subject names.
// Reuses the backend test helpers, so there is one implementation of the fixture world.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER } from './resolve.mjs';
import { bindRepo } from '../../tests/_git.js';
import { conductor, worker, world } from '../../tests/_world.js';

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
};
const LONG_SPEC = `# ${LONG.title}\n\nA token that never breaks: ${'x'.repeat(220)}\n`;

/** A second project (the same repo under a long name) with a long-named worktree, its live worker and a session on it. */
async function longWorld(w, mcp) {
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
  wt.commit({ [`src/${'deeply/nested/'.repeat(6)}port.js`]: PORT_V2, 'data/big.txt': big({}) }, LONG.subject);
  wt.write('a.js', 'changed\n');
  wt.write('data/big.txt', big({ 10: 'row ten, corrected' }));
  w.session('w-long', { project: LONG.project, worktree: LONG.worktree });
  const { session } = await mcp('open_session', { project: LONG.project, worktree: LONG.worktree, worker: 'w-long', spec: LONG_SPEC, title: LONG.title }, conductor());
  const files = (await mcp('get_session', { session: session.id }, worker('w-long'))).views.round.files;
  const hunks = (p) => files.find((f) => f.path === p).hunkIds;
  await mcp('propose', {
    session: session.id,
    proposals: [
      { title: LONG.title, why: `A token that never breaks: ${'y'.repeat(220)}`, hunks: hunks('a.js'), spec: LONG.subject },
      { title: 'Correct row ten', why: 'The data had a typo.', hunks: hunks('data/big.txt') },
    ],
  }, worker('w-long'));
  await mcp('ready_round', { session: session.id }, worker('w-long'));
  wt.write('data/big.txt', big({ 10: 'row ten, corrected', 50_000: 'row 50000, mine' }));
  return session;
}

/** The pair session's round 1: every change proposed, the round readied, then the user's edits in their own editor. */
async function reviewRound(w, mcp, id) {
  const files = (await mcp('get_session', { session: id }, worker())).views.round.files;
  const h = (p) => files.find((f) => f.path === p).hunkIds;
  await mcp('update_spec', { session: id, spec: SPEC.replace('- the default port stays 8080\n', '- the default port stays 8080\n- the server listens on 127.0.0.1 only\n'), base: 1, note: 'loopback only' }, worker());
  await mcp('propose', {
    session: id,
    proposals: [
      { title: 'Say which ports are valid', why: 'A bare `invalid port` leaves the user guessing; the message now names the **range**.', hunks: h('src/port.js'), spec: 'Scope: one-line message' },
      { title: 'Exit 2 on a bad port', why: '`parsePort` throws; `main` turns that into exit code 2 and the message, as the spec asks.', hunks: h('src/main.js'), spec: 'Scope: exits with code 2' },
      { title: 'Listen on loopback only', why: 'Binding every interface was never intended; the spec now says so.', hunks: [h('src/serve.js')[0]], spec: 'Scope: 127.0.0.1 only' },
      { title: 'Name the unknown route', why: 'A 404 that names the route is easier to debug.', hunks: [h('src/serve.js')[1]] },
      { title: 'Test port 0', why: 'Port 0 is the lower edge the spec lists.', hunks: h('test/port.test.js'), spec: 'Done when: unit tests for the edges' },
      { title: 'Test the exit code', why: 'A placeholder until `main` can be run in-process.', hunks: h('test/main.test.js') },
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

/** A second worktree `draft` whose worker is still drafting: one change proposed, one not yet. */
async function draftingSession(w, mcp) {
  const wt = w.addWorktree('draft');
  w.session('w-draft', { worktree: 'draft' });
  wt.write('src/port.js', PORT_V2);
  wt.write('README.md', '# app\n\nRun `node src/main.js --port 8080`.\n\nPorts: 1..65535.\n');
  const { session } = await mcp('open_session', { project: 'app', worktree: 'draft', worker: 'w-draft', spec: SPEC, title: 'Validate the port (second try)' }, conductor());
  const files = (await mcp('get_session', { session: session.id }, worker('w-draft'))).views.round.files;
  await mcp('propose', { session: session.id, proposals: [{ title: 'Check the port range', why: 'The range the spec names.', hunks: files.find((f) => f.path === 'src/port.js').hunkIds }] }, worker('w-draft'));
  return session;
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
    const commits = (await call('GET', `sessions/${session.id}`)).views.whole.commits;
    const drafting = await draftingSession(w, mcp);
    const long = await longWorld(w, mcp);
    return {
      url: srv.url, call, session, commits, drafting, long,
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
