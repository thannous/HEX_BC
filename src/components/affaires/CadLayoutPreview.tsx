"use client";

import { PlanViewport } from "@/components/plan-traces/PlanNavigation";

import { useEffect, useRef, useState } from "react";
import { usePdfPage } from "@/components/takeoff/review/usePdfPage";
import type { CadLayout } from "@/lib/cad/dxf-layouts";
import type { CadPlot, CadPlotOptions } from "@/lib/cad/plot";
import { userErrorMessage } from "@/lib/http/user-error-message";

export function CadLayoutPreview({ layout, shown, plot }: {
  layout: CadLayout; shown: boolean[]; plot(options: CadPlotOptions): Promise<CadPlot>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true, objectUrl: string | undefined;
    setUrl(null); setError("");
    void plot({ layouts: [layout.name], shown }).then(result => {
      if (!active) return;
      objectUrl = URL.createObjectURL(new Blob([result.bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }));
      setUrl(objectUrl);
    }).catch((cause: unknown) => { if (active) setError(userErrorMessage(cause, "Présentation illisible.")); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [layout, plot, shown]);
  const scale = Math.min(2, 1600 / (Math.max(...layout.sheet) * 72 / 25.4));
  const plan = usePdfPage({ canvas, scale, page: url ? 1 : null, source: url ? { key: url, url: async () => url } : null });
  return <figure className="min-w-0 overflow-auto">
    {(!plan.painted || error) && <figcaption role="status">{error || (plan.currentFailure ? "Présentation illisible." : "Lecture de la présentation…")}</figcaption>}
    <PlanViewport label={"Présentation " + layout.name}>
      <canvas ref={canvas} role="img" aria-label={"Présentation " + layout.name} className="block h-auto! w-full!" />
    </PlanViewport>
  </figure>;
}
