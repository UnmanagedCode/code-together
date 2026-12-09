import { ChevronRightIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { FileEntry } from '@/core/lib/types';
import { cn } from '@/core/lib/utils';
import { navigate } from '@/lib/route';
import { buildTree, folderPrefixes, visibleRows, type Row } from './fileTree';

const LETTER: Record<FileEntry['status'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' };

/** Truncates from the left, so a long path or compacted chain keeps its end in sight. */
function Name({ text, title }: { text: string; title: string }) {
  return <span className="min-w-0 flex-1 truncate font-mono text-xs" dir="rtl" title={title}><bdi dir="ltr">{text}</bdi></span>;
}

/**
 * A view's files as a collapsible folder tree (the WAI-ARIA tree pattern, one roving tab stop); choosing a file opens it
 * (`file` in the route). The collapsed folders are the caller's, so they outlive this list; a change of `selected` opens
 * the folders above it.
 */
export function FileList({ files, selected, label, collapsed, onCollapsedChange }: {
  files: FileEntry[]; selected: string | undefined; label: string;
  collapsed: ReadonlySet<string>; onCollapsedChange: (next: ReadonlySet<string>) => void;
}) {
  const tree = useMemo(() => buildTree(files), [files]);
  const rows = useMemo(() => visibleRows(tree, collapsed), [tree, collapsed]);
  // The row holding the tab stop, by key so it survives a refresh; paths are untrusted, so rows are found by ref, never by selector.
  const [active, setActive] = useState<string | null>(null);
  const els = useRef(new Map<string, HTMLElement>());

  // Reveal on a change of file (and on mount): a jump or a link lands on a visible row, and the user may collapse it again.
  useEffect(() => {
    if (selected === undefined) return;
    const hidden = folderPrefixes(selected).filter((p) => collapsed.has(p));
    if (!hidden.length) return;
    const next = new Set(collapsed);
    hidden.forEach((p) => next.delete(p));
    onCollapsedChange(next);
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const has = (key: string | null | undefined) => key != null && rows.some((r) => r.node.key === key);
  const selectedKey = selected === undefined ? undefined : `f:${selected}`;
  const stop = has(active) ? active : has(selectedKey) ? selectedKey : rows[0]?.node.key;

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
    <div role="tree" aria-label={label} className="flex flex-col py-1">
      {rows.map((row, i) => {
        const { node } = row;
        const isSelected = node.kind === 'file' && node.path === selected;
        return (
          <div
            key={node.key} role="treeitem" aria-level={row.level} aria-setsize={row.setSize} aria-posinset={row.posInSet}
            aria-expanded={row.expanded} aria-selected={isSelected || undefined} tabIndex={node.key === stop ? 0 : -1}
            ref={(el) => { if (el) els.current.set(node.key, el); else els.current.delete(node.key); }}
            onClick={() => { setActive(node.key); act(row); }} onFocus={() => setActive(node.key)} onKeyDown={(e) => onKeyDown(e, i)}
            style={{ paddingLeft: `${0.75 * row.level}rem` }}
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
