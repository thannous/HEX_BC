/**
 * Who does what on a plan: the pointer events of a plan's frame (pen, finger, mouse) turned into intents — pan, zoom
 * around a point, a stroke of the active tool that starts, continues, ends or is cancelled, a tap. A pure state machine
 * (events in, state and intents out); usePlanPointers (src/components/plan-traces) owns the listeners, the capture and
 * touch-action around it. Positions are CSS pixels in the frame; times are event timestamps in milliseconds.
 *
 * The rules (the product's decision):
 * - A pen acts with the active tool; with the selection tool it does what a mouse does. Its eraser end or its button
 *   erases, whatever the tool. Its pressure changes nothing.
 * - A finger navigates: one finger pans, two fingers pinch-zoom around their centre and pan together. While a pen is
 *   down, and for PALM_AFTER_PEN_MS after it lifts, touches are ignored (the palm); a pen that lands on a touch that
 *   began less than PALM_BEFORE_PEN_MS before undoes what that touch moved (the palm landed first).
 * - Until a pen has been seen, a finger acts with the active tool and two fingers navigate: a tablet without a pen still
 *   measures. Once a pen is seen (down or hovering), fingers only navigate.
 * - A mouse acts with the active tool on its primary button; the selection tool, the middle button or Space held pan;
 *   Ctrl/⌘ + wheel zooms (a wheel notch 1.15 times, a trackpad's pinch in proportion).
 * - A stroke in progress is cancelled, never ended, by a second finger (it was a pinch), a pen landing, pointercancel,
 *   a lost capture, the window losing focus or the tool changing: ending it would keep a tracé its author did not finish.
 *   A pan or a pinch so interrupted simply ends where it is: a view has no half state.
 * - A press that moved less than its slop (4 px for a pen or a mouse, 8 px for a finger) is a tap, not a pan.
 * - A point tool (it lays points one by one: a length traced by its vertices, a run taken, a dimension's ends): a pen
 *   presses, slides to aim and lays the point where it lifts (a stroke); a mouse clicks to lay and drags to pan; a finger
 *   taps to lay and drags to pan until a pen has been seen, then only navigates.
 */

export type PlanPointerKind = "pen" | "touch" | "mouse";
/** What the active tool does with the pointer: the selection tool selects and pans; « draw » draws freehand; « point »
 *  lays points one by one (a pen aims and lays on lift, a click or a finger's tap lays, a drag pans). */
export type PlanPointerTool = "select" | "draw" | "point";
export type PlanPointerSample = { x: number; y: number; t: number };
type Position = { x: number; y: number };

export type PlanPointerEvent =
  /** `contact`: the larger side of the contact area in CSS pixels (PointerEvent width/height), 1 when unknown. */
  | { type: "down"; id: number; pointer: PlanPointerKind; at: PlanPointerSample; button: number; buttons: number; contact?: number }
  /** `samples`: the coalesced positions since the last move, oldest first. `buttons` 0 for a pen is a hover. */
  | { type: "move"; id: number; pointer: PlanPointerKind; samples: readonly PlanPointerSample[]; buttons: number }
  | { type: "up"; id: number; pointer: PlanPointerKind; at: PlanPointerSample }
  /** pointercancel: the platform took the pointer (a system gesture, a palm it rejected). */
  | { type: "cancel"; id: number; t: number }
  /** lostpointercapture before its up: the element lost the pointer. */
  | { type: "lost"; id: number; t: number }
  /** The window lost focus or the page was hidden: no up will come for the pointers down. */
  | { type: "interrupt"; t: number }
  | { type: "wheel"; at: Position; deltaY: number; deltaMode: number; zoomKey: boolean }
  | { type: "space"; held: boolean }
  | { type: "tool"; tool: PlanPointerTool };

export type PlanStrokeCancel = "second-finger" | "pen-arrived" | "cancelled" | "lost-capture" | "interrupted" | "tool-changed";

