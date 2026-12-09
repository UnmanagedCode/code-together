// Copied from code-review frontend/src/state/fileDiff.ts; adapted: a session view's file (or a commit's) by sig; no commit-list, past-round, comparison or thread modes; imports point into `core/`
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { contextBaseline, trimContext } from '@/core/lib/contextLines';
import { buildRows, gapNeeds, gapSpans, type Expansion, type Expansions, type Row } from '@/core/lib/diffRows';
import * as ep from '@/lib/endpoints';
import { errorText } from '@/core/lib/refusals';
import type { Side } from '@/core/lib/types';
import { ignoreWhitespace } from '@/core/lib/whitespace';
import { useDiffPrefs } from './diffPrefs';
import { useDiffEntry, type DiffScope } from './diffResource';

export const EXPAND_STEP = 20;
const NONE: Expansion = { top: 0, bottom: 0 };
/** Per gap and edge, `pick` of the two expansions. */
const combine = (a: Expansions, b: Expansions, pick: (x: number, y: number) => number): Expansions => {
  const out: Expansions = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k] ?? NONE; const y = b[k] ?? NONE;
    out[k] = { top: pick(x.top, y.top), bottom: pick(x.bottom, y.bottom) };
  }
  return out;
};

export interface FileDiffOptions extends DiffScope {
  path: string | undefined;
  /** The `sig` of the open file in the view's file list; undefined until that list has loaded. The file is refetched when it differs from the cached diff's. */
  sig?: string;
}

/**
 * The open file's hunks and its expandable context. `rows` show the Diff options (`useDiffPrefs`) over git's hunks,
 * display only: fewer context lines trim hunk-edge context into the gaps, more open a baseline of each gap edge beside a
 * hunk, and Ignore whitespace merges whitespace-only pairs. `file.hunks` stay git's.
 */
