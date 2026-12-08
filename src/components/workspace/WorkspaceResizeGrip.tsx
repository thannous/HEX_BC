"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

import { useWorkspaceStoredSize } from "./useWorkspaceSizes";
import styles from "./workspace-resize.module.css";

/** Marks the kit's resize grips: never a floating part of their own, nor a window (workspace.module.css). */
export const WORKSPACE_GRIP_ATTRIBUTE = "data-workspace-grip";

// One arrow press moves a grip this far.
export const WORKSPACE_RESIZE_STEP = 40;

/** What a sized window's height is written in, on the window: workspace.module.css reads it as the window's basis. */
const WINDOW_SIZE_PROPERTY = "--workspace-window-block-size";
const WINDOW_SIZED_ATTRIBUTE = "data-workspace-sized";
// The lowest a window may be sized: its heading and a few rows. Below it, closing the window says it better.
const WINDOW_MIN_REM = 6;

/** On the Workspace's root while a grip is dragged: what follows the free area (a plan fitted in it) waits for the
 *  drag to end and measures once then, rather than at every step. */
export const WORKSPACE_RESIZING_ATTRIBUTE = "data-workspace-resizing";

// Two taps of a finger or a pen this close in time and place are a double tap: iOS Safari may fire no dblclick for them.
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_SLOP = 10;

type GripProps = {
  /** « inline » sizes a width (a vertical separator), « block » a height (a horizontal one). */
  axis: "inline" | "block";
  /** How the size follows the pointer along the axis: 1 when it grows as the pointer moves right or down (a window's
   *  foot), -1 when it grows as the pointer moves left (the start edge of the end column). */
  grows: 1 | -1;
  /** Names the separator: « Largeur des fenêtres ». */
  label: string;
  /** The size shown, in pixels; null before it is measured. */
  value: number | null;
  /** Read the size when a drag or a key starts from it (a window of automatic height measures itself then). */
  measure?: () => number | null;
  min: number;
  /** The largest size, in pixels; null when unknown yet. Read at the start of a gesture when `measureMax` is given. */
  max: number | null;
  measureMax?: () => number | null;
  /** Says the size is the frame's default: read « automatique » after the number. */
  automatic?: boolean;
  /** Each step of a drag, already within bounds: show it (a CSS property on the slot) without saving it. Defaults to
   *  `onCommit`. */
  onPreview?: (value: number) => void;
  /** The size the member settles on: at the end of a drag, or a key. */
  onCommit: (value: number) => void;
  /** A drag the browser cancelled (a gesture of the system), or a grip gone mid-drag: what `onPreview` showed goes
   *  back to the size before the drag. Defaults to previewing the size the drag started from. */
  onRevert?: () => void;
  /** Gives the default size back: a double click or a double tap, or Entrée from the keyboard. */
  onReset?: () => void;
  elementRef?: React.Ref<HTMLDivElement>;
  className?: string;
};

type Drag = { pointerId: number; origin: number; start: number; max: number | null; last: number; moved: boolean };
type Tap = { at: number; x: number; y: number };

/**
 * A separator the member drags to size a part of the Workspace, with a mouse, a pen or a finger (pointer capture, no
 * scrolling under it; one pointer at a time), or moves from the keyboard: the arrows along its axis by a step, Home to
 * the smallest, End to the largest. A double click or a double tap, or Entrée, gives the default back. A press focuses
 * it, so its keys work after a click. Its size is announced (`aria-valuenow` within `aria-valuemin` and `aria-valuemax`,
 * `aria-valuetext` in pixels). During a drag only the grip renders again: the size goes to the page through `onPreview`,
 * and the root says it is resizing (WORKSPACE_RESIZING_ATTRIBUTE).
 */