export type PlanPointerIntent =
  /** Capture this pointer on the frame: its moves and its up come back even off the frame. */
  | { type: "capture"; id: number }
  | { type: "pan"; dx: number; dy: number }
  | { type: "zoom"; factor: number; at: Position }
  /** A navigation begins (keep the view to restore it), ends, or is undone (restore the view kept at its start). */
  | { type: "navigate-start" }
  | { type: "navigate-end" }
  | { type: "navigate-undo" }
  | { type: "stroke-start"; pointer: PlanPointerKind; erase: boolean; at: PlanPointerSample }
  | { type: "stroke-move"; samples: readonly PlanPointerSample[] }
  | { type: "stroke-end"; at: PlanPointerSample }
  | { type: "stroke-cancel"; reason: PlanStrokeCancel }
  | { type: "tap"; pointer: PlanPointerKind; at: PlanPointerSample }
  /** A pen above the plan without touching it (the platforms that report hover). */
  | { type: "hover"; at: PlanPointerSample };

type Contact = { id: number; x: number; y: number };
type Gesture =
  | { kind: "idle" }
  | { kind: "stroke"; id: number; pointer: PlanPointerKind; last: PlanPointerSample }
  | { kind: "press"; id: number; pointer: PlanPointerKind; start: PlanPointerSample; last: Position; moved: boolean; tap: boolean;
      navigating: boolean }
  | { kind: "pinch"; a: Contact; b: Contact; startedAt: number; navigating: boolean };

export type PlanPointerState = {
  tool: PlanPointerTool;
  /** A pen was seen in this session: from then on, fingers only navigate. */
  penSeen: boolean;
  space: boolean;
  penLiftedAt: number | null;
  gesture: Gesture;
  /** Pointers down that this gesture does not use (a palm, a third finger): ignored until they lift. */
  ignored: readonly number[];
};

export const PALM_AFTER_PEN_MS = 500;
export const PALM_BEFORE_PEN_MS = 600;
/** A contact wider than this (CSS pixels) is a palm or a wrist, not a fingertip (6 to 20 px). */
export const PALM_CONTACT_PX = 40;
export const PLAN_POINTER_SLOP = { pen: 4, mouse: 4, touch: 8 } as const;
/** The pointer of a press, as the arbitration names it from its PointerEvent type: its slop tells a tap from a pan. */
export function planPointer(type: string): PlanPointerKind {
  return type === "pen" || type === "touch" ? type : "mouse";
}
/** Whether the device's main pointer is coarse (a finger): a tap's targets are then widened. */
export function isCoarsePointer() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}
/** The width, in CSS pixels, of the invisible line along a tracé or a shape that takes a tap: a finger's on a coarse pointer. */
export const PLAN_HIT_WIDTH = { fine: 14, coarse: 28 } as const;
/** A pointer's position in a box, normalised and clamped to the box: (0, 0) its top-left corner, (1, 1) its bottom-right. */
export function sheetPointIn(rect: { left: number; top: number; width: number; height: number }, event: { clientX: number; clientY: number }) {
  return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) };
}
/** A mouse's middle button (the wheel pressed) pans the plan, as in CAD and plan software, whatever the tool: no tool
 *  ever receives it. A pen's barrel button and its eraser keep their own meaning. */
export function isMiddleButtonPan(pointer: string, button: number) {
  return pointer === "mouse" && button === 1;
}
/** A wheel notch (100 px in Chromium, 3 lines in Firefox) zooms 1.15 times, as the plan viewers did. */
const WHEEL_NOTCH_PX = 100;
const WHEEL_NOTCH_ZOOM = 1.15;
const WHEEL_LINE_PX = WHEEL_NOTCH_PX / 3;
const WHEEL_PAGE_PX = 800;

export function initialPlanPointerState(tool: PlanPointerTool, penSeen = false): PlanPointerState {
  return { tool, penSeen, space: false, penLiftedAt: null, gesture: { kind: "idle" }, ignored: [] };
}

type Step = { state: PlanPointerState; intents: PlanPointerIntent[] };
const IDLE: Gesture = { kind: "idle" };

const without = (ids: readonly number[], id: number) => ids.filter((entry) => entry !== id);
const centre = (a: Position, b: Position) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const gap = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.y - b.y);

