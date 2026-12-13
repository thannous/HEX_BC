"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { getTakeoffPreparationSourcePreviewAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { areasForPlan, type TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { usePdfPage } from "./review/usePdfPage";
import { contourFrame } from "./preparation-scope";
import { svgPointsOf } from "./plan-overlay-geometry";

/** One retained sheet, never a polygon superimposed on a different revision. */
export function TakeoffScopePreview({ projectId, area, areas, name, onOpen }: {
  projectId: string;
  area: TakeoffPlanArea;
  areas: TakeoffPlanArea[];
  name: string;
  onOpen?: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hash, setHash] = useState<string>();
  const documentId = area.document_id;
  const contours = areasForPlan(areas, documentId, area.source_sha256).filter(entry => entry.page === area.page);
  const { zoom, x, y } = contourFrame(contours);
  const { size, painted, currentFailure, contentHash } = usePdfPage({
    canvas, page: area.page, scale: Math.min(1, zoom * 0.4),
    source: { key: `${projectId}:${documentId}:${area.source_sha256}`,
      url: async () => unwrapTakeoffActionResult(await getTakeoffPreparationSourcePreviewAction({ projectId, documentId })).url },
  });
  useEffect(() => {
    if (!contentHash) return;
    let current = true;
    void contentHash().catch(() => "").then(value => { if (current) setHash(value); });
    return () => { current = false; };
  }, [contentHash]);
  const mismatch = hash !== undefined && hash !== area.source_sha256;
  const ready = size && painted && !mismatch && hash !== undefined;
  const ratio = size && size.width / size.height;
  return <Button type="button" variant="ghost" className="takeoff-scope-preview p-0" onClick={onOpen} disabled={!onOpen}
    aria-label={`Agrandir le tracé de ${area.label} sur ${name}, page ${area.page}`}>
    {/* Zoom the fitted sheet itself. Scaling letterboxing could push a corner contour out of view. */}
    <span style={{ aspectRatio: ratio ? String(ratio) : undefined, visibility: ready ? "visible" : "hidden",
      inlineSize: ratio ? `min(100cqw, ${100 * ratio}cqh)` : undefined,
      transformOrigin: "top left", transform: `translate(${-x * 100}%, ${-y * 100}%) scale(${zoom})` }}>
      <canvas ref={canvas} aria-hidden />
      {size && ready && <svg className="size-full" aria-hidden viewBox={`0 0 ${size.width} ${size.height}`}>
        {contours.map(entry => {
          const color = entry.mode === "include" ? "var(--color-info)" : "var(--warning)";
          return <polygon key={entry.id} points={svgPointsOf(entry.outline, size.width, size.height)}
            fill={color} fillOpacity={0.2} stroke={color} strokeDasharray={entry.mode === "exclude" ? "5 3" : undefined}
            strokeWidth={2 / zoom} vectorEffect="non-scaling-stroke" />;
        })}
      </svg>}
    </span>
    {!ready && <small>{currentFailure || hash === "" ? "Aperçu indisponible" : mismatch
      ? "Version différente · vérifiez le contour sur le plan" : "Chargement du tracé…"}</small>}
  </Button>;
}
