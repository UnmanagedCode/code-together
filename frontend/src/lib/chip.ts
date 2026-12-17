import type { ChipContent } from '@/core/lib/bridge';
import type { Row } from '@/core/lib/diffRows';
import { languageFor } from '@/core/lib/highlight';
import type { Selection } from '@/core/lib/selection';
import type { Hunk } from '@/core/lib/types';
import { hunkSpan } from '@/features/round/HunkLink';
import { fileLink } from '@/lib/openLink';
import type { SessionSummary } from '@/lib/types';

/** The longest chip title cc keeps (`CHIP_TITLE_MAX` in cc's `src/contextChip.ts`, which owns it). */
export const CC_CHIP_TITLE_MAX = 200;
/** The most code characters one chip quotes; the rest is cut at a line boundary. */
export const MAX_CHIP_CODE_CHARS = 20_000;

/** Where a chip's code sits: its file, and the round and proposal it belongs to when it has them. */
export type ChipPlace = { path: string; round?: number; proposal?: string };
export type ChipSession = Pick<SessionSummary, 'id' | 'project' | 'worktree'>;
type Range = { start: number; end: number };

const pct = (c: string) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;
const leaf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** Control characters percent-encoded, so text cannot start a new line or block. */
export const encodeControls = (text: string) => text.replace(/[\x00-\x1f\x7f]/g, pct);

/**
 * Untrusted text (a path, an id) made inert inside one markdown line: ASCII punctuation other than `/ . - :` is
 * backslash-escaped (so `[`, `]`, `*`, `_` cannot open a link or emphasis), control characters are percent-encoded.
 */
