import { ChevronRightIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import type { FileEntry } from '@/core/lib/types';
import { cn } from '@/core/lib/utils';
import { navigate } from '@/lib/route';
import { buildTree, folderPrefixes, visibleRows, type Row } from './fileTree';

const LETTER: Record<FileEntry['status'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' };
/** Indent steps stop here, so a deep tree (compaction merges only fileless folders) keeps room for its names in the pane. */
const INDENT_CAP = 8;
// Invisible format characters (bidi marks and controls, zero-width characters): in a label they could make one name read as another.
const FORMAT = /\p{Cf}/gu;
const showFormat = (s: string) => s.replace(FORMAT, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`);

/** Truncates from the left, so a long path or compacted chain keeps its end in sight; invisible format characters show as codes (the tooltip keeps the raw path). */
function Name({ text, title }: { text: string; title: string }) {
  return <span className="min-w-0 flex-1 truncate font-mono text-xs" dir="rtl" title={title}><bdi dir="ltr">{showFormat(text)}</bdi></span>;
}

/**
 * A view's files as a collapsible folder tree (the WAI-ARIA tree pattern, one roving tab stop); choosing a file opens it
 * (`file` in the route). The collapsed folders are the caller's, so they outlive this list. `selected` is the highlighted
 * file; `reveal` (the route's file, so a jump or a link) opens the folders above it when it changes or on mount.
 */
export function FileList({ files, selected, reveal, label, collapsed, onCollapsedChange }: {
  files: FileEntry[]; selected: string | undefined; reveal: string | undefined; label: string;
  collapsed: ReadonlySet<string>; onCollapsedChange: (next: ReadonlySet<string>) => void;
}) {
  const tree = useMemo(() => buildTree(files), [files]);
  const rows = useMemo(() => visibleRows(tree, collapsed), [tree, collapsed]);
  // The row holding the tab stop, by key so it survives a refresh; paths are untrusted, so rows are found by ref, never by selector.
  const [active, setActive] = useState<string | null>(null);
  const els = useRef(new Map<string, HTMLElement>());
  const treeEl = useRef<HTMLDivElement>(null);
  // Whether keyboard focus is in the tree: a focused row that unmounts takes focus to the page without a usable blur.
  const focusIn = useRef(false);

  // Keyed on the route's file only: a later collapse, a refresh or the default file must not reopen folders.
  useEffect(() => {
    if (reveal === undefined) return;
    const hidden = folderPrefixes(reveal).filter((p) => collapsed.has(p));
    if (!hidden.length) return;
    const next = new Set(collapsed);
    hidden.forEach((p) => next.delete(p));
    onCollapsedChange(next);
  }, [reveal]);

  const has = (key: string | null | undefined) => key != null && rows.some((r) => r.node.key === key);
  const selectedKey = selected === undefined ? undefined : `f:${selected}`;
  const stop = has(active) ? active : has(selectedKey) ? selectedKey : rows[0]?.node.key;

  // The focused row left (the listing dropped it, or it was hidden): focus goes to the tab stop's fallback, not the page.
  useLayoutEffect(() => {
    if (!focusIn.current) return;
    const at = document.activeElement;
    if (at && at !== document.body) { if (!treeEl.current?.contains(at)) focusIn.current = false; return; }
    if (stop) els.current.get(stop)?.focus();
  }, [rows]);
  const onTreeBlur = (e: FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to) { focusIn.current = !!treeEl.current?.contains(to); return; }
    // Focus went nowhere: a click away if the row is still here, else the row unmounting (the layout effect handles that).
    const from = e.target;
    queueMicrotask(() => { if (from.isConnected) focusIn.current = false; });
  };

  const focus = (row: Row | undefined) => {
    if (!row) return;
    setActive(row.node.key);
    els.current.get(row.node.key)?.focus();
  };
  const toggle = (path: string, expanded: boolean) => {
    const next = new Set(collapsed);
    if (expanded) next.add(path); else next.delete(path);
    onCollapsedChange(next);
  };
  const act = (row: Row) => {
    if (row.node.kind === 'file') navigate({ file: row.node.path });
    else toggle(row.node.path, !!row.expanded);
  };
  const onKeyDown = (e: KeyboardEvent, i: number) => {
    const row = rows[i];
    const dir = row.node.kind === 'dir';
    switch (e.key) {
      case 'ArrowDown': focus(rows[i + 1]); break;
      case 'ArrowUp': focus(rows[i - 1]); break;
      case 'Home': focus(rows[0]); break;
      case 'End': focus(rows[rows.length - 1]); break;
      case 'ArrowRight':
        if (dir && !row.expanded) toggle(row.node.path, false);
        else if (dir && rows[i + 1]?.parentKey === row.node.key) focus(rows[i + 1]);
        break;
      case 'ArrowLeft':
        if (dir && row.expanded) toggle(row.node.path, true);
        else focus(rows.find((r) => r.node.key === row.parentKey));
        break;
      case 'Enter': case ' ': act(row); break;
      default: return;
    }
    e.preventDefault();
  };

  return (
    <div ref={treeEl} role="tree" aria-label={label} className="flex flex-col py-1" onFocus={() => { focusIn.current = true; }} onBlur={onTreeBlur}>
      {rows.map((row, i) => {
        const { node } = row;
        const isSelected = node.kind === 'file' && node.path === selected;
        return (
          <div
            key={node.key} role="treeitem" aria-level={row.level} aria-setsize={row.setSize} aria-posinset={row.posInSet}
            aria-expanded={row.expanded} aria-selected={isSelected || undefined} tabIndex={node.key === stop ? 0 : -1}
            ref={(el) => { if (el) els.current.set(node.key, el); else els.current.delete(node.key); }}
            onClick={() => { setActive(node.key); act(row); }} onFocus={() => setActive(node.key)} onKeyDown={(e) => onKeyDown(e, i)}
            style={{ paddingLeft: `${0.75 * Math.min(row.level, INDENT_CAP)}rem` }}
            className={cn('flex w-full cursor-pointer items-center gap-2 py-1 pr-3 text-left text-sm select-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', isSelected && 'bg-accent')}
          >
            {node.kind === 'dir' ? (
              <>
                <ChevronRightIcon aria-hidden className={cn('size-3 shrink-0 text-muted-foreground transition-transform', row.expanded && 'rotate-90')} />
                <Name text={node.label} title={node.path} />
              </>
            ) : (
              <>
                <span aria-label={node.entry.status} className="w-3 shrink-0 font-mono text-xs text-muted-foreground">{LETTER[node.entry.status]}</span>
                <Name text={node.label} title={node.path} />
                <span className="shrink-0 text-xs"><span className="text-success">+{node.entry.additions}</span> <span className="text-destructive">−{node.entry.deletions}</span></span>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
