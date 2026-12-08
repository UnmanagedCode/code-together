// Copied from code-review tests/_git.js; adapted: temp dir prefix ct-; git output up to 64 MB
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATE = '2024-01-01T00:00:00Z';

/** The place of a checkout on cc's own machine, as `resolveCheckout` builds it. */
export const localPlace = (dir) => ({ system: 'local', remoteId: null, path: dir });

/** Runs git in `dir` with a pinned identity, no signing and fixed dates. */
export function git(dir, ...args) {
  return execFileSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE, LC_ALL: 'C' },
  }).trim();
}

/** Helper object around an existing checkout directory (a repo or a linked worktree). */
export function bindRepo(dir, cleanup = () => fs.rmSync(dir, { recursive: true, force: true })) {
  const repo = {
    dir,
    git: (...a) => git(dir, ...a),
    write(rel, content) {
      const p = path.join(dir, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    },
    remove(rel) { fs.rmSync(path.join(dir, rel), { recursive: true, force: true }); },
    /** Writes `files` ({rel: content|null}), stages everything and commits; returns the sha. */
    commit(files, msg = 'c') {
      for (const [rel, content] of Object.entries(files)) {
        if (content === null) repo.remove(rel); else repo.write(rel, content);
      }
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '--allow-empty', '-m', msg);
      return git(dir, 'rev-parse', 'HEAD');
    },
    branch: (name, from = 'HEAD') => git(dir, 'checkout', '-q', '-b', name, from),
    checkout: (name) => git(dir, 'checkout', '-q', name),
    worktreeAdd(wtDir, branch, from = 'HEAD') {
      git(dir, 'worktree', 'add', '-q', '-b', branch, wtDir, from);
      return wtDir;
    },
    cleanup,
  };
  return repo;
}

/**
 * A fresh temp repo on branch `main`, inside its own mkdtemp directory (siblings such as worktrees live there too).
 * `cleanup()` removes exactly that directory. `dirName` names the repo directory (default `repo`).
 */
export function makeRepo({ dirName = 'repo' } = {}) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ct-repo-')));
  const dir = path.join(parent, dirName);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  return bindRepo(dir, () => fs.rmSync(parent, { recursive: true, force: true }));
}

export const lines = (n, prefix = 'l') => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`).join('\n') + '\n';

/** Content hash, size and mtime of every file under `dir`'s `.git` (a directory, or a linked worktree's `.git` file): equal before and after = untouched. */
export function gitDirSig(dir) {
  const out = [];
  const walk = (p) => {
    const s = fs.statSync(p);
    if (s.isDirectory()) { for (const name of fs.readdirSync(p)) walk(path.join(p, name)); return; }
    out.push(`${path.relative(dir, p)} ${createHash('sha256').update(fs.readFileSync(p)).digest('hex')} ${s.size} ${s.mtimeMs}`);
  };
  walk(path.join(dir, '.git'));
  return out.sort();
}
