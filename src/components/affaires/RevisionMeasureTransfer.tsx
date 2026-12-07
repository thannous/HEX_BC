"use client";

import { inspectRevisionScale } from "@/app/dashboard/affaires/_actions/revision-scale";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { readAffaireDossier } from "./useAffaireDossier";
import { useUiLanguage } from "@/components/i18n/ui-copy";
import { addFileToDossier } from "@/lib/affaires/intake-upload-client";
import type { IntakePlanRevisionImpact } from "@/lib/affaires/intake-plan-revisions";
import type { ImageSize } from "@/lib/affaires/plan-revision-overlay";
import {
  changedRegion,
  preservesPhysicalScale,
  projectRevisionShape,
  revisionGeometryPage,
  matchesRevisionQuantity,
  type RevisionRaster,
  type TransferRecord,
  type TransferRow,
} from "@/lib/affaires/revision-transfer";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import { downloadBlob } from "@/lib/browser-download";
import type { Affine } from "@/lib/cad/geometry";
import { mapShape, measuredShape, usablePageFrame } from "@/lib/takeoff/measurement-shapes";
import {
  takeoffVectorReadingResponseSchema,
  type TakeoffVectorReadingResponse,
} from "@/lib/takeoff/vectors/read-contracts";

export type TransferContext = {
  canManage: boolean;
  projectId: string;
  previousId: string;
  currentId: string;
  currentUrl: string;
  name: string;
  previousPage: number;
  currentPage: number;
  oldHash?: () => Promise<string>;
  newHash?: () => Promise<string>;
  impacts: readonly IntakePlanRevisionImpact[];
};

