import { z } from "zod";

import type { HandGesture } from "./hand-measures";

/**
 * How the member sees the poste's tracés, one look per gesture that laid them, as chosen by a right-click (a long
 * press on a tablet, Shift+F10 from the keyboard) on the gesture's tool: « Tracer » (and « Tracer puis choisir », which
 * lays by hand too), « Suivre un trait du plan », « Remplir une zone »; and the shapes posed with « Forme »
 * (plan-shapes). A look is a colour, a weight and a pattern.
 *
 * Kept per device, in the browser, one entry per member (tenant and user), as « Affichage » of « Symboles identiques »
 * (identical-symbols-display.ts): it is how this member reads the plan, never a property of the tracé, so nothing is
 * written to the server and other members keep their own look. A choice the browser cannot keep lasts for the page;
 * another tab learns it at once.
 */

/** The palette, in the order shown. Each is 3:1 or more on paper and stays the same in a dark interface (tokens.css). */
export const HAND_STROKE_COLORS = ["blue", "orange", "red", "green", "navy"] as const;
export type HandStrokeColor = (typeof HAND_STROKE_COLORS)[number];
export const HAND_STROKE_COLOR_TOKENS: Record<HandStrokeColor, string> = {
  blue: "var(--trace-measure)",
  orange: "var(--trace-measure-orange)",
  red: "var(--trace-measure-red)",
  green: "var(--trace-measure-green)",
  navy: "var(--trace-measure-navy)",
};

/** On-screen widths of the line, in CSS pixels: they stay the same at any zoom, as an instrument's line. */
export const HAND_STROKE_WEIGHTS = ["fine", "medium", "thick"] as const;
export type HandStrokeWeight = (typeof HAND_STROKE_WEIGHTS)[number];
export const HAND_STROKE_WEIGHT_PX: Record<HandStrokeWeight, number> = { fine: 2, medium: 3, thick: 5 };

export const HAND_STROKE_PATTERNS = ["solid", "dashed", "dotted"] as const;
export type HandStrokePattern = (typeof HAND_STROKE_PATTERNS)[number];

const style = z.object({
  color: z.enum(HAND_STROKE_COLORS),
  weight: z.enum(HAND_STROKE_WEIGHTS),
  pattern: z.enum(HAND_STROKE_PATTERNS),
});
export type HandStrokeStyle = z.infer<typeof style>;
/** A tool whose line has a look of its own: a gesture that measures, or « Forme », which marks. */
export type HandStrokeTool = HandGesture | "shape";
export type HandStrokeStyles = Readonly<Record<HandStrokeTool, HandStrokeStyle>>;

/** The look of a gesture nobody changed: the board's tracé blue, 3 px, solid — what every tracé looked like before. */
export const HAND_STROKE_STYLE_DEFAULT: HandStrokeStyle = Object.freeze({ color: "blue", weight: "medium", pattern: "solid" });
/** A shape nobody restyled is orange: a mark of what to measure reads apart from the measures themselves. */
export const HAND_STROKE_SHAPE_DEFAULT: HandStrokeStyle = Object.freeze({ color: "orange", weight: "medium", pattern: "solid" });
const TOOLS = ["trace", "follow", "fill", "shape"] as const satisfies readonly HandStrokeTool[];
export const HAND_STROKE_STYLES_DEFAULT: HandStrokeStyles = Object.freeze({
  trace: HAND_STROKE_STYLE_DEFAULT, follow: HAND_STROKE_STYLE_DEFAULT, fill: HAND_STROKE_STYLE_DEFAULT, shape: HAND_STROKE_SHAPE_DEFAULT,
});

/**
 * The gesture that laid a tracé, from what it records: by hand is « Tracer » (a length or a surface, « Tracer puis
 * choisir » too); on the plan's drawing, a length is « Suivre un trait du plan » and a surface « Remplir une zone ».
 */
export function handTraceGesture(trace: { origin: "hand" | "drawing"; shape: { kind: string } }): HandGesture {
  if (trace.origin === "hand") return "trace";
  return trace.shape.kind === "surface" ? "fill" : "follow";
}

/** A look as the plan draws it: its colour, the width of its line, its pattern. */
export type PlanTraceStroke = { colour: string; tint: string; width: number; pattern: HandStrokePattern };

/** The look drawn: the colour's token, a tint of it for a surface's inside, the width in CSS pixels. */
export function planTraceStrokeOf(look: HandStrokeStyle): PlanTraceStroke {
  const colour = HAND_STROKE_COLOR_TOKENS[look.color];
  return {
    colour,
    // The blue keeps its own token, so the default draws exactly as before.
    tint: look.color === "blue" ? "var(--trace-measure-tint)" : `color-mix(in oklab, ${colour} 10%, transparent)`,
    width: HAND_STROKE_WEIGHT_PX[look.weight],
    pattern: look.pattern,
  };
}

