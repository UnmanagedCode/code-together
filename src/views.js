import { createHash } from 'node:crypto';
import { parseDiff, fileLevelHunk } from './core/diff.js';
import { Refusal, refuse, attempt } from './core/refusals.js';
import { UNREACHABLE } from './core/exec.js';
import { lookupCheckout } from './core/checkouts.js';
import * as git from './core/git.js';
import * as store from './core/store.js';
import { followThreads, threadFiles } from './core/follow.js';

/** The session's views, by name: what each one diffs is in `buildSessionSnapshot`. */
export const VIEWS = ['round', 'staged', 'whole'];

/** Refusals that mean the session's checkout cannot be read now: a read answers `viewError` instead of views. */
export const UNREADABLE = ['CHECKOUT_GONE', 'TEMP_UNUSABLE', 'BASE_UNKNOWN', 'INDEX_UNREADABLE', 'DIFF_TOO_LARGE', ...UNREACHABLE];

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

const tooLargeFile = (rel, status = 'added') => {
  const f = { path: rel, oldPath: null, status, binary: false, tooLarge: true, additions: 0, deletions: 0, hunks: [] };
  f.hunks.push(fileLevelHunk(f));
  return f;
};

// What the finishing call is given, from the scan: which paths to restage, which untracked ones to pass (up to the count
// cap and ARGV_BUDGET), which working-tree files to prefetch. Pure.
// A restage candidate is a path the whole diff shows deleted while the index lacks it (it is not a deletion of the
// unstaged diff): `git rm --cached` (the file is on disk, untracked or ignored) or `git rm` (it is gone). FINISH tells them
// apart by the working tree (`-` vanished) and restages the ones on disk, so they show once, against the merge base.
// Candidates on the untracked list come first; the others are passed up to ARGV_BUDGET, past it they stay deleted.
function planFinish(scan, limits, prefetch) {
  const whole = parseDiff(scan.whole);
  const others = new Set(scan.others);
  const goneFromDisk = new Set(parseDiff(scan.unstaged).filter((f) => f.status === 'deleted').map((f) => f.path));
  const dropped = whole.filter((f) => f.status === 'deleted' && !goneFromDisk.has(f.path)).map((f) => f.path);
  const restage = dropped.filter((p) => others.has(p));
  let bytes = restage.reduce((n, p) => n + Buffer.byteLength(p) + 1, 0);
  for (const p of dropped.filter((x) => !others.has(x))) {
    bytes += Buffer.byteLength(p) + 1;
    if (bytes > git.ARGV_BUDGET) break;
    restage.push(p);
  }
  // Past the count cap a path is tooLarge whatever its size, so only the first `maxUntracked` are measured.
  const counted = scan.others.slice(0, limits.maxUntracked);
  let passed = 0;
  for (let bytes = 0; passed < counted.length; passed++) {
    bytes += Buffer.byteLength(counted[passed]) + 1;
    if (bytes > git.ARGV_BUDGET) break; // the rest (rare) are measured and diffed by the batched helpers
  }
  const reads = [...new Set(prefetch)];
  return { whole, restage, counted, passed, reads };
}

/** A view's files and the fingerprint of their entries. */
const view = (files) => ({ files, fingerprint: sha256(JSON.stringify(files)) });

/**
 * The session's live views in two exec calls (scan, then finish), plus the batched untracked helpers past the
 * untracked budget. `base` is the session's base branch; `prefetch` names working-tree files read in the second call.
 * - round: index -> working tree, plus untracked files;
 * - staged: HEAD -> index;
 * - whole: merge-base(base, HEAD) -> working tree, plus untracked files (a path the index dropped but the working
 *   tree keeps is restaged, so it shows once, against the merge base).
 * Resolves {headSha, mergeBase, views: {round, staged, whole}: {files, fingerprint}, commits, lines(view, side, path)}.
 */