export function WorkspaceResizeGrip({
  axis, grows, label, value, measure, min, max, measureMax, automatic = false, onPreview, onCommit, onRevert, onReset, elementRef,
  className,
}: Readonly<GripProps>) {
  const drag = React.useRef<Drag | null>(null);
  const lastTap = React.useRef<Tap | null>(null);
  const resettingId = React.useId();
  // The size while a drag runs; null at rest, when `value` speaks.
  const [live, setLive] = React.useState<number | null>(null);
  const clamp = (size: number, top: number | null) => Math.max(min, Math.min(top ?? size, Math.round(size)));
  const shown = live ?? value;
  // The root this grip marks while it is dragged, kept to unmark it whatever happens (the grip gone mid-drag).
  const marked = React.useRef<HTMLElement | null>(null);
  const mark = (element: Element | null) => {
    marked.current?.removeAttribute(WORKSPACE_RESIZING_ATTRIBUTE);
    marked.current = element?.closest<HTMLElement>("[data-workspace]") ?? null;
    marked.current?.setAttribute(WORKSPACE_RESIZING_ATTRIBUTE, "");
  };
  const unmark = () => {
    marked.current?.removeAttribute(WORKSPACE_RESIZING_ATTRIBUTE);
    marked.current = null;
  };
  const revertTo = React.useRef<() => void>(() => {});
  revertTo.current = () => {
    const current = drag.current;
    if (!current?.moved) return;
    if (onRevert) onRevert();
    else (onPreview ?? onCommit)(current.start);
  };
  // Gone mid-drag (the workspace turned narrower than 64rem): the size before the drag comes back, the root unmarked.
  React.useEffect(() => () => {
    if (drag.current) revertTo.current();
    drag.current = null;
    marked.current?.removeAttribute(WORKSPACE_RESIZING_ATTRIBUTE);
  }, []);
  const finish = (keep: boolean) => {
    const current = drag.current;
    if (!keep) revertTo.current();
    drag.current = null;
    setLive(null);
    unmark();
    // A drag that showed a size keeps it, even back where it started (a window of automatic height is sized then).
    if (keep && current?.moved) onCommit(current.last);
    return current;
  };
  /** A finger or a pen lifted without dragging: the second such tap, soon and near the first, is a double tap. */
  const tapped = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" || !onReset) return;
    const previous = lastTap.current;
    const now = event.timeStamp;
    if (previous && now - previous.at < DOUBLE_TAP_MS && Math.abs(event.clientX - previous.x) < DOUBLE_TAP_SLOP
      && Math.abs(event.clientY - previous.y) < DOUBLE_TAP_SLOP) {
      lastTap.current = null;
      onReset();
      return;
    }
    lastTap.current = { at: now, x: event.clientX, y: event.clientY };
  };
  return (
    <div
      ref={elementRef}
      role="separator"
      aria-orientation={axis === "inline" ? "vertical" : "horizontal"}
      aria-label={label}
      aria-valuenow={shown ?? undefined}
      aria-valuetext={shown === null ? undefined : `${shown} pixels${automatic && live === null ? ", automatique" : ""}`}
      aria-valuemin={min}
      aria-valuemax={max ?? undefined}
      aria-describedby={onReset ? resettingId : undefined}
      tabIndex={0}
      className={cn(axis === "inline" ? styles.columnGrip : styles.windowGrip, className)}
      data-dragging={live === null ? undefined : ""}
      {...{ [WORKSPACE_GRIP_ATTRIBUTE]: "" }}
      onPointerDown={(event) => {
        // The main button of a mouse; a pen or a finger touches with it too. One pointer at a time.
        if (event.button !== 0 || drag.current) return;
        const start = measure?.() ?? value;
        if (start === null) return;
        // No text selection, no scrolling; the focus still comes here, so the keys work after a click.
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture?.(event.pointerId);
        const top = measureMax?.() ?? max;
        const origin = axis === "inline" ? event.clientX : event.clientY;
        drag.current = { pointerId: event.pointerId, origin, start, max: top, last: clamp(start, top), moved: false };
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (current?.pointerId !== event.pointerId) return;
        const moved = (axis === "inline" ? event.clientX : event.clientY) - current.origin;
        const next = clamp(current.start + grows * moved, current.max);
        if (next === current.last) return;
        if (!current.moved) mark(event.currentTarget);
        current.last = next;
        current.moved = true;
        setLive(next);
        (onPreview ?? onCommit)(next);
      }}
      onPointerUp={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        const done = finish(true);
        if (done && !done.moved) tapped(event);
        else lastTap.current = null;
      }}
      onPointerCancel={(event) => {
        if (drag.current?.pointerId === event.pointerId) finish(false);
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId === event.pointerId) finish(true);
      }}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        if (event.key === "Enter" && onReset) {
          event.preventDefault();
          onReset();
          return;
        }
        const forward = axis === "inline" ? "ArrowRight" : "ArrowDown";
        const backward = axis === "inline" ? "ArrowLeft" : "ArrowUp";
        const isStep = event.key === forward || event.key === backward;
        // The arrows across the axis are the grip's too, doing nothing: never the screen's (another poste, a mark).
        if (!isStep && event.key.startsWith("Arrow")) {
          event.preventDefault();
          return;
        }
        if (!isStep && event.key !== "Home" && event.key !== "End") return;
        const top = measureMax?.() ?? max;
        if (event.key === "End" && top === null) return;
        const from = measure?.() ?? value ?? min;
        const next = event.key === "Home" ? min
          : event.key === "End" ? top!
          : from + (event.key === forward ? grows : -grows) * WORKSPACE_RESIZE_STEP;
        event.preventDefault();
        onCommit(clamp(next, top));
      }}
    >
      {onReset ? <span id={resettingId} hidden>Entrée ou double appui : revenir à la taille d’origine.</span> : null}
    </div>
  );
}

