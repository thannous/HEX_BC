"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";

import { useHandMeasures } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { Button } from "@/components/ui/button";
import { vectorGeometrySegments, type PlanBox } from "@/lib/takeoff/plan-bring";
import { formatHandQuantity } from "@/lib/takeoff/plan-traces/hand-measures";
import { vectorLineDoubts, vectorLineStillSays, type VectorLengthOffer } from "@/lib/takeoff/vector-length-offer";
import { cn } from "@/lib/utils";

import { posteOwnTraceCount } from "./ItemDetailObtainQuantity";
import { vectorReading } from "./ItemDetailPlanAim";
import type { ItemDetailPageFrame } from "./ItemDetailPlanPane";

/**
 * « Retenir cette longueur » (vector-length-offer.ts): the one vector length a length poste may retain in one tap. Its run
 * is drawn on the plan as long as the offer stands, so the member sees what they would retain before anything opens; the
 * tap brings it into view and opens the hand measures' entry prefilled (« Calcul documenté », its note), which the member
 * confirms, changes or cancels. Offered once the run is placed on its page and its line, read again, still says the
 * length (included, not corrected): a length whose geometry cannot be shown is not retained in one tap. A length with
 * doubts (its confidence, the reader's doubts on its line) is shown with them and « Voir sur le plan », without the
 * button. Hand tracés of the poste on this plan take its place (their own « Retenir »).
 */

/**
 * The run of the offer on its page: being read; placed (its label as the plan prints it, its segments, the doubts that
 * keep it from one tap); or not offered (not placeable, its line excluded or corrected since).
 */
export type VectorRun = { status: "reading" }
  | { status: "located"; label: string | null; segments: PlanBox[]; doubts: string[];
    /** The page's size in points, as the reading kept it: a share of the run's length is measured on it. */
    size: { width: number; height: number } }
  | { status: "missing" };

type RunRequest = { viewer: string; jobId: string; planFileId: string; page: number; itemId: string; metres: number };

/**
 * The run as the vector pages give it now, read fresh: the line's exclusion and quantity may have changed in the
 * targeted review since the pages were kept (ItemDetailPlanAim keeps them for the visit).
 */
async function readRun({ viewer, jobId, planFileId, page, itemId, metres }: RunRequest): Promise<VectorRun> {
  const places = await vectorReading(viewer, jobId, { fresh: true });
  const shown = places?.find((entry) => entry.plan_file_id === planFileId && entry.source_page === page);
  const item = shown?.located.find((entry) => entry.takeoff_item_id.toLowerCase() === itemId.toLowerCase());
  const segments = item && shown && vectorLineStillSays({ metres }, item) ? vectorGeometrySegments(item.geometry, shown.reading) : null;
  return item && shown && segments ? { status: "located", label: item.dxf_label?.trim() || null, segments, doubts: vectorLineDoubts(item),
    size: { width: shown.reading.size_pt[0], height: shown.reading.size_pt[1] } }
    : { status: "missing" };
}

/**
 * The offer's run, read when the offer appears and at each new `version` (the detail's read of its item), and `recheck`,
 * which reads it again before anything is prefilled: true only when it may still be retained in one tap.
 */