/** Whether a pen's down is its eraser end or its button: they erase whatever the tool. */
function erases(button: number, buttons: number) {
  return button === 5 || button === 2 || (buttons & 32) !== 0 || (buttons & 2) !== 0;
}

function gestureIds(gesture: Gesture): number[] {
  if (gesture.kind === "idle") return [];
  return gesture.kind === "pinch" ? [gesture.a.id, gesture.b.id] : [gesture.id];
}

function gesturePointer(gesture: Gesture): PlanPointerKind | null {
  if (gesture.kind === "idle") return null;
  return gesture.kind === "pinch" ? "touch" : gesture.pointer;
}

/** The gesture ends where it is: a stroke is cancelled, a navigation ends (or is undone), a tap is lost. */
function interrupted(gesture: Gesture, reason: PlanStrokeCancel, undo = false): PlanPointerIntent[] {
  if (gesture.kind === "stroke") return [{ type: "stroke-cancel", reason }];
  if (gesture.kind !== "idle" && gesture.navigating) return [{ type: undo ? "navigate-undo" : "navigate-end" }];
  return [];
}

function startGesture(state: PlanPointerState, event: Extract<PlanPointerEvent, { type: "down" }>, draws: boolean, tap: boolean, erase = false): Step {
  const capture: PlanPointerIntent = { type: "capture", id: event.id };
  if (draws) {
    return { state: { ...state, gesture: { kind: "stroke", id: event.id, pointer: event.pointer, last: event.at } },
      intents: [capture, { type: "stroke-start", pointer: event.pointer, erase, at: event.at }] };
  }
  return { state: { ...state, gesture: { kind: "press", id: event.id, pointer: event.pointer, start: event.at, last: event.at,
    moved: false, tap, navigating: false } }, intents: [capture] };
}

function ignore(state: PlanPointerState, id: number): Step {
  return { state: { ...state, ignored: [...without(state.ignored, id), id] }, intents: [] };
}

function down(state: PlanPointerState, event: Extract<PlanPointerEvent, { type: "down" }>): Step {
  // A new contact under an id still listed is another contact: the old one ended unseen.
  const current = { ...state, ignored: without(state.ignored, event.id) };
  const { gesture } = current;
  const owner = gesturePointer(gesture);

  if (event.pointer === "pen") {
    if (owner === "pen") return ignore(current, event.id);
    // The pen takes the plan: a touch was a palm (undone if it landed just before), a mouse gesture yields.
    const recentTouch = owner === "touch" && (gesture.kind === "pinch" ? gesture.startedAt : gesture.kind === "press" ? gesture.start.t : event.at.t)
      >= event.at.t - PALM_BEFORE_PEN_MS;
    const intents = interrupted(gesture, "pen-arrived", recentTouch);
    const released = owner === "touch" ? gestureIds(gesture) : [];
    const next = { ...current, penSeen: true, gesture: IDLE, ignored: [...current.ignored, ...released] };
    const erase = erases(event.button, event.buttons);
    // A pen draws, or aims a point it lays on lift, with the active tool; with the selection tool it selects and pans.
    const step = startGesture(next, event, erase || current.tool === "draw" || current.tool === "point", !erase, erase);
    return { state: step.state, intents: [...intents, ...step.intents] };
  }

  if (event.pointer === "mouse") {
    if (gesture.kind !== "idle") return ignore(current, event.id);
    const pans = event.button === 1 || (event.button === 0 && (current.space || current.tool === "select" || current.tool === "point"));
    if (pans) return startGesture(current, event, false, event.button === 0 && !current.space);
    if (event.button === 0) return startGesture(current, event, true, false);
    return ignore(current, event.id);
  }

  // A finger.
  const palm = current.penSeen && ((current.penLiftedAt !== null && event.at.t - current.penLiftedAt < PALM_AFTER_PEN_MS)
    || (event.contact ?? 1) > PALM_CONTACT_PX);
  if (palm || owner === "pen" || owner === "mouse" || gesture.kind === "pinch") return ignore(current, event.id);
  const second: Contact = { id: event.id, x: event.at.x, y: event.at.y };
  if (gesture.kind === "stroke") {
    // A finger drawing (no pen yet) and a second finger: it was the start of a pinch.
    return { state: { ...current, gesture: { kind: "pinch", a: { id: gesture.id, x: gesture.last.x, y: gesture.last.y }, b: second,
      startedAt: event.at.t, navigating: false } }, intents: [{ type: "stroke-cancel", reason: "second-finger" }, { type: "capture", id: event.id }] };
  }
  if (gesture.kind === "press") {
    return { state: { ...current, gesture: { kind: "pinch", a: { id: gesture.id, ...gesture.last }, b: second,
      startedAt: gesture.start.t, navigating: gesture.navigating } }, intents: [{ type: "capture", id: event.id }] };
  }
  // A point tool: a finger taps to lay a point until a pen is seen, then only navigates.
  return startGesture(current, event, !current.penSeen && current.tool === "draw", current.tool !== "point" || !current.penSeen);
}

