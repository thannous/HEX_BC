"use client";

import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { exportBookEntry } from "@/lib/takeoff/measurement-book";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { measuredShape, retainedGeometryLabel, usablePageFrame } from "@/lib/takeoff/measurement-shapes";
import { takeoffVectorReadingResponseSchema } from "@/lib/takeoff/vectors/read-contracts";
import type { MetreDxfPage } from "@/lib/takeoff/metre-dxf";
const Scene = lazy(() => import("./MeasurementScene").then((m) => ({ default: m.MeasurementScene })));
const Orders = lazy(() => import("./OrderQuantities").then((m) => ({ default: m.OrderQuantities })));
const Prices = lazy(() =>
  import("./GeometryPriceOptions").then((m) => ({ default: m.GeometryPriceOptions })),
);
function measurements(page: MetreDxfPage) {
  return page.items
    .filter((i) => retainedGeometryLabel(i) !== undefined)
    .map((i) => ({
      id: i.takeoff_item_id,
      label: retainedGeometryLabel(i),
      kind: i.geometry.kind,
      shape: measuredShape(i),
      length_m: i.geometry.length_m,
      area_m2: i.surface_deductions?.net_m2 ?? i.geometry.area_m2,
    }));
}
export function MeasuredPlanTools({
  jobId,
  page: initial,
  readOnly,
}: {
  jobId: string;
  page: MetreDxfPage;
  readOnly: boolean;
}) {
  const [open, setOpen] = useState(false),
    [mode, setMode] = useState("3d");
  const [page, setPage] = useState<MetreDxfPage | null>(null),
    [error, setError] = useState("");
  const refresh = useCallback(
    async (signal: AbortSignal) => {
      const response = await fetch("/api/takeoff/jobs/" + encodeURIComponent(jobId) + "/vector-pages", {
        signal,
        cache: "no-store",
      });
      if (!response.ok) throw Error("La feuille de métré est indisponible.");
      const json = await response.json(),
        current = takeoffVectorReadingResponseSchema.parse(json.data).pages.find((p) => p.id === initial.id);
      if (
        !current ||
        current.surface_sheet?.retained === false ||
        current.pipe_trace_sheet?.retained === false
      )
        throw Error("Ouvrez la feuille retenue sur le dernier indice.");
      if (!usablePageFrame(current))
        throw Error("Vérifiez une échelle unique sur cette feuille avant d’exploiter ses tracés.");
      return current;
    },
    [initial.id, jobId],
  );
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setPage(null);
    setError("");
    void refresh(abort.signal)
      .then((p) => {
        if (!abort.signal.aborted) setPage(p);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => abort.abort();
  }, [open, refresh]);
  const tools = useMemo<WebMcpTool[]>(
    () => [
      {
        name: "mergeone_retained_measurements",
        description: "Lit les quantités et tracés retenus sur la feuille de métré affichée.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, untrustedContentHint: true },
        execute: async (_, ctx) => {
          const current = await refresh(ctx.signal);
          return {
            page: current.source_page,
            source: current.source_file_name,
            items: measurements(current),
          };
        },
      },
    ],
    [refresh],
  );
  useWebMcpTools(true, tools);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Exploiter les tracés
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="full" className="overflow-auto">
          <DialogHeader>
            <DialogTitle>Exploiter les tracés du métré</DialogTitle>
          </DialogHeader>
          <label>
            Outil
            <NativeSelect value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="3d">Vue 3D à partir des tracés</option>
              <option value="commande">Quantités à commander</option>
              {!readOnly && <option value="prix">Variante de prix par tracé</option>}
            </NativeSelect>
          </label>
          {!page && <p role="status">{error || "Lecture du métré retenu…"}</p>}
          {open && page && (
            <Suspense fallback={<p role="status">Ouverture…</p>}>
              {mode === "3d" ? (
                <Scene page={page} />
              ) : mode === "commande" ? (
                <Orders page={page} />
              ) : (
                <Prices page={page} jobId={jobId} />
              )}
            </Suspense>
          )}
          {page && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => exportBookEntry(page, "metre", { items: measurements(page) })}
            >
              Exporter le métré pour un agent du poste
            </Button>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
