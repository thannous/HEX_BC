"use client";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";
import { fromFrame, onPage, overlayMatrix, type Size, type Point } from "@/lib/takeoff/reperage/frame";
import {
  pageKey,
  sheetSize,
  type Calage,
  type Mark,
  type Plan,
  type Proposal,
  type Reperage,
} from "@/lib/takeoff/reperage/model";
import { useRepereSheet } from "./useRepereSheet";

export type Picked = { point: Point; vertical?: string };
import type { DetectionOverlay } from "./DetectedPassages";
type Props = {
  detected?: DetectionOverlay[];
  project: string;
  building: string;
  plan: Plan;
  calage?: Calage;
  data: Reperage;
  marks: Mark[];
  proposals: Proposal[];
  ghost?: { plan: Plan; calage: Calage; label: string };
  opacity: number;
  disabled: boolean;
  manual?: Point[];
  onPick: (pick: Picked) => void;
  onReady?: (size: Size | null) => void;
  onSelect?: (id: string) => void;
};
export function RepereViewer({
  project,
  building,
  plan,
  calage,
  data,
  marks,
  proposals,
  detected,
  ghost,
  opacity,
  disabled,
  manual,
  onPick,
  onReady,
  onSelect,
}: Props) {
  const [zoom, setZoom] = useState(0.85);
  const sheet = useRepereSheet(project, building, plan, zoom, calage);
  const other = useRepereSheet(project, building, ghost?.plan, 1, ghost?.calage);
  const drag = useRef<{
    vertical?: string;
    startX: number;
    startY: number;
  } | null>(null);
  useEffect(() => {
    onReady?.(sheet.ready ? sheet.size : null);
  }, [sheet.ready, sheet.size, onReady]);
  const pan = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const size = sheet.size;
  const labels = calage
    ? marks
        .filter((m) => !m.replace)
        .map((m) => ({
          mark: m,
          point: fromFrame(m, sheetSize(calage), calage),
          name: data.verticals.find((v) => v.id === m.vertical_id)?.name ?? "",
        }))
        .filter((m) => onPage(m.point))
    : [];
  const drawGhost = ghost && calage && sheet.ready && other.ready;
  function picked(e: PointerEvent<SVGSVGElement>) {
    const gesture = drag.current;
    drag.current = null;
    if (!gesture || disabled || !sheet.ready) return;
    const moved = Math.hypot(e.clientX - gesture.startX, e.clientY - gesture.startY) > 4;
    if (gesture.vertical && !moved) {
      onSelect?.(gesture.vertical);
      return;
    }
    if (!gesture.vertical && moved) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const point = {
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
    };
    const original = labels.find((label) => label.mark.vertical_id === gesture.vertical);
    if (original) {
      point.x = original.point.x + (e.clientX - gesture.startX) / rect.width;
      point.y = original.point.y + (e.clientY - gesture.startY) / rect.height;
    }
    if (onPage(point)) onPick({ point, vertical: gesture.vertical });
  }
  return (
    <section
      aria-label={manual ? "Pointage sur " + plan.document_name : "Feuille courante"}
      className="min-w-0 space-y-2"
    >
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          aria-label="Réduire le plan"
          disabled={zoom <= 0.3}
          onClick={() => setZoom((z) => Math.max(0.3, z / 1.3))}
        >
          −
        </Button>
        <span>{Math.round(zoom * 100)} %</span>
        <Button
          size="sm"
          variant="outline"
          aria-label="Agrandir le plan"
          disabled={zoom >= 4}
          onClick={() => setZoom((z) => Math.min(4, z * 1.3))}
        >
          +
        </Button>
        <span>
          {plan.document_name} · p. {plan.page}
          {plan.zone && " · " + plan.zone}
        </span>
      </div>
      {sheet.failed && <p role="alert">La feuille est inaccessible ou son indice a changé. Vérifiez que le plan est toujours dans le dossier.</p>}
      {ghost && other.failed && <p role="alert">La feuille en transparence ne correspond plus au plan enregistré.</p>}
      {drawGhost && (
        <p data-testid="repere-overlay">
          {ghost.label}
          {calage.status === "presumed" || ghost.calage.status === "presumed" ? " · présumé" : ""}
          {pageKey(ghost.plan) === pageKey(plan) ? " · même feuille pour les deux niveaux" : ""}
        </p>
      )}
      <div
        className="overflow-auto rounded-card border bg-muted"
        style={{ maxHeight: "70vh" }}
        onPointerDown={(e) => {
          if (e.button !== 1) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          pan.current = {
            x: e.clientX,
            y: e.clientY,
            left: e.currentTarget.scrollLeft,
            top: e.currentTarget.scrollTop,
          };
        }}
        onPointerMove={(e) => {
          if (pan.current)
            e.currentTarget.scrollTo(
              pan.current.left + pan.current.x - e.clientX,
              pan.current.top + pan.current.y - e.clientY,
            );
        }}
        onPointerUp={() => {
          pan.current = null;
        }}
        onPointerCancel={() => {
          pan.current = null;
        }}
      >
        <div
          className="relative isolate overflow-hidden bg-paper"
          style={{
            width: size ? size.width * zoom : undefined,
            height: size ? size.height * zoom : undefined,
          }}
        >
          <canvas
            aria-label="Plan PDF"
            ref={sheet.canvas}
            style={{
              width: size ? size.width * zoom : 0,
              height: size ? size.height * zoom : 0,
              visibility: sheet.ready ? "visible" : "hidden",
            }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-0 top-0 origin-top-left bg-info mix-blend-multiply"
            style={{
              visibility: drawGhost ? "visible" : "hidden",
              width: other.size?.width,
              height: other.size?.height,
              transform: drawGhost
                ? "matrix(" + overlayMatrix(calage, ghost.calage, zoom, 1).join(",") + ")"
                : undefined,
              opacity: opacity / 100,
            }}
          >
            {/* Screen maps black ink to the tint and preserves white. Multiply leaves the current page visible. */}
            <canvas ref={other.canvas} className="block h-full w-full mix-blend-screen grayscale" />
          </div>
          {sheet.ready && size && (
            <svg
              className="absolute inset-0 h-full w-full"
              aria-label="Repères sur le plan"
              data-testid="repere-points"
              viewBox={"0 0 " + size.width + " " + size.height}
              onPointerDown={(event) => {
                if (disabled || event.button !== 0) return;
                const vertical =
                  (event.target as Element).closest("[data-vertical]")?.getAttribute("data-vertical") ?? undefined;
                drag.current = {
                  vertical,
                  startX: event.clientX,
                  startY: event.clientY,
                };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerCancel={() => {
                drag.current = null;
              }}
              onPointerUp={picked}
            >
              {labels.map(({ mark, point, name }) => (
                <g
                  key={mark.id}
                  data-vertical={mark.vertical_id}
                  aria-label={name + " confirmé"}
                  transform={"translate(" + point.x * size.width + " " + point.y * size.height + ")"}
                  style={{ cursor: "move", touchAction: "none" }}
                >
                  <ellipse rx={Math.max(24, name.length * 4)} ry="12" fill="white" stroke="currentColor" />
                  <text textAnchor="middle" dy="4" fontSize="12">
                    {name}
                  </text>
                </g>
              ))}
              {proposals.map(({ source, vertical, point }) => {
                const name = vertical.name + " · " + data.levels.find((l) => l.id === source.level_id)?.level;
                return (
                  <g
                    key={source.id}
                    transform={"translate(" + point.x * size.width + " " + point.y * size.height + ")"}
                    pointerEvents="none"
                  >
                    <ellipse rx={name.length * 3.8} ry="12" fill="white" stroke="currentColor" strokeDasharray="4 3" />
                    <text textAnchor="middle" dy="4" fontSize="12">
                      {name}
                    </text>
                  </g>
                );
              })}
              {detected?.map(({ point, name }, i) => (
                <g
                  key={i}
                  transform={"translate(" + point.x + " " + point.y + ")"}
                  className="text-info"
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerUp={(e) => e.stopPropagation()}
                >
                  <ellipse
                    rx={Math.max(20, name.length * 4)}
                    ry="11"
                    fill="white"
                    stroke="currentColor"
                    strokeDasharray="3 2"
                  />
                  <text textAnchor="middle" dy="4" fill="currentColor" fontSize="11">
                    {name}
                  </text>
                </g>
              ))}
              {manual?.map((pt, i) => (
                <g key={i} transform={"translate(" + pt.x * size.width + " " + pt.y * size.height + ")"}>
                  <circle r="4" fill="currentColor" />
                  <text x="6" y="-3">
                    {["A", "B", "C"][i]}
                  </text>
                </g>
              ))}
            </svg>
          )}
        </div>
      </div>
    </section>
  );
}
