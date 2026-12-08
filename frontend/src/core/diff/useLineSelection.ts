// Copied from code-review frontend/src/features/diff/useLineSelection.ts; adapted: selects new-side (working-tree) lines only: an old-side press or arrow is ignored and the roving tab stop is the first new-side line; imports point into `core/`
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Row } from '@/core/lib/diffRows';
import { extendSelection, lineOn, startSelection, type Selection } from '@/core/lib/selection';
import type { Side } from '@/core/lib/types';

export interface Cell { side: Side; n: number }
export type LineSelection = ReturnType<typeof useLineSelection>;

/** Line selection for the diff grid: mouse drag/shift-click, touch taps, keyboard. Disabled = never selects. */
export function useLineSelection(rows: Row[], enabled: boolean, resetKey: string) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [composing, setComposing] = useState(false);
  const [focus, setFocus] = useState<Cell | null>(null);
  // Armed by a mouse/pen press on a gutter (touch never sets it); its release opens the composer.
  const dragging = useRef(false);
  // Nothing (toolbar or composer) renders under the selection mid-drag: inserting it would shift the rows under the pointer.
  const [dragActive, setDragActive] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);

  const clear = useCallback(() => { setSelection(null); setComposing(false); }, []);
  useEffect(() => { if (!enabled) clear(); }, [enabled, clear]);
  useEffect(() => {
    const end = (open: boolean) => () => {
      if (!dragging.current) return;
      dragging.current = false;
      setDragActive(false);
      if (open) setComposing(true);
    };
    // A cancel disarms without opening, or the next unrelated pointerup would open a composer.
    const up = end(true), cancel = end(false);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    return () => { window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); };
  }, []);
  // Another file (or session) invalidates the selection; expanding context does not.
  useEffect(() => { clear(); setFocus(null); }, [resetKey, clear]);

  useEffect(() => {
    if (!moveFocus.current || !focus) return;
    moveFocus.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-cell="${focus.side}:${focus.n}"]`)?.focus();
  }, [focus]);

  const select = (next: Selection) => { setSelection(next); setComposing(false); };
  const selectable = (side: Side) => enabled && side === 'new';

  const onPointerDown = (side: Side, n: number) => (e: PointerEvent) => {
    if (!selectable(side) || e.button > 0) return;
    setFocus({ side, n });
    if (e.pointerType === 'touch') {
      if (selection && selection.side === side) {
        if (n === selection.start || n === selection.end) { clear(); return; }
        select(extendSelection(rows, selection, n));
      } else select(startSelection(side, n));
      return;
    }
    dragging.current = true;
    setDragActive(true);
    if (e.shiftKey && selection?.side === side) select(extendSelection(rows, selection, n));
    else select(startSelection(side, n));
  };
  const onPointerEnter = (side: Side, n: number) => (e: PointerEvent) => {
    if (!selectable(side) || !dragging.current || !(e.buttons & 1) || selection?.side !== side) return;
    select(extendSelection(rows, selection, n));
  };

  const onKeyDown = (side: Side, n: number) => (e: KeyboardEvent) => {
    if (!selectable(side)) return;
    const idx = rows.findIndex((r) => lineOn(r, side) === n);
    const step = (dir: 1 | -1) => {
      for (let i = idx + dir; i >= 0 && i < rows.length; i += dir) {
        const m = lineOn(rows[i], side);
        if (m != null) return m;
      }
      return null;
    };
    const go = (cell: Cell) => { moveFocus.current = true; setFocus(cell); };
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const m = step(e.key === 'ArrowDown' ? 1 : -1);
        e.preventDefault();
        if (m == null) return;
        if (e.shiftKey) {
          const base = selection?.side === side ? selection : startSelection(side, n);
          select(extendSelection(rows, base, m));
        }
        go({ side, n: m });
        return;
      }
      case ' ':
      case 'Enter':
        e.preventDefault();
        select(startSelection(side, n));
        return;
      case 'c':
        if (selection) { e.preventDefault(); setComposing(true); }
        return;
      case 'Escape':
        clear();
        return;
    }
  };

  /** The roving tab stop: the focused cell while its line is still rendered, else the first new-side line. */
  const focusPresent = !!focus && rows.some((r) => lineOn(r, focus.side) === focus.n);
  const tabStop = (side: Side, n: number): boolean => {
    if (focus && focusPresent) return focus.side === side && focus.n === n;
    const firstRow = rows.find((r) => lineOn(r, 'new') != null);
    return !!firstRow && side === 'new' && lineOn(firstRow, 'new') === n;
  };

  return { selection, dragging: dragActive, composing, clear, openComposer: () => setComposing(true), grid, onPointerDown, onPointerEnter, onKeyDown, tabStop, selectable };
}