function move(state: PlanPointerState, event: Extract<PlanPointerEvent, { type: "move" }>): Step {
  const last = event.samples.at(-1);
  if (!last || state.ignored.includes(event.id)) return { state, intents: [] };
  const { gesture } = state;
  if (gesture.kind === "stroke" && gesture.id === event.id) {
    return { state: { ...state, gesture: { ...gesture, last } }, intents: [{ type: "stroke-move", samples: event.samples }] };
  }
  if (gesture.kind === "press" && gesture.id === event.id) {
    if (!gesture.moved && gap(gesture.start, last) < PLAN_POINTER_SLOP[gesture.pointer]) return { state, intents: [] };
    const intents: PlanPointerIntent[] = gesture.navigating ? [] : [{ type: "navigate-start" }];
    intents.push({ type: "pan", dx: last.x - gesture.last.x, dy: last.y - gesture.last.y });
    return { state: { ...state, gesture: { ...gesture, last, moved: true, tap: false, navigating: true } }, intents };
  }
  if (gesture.kind === "pinch" && (gesture.a.id === event.id || gesture.b.id === event.id)) {
    const [moving, still] = gesture.a.id === event.id ? [gesture.a, gesture.b] : [gesture.b, gesture.a];
    const moved = { id: moving.id, x: last.x, y: last.y };
    const [before, after] = [centre(moving, still), centre(moved, still)];
    const [spanBefore, spanAfter] = [gap(moving, still), gap(moved, still)];
    const intents: PlanPointerIntent[] = gesture.navigating ? [] : [{ type: "navigate-start" }];
    // Pan with the centre, then zoom around where the centre is now: the plan stays under both fingers.
    intents.push({ type: "pan", dx: after.x - before.x, dy: after.y - before.y });
    if (spanBefore > 0 && spanAfter > 0) intents.push({ type: "zoom", factor: spanAfter / spanBefore, at: after });
    const next = gesture.a.id === event.id ? { ...gesture, a: moved } : { ...gesture, b: moved };
    return { state: { ...state, gesture: { ...next, navigating: true } }, intents };
  }
  if (event.pointer === "pen" && event.buttons === 0 && gesture.kind === "idle") {
    return { state: { ...state, penSeen: true }, intents: [{ type: "hover", at: last }] };
  }
  return { state, intents: [] };
}

function up(state: PlanPointerState, event: Extract<PlanPointerEvent, { type: "up" }>): Step {
  const lifted = event.pointer === "pen" ? { penLiftedAt: event.at.t } : {};
  if (state.ignored.includes(event.id)) return { state: { ...state, ...lifted, ignored: without(state.ignored, event.id) }, intents: [] };
  const { gesture } = state;
  if (gesture.kind === "stroke" && gesture.id === event.id) {
    return { state: { ...state, ...lifted, gesture: IDLE }, intents: [{ type: "stroke-end", at: event.at }] };
  }
  if (gesture.kind === "press" && gesture.id === event.id) {
    const intents: PlanPointerIntent[] = gesture.tap && !gesture.moved ? [{ type: "tap", pointer: gesture.pointer, at: event.at }] : [];
    if (gesture.navigating) intents.push({ type: "navigate-end" });
    return { state: { ...state, ...lifted, gesture: IDLE }, intents };
  }
  if (gesture.kind === "pinch" && (gesture.a.id === event.id || gesture.b.id === event.id)) {
    // The finger left on the plan goes on panning, without a tap at its end.
    const rest = gesture.a.id === event.id ? gesture.b : gesture.a;
    return { state: { ...state, gesture: { kind: "press", id: rest.id, pointer: "touch", start: { x: rest.x, y: rest.y, t: event.at.t },
      last: { x: rest.x, y: rest.y }, moved: true, tap: false, navigating: gesture.navigating } }, intents: [] };
  }
  return { state: { ...state, ...lifted }, intents: [] };
}