export function RevisionMeasureTransfer({
  context,
  raster,
  registration,
  source,
  target,
}: {
  context: TransferContext;
  raster: RevisionRaster;
  registration: Affine;
  source: ImageSize;
  target: ImageSize;
}) {
  const [record, setRecord] = useState<TransferRecord | null>(null),
    [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(""),
    [file, setFile] = useState<File | null>(null);
  const [added, setAdded] = useState(false);
  const { text: uiText } = useUiLanguage();
  const isReference = (i: IntakePlanRevisionImpact) =>
      i.documentId === context.previousId &&
      (i.page === context.previousPage ||
        i.contributions?.some((entry) => entry.page === context.previousPage));
  if (!context.impacts.some(isReference)) return null;
  async function prepare() {
    setBusy(true);
    setMessage("");
    try {
      const [oldHash, newHash] = await Promise.all([context.oldHash?.(), context.newHash?.()]);
      if (!oldHash || !newHash) throw new Error("Les empreintes des deux plans sont nécessaires au report.");
      const [current, scaleResult] = await Promise.all([readAffaireDossier(context.projectId), inspectRevisionScale({
        projectId: context.projectId,
        documentId: context.currentId,
        page: context.currentPage,
        hash: newHash,
      })]);
      const impacts = current.workspace.documents.find((doc) => doc.documentId === context.currentId)
        ?.planRevisionImpacts?.filter(isReference);
      if (!impacts?.length) throw new Error("Aucune contribution géométrique retenue.");
      const targetScale = scaleResult.ok ? scaleResult.data : null;
      const siteTarget = targetScale?.denominator
        ? {
            width: pointsToMetres(targetScale.width, targetScale.denominator),
            height: pointsToMetres(targetScale.height, targetScale.denominator),
          }
        : null;
      const changed = changedRegion(raster),
        jobs = new Map<string, TakeoffVectorReadingResponse | null>();
      const rows: TransferRow[] = [];
      for (const impact of impacts) {
        const base = { itemId: impact.itemId, answerId: impact.answerId, label: impact.label };
        const items = impact.contributions?.filter((c) => c.page === context.previousPage) ?? [];
        if (!items.length)
          rows.push({
            ...base,
            quantity: null,
            unit: null,
            geometryId: null,
            shape: null,
            review: "Aucune contribution géométrique retenue.",
          });
        if (!jobs.has(impact.jobId) && items.some((item) => item.geometryId)) {
          const response = await fetch(`/api/takeoff/jobs/${encodeURIComponent(impact.jobId)}/vector-pages`, {
            cache: "no-store",
          });
          jobs.set(
            impact.jobId,
            response.ok ? takeoffVectorReadingResponseSchema.parse((await response.json()).data) : null,
          );
        }
        const pages = jobs.get(impact.jobId)?.pages.filter((p) =>
          p.source_page === context.previousPage && p.plan_file_id === impact.planFileId && p.source_sha256 === oldHash);
        for (const entry of items) {
          const page = revisionGeometryPage(pages ?? [], entry);
          const frame = page && usablePageFrame(page);
          const item = page?.items.find((i) => i.takeoff_item_id === entry.geometryId);
          const shape = item && measuredShape(item);
          const previous = {
            ...base,
            geometryId: entry.geometryId,
            quantity: entry.quantity,
            unit: entry.unit,
          };
          if (!frame || !shape || !item) {
            rows.push({ ...previous, shape: null, review: "Géométrie, source ou échelle à vérifier." });
            continue;
          }
          const area = item.geometry.kind === "surface";
          const measured = area
            ? (item.surface_deductions?.net_m2 ?? item.geometry.area_m2)
            : item.geometry.length_m;
          const matching = area ? /^(?:m²|m2)$/i : /^(?:m|ml)$/i;
          const result = projectRevisionShape(
            mapShape(shape, ([x, y]) => [x / frame.width, y / frame.height]),
            source,
            target,
            raster,
            registration,
            changed,
          );
          if (
            !matching.test(entry.unit ?? "") ||
            !matchesRevisionQuantity(entry, measured)
          ) {
            result.review = "La quantité retenue diffère de la géométrie mesurée.";
          }
          if (!siteTarget || !preservesPhysicalScale(source, target, frame, siteTarget, registration))
            result.review = "L’échelle physique du nouvel indice reste à vérifier.";
          rows.push({ ...previous, ...result });
        }
      }
      setRecord({
        schema: 1,
        source: { documentId: context.previousId, page: context.previousPage, sha256: oldHash },
        target: { documentId: context.currentId, page: context.currentPage, sha256: newHash },
        alignment: registration,
        comparison_px: [raster.width, raster.height],
        rows,
      });
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Report indisponible.");
    } finally {
      setBusy(false);
    }
  }
  async function save(dossier: boolean) {
    if (!record) return;
    setBusy(true);
    setMessage("");
    try {
      let output = file;
      if (!output) {
        const response = await fetch(context.currentUrl, { cache: "no-store" });
        if (!response.ok) throw new Error("Impossible de relire le nouvel indice.");
        const bytes = await response.arrayBuffer();
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (v) =>
          v.toString(16).padStart(2, "0"),
        ).join("");
        if (hash !== record.target.sha256) throw new Error("Le document a changé depuis la comparaison.");
        const { makeRevisionTransferPdf } = await import("@/lib/affaires/revision-transfer-pdf");
        const pdf = await makeRevisionTransferPdf(new Uint8Array(bytes), record);
        output = new File(
          [pdf as Uint8Array<ArrayBuffer>],
          "Report-metre-" + context.name.replace(/\.pdf$/i, "") + "-p" + context.currentPage + ".pdf",
          { type: "application/pdf" },
        );
        setFile(output);
      }
      if (!dossier) downloadBlob(output, output.name);
      else {
        const result = await addFileToDossier(context.projectId, output);
        if (!result.ok) throw new Error(result.message);
        setAdded(true);
        setMessage("Copie de travail ajoutée au dossier.");
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Enregistrement impossible.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Report du métré" className="space-y-2">
      {!record ? (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void prepare()}>
          Confirmer le calage et préparer le report du métré
        </Button>
      ) : (
        <>
          <p>
            {record.rows.filter((r) => !r.review).length} contribution(s) reportée(s) ·{" "}
            {record.rows.filter((r) => r.review).length} à revoir à la résolution comparée.
          </p>
          <ul>
            {record.rows.map((r, i) => (
              <li key={i}>
                {r.label} · {r.quantity} {r.unit} · {r.review ? uiText(r.review) : uiText("Tracé reporté")}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void save(false)}>
              Télécharger le plan avec les métrés
            </Button>
            {context.canManage && (
              <Button size="sm" disabled={busy || added} onClick={() => void save(true)}>
                Verser le report au dossier
              </Button>
            )}
          </div>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
