import { describe, expect, it } from "vitest";

import {
  PALM_AFTER_PEN_MS, PALM_BEFORE_PEN_MS, PALM_CONTACT_PX, initialPlanPointerState, planPointerStep,
  type PlanPointerEvent, type PlanPointerIntent, type PlanPointerKind, type PlanPointerState, type PlanPointerTool,
} from "@/lib/takeoff/plan-pointer-arbitration";

// Pointer ids as a browser numbers them: the mouse 1, a pen 2, fingers from 10.
const PEN = 2, MOUSE = 1, FINGER = 10, THUMB = 11, PALM = 12;

const sample = (x: number, y: number, t: number) => ({ x, y, t });
const down = (id: number, pointer: PlanPointerKind, x: number, y: number, t: number, more: Partial<Extract<PlanPointerEvent, { type: "down" }>> = {}): PlanPointerEvent =>
  ({ type: "down", id, pointer, at: sample(x, y, t), button: 0, buttons: pointer === "mouse" && more.button === 1 ? 4 : 1, ...more });
const move = (id: number, pointer: PlanPointerKind, points: [number, number, number][], buttons = 1): PlanPointerEvent =>
  ({ type: "move", id, pointer, samples: points.map(([x, y, t]) => sample(x, y, t)), buttons });
const up = (id: number, pointer: PlanPointerKind, x: number, y: number, t: number): PlanPointerEvent => ({ type: "up", id, pointer, at: sample(x, y, t) });

/** Plays events from a state and gives every intent in order, and the state left. */
function play(events: PlanPointerEvent[], from: PlanPointerState | { tool: PlanPointerTool; penSeen?: boolean }) {
  let state = "gesture" in from ? from : initialPlanPointerState(from.tool, from.penSeen);
  const intents: PlanPointerIntent[] = [];
  for (const event of events) {
    const step = planPointerStep(state, event);
    state = step.state;
    intents.push(...step.intents);
  }
  return { state, intents, kinds: intents.map((intent) => intent.type) };
}

const pans = (intents: PlanPointerIntent[]) => intents.flatMap((intent) => (intent.type === "pan" ? [[intent.dx, intent.dy]] : []));

describe("a pen acts with the active tool", () => {
  it("draws from where it lands, every coalesced sample following, and ends the stroke where it lifts", () => {
    const { intents } = play([down(PEN, "pen", 100, 100, 0), move(PEN, "pen", [[101, 100, 4], [103, 101, 8], [106, 101, 12]]), up(PEN, "pen", 106, 101, 16)], { tool: "draw" });
    expect(intents).toEqual([
      { type: "capture", id: PEN },
      { type: "stroke-start", pointer: "pen", erase: false, at: sample(100, 100, 0) },
      { type: "stroke-move", samples: [sample(101, 100, 4), sample(103, 101, 8), sample(106, 101, 12)] },
      { type: "stroke-end", at: sample(106, 101, 16) },
    ]);
  });

  it("with the selection tool, does what a mouse does: a tap selects, a drag past 4 px pans", () => {
    expect(play([down(PEN, "pen", 100, 100, 0), move(PEN, "pen", [[102, 101, 5]]), up(PEN, "pen", 102, 101, 9)], { tool: "select" }).intents)
      .toEqual([{ type: "capture", id: PEN }, { type: "tap", pointer: "pen", at: sample(102, 101, 9) }]);
    const drag = play([down(PEN, "pen", 100, 100, 0), move(PEN, "pen", [[110, 100, 5]]), move(PEN, "pen", [[130, 120, 9]]), up(PEN, "pen", 130, 120, 12)], { tool: "select" });
    expect(drag.kinds).toEqual(["capture", "navigate-start", "pan", "pan", "navigate-end"]);
    expect(pans(drag.intents)).toEqual([[10, 0], [20, 20]]);
  });

  it("erases with its eraser end or its button, whatever the tool", () => {
    for (const tool of ["draw", "select"] as const) {
      expect(play([down(PEN, "pen", 50, 50, 0, { button: 5, buttons: 32 })], { tool }).intents[1]).toMatchObject({ type: "stroke-start", erase: true });
      expect(play([down(PEN, "pen", 50, 50, 0, { button: 2, buttons: 2 })], { tool }).intents[1]).toMatchObject({ type: "stroke-start", erase: true });
    }
  });

  it("is seen once it hovers, and its hover is reported", () => {
    const { state, intents } = play([move(PEN, "pen", [[40, 40, 0]], 0)], { tool: "draw" });
    expect(state.penSeen).toBe(true);
    expect(intents).toEqual([{ type: "hover", at: sample(40, 40, 0) }]);
  });
});

