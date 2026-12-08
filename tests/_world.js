import fs from 'node:fs';
import path from 'node:path';
import { makeRepo, bindRepo, lines } from './_git.js';
import { tempStore } from './_store.js';
import { fakeCc } from './_fakeCc.js';

/** MCP callers: the worker of a session, a conductor, and an unrelated agent. */
export const worker = (sessionId = 'w1') => ({ sessionId, project: 'app' });
export const conductor = (sessionId = 'c1') => ({ sessionId, project: '.conduct' });

/** A spec as the conductor agreed it. */
export const SPEC = '# Validate the port\n\n- `--port` must be an integer in 1..65535\n- everything else stays\n- done: the tests pass\n';

/**
 * A project `app` (a temp repo with a.js of 20 lines and b.js of 10 on `main`), a linked worktree `pair` on branch
 * `pair` from `main`, a fake cc listing both, a temp store, and two live sessions: the worker `w1` in app/pair and the
 * conductor `c1`. `wt` is the worktree's repo helper; `addWorktree(name)` adds and registers another one.
 */
export async function world() {
  const repo = makeRepo();
  repo.commit({ 'a.js': lines(20), 'b.js': lines(10, 'b') });
  const store = tempStore();
  const parent = path.dirname(repo.dir);
  const cc = await fakeCc({ projects: [{ name: 'app', path: repo.dir, system: 'local' }], worktrees: { app: [] }, instances: [] });
  const w = {
    repo, cc, store,
    addWorktree(name) {
      const dir = path.join(parent, `wt-${name}`); // inside the repo's own temp dir, removed with it
      repo.worktreeAdd(dir, name, 'main');
      const real = fs.realpathSync(dir);
      cc.state.worktrees.app.push({
        worktreeName: name, worktreePath: real, branch: name, baseBranch: 'main', baseSha: repo.git('rev-parse', 'main'), parentPath: repo.dir,
      });
      return bindRepo(real, () => {});
    },
    session(sessionId, { project = 'app', worktree = null, status = 'idle' } = {}) {
      cc.state.instances.push({ sessionId, project, status, title: sessionId, conducted: project !== '.conduct', worktree: worktree ? { worktreeName: worktree } : null });
    },
    cleanup() {
      cc.close();
      store.cleanup();
      repo.cleanup();
    },
  };
  w.wt = w.addWorktree('pair');
  w.session('w1', { worktree: 'pair' });
  w.session('c1', { project: '.conduct' });
  return w;
}

/** `a.js` (20 lines) with the given 1-based lines replaced. */
export const editLines = (edits, n = 20) =>
  lines(n).split('\n').slice(0, n).map((l, i) => edits[i + 1] ?? l).join('\n') + '\n';
