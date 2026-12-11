"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * A vertex handle's drag, one move per frame: a pointer reports many moves between two paints, and each move measures the
 * outline again (its area, its overlaps). The latest position waits for the next frame (`move`); `flush` applies it at
 * once, so the drag's last position is always kept when it ends. `drag`: the handle and the pointer dragging it.
 */
export function useVertexDrag() {
  const drag = useRef<{ index: number; pointer: number } | null>(null);
  const pending = useRef<(() => void) | null>(null);
  const frame = useRef<number | null>(null);

  const flush = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    const apply = pending.current;
    pending.current = null;
    apply?.();
  }, []);

  const move = useCallback((apply: () => void) => {
    pending.current = apply;
    if (frame.current === null) frame.current = requestAnimationFrame(flush);
  }, [flush]);

  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    pending.current = null;
  }, []);

  return { drag, move, flush };
}
