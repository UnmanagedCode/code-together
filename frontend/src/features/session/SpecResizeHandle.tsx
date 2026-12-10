import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { SPEC_STEP_PX } from '@/state/specPane';

/**
 * The divider between the spec pane and the views: drag it, or focus it and use ←/→ (a step), Home and End.
 * A drag previews live through `preview` (no state change per move) and commits once on release; a cancelled drag
 * restores `value`. `commit` is called only with a width that differs from `value`.
 */
export function SpecResizeHandle({ value, min, max, controls, preview, commit }: {
  value: number; min: number; max: number; controls: string; preview: (px: number) => void; commit: (px: number) => void;
}) {
  const drag = useRef<{ id: number; from: number; px: number } | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current) return;
    e.preventDefault();
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, from: e.clientX, px: value };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    d.px = clamp(value + e.clientX - d.from);
    preview(d.px);
    setDragged(d.px);
  };
  const end = (e: PointerEvent<HTMLDivElement>, apply: boolean) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    drag.current = null;
    setDragged(null);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (apply && d.px !== value) commit(d.px); else preview(value);
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = e.key === 'ArrowLeft' ? clamp(value - SPEC_STEP_PX) : e.key === 'ArrowRight' ? clamp(value + SPEC_STEP_PX)
      : e.key === 'Home' ? min : e.key === 'End' ? max : null;
    if (next === null) return;
    e.preventDefault();
    if (next !== value) commit(next);
  };

  return (
    <div
      role="separator" aria-orientation="vertical" aria-label="Resize spec panel" aria-controls={controls}
      aria-valuenow={dragged ?? value} aria-valuemin={min} aria-valuemax={max} tabIndex={0}
      onPointerDown={down} onPointerMove={move} onPointerUp={(e) => end(e, true)} onPointerCancel={(e) => end(e, false)}
      onLostPointerCapture={(e) => end(e, false)} onKeyDown={key}
      className="group flex w-2 shrink-0 cursor-col-resize touch-none items-center justify-center border-l outline-none hover:bg-ring/40 focus-visible:bg-ring/40"
    >
      <div className="h-8 w-1 rounded-full bg-border group-hover:bg-ring group-focus-visible:bg-ring" />
    </div>
  );
}
