import type { ReactNode } from "react";

import type { PlanTraceInk, PlanTracePoint, PlanTraceShape } from "@/lib/takeoff/plan-traces/contracts";
import { halfwayAlong, sheetScale, surfaceCentre, tracePointToSheet, type PlanPageSize, type PlanSheetSize } from "@/lib/takeoff/plan-traces/geometry";
import { planTraceDash, type PlanTraceStroke } from "@/lib/takeoff/plan-traces/hand-stroke-style";
import { planTraceChipScaleNote, planTraceScaleLabel } from "@/lib/takeoff/plan-traces/scale";
import { formatPlanTraceValue, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";

import styles from "./PlanTracesLayer.module.css";

/**
 * The tracés of one page over its sheet, in either plan renderer: dropped in the element that carries the page's pan,
 * sized `sheet` (the page at the screen's scale, CSS pixels), it draws every tracé at its place of the plan whatever the
 * zoom, and the stroke in progress with its value following the tip. Lines keep their width on screen at any zoom;
 * ink, written on the paper, grows with it. A length or a surface is drawn in the look given with it (its colour, width
 * and pattern, as the member chose for the gesture that laid it: hand-stroke-style.ts), the measure's blue at 3 px
 * without one; its paper halo stays solid under a dashed or dotted line, so the line reads over a dense plan.
 *
 * It takes no pointer (the frame's arbitration does) and is no stop of the tab order: the plan's keys are bare letters
 * and digits listened to on the document, and a focusable tracé would sit among them. Assistive tech reads the tracés
 * as a list — what each is, its value and scale, its author — and the screen's own panel is where they are chosen.
 * Nothing animates.
 */

export type PlanTraceShown = {
  id: string;
  shape: PlanTraceShape;
  /** The value derived by values.ts (planTraceValue); ink and notes have none. */
  value?: PlanTraceValue | null;
  author?: string | null;
  /** The look of a length or a surface; the measure's blue at 3 px, solid, without one. */
  stroke?: PlanTraceStroke;
};

/** The stroke in progress, as the tool holds it: raw points, its value at the scale asked when it started. */
export type PlanTraceDraft =
  | { kind: "length" | "surface"; points: readonly PlanTracePoint[]; value?: PlanTraceValue | null; stroke?: PlanTraceStroke }
  | { kind: "ink"; points: readonly PlanTracePoint[]; ink: PlanTraceInk; weightPt: number };

const INK_COLOURS: Record<PlanTraceInk, string> = {
  pencil: "var(--trace-ink-pencil)", ink: "var(--trace-ink-black)", blue: "var(--trace-ink-blue)",
};
const INK_NAMES: Record<PlanTraceInk, string> = { pencil: "crayon rouge", ink: "encre noire", blue: "bleu" };
const MEASURE = "var(--trace-measure)";
const HALO = "var(--trace-halo)";
const SELECTION = "var(--trace-selection)";
/** On-screen widths, in CSS pixels: an instrument's line; its paper halo and the selection's dashed outline go round it. */
const LINE = 3;
const LINE_HALO_MARGIN = 4;
const SELECTION_MARGIN = 10;
const END_RADIUS = 4.5;
/** The look of a tracé given none: the measure's blue, 3 px, solid. */
const MEASURE_STROKE: PlanTraceStroke = { colour: MEASURE, tint: "var(--trace-measure-tint)", width: LINE, pattern: "solid" };
const HANDLE = 7;
/** Between a line and its chip, in CSS pixels. */
const CHIP_GAP = 8;

type Pixel = { x: number; y: number };
const pointsAttribute = (points: readonly Pixel[]) => points.map(({ x, y }) => `${x},${y}`).join(" ");

/** Where a value sits beside a line: halfway along it, on the side away from the line, above or to the right. */
function chipBeside(points: readonly PlanTracePoint[], sheet: PlanSheetSize) {
  // Halfway in sheet pixels, so that the side is the side on screen.
  const half = halfwayAlong(points, sheet);
  const at = tracePointToSheet(half.point, sheet);
  const { x: dx, y: dy } = half.direction;
  // Of the two normals, the one that points up for a line across, right for a line down.
  const across = Math.abs(dx) >= Math.abs(dy);
  const normal = (across ? dx >= 0 : dy >= 0) ? { x: dy, y: -dx } : { x: -dy, y: dx };
  return { x: at.x + normal.x * CHIP_GAP, y: at.y + normal.y * CHIP_GAP, side: across ? "above" as const : "right" as const };
}

function Chip({ at, value, selected }: { at: { x: number; y: number; side: "above" | "right" | "centre" }; value: PlanTraceValue | null | undefined; selected: boolean }) {
  if (!value) return null;
  const refused = "refused" in value;
  const note = refused ? null : planTraceChipScaleNote(value.scale);
  return (
    <span aria-hidden="true" className={styles.chip} data-side={at.side} data-refused={refused || undefined} data-selected={selected || undefined}
      style={{ left: at.x, top: at.y }}>
      {refused ? "Sans échelle" : formatPlanTraceValue(value)}
      {note ? <span className={styles.chipNote}> · {note}</span> : null}
    </span>
  );
}

function Ends({ points, stroke }: { points: readonly Pixel[]; stroke: PlanTraceStroke }) {
  const ends = points.length > 1 ? [points[0], points[points.length - 1]] : points;
  // Wider than the line, so a thick one still shows where it ends.
  const radius = Math.max(END_RADIUS, stroke.width / 2 + 2);
  return ends.map((end, index) => (
    <circle key={index} cx={end.x} cy={end.y} r={radius} fill={HALO} stroke={stroke.colour} strokeWidth={2} />
  ));
}

function Handles({ points }: { points: readonly Pixel[] }) {
  return points.map((point, index) => (
    <rect key={index} x={point.x - HANDLE / 2} y={point.y - HANDLE / 2} width={HANDLE} height={HANDLE} fill={HALO} stroke={SELECTION} strokeWidth={1.5} />
  ));
}

function measureLine(points: readonly Pixel[], closed: boolean, selected: boolean, key: string, stroke: PlanTraceStroke): ReactNode {
  const Line = closed ? "polygon" : "polyline";
  const common = { points: pointsAttribute(points), fill: "none", strokeLinejoin: "round" as const, strokeLinecap: "round" as const };
  // A surface's outline a pixel finer than a length's line: the room reads by its tint, the run by its line.
  const width = closed ? Math.max(1.5, stroke.width - 1) : stroke.width;
  return (
    <g key={key}>
      {selected ? <Line {...common} stroke={SELECTION} strokeWidth={stroke.width + SELECTION_MARGIN} strokeDasharray="4 4" strokeOpacity={0.55} /> : null}
      {closed ? <polygon points={common.points} fill={stroke.tint} stroke="none" /> : null}
      <Line {...common} stroke={HALO} strokeWidth={stroke.width + LINE_HALO_MARGIN} strokeOpacity={0.85} />
      <Line {...common} stroke={stroke.colour} strokeWidth={width} strokeDasharray={planTraceDash(stroke.pattern, width)} />
      {closed ? null : <Ends points={points} stroke={stroke} />}
      {selected ? <Handles points={points} /> : null}
    </g>
  );
}

function inkStroke(points: readonly Pixel[], ink: PlanTraceInk, width: number, selected: boolean, key: string): ReactNode {
  const colour = INK_COLOURS[ink];
  if (points.length === 1) return <circle key={key} cx={points[0].x} cy={points[0].y} r={width / 2} fill={colour} />;
  const xs = points.map(({ x }) => x), ys = points.map(({ y }) => y);
  const pad = width / 2 + 4;
  return (
    <g key={key}>
      {selected ? <rect x={Math.min(...xs) - pad} y={Math.min(...ys) - pad} width={Math.max(...xs) - Math.min(...xs) + 2 * pad}
        height={Math.max(...ys) - Math.min(...ys) + 2 * pad} fill="none" stroke={SELECTION} strokeWidth={1.5} strokeDasharray="4 3" /> : null}
      <polyline points={pointsAttribute(points)} fill="none" stroke={colour} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
    </g>
  );
}

const KIND_NAMES: Record<PlanTraceShape["kind"], string> = { length: "Longueur", surface: "Surface", ink: "Annotation à main levée", note: "Note" };

/** What a screen reader hears of a tracé: what it is, its value and scale (or that it has none), its author. */
function describe(trace: PlanTraceShown, selected: boolean) {
  const { shape, value } = trace;
  let text = KIND_NAMES[shape.kind];
  if (shape.kind === "note") text += ` : « ${shape.text} »`;
  if (shape.kind === "ink") text += `, ${INK_NAMES[shape.ink]}`;
  if (value) text += "refused" in value ? ", sans valeur : échelle refusée" : ` : ${formatPlanTraceValue(value)}, ${planTraceScaleLabel(value.scale)}`;
  if (trace.author) text += `, tracée par ${trace.author}`;
  return selected ? `${text}, sélectionnée` : text;
}

export function PlanTracesLayer({ sheet, page, traces, draft = null, selected = [], label = "Tracés sur le plan" }: {
  sheet: PlanSheetSize;
  /** The visible page at scale 1, in points: ink's width on paper is drawn at the sheet's scale. */
  page: PlanPageSize;
  traces: readonly PlanTraceShown[];
  draft?: PlanTraceDraft | null;
  selected?: readonly string[];
  label?: string;
}) {
  const scale = sheetScale(sheet, page);
  const chosen = new Set(selected);
  const toSheet = (points: readonly PlanTracePoint[]) => points.map((point) => tracePointToSheet(point, sheet));
  const drawn: ReactNode[] = [];
  const labels: ReactNode[] = [];
  // Surfaces under lines, lines under ink: a room never hides the run drawn in it.
  const order: Record<PlanTraceShape["kind"], number> = { surface: 0, length: 1, ink: 2, note: 3 };
  for (const trace of [...traces].sort((left, right) => order[left.shape.kind] - order[right.shape.kind])) {
    const { shape, id } = trace;
    const isSelected = chosen.has(id);
    if (shape.kind === "note") {
      const at = tracePointToSheet(shape.at, sheet);
      drawn.push(<circle key={id} cx={at.x} cy={at.y} r={3.5} fill="var(--trace-ink-black)" stroke={HALO} strokeWidth={1.5} />);
      labels.push(<span key={id} aria-hidden="true" className={styles.note} data-selected={isSelected || undefined}
        style={{ left: at.x + CHIP_GAP, top: at.y }}>{shape.text}</span>);
      continue;
    }
    if (shape.kind === "ink") {
      drawn.push(inkStroke(toSheet(shape.points), shape.ink, Math.max(1, shape.weight_pt * scale), isSelected, id));
      continue;
    }
    drawn.push(measureLine(toSheet(shape.points), shape.kind === "surface", isSelected, id, trace.stroke ?? MEASURE_STROKE));
    const at = shape.kind === "surface" ? { ...tracePointToSheet(surfaceCentre(shape.points), sheet), side: "centre" as const } : chipBeside(shape.points, sheet);
    labels.push(<Chip key={id} at={at} value={trace.value} selected={isSelected} />);
  }

  if (draft && draft.points.length > 0) {
    const points = toSheet(draft.points);
    if (draft.kind === "ink") {
      drawn.push(inkStroke(points, draft.ink, Math.max(1, draft.weightPt * scale), false, "draft"));
    } else {
      const stroke = draft.stroke ?? MEASURE_STROKE;
      drawn.push(measureLine(points, false, false, "draft", stroke));
      if (draft.kind === "surface" && points.length > 2) {
        drawn.push(<polygon key="draft-area" points={pointsAttribute(points)} fill={stroke.tint} stroke={stroke.colour} strokeWidth={1}
          strokeDasharray="3 4" />);
      }
      // The value follows the tip, above it, clear of the hand that writes below.
      const tip = points[points.length - 1];
      labels.push(<Chip key="draft" at={{ x: tip.x, y: tip.y - 3 * CHIP_GAP, side: "above" }} value={draft.value} selected={false} />);
    }
  }

  return (
    <div className={styles.layer} style={{ width: sheet.width, height: sheet.height }} data-plan-traces="">
      <svg className={styles.drawing} width={sheet.width} height={sheet.height} aria-hidden="true">{drawn}</svg>
      {labels}
      <ul className="sr-only" aria-label={`${label} : ${traces.length}`}>
        {traces.map((trace) => (
          <li key={trace.id} aria-current={chosen.has(trace.id) || undefined}>{describe(trace, chosen.has(trace.id))}</li>
        ))}
      </ul>
    </div>
  );
}