export async function buildSessionSnapshot(place, base, prefetch = [], given = {}) {
  const limits = { maxFileBytes: git.MAX_FILE_BYTES, maxUntracked: git.MAX_UNTRACKED_FILES, maxDiffBytes: git.MAX_DIFF_BYTES, ...given };
  const scan = await git.scanWorktree(place, { base, maxDiffBytes: limits.maxDiffBytes });
  // The private dir is ours until FINISH's trap removes it: a failure on the way there (or of FINISH) removes it.
  let plan;
  let done;
  try {
    plan = planFinish(scan, limits, prefetch);
    done = await git.finishWorktree(place, {
      dir: scan.dir, objects: scan.objects, mergeBase: scan.mergeBase, maxFileBytes: limits.maxFileBytes, maxDiffBytes: limits.maxDiffBytes,
      restage: plan.restage, untracked: plan.counted.slice(0, plan.passed), prefetch: plan.reads,
    });
  } catch (e) {
    await git.discardTemp(place, scan.dir);
    throw e;
  }
  const { restage, counted, passed, reads } = plan;
  // Over the cap (O) or unreadable to git (F): listed, not diffed. Vanished (-): it stays deleted.
  const oversize = restage.filter((_, i) => done.restage[i] === 'O' || done.restage[i] === 'F');
  const wholeTracked = (done.restage.includes('S') ? parseDiff(done.whole) : plan.whole).filter((f) => !oversize.includes(f.path));
  const overflow = counted.slice(passed);
  const overflowSizes = overflow.length ? await git.sizes(place, overflow) : [];
  const deferred = [];
  const extra = [];
  for (const [i, rel] of scan.others.entries()) {
    if (i >= limits.maxUntracked) extra.push(tooLargeFile(rel));
    else if (i < passed) {
      const [size, how] = done.untracked[i].split(' ');
      if (how === 'D') deferred.push({ rel, size: Number(size) });
      else if (how !== 'd') extra.push(tooLargeFile(rel)); // vanished, or over the size cap
    } else {
      const size = overflowSizes[i - passed] ?? Infinity; // vanished mid-read: treat as too large to show
      if (size > limits.maxFileBytes) extra.push(tooLargeFile(rel));
      else deferred.push({ rel, size });
    }
  }
  let text = done.untrackedDiff;
  if (deferred.length) text += await git.diffUntrackedBatch(place, deferred, { maxBuffer: limits.maxDiffBytes });
  // Untracked files belong to both working-tree views; a restaged path is untracked in Round only.
  const untracked = [...parseDiff(text), ...extra];
  const restaged = new Set(restage);
  const prefetched = new Map(reads.map((p, i) => [p, done.prefetch[i]]));
  // Why the prefetch skipped a path: its own size ('tooLarge'), or its byte total over the reads ('readLimit'). With
  // nothing read before a skipped path only its size (or a failed read) can explain it; after a read, it is measured.
  const skipped = new Map();
  const measure = [];
  let readBefore = false;
  reads.forEach((p, i) => {
    const got = done.prefetch[i];
    if (got === 'lazy') { if (readBefore) measure.push(p); else skipped.set(p, 'tooLarge'); }
    else if (got?.content) readBefore = true;
  });
  const measured = measure.length ? await git.sizes(place, measure) : [];
  measure.forEach((p, i) => skipped.set(p, (measured[i] ?? Infinity) > limits.maxFileBytes ? 'tooLarge' : 'readLimit'));
  const views = {
    round: view([...parseDiff(scan.unstaged), ...untracked]),
    staged: view(parseDiff(scan.staged)),
    whole: view([...wholeTracked, ...untracked.filter((f) => !restaged.has(f.path)), ...oversize.map((rel) => tooLargeFile(rel, 'modified'))]),
  };

  /** Working-tree lines of `rel` (prefetched, else read), or null when absent. */
  async function worktreeLines(rel) {
    const got = prefetched.get(rel);
    const content = got !== undefined && got !== 'lazy' ? got?.content ?? null : await git.readWorktreeFile(place, rel);
    return content === null ? null : git.splitLines(content);
  }
  /**
   * Working-tree lines of `rel` as prefetched: null when absent, undefined when not asked for; past the prefetch caps,
   * why: 'tooLarge' (over the per-file size cap) or 'readLimit' (over the prefetch's byte total).
   */
  function prefetchedLines(rel) {
    const got = prefetched.get(rel);
    if (got === undefined) return undefined;
    if (got === 'lazy') return skipped.get(rel);
    return got === null ? null : git.splitLines(got.content);
  }
  return {
    headSha: scan.head, mergeBase: scan.mergeBase, views, commits: scan.commits, worktreeLines, prefetchedLines,
    /** Lines of `f` (an entry of view `name`) on `side`, or null when the file is absent there. */
    lines: (name, f, side) => sideLines(place, f, side, name === 'staged' ? null : worktreeLines),
  };
}