/**
 * The SVG dash array of a pattern at a width, for a line drawn with round caps: a cap adds half the width at each end
 * of a dash, so dashes read about three widths long with two between, and dots (dashes of no length) one width apart.
 * Solid has none.
 */
export function planTraceDash(pattern: HandStrokePattern, width: number): string | undefined {
  if (pattern === "dashed") return `${2 * width} ${3 * width}`;
  if (pattern === "dotted") return `0 ${2 * width}`;
  return undefined;
}

const PREFIX = "mergeone:takeoff:hand-stroke-style:v1:";

/** The browser's entry for a member; one for the device when the member is not known yet. */
export function handStrokeStylesKey(viewer: { tenantId?: string | null; userId?: string | null }) {
  return `${PREFIX}${viewer.tenantId && viewer.userId ? JSON.stringify([viewer.tenantId, viewer.userId]) : "device"}`;
}

// When the browser keeps nothing (storage refused), a choice still lasts for the page.
const inPage = new Map<string, HandStrokeStyles>();
const listeners = new Set<() => void>();
// One object per stored text, so that a store read twice gives the same value (useSyncExternalStore).
const parsed = new Map<string, HandStrokeStyles>();

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** One tool's look from what was stored, each part completed by the tool's default where it is missing or unknown. */
function lookFrom(raw: unknown, fallback: HandStrokeStyle): HandStrokeStyle {
  const record = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const pick = <K extends keyof HandStrokeStyle>(part: K) => {
    const value = style.shape[part].safeParse(record[part]);
    return (value.success ? value.data : fallback[part]) as HandStrokeStyle[K];
  };
  return Object.freeze({ color: pick("color"), weight: pick("weight"), pattern: pick("pattern") });
}

/**
 * The member's looks, each completed by the default where a part is missing or unknown (a colour removed later, a
 * value written by hand): a stored entry never breaks the plan.
 */
export function readHandStrokeStyles(key: string): HandStrokeStyles {
  const kept = inPage.get(key);
  if (kept) return kept;
  let text: string | null = null;
  try {
    text = storage()?.getItem(key) ?? null;
  } catch {
    return HAND_STROKE_STYLES_DEFAULT;
  }
  if (text === null) return HAND_STROKE_STYLES_DEFAULT;
  const known = parsed.get(text);
  if (known) return known;
  let raw: unknown = null;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  const record = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const value: HandStrokeStyles = Object.freeze({
    trace: lookFrom(record.trace, HAND_STROKE_STYLES_DEFAULT.trace),
    follow: lookFrom(record.follow, HAND_STROKE_STYLES_DEFAULT.follow),
    fill: lookFrom(record.fill, HAND_STROKE_STYLES_DEFAULT.fill),
    shape: lookFrom(record.shape, HAND_STROKE_STYLES_DEFAULT.shape),
  });
  parsed.set(text, value);
  return value;
}

function keep(key: string, value: HandStrokeStyles) {
  const untouched = TOOLS.every((tool) => sameLook(value[tool], HAND_STROKE_STYLES_DEFAULT[tool]));
  try {
    const store = storage();
    if (!store) throw new Error("no storage");
    // All back to the default: the entry is forgotten, so a better default later reaches this member too.
    if (untouched) store.removeItem(key);
    else store.setItem(key, JSON.stringify(value));
    inPage.delete(key);
  } catch {
    inPage.set(key, value);
  }
  listeners.forEach((listener) => listener());
}

const sameLook = (left: HandStrokeStyle, right: HandStrokeStyle) =>
  left.color === right.color && left.weight === right.weight && left.pattern === right.pattern;

/** Changes part of one tool's look for the member on this device, and tells every reader in this page. */
export function writeHandStrokeStyle(key: string, tool: HandStrokeTool, part: Partial<HandStrokeStyle>) {
  const current = readHandStrokeStyles(key);
  const valid = style.safeParse({ ...current[tool], ...part });
  if (!valid.success) return;
  keep(key, Object.freeze({ ...current, [tool]: Object.freeze({ ...valid.data }) }));
}

/** One tool's look back to its default, the others kept. */
export function resetHandStrokeStyle(key: string, tool: HandStrokeTool) {
  const current = readHandStrokeStyles(key);
  keep(key, Object.freeze({ ...current, [tool]: HAND_STROKE_STYLES_DEFAULT[tool] }));
}

/** For useSyncExternalStore: this page's changes, and another tab's through the storage event. */
export function subscribeHandStrokeStyles(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX)) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}
