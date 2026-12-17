"use client";

import { usePlanNavigation, PlanNavigationControls, planViewportClass } from "@/components/plan-traces/PlanNavigation";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { PdfDetailLayer } from "@/components/plan-traces/PdfDetailLayer";
import { PLAN_MAX_ZOOM } from "@/lib/takeoff/pdf-page-geometry";
import { usePdfPage } from "./review/usePdfPage";

type Props = { href: string | null; name: string; firstPage: number };

export function TakeoffPlanChooserPreview({ href, name, firstPage }: Props) {
  if (!href) return <p className="text-sm text-muted-foreground" role="status">Aperçu du plan indisponible.</p>;
  return <PdfPreview key={JSON.stringify([href, firstPage])} href={href} name={name} firstPage={firstPage} />;
}

function PdfPreview({ href, name, firstPage }: Omit<Props, "href"> & { href: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [page, setPage] = useState(Number.isSafeInteger(firstPage) && firstPage > 0 ? firstPage : 1);
  const [fitScale, setFitScale] = useState<{ page: number; scale: number }>();
  const scale = fitScale?.page === page ? fitScale.scale : 0;
  const [zoom, setZoom] = useState(1);
  const reader = usePdfPage({ canvas, scale: scale * zoom, page, source: { key: href, url: async () => href } });
  const navigation = usePlanNavigation({ frame, sheet: canvas, zoom, setZoom, min: 1, max: PLAN_MAX_ZOOM });
  const pageCount = reader.pageCount;
  const missingFirstPage = pageCount !== null && page > pageCount;
  const failure = reader.currentFailure && !missingFirstPage;

  useEffect(() => {
    if (missingFirstPage) setPage(1);
  }, [missingFirstPage]);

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

  return (
    <figure className="min-w-0 space-y-2">
      <PlanNavigationControls navigation={navigation} />
      <div ref={frame} {...navigation.viewport} role="region" aria-label="Vue du plan"
        className={planViewportClass + " relative h-[clamp(12rem,50dvh,34rem)] min-w-0 rounded-control border border-border-subtle bg-surface-subtle md:h-[clamp(18rem,61dvh,44rem)]"}>
        <div className="grid min-h-full w-max min-w-full place-items-center">
          <div className="relative">
            <canvas ref={canvas} role="img" aria-label={`Aperçu de ${name}`} className={reader.size && !failure ? "block max-w-none" : "hidden"} />
            <PdfDetailLayer frame={frame} sheet={canvas} page={failure ? null : reader.pdfPage ?? null} scale={scale * zoom} />
          </div>
        </div>
        {!reader.painted && (failure || !reader.size) ? <p role="status" className="px-2 text-center text-sm text-muted-foreground">
          {failure ? "Impossible d’afficher cet aperçu PDF." : "Chargement de l’aperçu…"}
        </p> : null}
      </div>
      {pageCount !== null && pageCount > 1 ? (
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