export function escapeInline(text: string): string {
  return encodeControls(text.replace(/[!-,;-@[-`{-~]/g, (c) => `\\${c}`));
}

/** A backtick fence longer than any backtick run in `text`, at least three. */
export function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * The chip title: the file's name, then `:start[-end]` for lines. One line that cc's trim cannot empty, at most
 * CC_CHIP_TITLE_MAX characters: a longer name is cut (whole code points) and ends in `…`, the line suffix kept.
 */
export function chipTitle(path: string, range: Range | null): string {
  let name = encodeControls(leaf(path));
  if (name.trim() === '') name = name.replace(/\s/g, (c) => encodeURIComponent(c).toUpperCase());
  const suffix = range ? `:${range.start}${range.end > range.start ? `-${range.end}` : ''}` : '';
  if (name.length + suffix.length <= CC_CHIP_TITLE_MAX) return name + suffix;
  const budget = CC_CHIP_TITLE_MAX - suffix.length - 1;
  let cut = '';
  for (const ch of name) {
    if (cut.length + ch.length > budget) break;
    cut += ch;
  }
  return `${cut}…${suffix}`;
}

const spanText = (r: Range) => `${r.start}${r.end > r.start ? `-${r.end}` : ''}`;

function placeLine(session: ChipSession, place: ChipPlace): string {
  return ['Code Together ' + escapeInline(session.id),
    ...(place.round !== undefined ? [`round ${place.round}`] : []),
    ...(place.proposal !== undefined ? [`proposal ${escapeInline(place.proposal)}`] : [])].join(' · ');
}

function head(session: ChipSession, place: ChipPlace, range: Range | null): string[] {
  const label = escapeInline(place.path + (range ? `:${spanText(range)}` : ''));
  const link = fileLink({ project: session.project, worktree: session.worktree, path: place.path, ...(range ? { line: range.start, endLine: range.end } : {}) });
  return [`[${label}](${link})`, placeLine(session, place), ''];
}

/** `groups` of lines cut to `max` characters in all, at a line boundary (an overlong first line is cut inside it). */
function fit(groups: string[][], max: number): { kept: string[][]; shown: number; total: number; cut: boolean; inLine: { chars: number; of: number } | null } {
  const total = groups.reduce((n, g) => n + g.length, 0);
  const kept: string[][] = [];
  let used = 0;
  let shown = 0;
  let full = false;
  let inLine: { chars: number; of: number } | null = null;
  for (const g of groups) {
    const out: string[] = [];
    for (const line of g) {
      const add = (shown ? 1 : 0) + line.length;
      if (!full && used + add > max) {
        full = true;
        if (shown === 0) { out.push(line.slice(0, max)); shown = 1; inLine = { chars: max, of: line.length }; }
      }
      if (full) break;
      out.push(line);
      used += add;
      shown++;
    }
    if (out.length) kept.push(out);
    if (full) break;
  }
  return { kept, shown, total, cut: full, inLine };
}

const fenced = (lang: string, text: string) => { const f = fenceFor(text); return [`${f}${lang}`, text, f]; };
const marker = ({ shown, total, cut, inLine }: ReturnType<typeof fit>) => {
  if (!cut) return [];
  if (!inLine) return [`[truncated: first ${shown} of ${total} lines shown]`];
  const rest = total - 1;
  return [`[truncated: the first line is cut at ${inLine.chars} of ${inLine.of} characters${rest ? `; ${rest} more ${rest === 1 ? 'line' : 'lines'} not shown` : ''}]`];
};

/** The new-side lines of `rows` inside `sel`, in row order, once each. */
export function selectedLines(rows: Row[], sel: Selection): { n: number; text: string }[] {
  const seen = new Set<number>();
  const out: { n: number; text: string }[] = [];
  for (const r of rows) {
    const n = r.kind === 'line' ? r.line.new : null;
    if (n === null || n < sel.start || n > sel.end || seen.has(n)) continue;
    seen.add(n);
    out.push({ n, text: (r as Extract<Row, { kind: 'line' }>).line.text });
  }
  return out;
}

/** The chip for the selected lines of a grid: a linked reference naming `sel`, then the code as shown (a fence per run of adjacent lines). */
export function buildSelectionChip({ session, place, sel, lines }: { session: ChipSession; place: ChipPlace; sel: Selection; lines: { n: number; text: string }[] }): ChipContent {
  const range = { start: sel.start, end: sel.end };
  const runs: { n: number; text: string }[][] = [];
  for (const l of lines) {
    const run = runs[runs.length - 1];
    if (run && run[run.length - 1].n + 1 === l.n) run.push(l); else runs.push([l]);
  }
  const fitted = fit(runs.map((r) => r.map((l) => l.text)), MAX_CHIP_CODE_CHARS);
  const { kept } = fitted;
  const lang = languageFor(place.path) ?? '';
  const body: string[] = [];
  kept.forEach((text, i) => {
    const run = runs[i];
    if (runs.length > 1) body.push(...(i ? [''] : []), `Lines ${run[0].n}–${run[0].n + text.length - 1}:`);
    body.push(...fenced(lang, text.join('\n')));
  });
  return { title: chipTitle(place.path, range), data: [...head(session, place, range), ...body, ...marker(fitted)].join('\n') };
}

/** The chip for one hunk, as the raw diff, linked to the working-tree lines it covers (the file alone when it has none). */
export function buildHunkChip({ session, place, hunk }: { session: ChipSession; place: ChipPlace; hunk: Hunk }): ChipContent {
  const span = hunkSpan(hunk);
  const range = span && { start: span.line, end: span.endLine };
  const top = head(session, place, range);
  const title = chipTitle(place.path, range);
  if (hunk.kind !== 'text') return { title, data: [...top, 'No lines to show (binary, too large, or a mode or name change).'].join('\n') };
  const diff = [hunk.header, ...hunk.lines.map((l) => (l.t === 'add' ? '+' : l.t === 'del' ? '-' : ' ') + l.text)];
  const fitted = fit([diff], MAX_CHIP_CODE_CHARS);
  const { kept } = fitted;
  return { title, data: [...top, ...fenced('diff', kept[0].join('\n')), ...marker(fitted)].join('\n') };
}