describe("a finger navigates", () => {
  const seen = { tool: "draw" as const, penSeen: true };

  it("pans with one finger once a pen has been seen, past 8 px", () => {
    const { intents, kinds } = play([down(FINGER, "touch", 200, 200, 0), move(FINGER, "touch", [[205, 200, 10]]), move(FINGER, "touch", [[220, 210, 20]]),
      up(FINGER, "touch", 220, 210, 30)], seen);
    expect(kinds).toEqual(["capture", "navigate-start", "pan", "navigate-end"]);
    expect(pans(intents)).toEqual([[20, 10]]);
  });

  it("taps without moving, for the tool to select what lies there", () => {
    expect(play([down(FINGER, "touch", 200, 200, 0), up(FINGER, "touch", 203, 202, 80)], seen).intents)
      .toContainEqual({ type: "tap", pointer: "touch", at: sample(203, 202, 80) });
  });

  it("pinch-zooms with two fingers around their centre, and pans with that centre", () => {
    const { intents } = play([down(FINGER, "touch", 100, 100, 0), down(THUMB, "touch", 200, 100, 5),
      move(THUMB, "touch", [[300, 100, 20]])], seen);
    // The centre moved from 150 to 200 and the fingers parted from 100 to 200 px.
    expect(intents.filter((intent) => intent.type === "pan" || intent.type === "zoom")).toEqual([
      { type: "pan", dx: 50, dy: 0 }, { type: "zoom", factor: 2, at: { x: 200, y: 100 } },
    ]);
  });

  it("goes on panning with the finger left when the other lifts, without a tap", () => {
    const { kinds } = play([down(FINGER, "touch", 100, 100, 0), down(THUMB, "touch", 200, 100, 5), move(THUMB, "touch", [[250, 100, 20]]),
      up(THUMB, "touch", 250, 100, 30), move(FINGER, "touch", [[103, 100, 40]]), up(FINGER, "touch", 103, 100, 50)], seen);
    expect(kinds).toEqual(["capture", "capture", "navigate-start", "pan", "zoom", "pan", "navigate-end"]);
  });

  it("ignores a third finger", () => {
    const { intents } = play([down(FINGER, "touch", 100, 100, 0), down(THUMB, "touch", 200, 100, 5), down(PALM, "touch", 300, 300, 6),
      move(PALM, "touch", [[350, 300, 10]])], seen);
    expect(intents.filter((intent) => intent.type === "pan")).toEqual([]);
  });
});

describe("the palm, while a pen writes", () => {
  it("draws nothing and moves nothing while the pen is down", () => {
    const { kinds } = play([down(PEN, "pen", 100, 100, 0), down(PALM, "touch", 400, 500, 10), move(PALM, "touch", [[430, 520, 20]]),
      move(PEN, "pen", [[120, 100, 30]]), up(PALM, "touch", 430, 520, 40), up(PEN, "pen", 120, 100, 50)], { tool: "draw" });
    expect(kinds).toEqual(["capture", "stroke-start", "stroke-move", "stroke-end"]);
  });

  it(`is ignored for ${PALM_AFTER_PEN_MS} ms after the pen lifts, and a finger navigates again after`, () => {
    const pen = [down(PEN, "pen", 100, 100, 0), up(PEN, "pen", 120, 100, 100)];
    const soon = play([...pen, down(PALM, "touch", 400, 500, 100 + PALM_AFTER_PEN_MS - 1), move(PALM, "touch", [[450, 500, 700]])], { tool: "draw" });
    expect(soon.kinds).not.toContain("pan");
    const later = play([...pen, down(FINGER, "touch", 400, 500, 100 + PALM_AFTER_PEN_MS), move(FINGER, "touch", [[450, 500, 700]])], { tool: "draw" });
    expect(later.kinds).toContain("pan");
  });

  it("undoes what a touch moved when the pen lands on it less than its lead time after", () => {
    const { kinds } = play([down(PALM, "touch", 400, 500, 0), move(PALM, "touch", [[420, 510, 50]]), down(PEN, "pen", 100, 100, PALM_BEFORE_PEN_MS - 1),
      move(PALM, "touch", [[460, 530, 700]])], { tool: "draw", penSeen: true });
    expect(kinds).toEqual(["capture", "navigate-start", "pan", "navigate-undo", "capture", "stroke-start"]);
  });

  it("keeps the pan of a finger that moved the plan well before the pen came", () => {
    const { kinds } = play([down(FINGER, "touch", 400, 500, 0), move(FINGER, "touch", [[460, 500, 50]]), down(PEN, "pen", 100, 100, PALM_BEFORE_PEN_MS + 1)],
      { tool: "draw", penSeen: true });
    expect(kinds).toEqual(["capture", "navigate-start", "pan", "navigate-end", "capture", "stroke-start"]);
  });

  it(`ignores a contact wider than ${PALM_CONTACT_PX} px once a pen has been seen`, () => {
    expect(play([down(PALM, "touch", 400, 500, 0, { contact: PALM_CONTACT_PX + 1 }), move(PALM, "touch", [[460, 500, 50]])], { tool: "draw", penSeen: true }).kinds).toEqual([]);
  });
});

