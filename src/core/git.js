// Copied from code-review src/git.js; adapted: SCAN takes the base ref ($5) and prints five parts (staged, unstaged,
// whole, others, commits) after a merge-base header field; FINISH restages and redoes the whole diff only, and prefetches
// working-tree reads (`n<path>`) only, copying at most the size cap plus a byte of each; added blobLines and splitLines, MAX_SESSION_COMMITS; dropped PROBE, PATCH_IDS,
// OBJECTS_EXIST, OLD_LINE_COUNTS, refOf, isAncestor, renames, patchIds and the helpers only they used; the private dir
// is `ct-index-<id>` and LEFT_MARK says code-together; SCAN makes a split private index whole in a shadow git dir and copies only regular files (INDEX_UNREADABLE otherwise); hooks off on every call.
import { randomBytes } from 'node:crypto';
import { exec, EXEC_MAX_OUTPUT_BYTES } from './exec.js';
import { Refusal } from './refusals.js';

export const MAX_DIFF_BYTES = 64 * 1024 * 1024;
export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_UNTRACKED_FILES = 500;
/** Commits listed in the Whole worktree view: the newest of merge-base..HEAD. */
export const MAX_SESSION_COMMITS = 500;

// Pinned so user git config (external diff, textconv, prefixes, relative paths) cannot change the parsed shape.
export const DIFF_FLAGS = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--full-index', '-M', '--src-prefix=a/', '--dst-prefix=b/', '-U3'];

