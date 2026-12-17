import { createHash } from 'node:crypto';
import { normalizeVerdict, regionJudge } from './proposals.js';

// What a reopened round carries back to `ready_round`: the user's judgement of each live change, keyed by its content.
// Hunk ids number identical changes by occurrence and change with every edit, so they can't carry a verdict across a
// re-propose; the content key has no occurrence, and a key that would carry two judgements is dropped, never guessed.

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/**
 * A live hunk's content key: its file, its kind and its changed lines (`+text`/`-text`, a `\` line after one without
 * a final newline), without its occurrence among identical changes; a file-level hunk keys by its id, a content hash
 * only when its file entry names its blobs (`contentHashed`).
 */
export function carryKey(file, h) {
  const body = h.kind === 'text'
    ? h.lines.filter((l) => l.t !== 'ctx').map((l) => `${l.t === 'add' ? '+' : '-'}${l.text}${l.noEol ? '\n\\' : ''}`).join('\n')
    : h.id;
  return sha256(`${file}\0${h.kind}\0${body}`).slice(0, 16);
}

/**
 * Whether hunk `h` of file entry `f` keys by its content: a text hunk always; a file-level hunk only when its file names
 * a blob and is not `tooLarge`. A synthesized entry (`tooLargeFile`, `src/views.js`: over the size or count cap) has
 * no blobs, so its id hashes only path and status and stays the same when the file is rewritten.
 */
const contentHashed = (f, h) => h.kind === 'text' || (!f.tooLarge && Boolean(f.oldBlob || f.newBlob));

/**
 * The judgements to carry, `[{key, verdict}]`: each live Round hunk (of `files`) is judged by every region holding it
 * (`attribution`'s `liveHunkIds`, judged by its proposal's verdict and accepted hunks, `regionJudge`), a hunk no region
 * holds is unjudged. A key is kept only when all its hunks are judged alike, `approved` or `rejected`. A hunk whose
 * content is not hashed (`contentHashed`) carries nothing: its key could match a rewrite the user never saw.
 */
export function carryOf(attribution, files, proposals) {
  const judged = new Map(); // live hunk id → the judgements of the regions holding it
  for (const p of proposals) {
    const judge = regionJudge({ verdict: p.verdict?.value ?? null, accepted: p.accepted });
    for (const r of attribution.proposals[p.id]?.regions ?? []) {
      for (const hid of r.liveHunkIds) {
        if (!judged.has(hid)) judged.set(hid, []);
        judged.get(hid).push(judge(r.hunkId));
      }
    }
  }
  const byKey = new Map(); // key → the set of judgements its hunks got
  for (const f of files) {
    for (const h of f.hunks.filter((x) => contentHashed(f, x))) {
      const key = carryKey(f.path, h);
      if (!byKey.has(key)) byKey.set(key, new Set());
      for (const v of judged.get(h.id) ?? [null]) byKey.get(key).add(v);
    }
  }
  return [...byKey].filter(([, vs]) => vs.size === 1 && ['approved', 'rejected'].includes([...vs][0])).map(([key, vs]) => ({ key, verdict: [...vs][0] }));
}

/**
 * Judges proposal `p` (its `hunks` the re-read live ones, with their file) by `carry`: its hunks carried `approved`
 * are accepted; it is `rejected` when every hunk carried a judgement and one is `rejected` (Reject rest, with some
 * accepted), else without a verdict; a hunk whose key the carry lacks (new, changed, or not content-hashed) is
 * unjudged. Written in `normalizeVerdict`'s form, the verdict stamped `seq` and `at`.
 */
export function applyCarry(p, carry, seq, at) {
  const of = new Map(carry.map((c) => [c.key, c.verdict]));
  const js = p.hunks.map((h) => ({ id: h.id, j: of.get(carryKey(h.file, h)) ?? null }));
  const accepted = js.filter((x) => x.j === 'approved').map((x) => x.id);
  const verdict = js.every((x) => x.j) && js.some((x) => x.j === 'rejected') ? 'rejected' : null;
  const f = normalizeVerdict(p, verdict, accepted);
  p.verdict = f.verdict === null ? null : { value: f.verdict, seq, at };
  p.accepted = f.accepted;
}
