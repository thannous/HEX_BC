"use client";

import { MessageSquareText } from "lucide-react";
import { memo, useLayoutEffect, useRef } from "react";

import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import type { Annotation } from "@/lib/takeoff/plan-annotations/contracts";
import { annotationArrow, placeAnnotationLabel, type Lettering, type SheetSize } from "@/lib/takeoff/plan-annotations/geometry";
import { toPagePoint } from "@/lib/takeoff/plan-traces/geometry";
import { HAND_STROKE_COLOR_TOKENS } from "@/lib/takeoff/plan-traces/hand-stroke-style";

export const colors = { ...HAND_STROKE_COLOR_TOKENS, black: "var(--trace-ink-black)" };
type Drawn = Exclude<Annotation, Lettering>;

function pathOf(mark: Drawn, sheet: SheetSize) {
  const points = mark.points.map(p => toPagePoint(p, sheet));
  const [a, b] = points;
  if (mark.kind === "box") return <rect x={Math.min(a.x, b.x)} y={Math.min(a.y, b.y)}
    width={Math.abs(b.x - a.x)} height={Math.abs(b.y - a.y)} />;
  if (mark.kind === "arrow") return <>
    <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
    <polyline points={annotationArrow(a, b, mark.size)} />
  </>;
  if (points.length === 1) return <line x1={a.x} y1={a.y} x2={a.x + 0.001} y2={a.y} />;
  return <polyline points={points.map(p => p.x + "," + p.y).join(" ")} />;
}

type Props = { mark: Annotation; sheet: SheetSize; scale: number; selected: boolean; interactive: boolean; erasing: boolean };

export const DrawnAnnotation = memo(function DrawnAnnotation({ mark, sheet, scale, selected, interactive, erasing }: Props) {
  if ("at" in mark) return null;
  const path = pathOf(mark, sheet);
  const color = colors[mark.color];
  return <g data-annotation={mark.id} data-kind={mark.kind} data-annotation-selected={selected || undefined} opacity={erasing ? 0.15 : 1}
    strokeLinejoin="round" strokeLinecap="round" fill="none">
    {selected && <g stroke="var(--trace-selection)" strokeWidth={mark.size + 7 / scale} strokeDasharray={5 / scale} opacity={0.65}>{path}</g>}
    <g stroke={color} strokeWidth={mark.size} opacity={mark.kind === "highlight" ? 0.32 : 1}>{path}</g>
    {interactive && <g pointerEvents="stroke" stroke="transparent" strokeWidth={Math.max(mark.size, 16 / scale)}>{path}</g>}
  </g>;
});

export const AnnotationLabel = memo(function AnnotationLabel({ mark, sheet, scale, selected, interactive, erasing, readable }:
  Props & { mark: Lettering; readable: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const size = mark.size * scale;
  const note = mark.kind === "note";
  const color = colors[mark.color];
  const angle = note ? 0 : mark.angle;
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const place = () => {
      const { x, y, scale: fit } = placeAnnotationLabel(mark.at, angle,
        { width: sheet.width * scale, height: sheet.height * scale },
        { width: element.offsetWidth, height: element.offsetHeight });
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
      element.style.transform = `translate(-50%, -50%) rotate(${angle}deg) scale(${fit})`;
    };
    place();
    // Measure the border box before transforms, including wraps and late font loads.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(element);
    return () => observer.disconnect();
  }, [angle, mark, scale, sheet.width, sheet.height]);
  return <div ref={ref} data-annotation={mark.id} data-kind={mark.kind} data-annotation-selected={selected || undefined}
    className="absolute w-max select-none rounded-tag font-semibold"
    style={{ color, opacity: erasing ? 0.15 : 1,
      pointerEvents: interactive ? "auto" : "none", background: note || mark.background ? "var(--trace-halo)" : "transparent",
      fontSize: size, lineHeight: 1.24, maxWidth: Math.min(20 * size, sheet.width * scale), padding: "0.12em 0.3em",
      whiteSpace: "pre-wrap", overflowWrap: "anywhere", outline: selected ? "2px dashed var(--trace-selection)" : undefined }}>
    {!note ? mark.text : readable ? <Popover>
      <PopoverTrigger type="button" data-plan-note="" aria-label={`Lire la note · ${mark.text}`}
        className="pointer-events-auto relative block cursor-pointer rounded-tag after:absolute after:-inset-1.5 focus-visible:outline-2">
        <MessageSquareText aria-hidden="true" width="1.3em" height="1.3em" />
      </PopoverTrigger>
      <PopoverContent className="max-h-[45dvh] w-72 max-w-[90vw] overflow-y-auto">
        <PopoverTitle>Note personnelle</PopoverTitle>
        <p className="whitespace-pre-wrap wrap-anywhere">{mark.text}</p>
      </PopoverContent>
    </Popover> : <MessageSquareText aria-label={mark.text} width="1.3em" height="1.3em" />}
  </div>;
});