const ABSENT = /^0+$/;

/**
 * Lines of file entry `f` on `side`: blob ids from its `--full-index` header for every non-working-tree side; the new
 * side through `worktree` (a path reader) when the view's new side is the working tree, else the new blob. Null when absent.
 */
async function sideLines(place, f, side, worktree) {
  if (side === 'new' && worktree) return worktree(f.path);
  const blob = side === 'old' ? f.oldBlob : f.newBlob;
  if (!blob || ABSENT.test(blob)) return null;
  return git.blobLines(place, blob);
}

/** One commit of merge-base..HEAD (named by its full sha or a prefix of at least 7) as read-only files, or COMMIT_NOT_IN_SESSION. */
export async function commitFiles(place, snap, sha) {
  const hit = typeof sha === 'string' && sha.length >= 7 ? snap.commits.find((c) => c.sha.startsWith(sha)) : null;
  if (!hit) throw new Refusal('COMMIT_NOT_IN_SESSION', `${sha} is not a commit of this session (merge base..HEAD)`);
  const parent = (await git.parentOf(place, hit.sha)) ?? (await git.emptyTree(place));
  const files = parseDiff(await git.diffBetween(place, parent, hit.sha));
  return { commit: { sha: hit.sha, subject: hit.subject }, files, lines: (f, side) => sideLines(place, f, side, null) };
}

/** A file entry as listed: its identity and counts, its hunk ids, and `sig` (the UI refetches a file whose sig moved). */
export const fileEntry = (f) => ({
  path: f.path, oldPath: f.oldPath, status: f.status, binary: f.binary, tooLarge: Boolean(f.tooLarge),
  additions: f.additions, deletions: f.deletions, hunkIds: f.hunks.map((h) => h.id), sig: sha256(JSON.stringify(f)).slice(0, 16),
});

/**
 * Lazy, memoised view of a session's checkout and snapshot for one request: `snapshot()` runs at most once, reading
 * the working-tree files `prefetch` names, and those of the session's line threads, in the same call. Every snapshot
 * follows the line threads (`followThreads`) on `session` before anyone reads it; `persist(snap)`, when given, is
 * called once the follow changed a thread. A worktree cc no longer lists is CHECKOUT_GONE.
 */
export function sessionEnv(session, prefetch = [], { persist } = {}) {
  let co;
  let snap;
  const env = {
    async checkout() {
      co ??= lookupCheckout({ project: session.project, worktree: session.worktree }).catch((e) => {
        if (e instanceof Refusal && e.code === 'CHECKOUT_UNKNOWN') throw new Refusal('CHECKOUT_GONE', `worktree ${session.worktree} of ${session.project} no longer exists`);
        throw e;
      });
      return co;
    },
    snapshot() {
      snap ??= (async () => {
        // Region files first: the prefetch's byte total goes to attribution before the threads.
        const files = [...new Set([...prefetch, ...threadFiles(session)])];
        const s = await buildSessionSnapshot((await env.checkout()).place, session.baseBranch, files);
        const followed = followThreads(session, s);
        if (persist && (followed.moved || followed.outdated)) await persist(s);
        return s;
      })();
      return snap;
    },
    /** The snapshot, or a `viewError` {code, reason} when the checkout cannot be read now. */
    async readable() {
      try {
        return { snap: await env.snapshot(), viewError: null };
      } catch (e) {
        if (e instanceof Refusal && UNREADABLE.includes(e.code)) return { snap: null, viewError: { code: e.code, reason: e.message } };
        throw e;
      }
    },
  };
  return env;
}

/**
 * Read path: `fn(session, env)` on the stored session, lock-free; `prefetch(session)` names the working-tree files the
 * snapshot reads. A snapshot that moved or outdated a line thread persists that follow (and only that) under the
 * session's lock, on the session as stored then, unless `persist` is false (a read that must write nothing at all).
 */
