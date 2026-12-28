"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { readPlanExportReceipts } from "@/app/dashboard/affaires/_actions/intake";
import type { IntakePlanRevisionProof } from "@/lib/affaires/intake";
import { intakeDrawingNumber } from "@/lib/affaires/intake-plan-revisions";
import { PLAN_EXPORT_SOURCES, type PlanExportOrigin } from "@/lib/affaires/plan-export-origin";

function OriginFields({ origin, proof }: { origin: PlanExportOrigin; proof?: IntakePlanRevisionProof }) {
  const title = proof?.source === "title_block" ? proof.identity : null;
  const index = proof?.indexSource !== "filename" ? title?.revision : null;
  const conflict = (origin.sheetNumber && title?.number && intakeDrawingNumber(origin.sheetNumber) !== intakeDrawingNumber(title.number))
    || (origin.declaredRevision && index && origin.declaredRevision.toUpperCase() !== index.toUpperCase());
  return <>
    <p>Origine déclarée - {PLAN_EXPORT_SOURCES[origin.source]}</p>
    <p>{origin.relativePath}</p>
    {origin.sheetNumber && <p>Numéro de la liste - {origin.sheetNumber}</p>}
    {title?.number && <p>Numéro au cartouche - {title.number}</p>}
    {origin.daluxVersion && <p>Version Dalux - {origin.daluxVersion}</p>}
    {origin.declaredRevision && <p>Indice de la liste - {origin.declaredRevision}</p>}
    {origin.distinctByFolder && <p>Feuilles distinguées par dossier lors du dépôt.</p>}
    {index && <p>Indice au cartouche - {index}</p>}
    {conflict && <p className="text-warning">La liste et le cartouche divergent. Vérifiez le numéro de plan et l&apos;indice avant le métré.</p>}
  </>;
}

export function PlanExportProvenance({ projectId, documentId, origin, proof }: {
  projectId: string; documentId: string; origin?: PlanExportOrigin; proof?: IntakePlanRevisionProof;
}) {
  const [receipts, setReceipts] = useState<Awaited<ReturnType<typeof readPlanExportReceipts>> | null>(null);
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);
  function toggle() {
    if (receipts) { setReceipts(null); return; }
    setFailed(false);
    startTransition(async () => {
      try { setReceipts(await readPlanExportReceipts({ projectId, documentId })); }
      catch { setFailed(true); }
    });
  }
  return <div className="mt-1 break-all text-xs text-muted-foreground">
    {origin && <OriginFields origin={origin} proof={proof} />}
    <Button type="button" variant="link" size="xs" onClick={toggle} aria-expanded={receipts !== null} disabled={pending}>
      {pending ? "Lecture des dépôts…" : "Derniers dépôts identiques"}
    </Button>
    {failed && <p role="alert">Impossible de charger les dépôts. Réessayez.</p>}
    {receipts?.length === 0 && <p>Aucun autre dépôt de plan déclaré.</p>}
    {receipts && receipts.length > 0 && <ul aria-label="Les 20 derniers dépôts identiques" className="space-y-2">
      {receipts.map(receipt => <li key={receipt.id}><time dateTime={receipt.date}>{new Date(receipt.date).toLocaleString("fr-FR")}</time>
        <OriginFields origin={receipt.origin} proof={proof} /></li>)}
    </ul>}
  </div>;
}