/** pointercancel or a lost capture: the gesture of that pointer stops where it is; a pinch's other finger is ignored. */
function lose(state: PlanPointerState, id: number, t: number, reason: PlanStrokeCancel): Step {
  if (state.ignored.includes(id)) return { state: { ...state, ignored: without(state.ignored, id) }, intents: [] };
  const { gesture } = state;
  if (!gestureIds(gesture).includes(id)) return { state, intents: [] };
  const lifted = gesturePointer(gesture) === "pen" ? { penLiftedAt: t } : {};
  const others = without(gestureIds(gesture), id);
  return { state: { ...state, ...lifted, gesture: IDLE, ignored: [...state.ignored, ...others] }, intents: interrupted(gesture, reason) };
}

/** Translation of the document in screen pixels, including a vertical mouse wheel + Shift. */
export function planWheelPan(event: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "shiftKey">) {
  const unit = event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
  const horizontal = event.shiftKey && !event.deltaX;
  return { x: -(horizontal ? event.deltaY : event.deltaX) * unit, y: horizontal ? 0 : -event.deltaY * unit };
}

/** The measuring tools use one step per wheel event, independent of the device's delta.
 * Their live view and point picking share that scale before the final redraw. */
export function planWheelStep(deltaY: number) {
  return deltaY < 0 ? WHEEL_NOTCH_ZOOM : deltaY > 0 ? 1 / WHEEL_NOTCH_ZOOM : 1;
}

export function planWheelFactor(event: { deltaY: number; deltaMode: number }) {
  const pixels = event.deltaY * (event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? WHEEL_PAGE_PX : 1);
  return Math.min(1.5, Math.max(1 / 1.5, WHEEL_NOTCH_ZOOM ** (-pixels / WHEEL_NOTCH_PX)));
}

function wheel(event: Extract<PlanPointerEvent, { type: "wheel" }>): PlanPointerIntent[] {
  if (!event.zoomKey || !Number.isFinite(event.deltaY) || event.deltaY === 0) return [];
  const factor = planWheelFactor(event);
  return [{ type: "zoom", factor, at: event.at }];
}

export function planPointerStep(state: PlanPointerState, event: PlanPointerEvent): Step {
  switch (event.type) {
    case "down": return down(state, event);
    case "move": return move(state, event);
    case "up": return up(state, event);
    case "cancel": return lose(state, event.id, event.t, "cancelled");
    case "lost": return lose(state, event.id, event.t, "lost-capture");
    case "interrupt": {
      const lifted = gesturePointer(state.gesture) === "pen" ? { penLiftedAt: event.t } : {};
      return { state: { ...state, ...lifted, space: false, gesture: IDLE, ignored: [...state.ignored, ...gestureIds(state.gesture)] },
        intents: interrupted(state.gesture, "interrupted") };
    }
    case "wheel": return { state, intents: wheel(event) };
    case "space": return { state: { ...state, space: event.held }, intents: [] };
    case "tool": {
      if (event.tool === state.tool) return { state, intents: [] };
      const stroke = state.gesture.kind === "stroke";
      return { state: { ...state, tool: event.tool, gesture: stroke ? IDLE : state.gesture,
        ignored: stroke ? [...state.ignored, ...gestureIds(state.gesture)] : state.ignored },
      intents: stroke ? [{ type: "stroke-cancel", reason: "tool-changed" }] : [] };
    }
  }
}
