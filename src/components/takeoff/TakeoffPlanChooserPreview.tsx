"use client";

import { usePlanNavigation, PlanNavigationControls, planViewportClass } from "@/components/plan-traces/PlanNavigation";

import { ChevronLeft, ChevronRight, Scan } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { PdfDetailLayer } from "@/components/plan-traces/PdfDetailLayer";
import { PLAN_MAX_ZOOM } from "@/lib/takeoff/pdf-page-geometry";
import { usePdfPage } from "./review/usePdfPage";

import { areasForPlan, type TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { svgPointsOf } from "./plan-overlay-geometry";

export type PreviewScope = { documentId: string; areas: readonly TakeoffPlanArea[] };
type Props = {
  href: string | null; name: string; firstPage: number; scope?: PreviewScope; fixedPage?: boolean; overview?: boolean;
  onPageCount?: (count: number) => void;
};

/** Fit the actual polygon on a fitted sheet. The viewport can have generous margins around a landscape PDF. */
function focusBox(area: TakeoffPlanArea, width: number, height: number, frame: HTMLElement) {
  const xs = area.outline.map(p => p.x), ys = area.outline.map(p => p.y);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const zoom = Math.min(8, Math.max(1, 0.76 * Math.min(frame.clientWidth / (width * (right - left)),
    frame.clientHeight / (height * (bottom - top)))));
  return { zoom, x: (left + right) / 2, y: (top + bottom) / 2 };
}

export function TakeoffPlanChooserPreview({ href, ...props }: Props) {
  if (!href) return <p className="text-sm text-muted-foreground" role="status">Aperçu du plan indisponible.</p>;
  // A fixed page turned stays in the document already open: its link may have expired since.
  return <PdfPreview key={JSON.stringify([href, props.fixedPage || props.firstPage])} href={href} {...props} />;
}

function PdfPreview({ href, name, firstPage, scope, fixedPage, overview, onPageCount }: Omit<Props, "href"> & { href: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const first = Number.isSafeInteger(firstPage) && firstPage > 0 ? firstPage : 1;
  const [turned, setPage] = useState(first);
  const page = fixedPage ? first : turned;
  const [fitScale, setFitScale] = useState<{ page: number; scale: number }>();
  const scale = fitScale?.page === page ? fitScale.scale : 0;
  const [zoom, setZoom] = useState(1);
  const reader = usePdfPage({ canvas, scale: scale * zoom, page, source: { key: href, url: async () => href } });
  const navigation = usePlanNavigation({ frame, sheet: canvas, zoom, setZoom, min: 1, max: PLAN_MAX_ZOOM });
  const pageCount = reader.pageCount;
  useEffect(() => {
    if (pageCount !== null) onPageCount?.(pageCount);
  }, [pageCount, onPageCount]);
  // PdfPreview is keyed by the PDF URL. Never reuse the digest of a previous file.
  const [hash, setHash] = useState<string>();
  const hasScope = Boolean(scope?.areas.length);
  const contentHash = reader.contentHash;
  useEffect(() => {
    if (!hasScope || !contentHash || hash !== undefined) return;
    let active = true;
    void contentHash().then(value => { if (active) setHash(value); }, () => { if (active) setHash(""); });
    return () => { active = false; };
  }, [contentHash, hasScope, hash]);
  const verified = scope && hash ? areasForPlan(scope.areas, scope.documentId, hash) : [];
  const contours = verified.filter(area => area.page === page);
  const [focus, setFocus] = useState<{ id: string; page: number }>();
  const target = contours.find(area => area.page === focus?.page && area.id === focus.id) ?? contours.find(area => area.mode === "include") ?? contours[0];
  const targetKey = JSON.stringify([page, target?.id, target?.outline]);
  const centered = useRef<string | null>(null);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!hasScope || overview) { centered.current = null; return; }
    if (!element || !reader.size || !scale || hash === undefined || centered.current === targetKey) return;
    const width = reader.size.width * scale, height = reader.size.height * scale;
    const box = target ? focusBox(target, width, height, element) : { zoom: 1, x: 0, y: 0 };
    // The canvas is resized by usePdfPage before this layout effect on the next render.
    if (zoom !== box.zoom) { setZoom(box.zoom); return; }
    centered.current = targetKey;
    element.scrollLeft = width * zoom * box.x - element.clientWidth / 2;
    element.scrollTop = height * zoom * box.y - element.clientHeight / 2;
  }, [overview, hasScope, hash, reader.size, scale, target, targetKey, zoom, focus]);
  const missingFirstPage = pageCount !== null && page > pageCount;
  const failure = reader.currentFailure && !missingFirstPage;

  useEffect(() => {
    if (missingFirstPage && !fixedPage) setPage(1);
  }, [missingFirstPage, fixedPage]);

  useLayoutEffect(() => {
    const element = frame.current;
    const size = reader.size;
    if (!element || !size || size.width <= 0 || size.height <= 0) return;
    const fit = () => {
      const scale = Math.min(element.clientWidth / size.width, element.clientHeight / size.height);
      setFitScale((previous) => previous?.page === page && previous.scale === scale ? previous : { page, scale });
    };
    fit();
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : null;
    resize?.observe(element);
    return () => resize?.disconnect();
  }, [page, reader.size]);

  if (fixedPage && (missingFirstPage || failure)) {
    return <p role="status" className="text-sm text-warning">Page {firstPage} indisponible. Vérifiez la source avant de confirmer la quantité.</p>;
  }
  return (
    <figure className="min-w-0 space-y-2">
      {scope && <div className="flex flex-wrap items-center gap-1 text-xs">
        {hash === undefined && !failure && <span role="status">Vérification du tracé…</span>}
        {hash !== undefined && verified.length !== scope.areas.length &&
          <p role="alert" className="text-warning">{!hash ? "Version du PDF non vérifiable." : "Le PDF a changé."} Vérifiez les contours non affichés avant de mesurer.</p>}
        {!overview && verified.map(area => <Button key={area.id} type="button" size="sm" variant="outline"
          className="h-auto! max-w-full whitespace-normal py-1 text-left text-xs" aria-pressed={area.id === target?.id}
          title="Centrer sur le tracé" onClick={() => {
            centered.current = null;
            setPage(area.page);
            setFocus({ id: area.id, page: area.page });
          }}>
          <Scan aria-hidden className={area.mode === "include" ? "text-info" : "text-warning"} />
          <span className="wrap-anywhere">{area.label} - p. {area.page} - {area.mode === "include" ? "À mesurer" : "À exclure"}</span>
        </Button>)}
        {verified.length > 0 && !contours.length && <span role="status">Aucun tracé sur cette page.</span>}
      </div>}
      {!overview && <PlanNavigationControls navigation={navigation} adjust={hasScope ? "Plan complet" : "Ajuster"} />}
      <div ref={frame} {...(overview ? {} : navigation.viewport)} role="region" aria-label="Vue du plan"
        className={overview ? "relative min-w-0 overflow-hidden h-full" : planViewportClass + " relative min-w-0 rounded-control border border-border-subtle bg-surface-subtle " +
          (fixedPage ? "h-[clamp(12rem,28dvh,17rem)] lg:h-[clamp(18rem,45dvh,32rem)]" : "h-[clamp(12rem,50dvh,34rem)] md:h-[clamp(18rem,61dvh,44rem)]")}>
        <div className="grid min-h-full w-max min-w-full place-items-center">
          <div className="relative w-max">
            <canvas ref={canvas} role="img" aria-label={`Aperçu de ${name}`} className={reader.size && !failure ? "block max-w-none" : "hidden"} />
            <PdfDetailLayer frame={frame} sheet={canvas} page={failure ? null : reader.pdfPage ?? null} scale={scale * zoom} />
            {reader.size && !failure && scale > 0 && contours.length > 0 &&
              <svg className="pointer-events-none absolute inset-0 size-full" viewBox="0 0 1 1" preserveAspectRatio="none"
                role="img" aria-label={`Tracés de la page ${page} - ${contours.map(area => area.label).join(", ")}`}>
                {contours.map(area => {
                  const excluded = area.mode === "exclude";
                  const color = excluded ? "var(--warning)" : "var(--color-info)";
                  return <polygon key={area.id} points={svgPointsOf(area.outline, 1, 1)} fill={color} fillOpacity={0.18}
                    stroke={color} strokeWidth={area.id === target?.id ? 3 : 2} strokeDasharray={excluded ? "6 4" : undefined}
                    vectorEffect="non-scaling-stroke" />;
                })}
              </svg>}
          </div>
        </div>
        {!reader.painted && (failure || !reader.size) ? <p role="status" className="px-2 text-center text-sm text-muted-foreground">
          {failure ? "Impossible d'afficher cet aperçu PDF." : "Chargement de l'aperçu…"}
        </p> : null}
      </div>
      {!fixedPage && pageCount !== null && pageCount > 1 ? (
        <figcaption className="flex items-center justify-center gap-2">
          <Button type="button" size="icon-sm" variant="outline" aria-label="Page précédente du PDF" disabled={page <= 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}>
            <ChevronLeft aria-hidden="true" />
          </Button>
          <span className="typo-data text-xs text-muted-foreground" aria-live="polite">Page {Math.min(page, pageCount)} / {pageCount}</span>
          <Button type="button" size="icon-sm" variant="outline" aria-label="Page suivante du PDF" disabled={page >= pageCount}
            onClick={() => setPage((current) => Math.min(pageCount, current + 1))}>
            <ChevronRight aria-hidden="true" />
          </Button>
        </figcaption>
      ) : null}
    </figure>
  );
}