/** The space from a window's top to the foot of its column: the tallest it can be where it stands. */
function roomBelow(element: HTMLElement): number | null {
  const overlay = element.closest<HTMLElement>("[data-workspace-overlay]");
  if (!overlay) return null;
  const foot = overlay.getBoundingClientRect().bottom - (Number.parseFloat(getComputedStyle(overlay).paddingBlockEnd) || 0);
  const room = Math.round(foot - element.getBoundingClientRect().top);
  return room > 0 ? room : null;
}

function rootRem(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

/**
 * The grip along a window's foot (a WorkspacePanel shown as a window, or a window drawn outside it, as « Repères du
 * poste »): the member gives the window a height, kept in this browser under `sizeKey` (the window's id), and the window
 * keeps it, its content scrolling inside; a double click or tap, or Entrée, gives it back its automatic height, sharing
 * the column with the others. Never taller than the room from its top to the column's foot: the kept height is clamped
 * to it when it applies, and the column's stylesheet makes the automatic windows give way first. The height goes on the window's element
 * (the grip's parent), never through its React tree, so nothing inside renders again or loses its state. Render it as
 * a direct child of the window (positioned by the frame's column), only where it is a window: it lies in the gap under
 * it.
 */
export function WorkspaceWindowGrip({ sizeKey, title }: Readonly<{
  /** The window's id: its height is kept under it. */
  sizeKey: string;
  /** The window's title: « Hauteur de la fenêtre « Repères du poste » ». */
  title: string;
}>) {
  const [stored, setStored] = useWorkspaceStoredSize(`fenetre:${sizeKey}`);
  // The window is the grip's parent: its own element is there before its parent's ref, when its layout effects run.
  const grip = React.useRef<HTMLDivElement>(null);
  const windowOf = React.useCallback(() => grip.current?.parentElement ?? null, []);
  // The window's height and the room under its top, as last measured: they speak for an automatic height.
  const [measured, setMeasured] = React.useState<{ height: number; room: number | null; min: number } | null>(null);
  const read = React.useCallback(() => {
    const element = windowOf();
    if (!element) return null;
    const next = { height: Math.round(element.getBoundingClientRect().height), room: roomBelow(element),
      min: Math.round(WINDOW_MIN_REM * rootRem()) };
    setMeasured((current) => (current && current.height === next.height && current.room === next.room
      && current.min === next.min ? current : next));
    return next;
  }, [windowOf]);
  const apply = React.useCallback((height: number | null) => {
    const element = windowOf();
    if (!element) return;
    if (height === null) {
      element.style.removeProperty(WINDOW_SIZE_PROPERTY);
      element.removeAttribute(WINDOW_SIZED_ATTRIBUTE);
    } else {
      element.style.setProperty(WINDOW_SIZE_PROPERTY, `${height}px`);
      element.setAttribute(WINDOW_SIZED_ATTRIBUTE, "");
    }
  }, [windowOf]);
  // The kept height, within the room the window has where it stands (a window kept tall on a larger screen).
  const fitted = React.useCallback((height: number | null) => {
    const element = windowOf();
    const room = element ? roomBelow(element) : null;
    const lowest = Math.round(WINDOW_MIN_REM * rootRem());
    return height === null || room === null ? height : Math.max(lowest, Math.min(height, room));
  }, [windowOf]);
  // The kept height goes on the window; the grip gone (the workspace turned narrower than 64rem, a sheet), it leaves.
  React.useLayoutEffect(() => {
    // Held now: the cleanup runs once the grip has left its window.
    const element = windowOf();
    apply(fitted(stored));
    return () => {
      element?.style.removeProperty(WINDOW_SIZE_PROPERTY);
      element?.removeAttribute(WINDOW_SIZED_ATTRIBUTE);
    };
  }, [apply, fitted, stored, windowOf]);
  React.useLayoutEffect(() => {
    const element = windowOf();
    if (!element) return;
    read();
    const observer = new ResizeObserver(() => read());
    observer.observe(element);
    // A window above that opens, closes or changes height moves this one's top, and its room: the column says so.
    if (element.parentElement) observer.observe(element.parentElement);
    return () => observer.disconnect();
  }, [read, windowOf]);
  const min = measured?.min ?? WINDOW_MIN_REM * 16;
  const max = measured?.room === null || measured === null ? null : Math.max(min, measured.room);
  const value = stored === null ? measured?.height ?? null : Math.max(min, max === null ? stored : Math.min(stored, max));
  return (
    <WorkspaceResizeGrip axis="block" grows={1} label={`Hauteur de la fenêtre « ${title} »`} value={value} min={min} max={max}
      automatic={stored === null}
      measure={() => read()?.height ?? null}
      measureMax={() => {
        const room = read()?.room ?? null;
        return room === null ? null : Math.max(min, room);
      }}
      onPreview={apply} onRevert={() => apply(fitted(stored))} onCommit={setStored} onReset={() => setStored(null)} elementRef={grip} />
  );
}
