"use client";

import type { PageTools } from "./TakeoffPlanChooserPreview";
import { PdfNavigation } from "@/components/plan-traces/PdfNavigation";

import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { Eye } from "lucide-react";
import { useState } from "react";

import { getTakeoffPreparationSourcePreviewAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { buttonVariants } from "@/components/ui/button";

export function TakeoffPreparationSourcePreview({ projectId, documentId, name, page, areas, pageTools, kind = "plan", inList = false }: {
  inList?: boolean;
  pageTools?: PageTools;
  areas?: readonly TakeoffPlanArea[];
  projectId: string;
  documentId: string;
  name: string;
  page?: number | null;
  /** What the piece is: only a plan is called one (a CCTP or a DPGF listed as a source is a « document »). */
  kind?: string;
}) {
  const scoped = Boolean(areas?.length);
  const noun = kind === "plan" ? "le plan" : "le document";
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function openPreview() {
    setBusy(true);
    setError(null);
    try {
      setPreview(unwrapTakeoffActionResult(await getTakeoffPreparationSourcePreviewAction({ projectId, documentId, ...(page ? { page } : {}) })));
    } catch (cause) { setError(cause instanceof TakeoffActionError ? cause.message : "L'aperçu n'est pas disponible. Les réponses sont conservées."); }
    finally { setBusy(false); }
  }
  if (documentId.startsWith("upload:")) return null;
  const url = preview && (preview.url.split("#")[0] + (page ? "#page=" + page : ""));
  return <div className={inList ? "takeoff-source-preview" : "space-y-2"}>
    <button type="button" className={buttonVariants({ variant: inList ? "link" : "ghost", size: "sm" })} disabled={busy} aria-label={`Voir ${noun} ${name}${page ? ` — page ${page}` : ""}`} onClick={() => void openPreview()}>
      {inList && <Eye aria-hidden="true" />}
      {busy ? "Ouverture de la source…" : `Voir ${noun}${page && !inList ? ` — page ${page}` : ""}`}
    </button>
    {error && <p role="status" className="text-xs text-warning">{error}</p>}
    {preview && url && <div className="space-y-2 rounded-control border border-border bg-surface p-2">
      <div className="flex items-center justify-between gap-2 text-xs"><a href={url} target="_blank" rel="noreferrer" className="text-primary underline">Ouvrir {preview.name}{page ? ` — page ${page}` : ""} dans un onglet{scoped && " (PDF sans tracé)"}</a><button type="button" className="text-muted-foreground underline" onClick={() => setPreview(null)}>Fermer l&apos;aperçu</button></div>
      {kind === "plan" || /\.pdf$/i.test(preview.name) ?
        <PdfNavigation pageTools={pageTools} scope={scoped && areas ? { documentId, areas } : undefined} url={url} name={preview.name} page={page} initialPlan={kind === "plan"}>
          <iframe src={url} title={`Aperçu de ${preview.name}`} className="h-80 w-full rounded-tag border-0" />
        </PdfNavigation> :
      <iframe src={preview.url} title={`Aperçu de ${preview.name}${page ? `, page ${page}` : ""}`} className="h-80 w-full rounded-tag border-0" />}
      {!scoped && <p className="text-xs text-muted-foreground">Les mesures restent à valider.</p>}
    </div>}
  </div>;
}