// GIT_OPTIONAL_LOCKS=0 stops `status` from refreshing .git/index, but `git diff <commit>` still rewrites it;
// working-tree diffs therefore run against a private index copy (see SCAN).
// An overlay on the target's own environment, on every call (scripts included).
const BASE_ENV = { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' };

// fsmonitor off on every call: with core.fsmonitor=true even `git status` starts a detached daemon that writes into .git.
// splitIndex off on every call: with core.splitIndex=true, writing the private index writes a new `sharedindex.*` into
// the real .git; off, git still reads an existing split index and writes the private one whole.
// Hooks off on every call: a write of the private index (`update-index`) runs post-index-change, from the common dir's
// hooks or core.hooksPath; `/dev/null` is no directory, so no hook is ever found (core.hooksPath: git >= 2.9).
// (A clean/smudge filter named by the reviewed repo's own .gitattributes still runs on working-tree paths.)
const BASE_ARGS = ['-c', 'core.fsmonitor=false', '-c', 'core.splitIndex=false', '-c', 'core.hooksPath=/dev/null'];
// Every script that runs git spells it `${GIT}`, never a bare `git`: `cleanArgv` recognises a git-running script by
// this string and only then prepends the `command -v git` guard (`NEED_GIT`), which turns a missing git into GIT_UNAVAILABLE.
const GIT = `git ${BASE_ARGS.join(' ')}`;

// Variables in the target's own environment that move where git reads or writes a repository's data (git's
// \`rev-parse --local-env-vars\`, plus GIT_NAMESPACE). An inherited one would point a read at another repo, or (an
// alternate) let a private-index write find, and so freshen, the real store. Most are not inert when empty, so every
// command unsets them before anything else (\`call\`), and the scripts set only their own.
const GIT_LOCATION_VARS = ['GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_OBJECT_DIRECTORY',
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_IMPLICIT_WORK_TREE', 'GIT_GRAFT_FILE', 'GIT_INDEX_FILE', 'GIT_NO_REPLACE_OBJECTS', 'GIT_REPLACE_REF_BASE',
  'GIT_PREFIX', 'GIT_SHALLOW_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE'];
// Variables in the target's own environment that make git write trace output to a file (git's documented
// GIT_TRACE* and GIT_TRACE2* family): an inherited one would make a read write wherever it points, the tree included.
const GIT_TRACE_VARS = ['GIT_TRACE', 'GIT_TRACE_BARE', 'GIT_TRACE_CURL', 'GIT_TRACE_CURL_NO_DATA', 'GIT_TRACE_FSMONITOR', 'GIT_TRACE_PACK_ACCESS',
  'GIT_TRACE_PACKET', 'GIT_TRACE_PACKFILE', 'GIT_TRACE_PERFORMANCE', 'GIT_TRACE_REDACT', 'GIT_TRACE_REFS', 'GIT_TRACE_SETUP', 'GIT_TRACE_SHALLOW',
  'GIT_TRACE_WORKING_TREE_ENCODING', 'GIT_TRACE2', 'GIT_TRACE2_BRIEF', 'GIT_TRACE2_CONFIG_PARAMS', 'GIT_TRACE2_DST_DEBUG', 'GIT_TRACE2_ENV_VARS',
  'GIT_TRACE2_EVENT', 'GIT_TRACE2_EVENT_BRIEF', 'GIT_TRACE2_EVENT_NESTING', 'GIT_TRACE2_MAX_FILES', 'GIT_TRACE2_PARENT_NAME', 'GIT_TRACE2_PARENT_SID',
  'GIT_TRACE2_PERF', 'GIT_TRACE2_PERF_BRIEF', 'GIT_TRACE2_REDACT'];
const CLEAN_ENV = `unset ${[...GIT_LOCATION_VARS, ...GIT_TRACE_VARS].join(' ')}`;

// Exit code of a command whose git cannot be found on the target: one sh never uses for its own errors, and distinct
// from a script's other tools going missing (126/127, which stay loud errors). Mapped to GIT_UNAVAILABLE, as cc's
// EXEC_SPAWN_FAILED is when git is the command itself.
const GIT_MISSING = 12;
const NEED_GIT = `command -v git >/dev/null 2>&1 || exit ${GIT_MISSING}`;

/**
 * `argv` with the git location and trace variables unset first: scripts get it as their first line, git runs under an sh
 * that unsets them. Anything that runs git checks first that it can (`GIT_MISSING`). Whether it runs git: `{argv, git}`.
 */
const cleanArgv = (argv) => {
  if (argv[0] === 'sh' && argv[1] === '-c') {
    const git = argv[2].includes(GIT);
    return { git, argv: ['sh', '-c', `${CLEAN_ENV}\n${git ? `${NEED_GIT}\n` : ''}${argv[2]}`, ...argv.slice(3)] };
  }
  if (argv[0] === 'git') return { git: true, argv: ['sh', '-c', `${CLEAN_ENV}\n${NEED_GIT}\nexec "$@"`, 'sh', ...argv] };
  return { git: false, argv };
};

// Paths per batched script call, well under any ARG_MAX.
const SIZE_CHUNK = 200;
/** Path bytes passed to one script call; past this, a list of paths is split (or, for untracked files, handed on). */
export const ARGV_BUDGET = 256 * 1024;
const UNTRACKED_CHUNK = 100;

const REF_RE = /^[A-Za-z0-9._\/@{}^~-]+$/;
// A full hex object name.
const OID_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
/** Throws BAD_REF unless `x` is a plain ref/sha that cannot be read as an option. */
export function checkRef(x) {
  if (typeof x !== 'string' || !REF_RE.test(x) || x.startsWith('-')) throw new Refusal('BAD_REF', `not a valid ref: ${JSON.stringify(x)}`);
  return x;
}

/** Single-quotes `s` for a POSIX sh script. */
const shq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

// `bytes`: stdout stays a Buffer (scripts whose output is sliced by byte lengths).
async function call(place, argv, what, { input, ok = [0], maxBuffer = MAX_DIFF_BYTES, env, readOnly, bytes = false } = {}) {
  const clean = cleanArgv(argv);
  const r = await exec(place, clean.argv, { env: { ...BASE_ENV, ...env }, stdin: input, maxOutputBytes: maxBuffer, readOnly });
  if (clean.git && r.code === GIT_MISSING) {
    throw new Refusal('GIT_UNAVAILABLE', `git could not start on ${place.system}${place.remoteId ? `/${place.remoteId}` : ''} (not found)`);
  }
  const stdout = bytes ? r.stdout : r.stdout.toString('utf8');
  const stderr = r.stderr.toString('utf8');
  if (ok.includes(r.code)) return { code: r.code, stdout, stderr };
  throw Object.assign(new Error(`${what} failed: ${stderr.trim() || `exit ${r.code}`}`), { exitCode: r.code, stderr });
}

/** Runs git in the checkout at `place`. Resolves {code, stdout}; exit codes outside `ok` throw an Error carrying stderr. */
export const run = (place, args, opts) => call(place, ['git', ...BASE_ARGS, '-C', place.path, ...args], `git ${args[0]}`, opts);

/** Runs a POSIX sh `script` on `place`'s system with `$1` = the checkout path and `args` after it. Same contract as `run`. */
export const sh = (place, script, args = [], opts) => call(place, ['sh', '-c', script, 'sh', place.path, ...args], 'sh script', opts);

// Only a command that writes nothing may use these: they let cc's transport failures be retried. `run` and `sh` never retry.
const read = (place, args, opts) => run(place, args, { ...opts, readOnly: true });
const readSh = (place, script, args, opts) => sh(place, script, args, { ...opts, readOnly: true });

const out = async (place, args, opts) => (await read(place, args, opts)).stdout.trim();

// C-quoted so a path with a newline, quote, backslash or leading '#' stays one entry (git unquotes entries starting with ").
const cQuote = (p) => `"${[...Buffer.from(p)].map((b) => {
  if (b === 0x22 || b === 0x5c) return `\\${String.fromCharCode(b)}`;
  return b < 0x20 || b >= 0x7f ? `\\${b.toString(8).padStart(3, '0')}` : String.fromCharCode(b);
}).join('')}"`;

// Exit code of a script that finds no checkout path: one sh never uses for its own errors (dash exits 2 on a syntax or
// arithmetic error, 126/127 on a command it cannot run, 128+ on a signal), so such a failure is never read as "gone".
const PATH_MISSING = 10;
// Exit code of a FINISH that succeeded but whose trap could not remove its private dir: the output stands, the leak is warned.
const DIR_LEFT = 11;
// What a trap prints on stderr when it cannot remove its private dir.
const LEFT_MARK = 'code-together: private index dir left behind';

// Exit code of a SCAN whose base ref shares no history with HEAD (or names nothing): BASE_UNKNOWN.
const BASE_MISSING = 13;
// Exit code of a SCAN whose index is not a regular file, or whose split index could not be made whole: INDEX_UNREADABLE.
const INDEX_ODD = 14;

// Every script enters the checkout first; `$1` is its path.
const CD = 'cd -- "$1" || exit 3; shift';

// The temp base: `${TMPDIR:-/tmp}` must be absolute, free of line terminators (before and after resolving), exist, and
// resolve outside both the checkout and its common git dir (exit 7 otherwise), checked before anything is created.
// Leaves `t` (the resolved base), `r` (the checkout, resolved), `i` and `o` (the absolute index and objects paths).
const NO_EOL = `case $t in *'\n'*|*'\r'*) exit 7 ;; esac`;
const TEMP_BASE = `t=\${TMPDIR:-/tmp}
case $t in /*) ;; *) exit 7 ;; esac
${NO_EOL}
t=$(cd -- "$t" && pwd -P) || exit 7
${NO_EOL}
r=$(pwd -P) || exit 3
c=$(${GIT} rev-parse --git-common-dir) || exit 4
c=$(cd -- "$c" && pwd -P) || exit 4
case $t/ in "$r"/*|"$c"/*) exit 7 ;; esac
i=$(${GIT} rev-parse --git-path index) || exit 4
o=$(${GIT} rev-parse --git-path objects) || exit 4
case $i in /*) ;; *) i=$PWD/$i ;; esac
case $o in /*) ;; *) o=$PWD/$o ;; esac`;

const DIFF = DIFF_FLAGS.map(shq).join(' ');

// One commit record per `\x1e`, its fields split by `\x1f`; read by parseLog.
const LOG_FORMAT = '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%P%x1f%s%x1e';
const parseLog = (stdout) => stdout.split('\x1e').map((s) => s.trim()).filter(Boolean).map((rec) => {
  const [sha, short, author, date, parents, subject] = rec.split('\x1f');
  return { sha, short, author, date, subject, merge: parents.split(' ').filter(Boolean).length > 1 };
});

// First call of a session snapshot. $1 the checkout, $2 the private dir id, $3 the diff limit, $4 the output cap, $5 the
// base ref. Resolves HEAD (or the empty tree on an unborn branch) and the merge base of $5 and HEAD (exit BASE_MISSING
// when there is none), then makes `<base>/ct-index-<id>` with a copy of the index carrying the original's exact times
// (`touch -r`, so git's racy-clean decisions on it are the original's own; a missing index is not copied). A split index
// (a `sharedindex.*` beside it, or a `link` extension in it) is made whole first, in a shadow git dir holding copies of HEAD and the shared index
// files: git freshens the mtime of the shared index of every split index it reads, so the real one is never read. Only
// regular files are copied, never through a link (`cp -P`; a symlinked HEAD, a symref, is copied as the link): a FIFO or
// symlink among the `sharedindex.*` is skipped, and an index that is not a regular file, or a split index that cannot
// be made whole from the regular shared index files (none at all included), exits INDEX_ODD. On that copy
// it writes the staged diff (HEAD -> index), the unstaged diff (index -> working tree), the whole diff (merge base ->
// working tree), the untracked paths and the commits merge-base..HEAD. Removes the dir on every failure after creating it.
// Prints "<dir>\0<objects>\0<head>\0<merge base>\0" and the five byte lengths, then the five parts.
const SCAN = `[ -e "$1" ] || exit ${PATH_MISSING}
cd -- "$1" || exit 3
x=$2 max=$3 cap=$4 base=$5
${TEMP_BASE}
h=$(${GIT} rev-parse --verify --quiet 'HEAD^{commit}') || h=$(${GIT} hash-object -t tree --stdin </dev/null) || exit 4
m=$(${GIT} merge-base "$base" HEAD 2>/dev/null) || exit ${BASE_MISSING}
d=$t/ct-index-$x
mkdir -m 700 -- "$d" || exit 5
trap 'rm -rf -- "$d" || echo "${LEFT_MARK}" >&2' EXIT
mkdir -p "$d/objects/info" || exit 6
reg() { [ -f "$1" ] && [ ! -L "$1" ]; }
if [ -e "$i" ] || [ -L "$i" ]; then
  reg "$i" || exit ${INDEX_ODD}
  { cp -P -- "$i" "$d/index" && touch -r "$i" "$d/index"; } || exit 6
fi
g=\${i%/*}
k=0
for f in "$g"/sharedindex.*; do { [ -e "$f" ] || [ -L "$f" ]; } && k=1; done
# Split: any \`sharedindex.*\` entry beside the index, or a \`link\` extension in it (those bytes can also occur in a
# path: then the index is made whole needlessly, harmlessly).
if [ -e "$d/index" ] && { [ "$k" -gt 0 ] || grep -q -F link "$d/index"; }; then
  mkdir -- "$d/g" || exit 6
  for f in "$g"/sharedindex.*; do reg "$f" || continue; cp -P -- "$f" "$d/g/" || exit 6; done
  { reg "$g/HEAD" || [ -L "$g/HEAD" ]; } || exit ${INDEX_ODD}
  { cp -P -- "$g/HEAD" "$d/g/HEAD" && mv -- "$d/index" "$d/g/index"; } || exit 6
  GIT_DIR=$d/g GIT_COMMON_DIR=$c GIT_WORK_TREE=$r ${GIT} update-index --no-split-index 2>/dev/null || exit ${INDEX_ODD}
  { mv -- "$d/g/index" "$d/index" && touch -r "$i" "$d/index" && rm -rf -- "$d/g"; } || exit 6
fi
GIT_INDEX_FILE=$d/index; export GIT_INDEX_FILE
${GIT} ${DIFF} --cached "$h" > "$d/staged" || exit 8
${GIT} ${DIFF} > "$d/unstaged" || exit 8
${GIT} ${DIFF} "$m" > "$d/whole" || exit 8
${GIT} ls-files --others --exclude-standard -z > "$d/others" || exit 8
${GIT} log ${shq(LOG_FORMAT)} -n ${MAX_SESSION_COMMITS} "$m..HEAD" > "$d/commits" || exit 8
sum=65536
for p in staged unstaged whole others commits; do
  n=$(($(wc -c < "$d/$p"))) || exit 8
  [ "$n" -le "$max" ] || exit 9
  sum=$((sum + n))
  eval "n_$p=$n"
done
[ "$sum" -le "$cap" ] || exit 9
trap - EXIT
printf '%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0' "$d" "$o" "$h" "$m" "$n_staged" "$n_unstaged" "$n_whole" "$n_others" "$n_commits"
cat -- "$d/staged" "$d/unstaged" "$d/whole" "$d/others" "$d/commits"`;

// Second and last call; removes the private dir however it ends. $1 the checkout, $2 the dir, $3 the C-quoted objects
// path (alternates entry, written only when restaging), $4 the merge base (the whole diff's base), $5 the file size cap, $6 the untracked budget, $7 the
// diff limit, $8 the output cap, $9 the restage count R, then the untracked count U, R restage paths, U untracked paths,
// and prefetch items (`n<path>`, a working-tree file). One meta line per argument, in order:
// restage `-` vanished, `O` over the cap, `F` git could not stage it, `S` staged (then the whole diff is redone);
// untracked `-` vanished, `<size>` over the cap, `<size> D` deferred (once one is, all later ones are), `<size> d` diffed;
// prefetch `-` absent, `L` read it lazily, `<bytes>` its content follows.
// Prints "<meta bytes>\0<whole>\0<untracked>\0<prefetch>\0", then the four parts.
const FINISH = `d=$2
trap 'e=$?; rm -rf -- "$d" || { echo "${LEFT_MARK}" >&2; [ "$e" -ne 0 ] || exit ${DIR_LEFT}; }' EXIT
cd -- "$1" || exit 3
alt=$3 h=$4 max=$5 budget=$6 maxd=$7 cap=$8 n=$9
shift 9
u=$1; shift
r=$(pwd -P) || exit 3
GIT_INDEX_FILE=$d/index; export GIT_INDEX_FILE
: > "$d/meta" && : > "$d/tracked" && : > "$d/untracked" && : > "$d/pre" || exit 6
size() { l=$(ls -ldn -- "./$1" 2>/dev/null) || return 1; s=$(printf '%s\\n' "$l" | awk 'NR==1{print $5}'); case $s in ''|*[!0-9]*) s=0 ;; esac; }
# The blob and mode \`update-index --add\` would record for $1 (whose \`ls -ldn\` line size() left in $l): a symlink's target
# (unfiltered), else the file through its filters; 100755 when the owner may execute it and core.filemode holds. Written
# with -w while the private object dir has no alternates, so it lands there and the real store is never asked (or freshened).
blob() {
  case $l in
  l*) mode=120000; lt=$(readlink -- "./$1" && echo .) || return 1; lt=\${lt%.}; lt=\${lt%?}
      sha=$(printf '%s' "$lt" | ${GIT} hash-object -w --stdin 2>/dev/null) ;;
  -*) mode=100644; [ "$fm" = true ] && case $l in ???[xs]*) mode=100755 ;; esac
      sha=$(${GIT} hash-object -w -- "$1" 2>/dev/null) ;;
  *) return 1 ;;
  esac
}
fm=true
if [ "$n" -gt 0 ]; then
  GIT_OBJECT_DIRECTORY=$d/objects; export GIT_OBJECT_DIRECTORY
  fm=$(${GIT} config --bool --get core.filemode) || fm=true
fi
: > "$d/stage" || exit 6
k=0
for f; do [ "$k" -lt "$n" ] || break; k=$((k + 1))
  if ! size "$f"; then echo -
  elif [ "$s" -gt "$max" ]; then echo O
  elif blob "$f"; then echo "$mode $sha"
  else echo F; fi >> "$d/stage"
done
# Now the merge base's objects must resolve (staging, the redone diff): the real store joins as the alternate.
[ "$n" -eq 0 ] || printf '%s\\n' "$alt" > "$d/objects/info/alternates" || exit 6
staged=
exec 3< "$d/stage"
while [ "$n" -gt 0 ]; do f=$1; shift; n=$((n - 1)); read -r m sha <&3
  case $m in
  -|O|F) echo "$m" ;;
  *) if ${GIT} update-index --add --cacheinfo "$m" "$sha" "$f" 2>/dev/null; then echo S; staged=1; else echo F; fi ;;
  esac >> "$d/meta"
done
exec 3<&-
[ -z "$staged" ] || ${GIT} ${DIFF} "$h" > "$d/tracked" || exit 8
sum=0 defer=
while [ "$u" -gt 0 ]; do f=$1; shift; u=$((u - 1))
  if ! size "$f"; then echo -
  elif [ "$s" -gt "$max" ]; then echo "$s"
  elif [ -n "$defer" ] || { [ "$sum" -gt 0 ] && [ $((sum + s)) -gt "$budget" ]; }; then defer=1; echo "$s D"
  else ${GIT} ${DIFF} --no-index -- /dev/null "$f" >> "$d/untracked"; e=$?; [ "$e" -le 1 ] || exit 8; sum=$((sum + s)); echo "$s d"; fi >> "$d/meta"
done
pre=0
for a; do p=\${a#?}
  case $a in
  n*) f=$(realpath "./$p" 2>/dev/null && echo .); e=$?
      if [ "$e" -ge 126 ]; then echo L >> "$d/meta"; continue; fi
      f=\${f%.}; f=\${f%?}
      if [ "$e" -ne 0 ] || ! case $f in "$r"/*) true ;; *) false ;; esac || [ ! -f "$f" ]; then echo - >> "$d/meta"; continue; fi
      head -c "$((max + 1))" -- "$f" > "$d/one" || { echo L >> "$d/meta"; continue; } ;;
  esac
  s=$(($(wc -c < "$d/one")))
  if [ "$s" -gt "$max" ] || [ $((pre + s)) -gt "$budget" ]; then echo L >> "$d/meta"; continue; fi
  cat -- "$d/one" >> "$d/pre" && pre=$((pre + s)) && echo "$s" >> "$d/meta" || exit 8
done
m=$(($(wc -c < "$d/meta"))) t2=$(($(wc -c < "$d/tracked"))) ud=$(($(wc -c < "$d/untracked")))
[ "$t2" -le "$maxd" ] && [ "$ud" -le "$maxd" ] && [ $((m + t2 + ud + pre + 256)) -le "$cap" ] || exit 9
printf '%s\\0%s\\0%s\\0%s\\0' "$m" "$t2" "$ud" "$pre"
cat -- "$d/meta" "$d/tracked" "$d/untracked" "$d/pre"`;

// Best-effort removal of `<base>/ct-index-<id>` ($2) when a SCAN's outcome is unknown (the exec itself failed).
const REMOVE_BY_ID = `t=\${TMPDIR:-/tmp}; case $t in /*) ;; *) exit 0 ;; esac
t=$(cd -- "$t" && pwd -P) || exit 0
rm -rf -- "$t/ct-index-$2"`;

const ID_RE = /^[0-9a-f]{24}$/;

/** Structurally a private index dir: absolute, no `..` segment, basename `ct-index-*`. Any byte else is allowed. */
const isTempDir = (d) => typeof d === 'string' && d.startsWith('/') && !d.split('/').includes('..')
  && d.slice(d.lastIndexOf('/') + 1).startsWith('ct-index-') && d.length > d.lastIndexOf('/') + 'ct-index-'.length + 1;

// What a scan or finish may print, given its diff limit: its parts, the prefetch budget and headers.
const outputCap = (maxDiffBytes) => Math.min(4 * maxDiffBytes + 64 * 1024, EXEC_MAX_OUTPUT_BYTES);

const TEMP_TEXT = {
  5: (place) => `could not create a private index dir in TMPDIR on ${place.system}`,
  6: (place) => `could not prepare the private index in TMPDIR on ${place.system} (creating its objects dir or copying the index failed)`,
  7: (place) => `TMPDIR on ${place.system} is not an existing absolute directory outside the checkout and its git dir`,
};

/** `count` NUL-terminated byte lengths (or fields) off the front of `buf`: [fields, rest]. */
function header(buf, count) {
  const fields = [];
  let at = 0;
  for (let k = 0; k < count; k++) {
    const end = buf.indexOf(0, at);
    if (end < 0) throw new Error(`sh script printed a malformed header (${count} fields expected)`);
    fields.push(buf.subarray(at, end).toString('utf8'));
    at = end + 1;
  }
  return [fields, buf.subarray(at)];
}

/** Splits `buf` into parts of the given byte lengths; they must cover it exactly. */
function parts(buf, lengths) {
  const out = [];
  let at = 0;
  for (const n of lengths.map(Number)) {
    out.push(buf.subarray(at, at + n));
    at += n;
  }
  if (at !== buf.length) throw new Error(`sh script printed ${buf.length} bytes after its header, ${at} announced`);
  return out;
}

// A script's trap could not remove its private dir (LEFT_MARK on stderr): it sits in the target's tmp, never in the tree.
const warnLeft = (place, dir) => console.warn(`code-together: could not remove the private index dir ${dir} on ${place.system} (the script's cleanup failed)`);

async function removeById(place, id) {
  await sh(place, REMOVE_BY_ID, [id]).catch((e) => {
    console.warn(`code-together: could not remove the private index dir ct-index-${id} on ${place.system}: ${e.message}`);
  });
}

/** Best-effort removal of a private index dir a scan left: a failure is a warning naming it (it sits in the target's tmp, never in the tree). */
export const discardTemp = (place, dir) => removeTemp(place, dir).catch((e) => {
  console.warn(`code-together: could not remove the private index dir ${dir} on ${place.system}: ${e.message}`);
});

/**
 * First of the two calls of a session snapshot: the staged, unstaged and whole diffs on a private index copy, the
 * untracked list and the commits merge-base(`base`, HEAD)..HEAD. `base` is a ref (checked by `checkRef`).
 * Resolves {dir, objects, head, mergeBase, staged, unstaged, whole (diff texts), others (paths), commits (log rows)};
 * the private dir is left for `finishWorktree`. A missing checkout is CHECKOUT_GONE; a base with no merge base
 * BASE_UNKNOWN; a bad TMPDIR TEMP_UNUSABLE; output over the limit DIFF_TOO_LARGE.
 */
export async function scanWorktree(place, { base, maxDiffBytes }) {
  checkRef(base);
  const id = randomBytes(12).toString('hex');
  if (!ID_RE.test(id)) throw new Error(`bad private dir id ${id}`);
  const cap = outputCap(maxDiffBytes);
  let r;
  try {
    r = await call(place, ['sh', '-c', SCAN, 'sh', place.path, id, String(maxDiffBytes), String(cap), base], 'sh script',
      { ok: [0, PATH_MISSING, 5, 6, 7, 9, BASE_MISSING, INDEX_ODD], maxBuffer: cap, bytes: true });
  } catch (e) {
    // 3, 4 and 8 end before the dir exists or with the trap removing it; anything else (the exec failed, an unknown
    // exit) leaves the dir's fate unknown, so it is removed by id.
    if (e instanceof Refusal || ![3, 4, 8].includes(e.exitCode)) await removeById(place, id);
    else if (e.stderr?.includes(LEFT_MARK)) warnLeft(place, `ct-index-${id}`);
    throw e;
  }
  if (r.code !== 0 && r.stderr.includes(LEFT_MARK)) warnLeft(place, `ct-index-${id}`);
  if (r.code === PATH_MISSING) throw new Refusal('CHECKOUT_GONE', `${place.path} no longer exists`);
  if (r.code === BASE_MISSING) throw new Refusal('BASE_UNKNOWN', `${base} names no commit sharing history with HEAD`);
  if (r.code === INDEX_ODD) throw new Refusal('INDEX_UNREADABLE', `the index of ${place.path} is not a regular file, or its split index cannot be made whole from its regular shared index files`);
  if (TEMP_TEXT[r.code]) throw new Refusal('TEMP_UNUSABLE', TEMP_TEXT[r.code](place));
  if (r.code === 9) throw new Refusal('DIFF_TOO_LARGE', 'output exceeds the size limit');
  // The script's trap is disarmed once it succeeds: from here the dir is ours, so any failure to read its output removes it.
  try {
    const [[dir, objects, head, mergeBase, ...lengths], rest] = header(r.stdout, 9);
    // The script prints `<base>/ct-index-<id>`; anything else names no dir it made.
    if (!isTempDir(dir) || dir.slice(dir.lastIndexOf('/') + 1) !== `ct-index-${id}`) {
      throw new Refusal('TEMP_UNUSABLE', `private index: the scan script printed no private index dir (${JSON.stringify(dir)})`);
    }
    const [staged, unstaged, whole, others, commits] = parts(rest, lengths).map((b) => b.toString('utf8'));
    return {
      dir, objects, head, mergeBase, staged, unstaged, whole,
      others: others.split('\0').filter((p) => p && !p.endsWith('/')),
      commits: parseLog(commits),
    };
  } catch (e) {
    await removeById(place, id);
    throw e;
  }
}

/**
 * Second call: restages `restage` and redoes the whole diff against `mergeBase`, diffs `untracked` (in order, within the
 * budget) and reads `prefetch` (working-tree paths), then removes the private dir; when it fails, the caller removes it
 * (`discardTemp`). Resolves {restage: [meta], untracked: [meta], prefetch: [null | 'lazy' | {content}],
 * whole (the redone diff, '' when nothing was staged), untrackedDiff}.
 */
export async function finishWorktree(place, { dir, objects, mergeBase, maxFileBytes, maxDiffBytes, restage, untracked, prefetch }) {
  const cap = outputCap(maxDiffBytes);
  const items = prefetch.map((path) => `n${path}`);
  const args = [dir, cQuote(objects), mergeBase, String(maxFileBytes), String(Math.floor(maxDiffBytes / 3)), String(maxDiffBytes), String(cap),
    String(restage.length), String(untracked.length), ...restage, ...untracked, ...items];
  const r = await call(place, ['sh', '-c', FINISH, 'sh', place.path, ...args], 'sh script', { ok: [0, 6, 9, DIR_LEFT], maxBuffer: cap, bytes: true });
  if (r.code === DIR_LEFT) warnLeft(place, dir); // the diff succeeded: it is answered
  else if (r.code !== 0) {
    if (r.code === 6) throw new Refusal('TEMP_UNUSABLE', TEMP_TEXT[6](place));
    throw new Refusal('DIFF_TOO_LARGE', 'output exceeds the size limit');
  }
  const [lengths, rest] = header(r.stdout, 4);
  const [meta, whole, untrackedDiff, pre] = parts(rest, lengths);
  const lines = meta.toString('utf8').split('\n').slice(0, -1);
  if (lines.length !== restage.length + untracked.length + items.length) {
    throw new Error(`sh script answered ${lines.length} meta lines for ${restage.length + untracked.length + items.length} arguments`);
  }
  let at = 0;
  const read = lines.slice(restage.length + untracked.length).map((l) => {
    if (l === '-') return null;
    if (l === 'L') return 'lazy';
    const n = Number(l);
    const content = pre.subarray(at, at + n).toString('utf8');
    at += n;
    return { content };
  });
  return {
    restage: lines.slice(0, restage.length), untracked: lines.slice(restage.length, restage.length + untracked.length),
    prefetch: read, whole: whole.toString('utf8'), untrackedDiff: untrackedDiff.toString('utf8'),
  };
}

/** Removes a private index dir; refuses any path not named `ct-index-*`. */
export async function removeTemp(place, dir) {
  if (!isTempDir(dir)) throw new Error(`refusing to remove ${JSON.stringify(dir)}: not a private index dir`);
  await call(place, ['rm', '-rf', '--', dir], 'rm');
}

/** True when `place.path` exists on its system (symlinks followed). */
export async function exists(place) {
  return (await call(place, ['sh', '-c', '[ -e "$1" ]', 'sh', place.path], 'exists', { ok: [0, 1], readOnly: true })).code === 0;
}

export const emptyTree = (place) => out(place, ['hash-object', '-t', 'tree', '--stdin']);

/** First parent of `sha`, or null for a root commit. */
export async function parentOf(place, sha) {
  const line = await out(place, ['rev-list', '--parents', '-n1', sha]);
  return line.split(' ')[1] ?? null;
}

/** Raw unified diff between two trees/commits. */
export const diffBetween = (place, from, to, opts) => read(place, [...DIFF_FLAGS, from, to], opts).then((r) => r.stdout);

/** Splits file content into lines; a trailing newline does not add an empty line. */
export function splitLines(content) {
  const lines = content.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** The lines of blob `sha` (a full object name, as a `--full-index` diff header names it), or null when the store lacks it. */
export async function blobLines(place, sha) {
  if (typeof sha !== 'string' || !OID_RE.test(sha)) throw new Refusal('BAD_REF', `not a full object name: ${JSON.stringify(sha)}`);
  const r = await read(place, ['cat-file', 'blob', sha], { ok: [0, 128] });
  return r.code === 0 ? splitLines(r.stdout) : null;
}

// One line per argument: its lstat size (`ls -ldn` reports a symlink itself), or `-` when it does not exist.
// Names are never echoed, so a newline in one cannot shift the lines.
const SIZES = `${CD}
for f; do s=$(ls -ldn -- "./$f" 2>/dev/null) && printf '%s\\n' "$s" | awk 'NR==1{print $5}' || echo -; done`;

/** lstat size of each relative path (null = absent; a device = 0), in argument order. */
export async function sizes(place, rels) {
  const res = [];
  for (let i = 0; i < rels.length; i += SIZE_CHUNK) {
    const chunk = rels.slice(i, i + SIZE_CHUNK);
    const got = (await readSh(place, SIZES, chunk)).stdout.split('\n').slice(0, -1);
    if (got.length !== chunk.length) throw new Error(`sizes: ${got.length} answers for ${chunk.length} paths`);
    res.push(...got.map((s) => (s === '-' ? null : Number(s) || 0)));
  }
  return res;
}

// Each argument's diff as an addition, concatenated (`--no-index` exits 1 when files differ).
const DIFF_UNTRACKED = `${CD}
for f; do ${GIT} ${DIFF_FLAGS.map(shq).join(' ')} --no-index -- /dev/null "$f"; s=$?; [ "$s" -le 1 ] || exit "$s"; done`;

/**
 * Diffs of untracked files as additions, in order. `files` is [{rel, size}]; one call per chunk of at most
 * UNTRACKED_CHUNK paths and a third of `opts.maxBuffer` in summed size, so a chunk stays under the per-call fence.
 */
export async function diffUntrackedBatch(place, files, opts = {}) {
  const budget = (opts.maxBuffer ?? MAX_DIFF_BYTES) / 3;
  let text = '';
  let chunk = [];
  let sum = 0;
  const flush = async () => {
    if (chunk.length) text += (await readSh(place, DIFF_UNTRACKED, chunk, opts)).stdout;
    chunk = [];
    sum = 0;
  };
  for (const { rel, size } of files) {
    if (chunk.length && (chunk.length >= UNTRACKED_CHUNK || sum + size > budget)) await flush();
    chunk.push(rel);
    sum += size;
  }
  await flush();
  return text;
}

// Prints a working-tree file that resolves inside the checkout and is a regular file; exit 3 otherwise.
// The trailing `.` keeps a name ending in a newline intact through command substitution.
const READ_FILE = `${CD}
r=$(pwd -P) || exit 3
f=$(realpath "./$1" 2>/dev/null && echo .); s=$?; [ "$s" -eq 0 ] || exit "$s"
f=\${f%.}; f=\${f%?}
case $f in "$r"/*) ;; *) exit 3 ;; esac
[ -f "$f" ] || exit 3
exec cat -- "$f"`;

/** Working-tree content of `rel`, or null when absent, unreadable or outside the checkout. Over MAX_DIFF_BYTES: DIFF_TOO_LARGE. */
export async function readWorktreeFile(place, rel) {
  try {
    return (await readSh(place, READ_FILE, [rel])).stdout;
  } catch (e) {
    if (e instanceof Refusal || e.exitCode === 126 || e.exitCode === 127) throw e; // a missing tool fails loudly
    return null;
  }
}