describe("until a pen has been seen, a finger acts with the active tool", () => {
  it("measures with one finger and navigates with two", () => {
    expect(play([down(FINGER, "touch", 100, 100, 0), move(FINGER, "touch", [[140, 100, 30]]), up(FINGER, "touch", 140, 100, 60)], { tool: "draw" }).kinds)
      .toEqual(["capture", "stroke-start", "stroke-move", "stroke-end"]);
  });

  it("cancels the finger's stroke when a second finger comes: it was a pinch", () => {
    const { intents, kinds } = play([down(FINGER, "touch", 100, 100, 0), move(FINGER, "touch", [[104, 100, 10]]), down(THUMB, "touch", 200, 100, 20),
      move(THUMB, "touch", [[250, 100, 40]])], { tool: "draw" });
    expect(intents).toContainEqual({ type: "stroke-cancel", reason: "second-finger" });
    expect(kinds).not.toContain("stroke-end");
    expect(kinds.slice(-3)).toEqual(["navigate-start", "pan", "zoom"]);
  });

  it("only navigates once a pen has been used", () => {
    const { kinds } = play([down(PEN, "pen", 10, 10, 0), up(PEN, "pen", 10, 10, 10), down(FINGER, "touch", 100, 100, 2000),
      move(FINGER, "touch", [[140, 100, 2030]])], { tool: "draw" });
    expect(kinds.slice(-3)).toEqual(["capture", "navigate-start", "pan"]);
  });

  it("selects and pans with the selection tool", () => {
    expect(play([down(FINGER, "touch", 100, 100, 0), move(FINGER, "touch", [[140, 100, 30]])], { tool: "select" }).kinds)
      .toEqual(["capture", "navigate-start", "pan"]);
  });
});

