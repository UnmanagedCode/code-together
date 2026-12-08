// One deterministic world for the visual harness: a temp repo with a dirty `pair` worktree (two branch commits, a staged
// change, unstaged edits and an untracked file), a fake cc, a temp store, a booted server and one session opened over MCP;
// plus a second session whose project, worktree, branch, title and commit subject are max-length unbroken names.
// Reuses the backend test helpers, so there is one implementation of the fixture world.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER } from './resolve.mjs';
import { bindRepo } from '../../tests/_git.js';
import { conductor, world } from '../../tests/_world.js';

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
  wt.commit({ [`src/${'deeply/nested/'.repeat(6)}port.js`]: PORT_V2 }, LONG.subject);
  wt.write('a.js', 'changed\n');
  w.session('w-long', { project: LONG.project, worktree: LONG.worktree });
  return (await mcp('open_session', { project: LONG.project, worktree: LONG.worktree, worker: 'w-long', spec: LONG_SPEC, title: LONG.title }, conductor())).session;
}

export async function seed() {
  const w = await world();
  let srv;
  try {
    w.repo.commit({ 'src/port.js': PORT_V1, 'src/main.js': MAIN('const port = parsePort(args[at + 1]);'), 'README.md': '# app\n\nRun `node src/main.js --port 8080`.\n' }, 'app');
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
    const commits = (await call('GET', `sessions/${session.id}`)).views.whole.commits;
    const long = await longWorld(w, mcp);
    return {
      url: srv.url, call, session, commits, long,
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
