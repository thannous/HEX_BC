import type { PlanTracePoint as Point } from "@/lib/takeoff/plan-traces/contracts";
import { simplifyStroke } from "@/lib/takeoff/plan-traces/simplify";
import type { Annotation, AnnotationColor } from "./contracts";

export type AnnotationTool = Annotation["kind"] | "select" | "erase";
export type Lettering = Extract<Annotation, { text: string }>;
export type SheetSize = { width: number; height: number };
export const annotationNames: Record<AnnotationTool, string> = {
  ink: "Crayon", text: "Texte", highlight: "Surligneur", arrow: "Flèche", box: "Encadré",
  note: "Note", erase: "Gomme", select: "Sélection d’annotations",
};
export const annotationLayers = { writing: "Écriture et surlignage", drawings: "Flèches et encadrés", labels: "Textes et notes" };
export type AnnotationLayer = keyof typeof annotationLayers;
export function layerOf(kind: Annotation["kind"]): AnnotationLayer {
  if (kind === "ink" || kind === "highlight") return "writing";
  if (kind === "arrow" || kind === "box") return "drawings";
  return "labels";
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const clamp = (n: number) => Math.min(1, Math.max(0, round(n)));
export const onSheet = (x: number, y: number) => ({ x: clamp(x), y: clamp(y) });
export const anchorOf = (mark: Annotation) => "at" in mark ? mark.at : mark.points[0];
/** Fit the entire rotated label on the paper. Keep its saved anchor independent of the
 * browser's font metrics, including for annotations written before the edge correction. */
export function placeAnnotationLabel(anchor: Point, angle: number, paper: SheetSize, label: SheetSize) {
  const radians = angle * Math.PI / 180;
  const cos = Math.abs(Math.cos(radians)), sin = Math.abs(Math.sin(radians));
  const width = cos * label.width + sin * label.height;
  const height = sin * label.width + cos * label.height;
  const inset = Math.min(4, paper.width / 10, paper.height / 10);
  const scale = Math.min(1, (paper.width - 2 * inset) / Math.max(1, width), (paper.height - 2 * inset) / Math.max(1, height));
  const inside = (position: number, length: number, extent: number) => {
    const half = extent * scale / 2 + inset;
    return Math.max(half, Math.min(position * length, length - half));
  };
  return { x: inside(anchor.x, paper.width, width), y: inside(anchor.y, paper.height, height), scale };
}

export const annotationSize = (size: number) => Math.max(0.01, Math.min(1000, round(size)));
export function newAnnotation(kind: Annotation["kind"], at: Point, color: AnnotationColor, weight: number,
  scale: number, background: boolean): Annotation {
  const size = annotationSize((kind === "text" || kind === "note" ? [13, 17, 24][weight]
    : kind === "highlight" ? [10, 17, 26][weight] : [1.5, 2.5, 4][weight]) / scale);
  const fields = { color, size, created: new Date().toISOString(), id: crypto.randomUUID() };
  if (kind === "text") return { ...fields, kind, at, text: "", angle: 0, background };
  if (kind === "note") return { ...fields, kind, at, text: "" };
  if (kind === "ink" || kind === "highlight") return { ...fields, kind, points: [at] };
  return { ...fields, kind, points: [at, at] };
}

/** A drag is clamped as a whole, so it cannot flatten a stroke against the edge. */
export function moveAnnotation(mark: Annotation, dx: number, dy: number): Annotation {
  if ("at" in mark) return { ...mark, at: onSheet(mark.at.x + dx, mark.at.y + dy) };
  const xs = mark.points.map(p => p.x), ys = mark.points.map(p => p.y);
  const x = Math.min(1 - Math.max(...xs), Math.max(-Math.min(...xs), dx));
  const y = Math.min(1 - Math.max(...ys), Math.max(-Math.min(...ys), dy));
  const shift = (p: Point) => onSheet(p.x + x, p.y + y);
  if (mark.kind === "arrow" || mark.kind === "box") return { ...mark, points: [shift(mark.points[0]), shift(mark.points[1])] };
  return { ...mark, points: mark.points.map(shift) };
}

export function finishAnnotation(mark: Annotation, screen: SheetSize): Annotation | null {
  if (!("points" in mark)) return mark;
  if (mark.kind === "arrow" || mark.kind === "box") {
    const [a, b] = mark.points;
    const dx = Math.abs(b.x - a.x) * screen.width, dy = Math.abs(b.y - a.y) * screen.height;
    if (mark.kind === "box" ? Math.min(dx, dy) < 3 : Math.hypot(dx, dy) < 5) return null;
    return mark;
  }
  return { ...mark, points: simplifyStroke(mark.points, { size: screen, scale: 1, tolerancePx: 0.45, lengthBudget: 1 }) };
}

export function annotationArrow(a: Point, b: Point, size: number) {
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const length = Math.min(5 * size, Math.hypot(b.x - a.x, b.y - a.y) * 0.65);
  const wing = (theta: number) => [b.x - length * Math.cos(theta), b.y - length * Math.sin(theta)];
  return [wing(angle - 0.5), [b.x, b.y], wing(angle + 0.5)].join(" ");
}