export function useVectorRun(request: { viewer: string; jobId: string; planFileId: string; offer: VectorLengthOffer; version?: number } | null):
  { run: VectorRun | null; recheck: () => Promise<boolean> } {
  const viewer = request?.viewer ?? null, jobId = request?.jobId ?? null, planFileId = request?.planFileId ?? null;
  const page = request?.offer.page ?? null, itemId = request?.offer.vectorItemId ?? null, metres = request?.offer.metres ?? null;
  const key = viewer && jobId && planFileId && page !== null && itemId && metres !== null
    ? `${viewer}|${jobId}|${planFileId}|${page}|${itemId}|${metres}|${request?.version ?? 0}` : null;
  const runRequest = useMemo<RunRequest | null>(() => (viewer && jobId && planFileId && page !== null && itemId && metres !== null
    ? { viewer, jobId, planFileId, page, itemId, metres } : null), [itemId, jobId, metres, page, planFileId, viewer]);
  const [read, setRead] = useState<{ key: string; run: VectorRun } | null>(null);
  useEffect(() => {
    if (!key || !runRequest) return;
    let live = true;
    void readRun(runRequest).then((run) => { if (live) setRead({ key, run }); });
    return () => { live = false; };
  }, [key, runRequest]);
  const offerDoubts = request?.offer.doubts.length ?? 0;
  const recheck = useCallback(async () => {
    if (!key || !runRequest) return false;
    const run = await readRun(runRequest);
    setRead({ key, run });
    return run.status === "located" && run.doubts.length === 0 && offerDoubts === 0;
  }, [key, offerDoubts, runRequest]);
  if (!key || !request) return { run: null, recheck };
  const run = read?.key === key ? read.run : { status: "reading" as const };
  return { run: run.status === "located" ? { ...run, doubts: [...request.offer.doubts, ...run.doubts] } : run, recheck };
}

/** Whether the offer is the window's to show: none while the poste has hand tracés of its own on this plan. */
export function useVectorLengthShown() {
  return posteOwnTraceCount(useHandMeasures()) === 0;
}

/** The run on the plan, over the page in its own frame (it pans and zooms with it), on the offer's page only. */
export function VectorRunLayer({ frame, page, run }: { frame: ItemDetailPageFrame; page: number; run: VectorRun | null }) {
  const shown = useVectorLengthShown();
  if (!shown || run?.status !== "located" || frame.page !== page) return null;
  const width = frame.size.width * frame.scale, height = frame.size.height * frame.scale;
  const path = run.segments.map((segment) => `M${segment.x0 * width} ${segment.y0 * height}L${segment.x1 * width} ${segment.y1 * height}`).join("");
  return (
    <svg role="img" aria-label="Longueur proposée, surlignée sur le plan" data-testid="vector-length-run"
      className="pointer-events-none absolute left-0 top-0 overflow-visible" width={width} height={height}>
      <path d={path} fill="none" stroke="var(--paper)" strokeOpacity={0.85} strokeWidth={9} strokeLinecap="round" strokeLinejoin="round" />
      <path d={path} fill="none" stroke="var(--brand-accent)" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * The offer at the window's foot: the length, its label and page, then « Retenir cette longueur » (the entry prefilled) and
 * « Voir sur le plan » (the run brought into view, nothing opened); with doubts, the doubts in place of « Retenir ».
 */
export function VectorLengthRetainAction({ offer, run, primary, onRetain, onShow }: {
  offer: VectorLengthOffer; run: VectorRun | null; primary: boolean; onRetain: () => void; onShow: () => void;
}) {
  const describedBy = useId();
  const shown = useVectorLengthShown();
  if (!shown || run?.status !== "located") return null;
  const doubtful = run.doubts.length > 0;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1" data-testid="poste-retenir-longueur">
      <p id={describedBy} className="text-xs text-foreground-secondary">
        <span className="font-medium text-foreground">Longueur lue sur le plan : {formatHandQuantity(offer.quantity, offer.unit)}</span>
        {run.label ? ` · ${run.label}` : ""} · page {offer.page}. Seule longueur du plan pour ce poste, surlignée sur le plan.
      </p>
      {doubtful ? (
        <div role="note" aria-label="À vérifier avant de retenir cette longueur" className="text-xs text-warning">
          <p className="font-medium">À vérifier avant de la retenir : tracez ou saisissez la longueur.</p>
          <ul className="list-disc pl-4">{run.doubts.map((doubt) => <li key={doubt}>{doubt}</li>)}</ul>
        </div>
      ) : null}
      <div className="flex gap-2">
        {doubtful ? null : <Button size="sm" variant={primary ? "primary" : "outline"} className={cn("min-w-0 flex-1", "pointer-coarse:h-11")}
          aria-describedby={describedBy} onClick={onRetain}>Retenir cette longueur</Button>}
        <Button size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={onShow}>Voir sur le plan</Button>
      </div>
    </div>
  );
}