export function useFileDiff({ sessionId, view, commit, path, sig }: FileDiffOptions) {
  const prefs = useDiffPrefs();
  const fetched = useDiffEntry({ sessionId, view, commit }, path, sig);
  const switching = fetched.placeholder;

  const file = fetched.data;
  const side: Side = file?.status === 'deleted' ? 'old' : 'new';

  const [expansions, setExpansions] = useState<Expansions>({});
  // The context baseline whose lines have been fetched; what shows is at most the one wanted now.
  const [baseline, setBaseline] = useState<Expansions>({});
  const [fetchedTexts, setTexts] = useState<Record<number, string>>({});
  const [total, setTotal] = useState<number | null>(null);
  // What the view is of; the reset and the total effects both key on it, so the total is re-set whenever it is cleared.
  const scope = [sessionId, view, commit, path].join('\0');
  useEffect(() => { setExpansions({}); setBaseline({}); setTexts({}); textsRef.current = {}; setTotal(null); }, [scope]);

  const shownTotal = total;
  const shown = useMemo(() => {
    if (!file || file.binary || file.tooLarge) return { hunks: [], seeded: {} };
    const trimmed = trimContext(file.hunks, prefs.context, { keepTail: shownTotal != null, side });
    return { hunks: prefs.ignoreWhitespace ? ignoreWhitespace(trimmed.hunks) : trimmed.hunks, seeded: trimmed.seeded };
  }, [file, prefs.context, prefs.ignoreWhitespace, shownTotal, side]);
  const texts = useMemo(() => ({ ...fetchedTexts, ...shown.seeded }), [fetchedTexts, shown.seeded]);
  const textsRef = useRef(texts);
  textsRef.current = texts;

  const expandable = !!file && !file.binary && !file.tooLarge && file.hunks.some((h) => h.kind === 'text');
  const hunkSig = file ? file.hunks.map((h) => h.id).join() : '';
  const lineCount = file?.lineCount;
  useEffect(() => {
    if (!expandable || !lineCount || !path || switching) return;
    setTotal(lineCount[side]);
  }, [scope, side, expandable, hunkSig, lineCount?.old, lineCount?.new, switching]);

  const ensureTexts = useCallback(async (spanFrom: number, spanTo: number, next: { top: number; bottom: number }) => {
    if (!path || switching) return;
    const want: [number, number][] = [];
    if (next.top) want.push([spanFrom, spanFrom + next.top - 1]);
    if (next.bottom) want.push([spanTo - next.bottom + 1, spanTo]);
    const add: Record<number, string> = {};
    for (const [a, b] of want) {
      let lo = a; let hi = b;
      while (lo <= hi && textsRef.current[lo] !== undefined) lo++;
      while (hi >= lo && textsRef.current[hi] !== undefined) hi--;
      if (lo > hi) continue;
      for (const l of (await ep.fileLines(sessionId, { view, path, side, start: lo, end: hi, commit })).lines) add[l.n] = l.text;
    }
    if (Object.keys(add).length) setTexts((t) => ({ ...t, ...add }));
  }, [sessionId, view, commit, path, side, switching]);

  const wantedBaseline = useMemo(() => (expandable && file ? contextBaseline(file.hunks, total, prefs.context, side) : {}), [expandable, file, total, prefs.context, side]);
  const effective = useMemo(() => combine(expansions, combine(wantedBaseline, baseline, Math.min), Math.max), [expansions, wantedBaseline, baseline]);
  useEffect(() => {
    if (!file || switching) return;
    let live = true;
    const spans = gapSpans(file.hunks, total, side);
    (async () => {
      for (const [gapKey, edge] of Object.entries(wantedBaseline)) {
        const span = spans.find((s) => s.gapKey === gapKey);
        if (span) await ensureTexts(span.from, span.to, edge);
      }
      if (live) setBaseline(wantedBaseline);
    })().catch((err) => { if (live) toast.error(errorText(err)); });
    return () => { live = false; };
  }, [JSON.stringify(wantedBaseline), path, switching]);

  const expandTo = useCallback(async (changes: Record<string, { top: number; bottom: number }>) => {
    if (!file || switching) return;
    const spans = gapSpans(shown.hunks, shownTotal, side);
    try {
      for (const [gapKey, next] of Object.entries(changes)) {
        const span = spans.find((s) => s.gapKey === gapKey);
        if (span) await ensureTexts(span.from, span.to, next);
      }
      setExpansions((e) => ({ ...e, ...changes }));
    } catch (err) {
      toast.error(errorText(err));
    }
  }, [file, switching, shown.hunks, shownTotal, side, ensureTexts]);

  const expand = useCallback((gapKey: string, how: 'top' | 'bottom' | 'all') => {
    const span = file && !switching && gapSpans(shown.hunks, shownTotal, side).find((s) => s.gapKey === gapKey);
    if (!span) return;
    const size = span.to - span.from + 1;
    const cur = effective[gapKey] ?? NONE;
    const next = how === 'all' ? { top: size, bottom: 0 }
      : how === 'top' ? { top: Math.min(size - cur.bottom, cur.top + EXPAND_STEP), bottom: cur.bottom }
        : { top: cur.top, bottom: Math.min(size - cur.top, cur.bottom + EXPAND_STEP) };
    return expandTo({ [gapKey]: next });
  }, [file, switching, shown.hunks, shownTotal, side, effective, expandTo]);

  /** Opens the context that hides any line of `targets` (a thread's range, say), each on its side. */
  const reveal = useCallback((targets: { side: Side; start: number; end: number }[]) => {
    if (!file || switching) return;
    const changes: Expansions = {};
    for (const t of targets) {
      for (const g of gapNeeds(shown.hunks, shownTotal, t.side, t.start, t.end, side)) {
        const cur = changes[g.gapKey] ?? expansions[g.gapKey] ?? NONE;
        changes[g.gapKey] = 'top' in g ? { ...cur, top: Math.max(cur.top, g.top) } : { ...cur, bottom: Math.max(cur.bottom, g.bottom) };
      }
    }
    const need = Object.entries(changes).filter(([k, v]) => v.top > (effective[k]?.top ?? 0) || v.bottom > (effective[k]?.bottom ?? 0));
    if (need.length) void expandTo(Object.fromEntries(need));
  }, [file, switching, shown.hunks, shownTotal, side, expansions, effective, expandTo]);

  const rows: Row[] = useMemo(
    () => (file && !file.binary && !file.tooLarge ? buildRows({ hunks: shown.hunks, expansions: effective, texts, total: shownTotal, side }) : []),
    [file, shown.hunks, effective, texts, shownTotal, side],
  );

  return {
    file, rows, side, total, switching, expand, reveal, reload: fetched.reload,
    loading: fetched.loading && (!fetched.data || switching),
    error: fetched.error,
  };
}
export type FileDiffState = ReturnType<typeof useFileDiff>;