export function viewSession(id, fn, { prefetch, persist: persists = true } = {}) {
  const session = store.read(id);
  if (!session) return refuse('SESSION_UNKNOWN', `unknown session: ${id}`);
  const persist = persists ? (snap) => store.mutate(id, (stored) => { followThreads(stored, snap); return { ok: true }; }) : undefined;
  return fn(session, sessionEnv(session, prefetch?.(session), { persist }));
}

/** Write path: `fn(session, env)` under the session's lock (`store.mutate`: persisted when changed, the threads' follow included, not on a refusal). */
export function inSession(id, fn, { prefetch } = {}) {
  return store.mutate(id, (session) => fn(session, sessionEnv(session, prefetch?.(session))));
}

const invalid = (reason) => new Refusal('INVALID_ARGUMENT', reason);

/** The files of one view of the session (or, with `commit`, of that commit), and how to read their lines. Whole worktree alone drills into commits. */
async function pick(env, { view: name, commit }) {
  if (!VIEWS.includes(name)) throw invalid(`view must be one of ${VIEWS.join(', ')}`);
  if (commit !== undefined && name !== 'whole') throw invalid('a commit is read from the whole view only');
  const snap = await env.snapshot();
  if (commit === undefined) return { files: snap.views[name].files, lines: (f, side) => snap.lines(name, f, side), commit: null };
  return commitFiles((await env.checkout()).place, snap, commit);
}

const fileOf = (files, path) => {
  const f = files.find((x) => x.path === path);
  if (!f) throw new Refusal('FILE_NOT_IN_VIEW', `${path} is not in this view`);
  return f;
};

/**
 * Line counts `{old, new}` of a text file entry, as `…/file` reports each side's `total`: the side it exists on is read
 * (one call), the other derived (every old line is kept or deleted). Null for an absent side; both null for binary or tooLarge.
 */
async function lineCount(f, lines) {
  if (f.binary || f.tooLarge) return { old: null, new: null };
  if (f.status === 'deleted') return { old: (await lines(f, 'old'))?.length ?? null, new: null };
  const n = (await lines(f, 'new'))?.length ?? null;
  if (n === null || f.status === 'added') return { old: null, new: n };
  return { old: n - f.additions + f.deletions, new: n };
}

/** The files of a view with their hunks; one file (`path`) also carries its `lineCount`. A commit's files are read-only. */
export const sessionDiff = (id, { view, path, commit } = {}) => attempt(() => viewSession(id, async (session, env) => {
  const got = await pick(env, { view, commit });
  const files = path === undefined ? got.files : [fileOf(got.files, path)];
  const out = await Promise.all(files.map(async (f) => ({
    ...fileEntry(f), hunks: f.hunks, lineCount: path === undefined ? null : await lineCount(f, got.lines),
  })));
  return { ok: true, view, commit: got.commit, readOnly: view === 'staged' || got.commit !== null, files: out };
}));

/** A window [start, end] (default: the whole file) of one side of a file of a view (or commit), for context expansion. */
export const sessionFile = (id, { view, path, side = 'new', commit, start, end } = {}) => attempt(() => viewSession(id, async (session, env) => {
  if (typeof path !== 'string' || !path) throw invalid('path is required');
  if (!['old', 'new'].includes(side)) throw invalid('side must be old or new');
  const got = await pick(env, { view, commit });
  const f = fileOf(got.files, path);
  if (f.binary || f.tooLarge) throw new Refusal('BINARY_FILE', `${path} has no lines to show (binary or too large)`);
  const all = await got.lines(f, side);
  if (!all) throw new Refusal('FILE_NOT_IN_VIEW', `${path} does not exist on the ${side} side`);
  const from = start === undefined ? 1 : Number(start);
  const to = end === undefined ? all.length : Number(end);
  const whole = start === undefined && end === undefined; // an empty file's whole is no lines
  if (!whole && (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > all.length || from > to)) {
    throw invalid(`start and end must be integers within 1..${all.length}`);
  }
  return { ok: true, path, side, total: all.length, lines: all.slice(from - 1, to).map((text, i) => ({ n: from + i, text })) };
}));
