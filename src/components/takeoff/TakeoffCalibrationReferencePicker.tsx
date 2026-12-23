"use client";

import { usePlanNavigation, PlanNavigationControls, planViewportClass } from "@/components/plan-traces/PlanNavigation";

import { createPortal } from "react-dom";
import { PlanAreaTool, type AreaToolProps } from "./TakeoffPlanAreas";
import type { DrawingKind } from "@/lib/takeoff/drawing-view";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { svgPointsOf } from "./plan-overlay-geometry";
import PlanZoneEditor, { type PlanScaleSource } from "@/components/affaires/PlanZoneEditor";
import { inspectPlanPage } from "@/lib/takeoff/plan-pdf-client";
import { planFingerprint } from "@/lib/takeoff/read-sheet-zones";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

import { getTakeoffPreparationSourcePreviewAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { usePdfPage } from "@/components/takeoff/review/usePdfPage";
import { Disclosure } from "@/components/ui/disclosure";
import { Button } from "@/components/ui/button";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { TakeoffPreparation } from "@/lib/takeoff/preparation";
import { pointedView, type PrintedViews } from "@/lib/takeoff/printed-scale-views";
import type { Point } from "@/lib/takeoff/vectors/geometry";
import { dimensionSpan } from "@/lib/takeoff/vectors/scale";
import { cn } from "@/lib/utils";

type ReferenceLine = NonNullable<NonNullable<TakeoffPreparation["conventions"]["calibration"]>["reference_line"]>;
const movement: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 16;

export type ScaleReading = {
  hash: string; viewKind?: DrawingKind; pageCount: number; unreadable?: boolean; candidates: number[]; denominator: number | null; multiple: boolean;
};

export type PlanWorkspace = {
  panel: HTMLElement | null;
  tool: "scope" | "scale" | "views" | "checks" | "notes";
  drawing?: AreaToolProps & { onCancel: () => void };
  hidden: boolean;
  onDirty: (dirty: boolean) => void;
};

export function TakeoffCalibrationReferencePicker({ workspace, previewOnly, onInspect, zones, initialLine, areas, projectId, documentId, page, requireSinglePagePdf = false, fillHeight = false, onMeasure, onUse, onClose, reading, onReading }: {
  workspace?: PlanWorkspace;
  previewOnly?: boolean;
  initialLine?: ReferenceLine;
  areas?: readonly TakeoffPlanArea[];
  zones?: PlanScaleSource;
  onInspect?: (reading: ScaleReading) => void;
  projectId: string;
  documentId: string;
  page: number;
  requireSinglePagePdf?: boolean;
  fillHeight?: boolean;
  onMeasure?: (span: number | null, points: Point[]) => void;
  reading?: PrintedViews | null;
  onReading?: (reading: PrintedViews | "pending" | null) => void;
  onUse: (line: ReferenceLine) => void;
  onClose: () => void;
}) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const embedded = !!workspace;
  const [zoom, setZoom] = useState(1);
  const [fittedScale, setFittedScale] = useState(fillHeight ? 0 : 1);
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 });
  const scale = fittedScale * zoom;
  const [points, setPoints] = useState<Point[]>(initialLine?.points ?? []);
  const [selected, setSelected] = useState<number | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const pointingButton = useRef<HTMLButtonElement>(null);
  const detailCanvas = useRef<HTMLCanvasElement>(null);
  const spareDetailCanvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ index: number; pointerId: number; screen: Point; point: Point; moved: boolean } | null>(null);
  const active = useRef(false);
  const commit = useRef(onUse);
  commit.current = onUse;
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const plan = usePdfPage({ canvas, detailCanvas, spareDetailCanvas, frame: viewport, offset, scale, page, source: {
    key: documentId,
    url: async () => unwrapTakeoffActionResult(await getTakeoffPreparationSourcePreviewAction({ projectId, documentId })).url,
  } });
  const report = useEffectEvent((reading: ScaleReading) => onInspect?.(reading));
  const inspect = !!onInspect;
  const { pdfPage, pdfDocument, borrowText } = plan;
  // A zoom invalidates painted, but the previous bitmap stays visible until the next render.
  const [ready, setReady] = useState(false);
  const opening = !ready && !plan.painted && !plan.currentFailure;
  const [hash, setHash] = useState("");
  useEffect(() => {
    if (!inspect || !ready || !pdfPage || !pdfDocument || !borrowText) return;
    let disposed = false;
    const read = async () => {
      const loan = await borrowText(documentId);
      if (!loan) throw new Error();
      try {
        const hash = await planFingerprint(pdfDocument);
        const info = await inspectPlanPage(pdfPage, loan.task).catch(() => null);
        if (disposed) return;
        if (!info) setError("Cartouche illisible. Vérifiez les vues et saisissez l’échelle indiquée sur le plan.");
        setHash(hash);
        report({ hash, viewKind: info?.viewKind ?? undefined, ...(!info && { unreadable: true }), pageCount: pdfDocument.numPages, candidates: info?.candidates ?? [],
          denominator: info?.denominator ?? null, multiple: info?.multiple ?? false });
      } finally { loan.release(); }
    };
    void read().catch(() => {
      if (!disposed) setError("Impossible de vérifier la version de cette feuille. Rouvrez le plan.");
    });
    return () => { disposed = true; };
  }, [inspect, ready, pdfDocument, pdfPage, borrowText, documentId]);
  useEffect(() => {
    if (plan.painted && !ready) setReady(true);
  }, [plan.painted, ready]);
  const size = plan.size;
  const pageWidth = size?.width;
  const [readingScales, setReadingScales] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), [plan.pdfPage]);
  const view = pointedView(reading ?? null, points);
  async function readScales() {
    const sheet = plan.pdfPage, surface = plan.drawnCanvas.current;
    if (!sheet || !surface || !onReading || readingScales) return;
    const { signal } = controller.current = new AbortController();
    setError("");
    setReadingScales(true);
    onReading("pending");
    try {
      const { readPrintedViews } = await import("@/lib/takeoff/read-printed-views");
      signal.throwIfAborted();
      const result = await readPrintedViews(sheet, surface, signal, plan.contentHash);
      if (!signal.aborted) onReading(result);
    } catch {
      if (!signal.aborted) {
        // A failed read must never turn a local measurement into a sheet-wide scale.
        onReading({ views: [] });
        setError("Impossible de lire les échelles. Vérifiez la vue sur une cote connue.");
      }
    } finally {
      if (!signal.aborted) setReadingScales(false);
    }
  }
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!fillHeight || !element || !pageWidth) return;
    const fit = () => {
      const width = element.clientWidth;
      if (width > 0) setFittedScale(embedded && size?.height && element.clientHeight
        ? Math.min(width / pageWidth, element.clientHeight / size.height) : width / pageWidth);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [fillHeight, pageWidth, embedded, size?.height]);
  const navigation = usePlanNavigation({ frame: viewport, sheet: canvas, zoom, setZoom, min: MIN_ZOOM, max: MAX_ZOOM,
    cancelTool: () => {
      cancel.current?.();
      const current = drag.current;
      if (current?.moved) changePoints(points.map((point, index) => index === current.index ? current.point : point));
      drag.current = null;
    },
  });
  const multiplePages = requireSinglePagePdf && (plan.pageCount ?? 0) > 1;
  const [first, second] = points;
  const selectedPoint = selected === null ? null : points[selected];
  const defaultPoint = size && { x: size.width / 2, y: size.height / 2 };
  const valid = first && second && dimensionSpan([first, second]) > 0;
  const clampToPlan = (point: Point) => size ? {
    x: Math.max(0, Math.min(size.width, point.x)),
    y: Math.max(0, Math.min(size.height, point.y)),
  } : point;
  function changePoints(next: Point[]) {
    setPoints(next);
    const span = next.length === 2 ? dimensionSpan([next[0], next[1]]) : 0;
    onMeasure?.(span > 0 ? span : null, next);
    setError("");
  }
  function removePoint(index: number) {
    changePoints(points.filter((_, position) => position !== index));
    setSelected(null);
    setCursor(null);
    pointingButton.current?.focus({ preventScroll: true });
  }
  const pick = (event: MouseEvent<HTMLButtonElement>) => {
    if (!size || !plan.painted || saving || second) return;
    const box = event.currentTarget.getBoundingClientRect();
    const point = event.detail === 0 ? cursor ?? defaultPoint : {
      x: (event.clientX - box.left) * size.width / box.width,
      y: (event.clientY - box.top) * size.height / box.height,
    };
    if (point) {
      const bounded = clampToPlan(point);
      setSelected(null);
      setCursor(bounded);
      changePoints([...points, bounded]);
    }
  };
  const move = (event: KeyboardEvent<HTMLButtonElement>, handle: number | null = selected) => {
    if (handle !== null && (event.key === "Delete" || event.key === "Backspace") && !saving) {
      event.preventDefault();
      removePoint(handle);
      return;
    }
    const direction = movement[event.key];
    if (!size || !direction || !plan.painted || saving || (second && handle === null)) return;
    event.preventDefault();
    const origin = (handle === null ? cursor : points[handle]) ?? { x: size.width / 2, y: size.height / 2 };
    const step = event.shiftKey ? 10 : 1;
    const next = clampToPlan({ x: origin.x + direction[0] * step, y: origin.y + direction[1] * step });
    if (handle === null) setCursor(next);
    else {
      setSelected(handle);
      changePoints(points.map((point, index) => index === handle ? next : point));
    }
    if (viewport.current && canvas.current) {
      const visible = viewport.current.getBoundingClientRect();
      const sheet = canvas.current.getBoundingClientRect();
      const x = sheet.left + next.x * sheet.width / size.width;
      const y = sheet.top + next.y * sheet.height / size.height;
      viewport.current.scrollLeft += x - Math.max(visible.left + 8, Math.min(visible.right - 8, x));
      viewport.current.scrollTop += y - Math.max(visible.top + 8, Math.min(visible.bottom - 8, y));
    }
  };
  function startDrag(event: PointerEvent<HTMLButtonElement>, index: number, point: Point) {
    if (event.button !== 0 || drag.current || saving) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { index, pointerId: event.pointerId, screen: { x: event.clientX, y: event.clientY }, point, moved: false };
    setSelected(index);
  }
  function moveDrag(event: PointerEvent<HTMLButtonElement>, index: number) {
    const started = drag.current;
    const rect = canvas.current?.getBoundingClientRect();
    if (!started || started.pointerId !== event.pointerId || !size || !rect?.width || !rect.height) return;
    const dx = event.clientX - started.screen.x;
    const dy = event.clientY - started.screen.y;
    if (!started.moved && Math.hypot(dx, dy) < 2) return;
    started.moved = true;
    const next = clampToPlan({ x: started.point.x + dx * size.width / rect.width, y: started.point.y + dy * size.height / rect.height });
    changePoints(points.map((point, position) => position === index ? next : point));
  }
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
  const tools = <>
    <div className="flex shrink-0 flex-wrap items-center gap-1 pointer-coarse:[&>button]:min-h-11 pointer-coarse:[&>button]:min-w-11">
      {onReading && (!reading?.views.length || readingScales) && <Button type="button" size="xs" className="min-h-11" variant="outline"
        disabled={!plan.painted || saving || readingScales} onClick={readScales}>
        {readingScales ? "Lecture des échelles…" : "Repérer les échelles par vue"}
      </Button>}
      {!previewOnly && first && <Button type="button" size="xs" variant="ghost" disabled={saving}
        onClick={() => { changePoints([]); setSelected(null); setCursor(null); }}>Reprendre le pointage</Button>}
      {!previewOnly && !inspect && <Button type="button" size="xs" variant="ghost" onClick={onClose}>Fermer le pointage</Button>}
      {reading && !readingScales && reading.views.length > 0 && (!second || view) &&
        <Disclosure key={second ? "current" : "all"} label={second ? "Source de la vue" : "Sources des vues"}
          className="px-2 text-xs data-open:basis-full" contentClassName="py-1">
          <ul className="flex max-h-24 flex-wrap gap-x-4 gap-y-1 overflow-auto px-2 py-1">
            {(view ? [view] : reading.views).map((item, index) => <li key={index} className="wrap-anywhere">
              {item.ocr ? "Lecture OCR" : "Texte PDF"} · {item.title} · {item.issue ?? "1/" + item.ratio}
            </li>)}
          </ul>
        </Disclosure>}
      {!previewOnly && !multiplePages && <Disclosure label="Aide au pointage"
        className="px-2 text-xs data-open:basis-full" contentClassName="py-1">
        <p className="px-2 py-1 text-muted-foreground">
          Cliquez pour pointer, glissez pour déplacer la vue. Au clavier, utilisez les flèches puis Entrée. Pour zoomer, pincez le trackpad ou utilisez Ctrl/⌘ et la molette.
          Sélectionnez un point pour le déplacer avec les flèches ou le faire glisser. Suppr retire le point.
        </p>
      </Disclosure>}
    </div>
    {zones && ready && pdfDocument && pdfPage && <PlanZoneEditor source={zones} onDirty={workspace?.onDirty} canvas={canvas} pdf={pdfDocument} page={pdfPage} />}
    {workspace?.drawing && <PlanAreaTool {...workspace.drawing} panel canvas={canvas} plan={plan}
      scale={scale} navigation={navigation} cancel={cancel} host={host} />}
  </>;
  return <div className={embedded ? "plan-review-reader" : cn("rounded-control border border-border p-2", fillHeight ? "flex min-h-48 flex-1 flex-col gap-2" : "space-y-2")}>
    {((!previewOnly && (!reading || !valid)) || plan.currentFailure || multiplePages) && <p role="status" className="text-xs">
      {multiplePages ? "Ce PDF contient plusieurs pages. Retenez la page à calibrer dans les options du métré." :
        plan.currentFailure ? "Cette page du PDF ne peut pas être affichée." :
        second ? (valid ? "La première cote est pointée." : "Pointez deux extrémités distinctes.") :
        reading && !readingScales && !reading.views.length ? "Aucun cadre identifié. Vérifiez l’échelle sur une cote connue." :
        first ? "Pointez la fin de la première cote." : "Pointez le début de la première cote."}
    </p>}
    <PlanNavigationControls navigation={navigation} label={embedded ? "le plan" : "le plan de calibration"} step={2}
      adjust={embedded ? "Ajuster" : fillHeight ? "Ajuster à la largeur" : "Réinitialiser"} />
    {workspace ? workspace.panel && createPortal(tools, workspace.panel) : tools}
    <div ref={viewport} {...navigation.viewport} role="region" aria-label={workspace?.drawing ? "Vue du périmètre" : "Vue du plan de calibration"}
      className={cn(planViewportClass, embedded ? "plan-review-viewport" : "relative [scrollbar-gutter:stable] rounded-control border border-border-subtle bg-surface-subtle", fillHeight ? "min-h-0 flex-1" : "max-h-80")}
      onScroll={(event) => setOffset({ x: -event.currentTarget.scrollLeft, y: -event.currentTarget.scrollTop })}>
      {opening && !multiplePages && <p role="status" className="pointer-events-none absolute inset-x-0 top-2 z-10 mx-auto w-fit rounded-control bg-surface px-2 py-1 text-xs">
        Ouverture du plan…
      </p>}
      <div ref={setHost} className="relative w-max">
      <canvas aria-hidden ref={canvas} className="block max-w-none" />
      <canvas aria-hidden ref={detailCanvas} hidden className="pointer-events-none absolute" />
      <canvas aria-hidden ref={spareDetailCanvas} hidden className="pointer-events-none absolute" />
      {size && !workspace?.drawing && !workspace?.hidden && !!areas?.length && <svg aria-hidden className="pointer-events-none absolute inset-0 size-full"
        viewBox="0 0 100 100" preserveAspectRatio="none">
        {areas.filter(a => a.source_sha256 === hash).map(area => <polygon key={area.id}
          points={svgPointsOf(area.outline, 100, 100)} fillOpacity={0.1} strokeWidth={2} vectorEffect="non-scaling-stroke"
          fill="currentColor" stroke="currentColor" strokeDasharray={area.mode === "exclude" ? "6 3" : undefined}
          className={area.mode === "include" ? "text-info" : "text-warning"} />)}
      </svg>}
      {embedded && !workspace.hidden && !workspace.drawing && !zones && previewOnly && areas?.filter(a => a.source_sha256 === hash).map(area =>
        <span key={area.id} className="plan-area-label" data-mode={area.mode} style={{
          left: Math.min(80, Math.min(...area.outline.map(p => p.x * 100))) + "%",
          top: Math.min(90, Math.min(...area.outline.map(p => p.y * 100))) + "%",
        }}>{area.mode === "include" ? "+ " : "− "}{area.label}</span>)}
      {!previewOnly && <>
      <button ref={pointingButton} type="button" aria-label={`Plan de calibration, page ${page}`}
        className="absolute inset-0 block cursor-crosshair focus-visible:outline-2 focus-visible:outline-primary"
        disabled={multiplePages || !plan.painted || saving} onClick={navigation.hand ? undefined : pick} onKeyDown={move}>
        {size && <svg aria-hidden className="pointer-events-none absolute inset-0" width={size.width * scale} height={size.height * scale}
          viewBox={`0 0 ${size.width} ${size.height}`}>
          {/* A conflict has no preferred mention. Leave all its ratios visible without highlighting just the first. */}
          {reading?.views.filter(item => !second || item === view).map(({ bounds, mention, issue }, index) => <g key={index} stroke="var(--color-info)" fill="none">
            <rect x={bounds.x0} y={bounds.y0} width={bounds.x1 - bounds.x0} height={bounds.y1 - bounds.y0}
              strokeWidth={view?.bounds === bounds ? 3 : 1} strokeDasharray="6 3" vectorEffect="non-scaling-stroke" />
            {mention && !issue && <rect x={mention.x0 - 2} y={mention.y0 - 2} width={mention.x1 - mention.x0 + 4}
              height={mention.y1 - mention.y0 + 4} strokeWidth={2} vectorEffect="non-scaling-stroke" />}
          </g>)}
          {first && second && <line x1={first.x} y1={first.y} x2={second.x} y2={second.y}
            stroke="var(--color-info)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
          {cursor && !second && <circle cx={cursor.x} cy={cursor.y} r={6 / scale} fill="none" stroke="var(--color-info)" vectorEffect="non-scaling-stroke" />}
        </svg>}
      </button>
      {points.map((point, index) => <Button data-plan-handle="" key={index} type="button" variant="ghost" size="icon-sm" aria-label={`Point ${index + 1}`} aria-pressed={selected === index}
        className="absolute size-8 pointer-coarse:size-11 -translate-x-1/2 -translate-y-1/2 touch-none cursor-grab rounded-full p-0 active:cursor-grabbing active:scale-100 aria-pressed:border-transparent aria-pressed:bg-transparent"
        style={{ left: point.x * scale, top: point.y * scale }} disabled={saving}
        onClick={() => setSelected(index)} onKeyDown={(event) => move(event, index)}
        onPointerDown={(event) => startDrag(event, index, point)} onPointerMove={(event) => moveDrag(event, index)}
        onLostPointerCapture={() => { drag.current = null; }}>
        <span aria-hidden className={cn("size-3 rounded-full border-2 border-paper bg-info", selected === index && "ring-2 ring-primary")} />
      </Button>)}
      {size && selectedPoint && selected !== null && <Button type="button" size="xs" variant="outline" disabled={saving}
        className="absolute -translate-x-1/2"
        style={{ left: Math.max(75, Math.min(size.width * scale - 75, selectedPoint.x * scale)),
          top: Math.max(0, Math.min(size.height * scale - 32, selectedPoint.y * scale + 18)) }}
        onClick={() => removePoint(selected)}>Supprimer ce point</Button>}
      </>}
      </div>
    </div>
    {!inspect && !previewOnly && valid && <Button type="button" size="sm" className="self-start pointer-coarse:min-h-11" disabled={saving || !plan.painted} onClick={() => void save()}>Utiliser cette cote</Button>}
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
  </div>;
}
