# post-worktree-create.sh: link untracked files from the parent checkout.
set -e
PARENT="${CC_PARENT_PATH:?}"
LINKS=".wiki"
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) WINDOWS=1 ;; *) WINDOWS= ;; esac
RECORD="$(git rev-parse --git-dir)/cc-linked-paths"
record() { grep -qxF -- "$1" "$RECORD" 2>/dev/null || echo "$1" >> "$RECORD"; }
EXCLUDE="$(git rev-parse --git-path info/exclude)"
mkdir -p "$(dirname "$EXCLUDE")"
for name in $LINKS; do
  if ! grep -qxF "/$name" "$EXCLUDE" 2>/dev/null; then
    if [ -s "$EXCLUDE" ] && [ -n "$(tail -c1 "$EXCLUDE")" ]; then echo >> "$EXCLUDE"; fi
    echo "/$name" >> "$EXCLUDE"
  fi
  if [ -e "$name" ] || [ -L "$name" ]; then
    echo "[post-worktree-create] $name: already present, left alone"
  elif [ ! -e "$PARENT/$name" ]; then
    echo "[post-worktree-create] WARNING: $PARENT/$name not found, not linked" >&2
  elif [ -n "$WINDOWS" ]; then
    if [ -d "$PARENT/$name" ]; then flag=//J how="junction to"; else flag=//H how="hard-linked from"; fi
    if ! out="$(cmd //c mklink "$flag" "$name" "$(cygpath -w "$PARENT/$name")" 2>&1)"; then
      echo "[post-worktree-create] $name: mklink failed: $out" >&2
      exit 1
    fi
    record "$name"
    echo "[post-worktree-create] $name: $how $PARENT"
  else
    ln -s "$PARENT/$name" "$name"
    record "$name"
    echo "[post-worktree-create] $name: linked from $PARENT"
  fi
done