describe("a mouse", () => {
  it("acts with the active tool on its primary button", () => {
    expect(play([down(MOUSE, "mouse", 10, 10, 0), move(MOUSE, "mouse", [[30, 10, 10]]), up(MOUSE, "mouse", 30, 10, 20)], { tool: "draw" }).kinds)
      .toEqual(["capture", "stroke-start", "stroke-move", "stroke-end"]);
  });

  it("pans with the selection tool, the middle button or Space held, and only the selection tool's click is a tap", () => {
    const drag = (events: PlanPointerEvent[], tool: PlanPointerTool) => play(events, { tool }).kinds;
    expect(drag([down(MOUSE, "mouse", 10, 10, 0), move(MOUSE, "mouse", [[30, 10, 10]])], "select")).toEqual(["capture", "navigate-start", "pan"]);
    expect(drag([down(MOUSE, "mouse", 10, 10, 0, { button: 1 }), move(MOUSE, "mouse", [[30, 10, 10]], 4)], "draw")).toEqual(["capture", "navigate-start", "pan"]);
    expect(drag([{ type: "space", held: true }, down(MOUSE, "mouse", 10, 10, 0), move(MOUSE, "mouse", [[30, 10, 10]])], "draw")).toEqual(["capture", "navigate-start", "pan"]);
    expect(drag([{ type: "space", held: true }, down(MOUSE, "mouse", 10, 10, 0), up(MOUSE, "mouse", 10, 10, 5)], "draw")).toEqual(["capture"]);
    expect(drag([down(MOUSE, "mouse", 10, 10, 0), up(MOUSE, "mouse", 11, 10, 5)], "select")).toEqual(["capture", "tap"]);
  });

  it("waits for 4 px before a drag pans", () => {
    expect(play([down(MOUSE, "mouse", 10, 10, 0), move(MOUSE, "mouse", [[13, 10, 5]])], { tool: "select" }).kinds).toEqual(["capture"]);
  });

  it("does nothing with its secondary button", () => {
    expect(play([down(MOUSE, "mouse", 10, 10, 0, { button: 2, buttons: 2 }), move(MOUSE, "mouse", [[60, 10, 5]], 2)], { tool: "draw" }).kinds).toEqual([]);
  });

  it("zooms with Ctrl/⌘ + wheel, 1.15 times a notch, around the pointer; a plain wheel does nothing", () => {
    const zoom = (deltaY: number, deltaMode = 0, zoomKey = true) =>
      play([{ type: "wheel", at: { x: 300, y: 200 }, deltaY, deltaMode, zoomKey }], { tool: "draw" }).intents;
    expect(zoom(-100)).toEqual([{ type: "zoom", factor: 1.15, at: { x: 300, y: 200 } }]);
    expect((zoom(3, 1)[0] as { factor: number }).factor).toBeCloseTo(1 / 1.15, 12);
    // A trackpad's pinch sends small deltas: a small step.
    expect((zoom(-4)[0] as { factor: number }).factor).toBeCloseTo(1.15 ** 0.04, 12);
    expect(zoom(-100, 0, false)).toEqual([]);
  });
});

describe("a stroke or a navigation interrupted never leaves half a tracé or a stuck pan", () => {
  const drawing = [down(PEN, "pen", 100, 100, 0), move(PEN, "pen", [[150, 100, 10]])];

  it("cancels the stroke on pointercancel, a lost capture, the window losing focus or the tool changing", () => {
    expect(play([...drawing, { type: "cancel", id: PEN, t: 20 }], { tool: "draw" }).intents.at(-1)).toEqual({ type: "stroke-cancel", reason: "cancelled" });
    expect(play([...drawing, { type: "lost", id: PEN, t: 20 }], { tool: "draw" }).intents.at(-1)).toEqual({ type: "stroke-cancel", reason: "lost-capture" });
    expect(play([...drawing, { type: "interrupt", t: 20 }], { tool: "draw" }).intents.at(-1)).toEqual({ type: "stroke-cancel", reason: "interrupted" });
    expect(play([...drawing, { type: "tool", tool: "select" }], { tool: "draw" }).intents.at(-1)).toEqual({ type: "stroke-cancel", reason: "tool-changed" });
  });

  it("cancels a mouse's stroke when a pen lands", () => {
    expect(play([down(MOUSE, "mouse", 10, 10, 0), down(PEN, "pen", 100, 100, 10)], { tool: "draw" }).intents)
      .toContainEqual({ type: "stroke-cancel", reason: "pen-arrived" });
  });

  it("ignores what the interrupted pointer sends after, until it lifts", () => {
    const { kinds, state } = play([...drawing, { type: "cancel", id: PEN, t: 20 }, move(PEN, "pen", [[200, 100, 30]]), up(PEN, "pen", 200, 100, 40)], { tool: "draw" });
    expect(kinds.filter((kind) => kind.startsWith("stroke"))).toEqual(["stroke-start", "stroke-move", "stroke-cancel"]);
    expect(state.gesture.kind).toBe("idle");
    expect(state.ignored).toEqual([]);
  });

  it("ends a pan or a pinch where it is", () => {
    const panning = [down(FINGER, "touch", 100, 100, 0), move(FINGER, "touch", [[150, 100, 10]])];
    expect(play([...panning, { type: "cancel", id: FINGER, t: 20 }], { tool: "draw", penSeen: true }).kinds.at(-1)).toBe("navigate-end");
    const pinching = [down(FINGER, "touch", 100, 100, 0), down(THUMB, "touch", 200, 100, 5), move(THUMB, "touch", [[250, 100, 10]])];
    const { state, kinds } = play([...pinching, { type: "cancel", id: THUMB, t: 20 }, move(FINGER, "touch", [[300, 300, 30]])], { tool: "draw", penSeen: true });
    expect(kinds.at(-1)).toBe("navigate-end");
    expect(state.ignored).toEqual([FINGER]);
  });

  it("keeps a lost capture after its up silent", () => {
    const { intents } = play([down(PEN, "pen", 1, 1, 0), up(PEN, "pen", 1, 1, 5), { type: "lost", id: PEN, t: 6 }], { tool: "draw" });
    expect(intents.at(-1)).toEqual({ type: "stroke-end", at: sample(1, 1, 5) });
  });

  it("lets a new contact under a reused id be a new gesture", () => {
    const { kinds } = play([down(FINGER, "touch", 1, 1, 0), { type: "interrupt", t: 5 }, down(FINGER, "touch", 1, 1, 9000), move(FINGER, "touch", [[40, 1, 9010]])],
      { tool: "select" });
    expect(kinds.slice(-3)).toEqual(["capture", "navigate-start", "pan"]);
  });
});

