import { useSyncExternalStore } from 'react';
import * as storage from '@/core/lib/storage';

/** The desktop spec pane's narrowest width, in px. */
export const SPEC_MIN_PX = 288;
/** The width the views column (with the divider) always keeps, in px. */
export const VIEWS_MIN_PX = 512;
/** With no chosen width the pane takes this share of the row, up to `SPEC_DEFAULT_MAX_PX`. */
export const SPEC_DEFAULT_SHARE = 0.28;
export const SPEC_DEFAULT_MAX_PX = 512;
/** One arrow-key step of the divider, in px. */
export const SPEC_STEP_PX = 16;
const WIDTH_KEY = 'specWidth';
const COLLAPSED_KEY = 'specCollapsed';

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** The widest the pane can be in a row `row` px wide. */
export const specMaxPx = (row: number) => Math.max(SPEC_MIN_PX, row - VIEWS_MIN_PX);
/** The width with nothing chosen. */
export const defaultSpecWidth = (row: number) => clamp(Math.round(row * SPEC_DEFAULT_SHARE), SPEC_MIN_PX, Math.min(SPEC_DEFAULT_MAX_PX, specMaxPx(row)));
/** The width to render: the chosen one (else the default) held within the bounds of this row. The choice itself is never changed by it. */
export const fitSpecWidth = (stored: number | null, row: number) => clamp(stored ?? defaultSpecWidth(row), SPEC_MIN_PX, specMaxPx(row));

export interface SpecPane { width: number | null; collapsed: boolean }

// Held in memory (read from storage once), so the pane still works where storage is unavailable.
let pane: SpecPane | null = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

function load(): SpecPane {
  const w = storage.getItem(WIDTH_KEY);
  return { width: w !== null && /^\d+$/.test(w) && Number(w) >= SPEC_MIN_PX ? Number(w) : null, collapsed: storage.getItem(COLLAPSED_KEY) === '1' };
}
const snapshot = () => (pane ??= load());

function setWidth(px: number): void {
  pane = { ...snapshot(), width: Math.round(px) };
  storage.setItem(WIDTH_KEY, String(pane.width));
  listeners.forEach((l) => l());
}
function setCollapsed(collapsed: boolean): void {
  pane = { ...snapshot(), collapsed };
  storage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
  listeners.forEach((l) => l());
}

/** Forget the in-memory copy: the next read comes from storage again. */
export function resetSpecPane(): void { pane = null; listeners.forEach((l) => l()); }

/** The desktop spec pane's chosen width (null: none yet) and collapsed state, global to this browser and remembered in it. */
export function useSpecPane(): SpecPane & { setWidth: (px: number) => void; setCollapsed: (c: boolean) => void } {
  return { ...useSyncExternalStore(subscribe, snapshot), setWidth, setCollapsed };
}
