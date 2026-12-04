"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

import { getTakeoffPreparationSourcePreviewAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { usePdfPage } from "@/components/takeoff/review/usePdfPage";
import { Button } from "@/components/ui/button";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { TakeoffPreparation } from "@/lib/takeoff/preparation";
import type { Point } from "@/lib/takeoff/vectors/geometry";
import { dimensionSpan } from "@/lib/takeoff/vectors/scale";
import { cn } from "@/lib/utils";

type ReferenceLine = NonNullable<NonNullable<TakeoffPreparation["conventions"]["calibration"]>["reference_line"]>;
const movement: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

export function TakeoffCalibrationReferencePicker({ projectId, documentId, page, requireSinglePagePdf = false, fillHeight = false, onUse, onClose }: {
  projectId: string;
  documentId: string;
  page: number;
  requireSinglePagePdf?: boolean;
  fillHeight?: boolean;
  onUse: (line: ReferenceLine) => void;
  onClose: () => void;
}) {
  const [scale, setScale] = useState(1);
  const [points, setPoints] = useState<Point[]>([]);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const active = useRef(false);
  const commit = useRef(onUse);
  commit.current = onUse;
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const plan = usePdfPage({ canvas, scale, page, source: {
    key: documentId,
    url: async () => unwrapTakeoffActionResult(await getTakeoffPreparationSourcePreviewAction({ projectId, documentId })).url,
  } });
  const size = plan.size;
  const multiplePages = requireSinglePagePdf && (plan.pageCount ?? 0) > 1;
  const [first, second] = points;
  const defaultPoint = size && { x: size.width / 2, y: size.height / 2 };
  const valid = first && second && dimensionSpan([first, second]) > 0;
  const pick = (event: MouseEvent<HTMLButtonElement>) => {
    if (!size || !plan.painted || saving || second) return;
    const box = event.currentTarget.getBoundingClientRect();
    const point = event.detail === 0 ? cursor ?? defaultPoint : {
      x: (event.clientX - box.left) * size.width / box.width,
      y: (event.clientY - box.top) * size.height / box.height,
    };
    if (point) {
      setCursor(point);
      setPoints([...points, point]);
      setError("");
    }
  };
  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    const direction = movement[event.key];
    if (!size || !direction || !plan.painted || second) return;
    event.preventDefault();
    const origin = cursor ?? { x: size.width / 2, y: size.height / 2 };
    const step = event.shiftKey ? 10 : 1;
    const next = { x: Math.max(0, Math.min(size.width, origin.x + direction[0] * step)),
      y: Math.max(0, Math.min(size.height, origin.y + direction[1] * step)) };
    setCursor(next);
    if (viewport.current) {
      const visible = viewport.current.getBoundingClientRect();
      const sheet = event.currentTarget.getBoundingClientRect();
      const x = sheet.left + next.x * sheet.width / size.width;
      const y = sheet.top + next.y * sheet.height / size.height;
      viewport.current.scrollLeft += x - Math.max(visible.left + 8, Math.min(visible.right - 8, x));
      viewport.current.scrollTop += y - Math.max(visible.top + 8, Math.min(visible.bottom - 8, y));
    }
  };
  const save = async () => {
    if (!first || !second || !valid || !plan.contentHash || saving) return;
    setSaving(true);
    setError("");
    try {
      const source_sha256 = await plan.contentHash();
      if (active.current) commit.current({ points: [first, second], source_sha256 });
    } catch {
      if (active.current) setError("Impossible d’identifier la révision du PDF. Rouvrez l’aperçu pour reprendre le pointage.");
    } finally {
      if (active.current) setSaving(false);
    }
  };
  return <div className={cn("rounded-control border border-border p-2", fillHeight ? "flex min-h-48 flex-1 flex-col gap-2" : "space-y-2")}>
    <p role="status" className="text-xs">
      {multiplePages ? "Ce PDF contient plusieurs pages. Retenez la page à calibrer dans les options du métré." :
        plan.currentFailure ? "Cette page du PDF ne peut pas être affichée." : !plan.painted ? "Ouverture du plan…" :
        second ? (valid ? "La première cote est pointée." : "Pointez deux extrémités distinctes.") :
        first ? "Pointez la fin de la première cote." : "Pointez le début de la première cote."}
    </p>
    {!multiplePages && !second && plan.painted && <p className="text-xs text-muted-foreground">Cliquez sur le plan ou utilisez les flèches puis Entrée. Maintenez Maj pour un déplacement plus grand.</p>}
    <div className="flex shrink-0 flex-wrap gap-1">
      <Button type="button" size="xs" variant="outline" aria-label="Réduire le plan de calibration" disabled={scale <= 0.5}
        onClick={() => setScale(value => value / 2)}>−</Button>
      <Button type="button" size="xs" variant="outline" aria-label="Agrandir le plan de calibration" disabled={scale >= 4}
        onClick={() => setScale(value => value * 2)}>+</Button>
      {first && <Button type="button" size="xs" variant="ghost" disabled={saving}
        onClick={() => { setPoints([]); setCursor(null); setError(""); }}>Reprendre le pointage</Button>}
      <Button type="button" size="xs" variant="ghost" onClick={onClose}>Fermer le pointage</Button>
    </div>
    <div ref={viewport} role="region" aria-label="Vue du plan de calibration"
      className={cn("overflow-auto rounded-control border border-border-subtle bg-surface-subtle p-1", fillHeight ? "min-h-0 flex-1" : "max-h-80")}>
      <button type="button" aria-label={`Plan de calibration, page ${page}`}
        className="relative block cursor-crosshair focus-visible:outline-2 focus-visible:outline-primary"
        disabled={multiplePages || !plan.painted || saving} onClick={pick} onKeyDown={move}>
        <canvas aria-hidden ref={canvas} className="block max-w-none" />
        {size && <svg aria-hidden className="pointer-events-none absolute inset-0" width={size.width * scale} height={size.height * scale}
          viewBox={`0 0 ${size.width} ${size.height}`}>
          {first && second && <line x1={first.x} y1={first.y} x2={second.x} y2={second.y}
            stroke="var(--color-info)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
          {first && <circle cx={first.x} cy={first.y} r={4 / scale} fill="var(--color-info)" />}
          {second && <circle cx={second.x} cy={second.y} r={4 / scale} fill="var(--color-info)" />}
          {cursor && !second && <circle cx={cursor.x} cy={cursor.y} r={6 / scale} fill="none" stroke="var(--color-info)" vectorEffect="non-scaling-stroke" />}
        </svg>}
      </button>
    </div>
    {valid && <Button type="button" size="sm" className="self-start" disabled={saving || !plan.painted} onClick={() => void save()}>Utiliser cette cote</Button>}
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
  </div>;
}