describe("a point tool (a length's vertices, a run taken, a dimension's ends)", () => {
  it("lets a pen press, slide to aim and lay the point where it lifts", () => {
    const { kinds, intents } = play([down(PEN, "pen", 100, 100, 0), move(PEN, "pen", [[104, 101, 10], [112, 103, 20]]),
      up(PEN, "pen", 112, 103, 30)], { tool: "point" });
    expect(kinds).toEqual(["capture", "stroke-start", "stroke-move", "stroke-end"]);
    expect(intents.at(-1)).toEqual({ type: "stroke-end", at: sample(112, 103, 30) });
  });

  it("shows where a hovering pen would lay its point", () => {
    expect(play([move(PEN, "pen", [[40, 40, 0]], 0)], { tool: "point" }).kinds).toEqual(["hover"]);
  });

  it("lays a mouse's click, pans a mouse's drag past 4 px", () => {
    expect(play([down(MOUSE, "mouse", 100, 100, 0), move(MOUSE, "mouse", [[103, 100, 5]]), up(MOUSE, "mouse", 103, 100, 9)], { tool: "point" }).kinds)
      .toEqual(["capture", "tap"]);
    const drag = play([down(MOUSE, "mouse", 100, 100, 0), move(MOUSE, "mouse", [[110, 100, 5]]), up(MOUSE, "mouse", 110, 100, 9)], { tool: "point" });
    expect(drag.kinds).toEqual(["capture", "navigate-start", "pan", "navigate-end"]);
  });

  it("lays a finger's tap before a pen is seen, never a drag under 8 px read as a pan nor a longer one as a tap", () => {
    expect(play([down(FINGER, "touch", 100, 100, 0), move(FINGER, "touch", [[106, 103, 20]]), up(FINGER, "touch", 106, 103, 40)], { tool: "point" }).kinds)
      .toEqual(["capture", "tap"]);
    expect(play([down(FINGER, "touch", 100, 100, 0), move(FINGER, "touch", [[109, 100, 20]]), up(FINGER, "touch", 109, 100, 40)], { tool: "point" }).kinds)
      .toEqual(["capture", "navigate-start", "pan", "navigate-end"]);
  });

  it("lets fingers only navigate once a pen is seen, and ignores a palm beside the pen", () => {
    expect(play([down(FINGER, "touch", 100, 100, 0), up(FINGER, "touch", 100, 100, 40)], { tool: "point", penSeen: true }).kinds)
      .toEqual(["capture"]);
    const withPalm = play([down(PEN, "pen", 100, 100, 0), down(PALM, "touch", 140, 160, 10, { contact: PALM_CONTACT_PX + 5 }),
      move(PALM, "touch", [[170, 190, 20]]), up(PEN, "pen", 100, 100, 30), up(PALM, "touch", 170, 190, 40)], { tool: "point" });
    expect(withPalm.kinds).toEqual(["capture", "stroke-start", "stroke-end"]);
  });
});
