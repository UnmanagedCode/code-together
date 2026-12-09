# post-worktree-merge.sh: install dependencies in the merge target (also builds frontend/dist via `prepare`).
# npm install, never npm ci: package-lock.json is gitignored by design. Does not restart the plugin.
set -eu
if ! command -v npm >/dev/null 2>&1; then
  echo "[post-worktree-merge] ERROR: npm not found on PATH; dependencies not installed" >&2
  exit 1
fi
echo "[post-worktree-merge] npm install in $PWD"
if ! npm install --no-audit --no-fund; then
  echo "[post-worktree-merge] ERROR: npm install failed; dependencies and frontend/dist may be stale" >&2
  exit 1
fi
echo "[post-worktree-merge] npm install done (restart the plugin to pick it up)"
