"use client";

import { inspectRevisionScale } from "@/app/dashboard/affaires/_actions/revision-scale";
import { useEffect, useState } from "react";
import Link from "next/link";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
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
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { countPageGeometry } from "@/lib/takeoff/count-marks-view";
import { PLAN_TRACE_READ_ONLY_LABELS } from "@/lib/takeoff/plan-traces/api-contracts";
import { handMeasureCommandPage } from "@/lib/takeoff/plan-traces/hand-measures";
import {
  HAND_TRACE_TRANSFER_SENTENCES,
  handTraceToTransferRow,
  projectHandTracesForRevision,
  type ProjectedHandTrace,
} from "@/lib/takeoff/plan-traces/revision-transfer";
import { createPlanTracesRevisionTransferClient } from "@/lib/takeoff/plan-traces/revision-transfer-client";
import type {
  PlanTraceRevisionTransferPreview,
  PlanTraceRevisionTransferTrace,
} from "@/lib/takeoff/plan-traces/revision-transfer-contracts";
import { formatPlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import {
  takeoffVectorReadingResponseSchema,
  type TakeoffVectorReadingResponse,
} from "@/lib/takeoff/vectors/read-contracts";
import { plural } from "@/lib/text/plural";
import { actionErrorMessage } from "@/lib/http/action-refusal";

export type TransferPageGeometry = {
  viewBox: readonly [number, number, number, number];
  rotation: 0 | 90 | 180 | 270;
  userUnit: number;
};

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
  targetGeometry?: TransferPageGeometry | null;
  impacts: readonly IntakePlanRevisionImpact[];
};

type PendingHandApply = {
  intentKey: string;
  traces: PlanTraceRevisionTransferTrace[];
};

type HandTraceTransferState = {
  preview: PlanTraceRevisionTransferPreview;
  projected: ProjectedHandTrace[];
  siteTarget: ImageSize | null;
  targetInspectStatus: "verified" | "format" | null;
  targetInspectSize: ImageSize | null;
  pendingApply: PendingHandApply | null;
  appliedMessage: string;
  errorMessage: string;
};

function buildPendingApply(projected: readonly ProjectedHandTrace[]): PendingHandApply | null {
  const traces: PlanTraceRevisionTransferTrace[] = [];
  for (const entry of projected) {
    if (entry.status !== "transferable" || !entry.projectedPoints) continue;
    traces.push({
      id: crypto.randomUUID(),
      itemId: entry.source.itemId,
      kind: entry.source.kind,
      origin: entry.source.origin,
      points: entry.projectedPoints,
    });
  }
  if (!traces.length) return null;
  return { intentKey: crypto.randomUUID(), traces };
}

function resolveTargetPageSize(
  preview: PlanTraceRevisionTransferPreview,
  targetGeometry: TransferPageGeometry | null | undefined,
  targetInspectSize?: ImageSize | null,
) {
  if (preview.target?.registeredGeometry) {
    return {
      width: preview.target.registeredGeometry.width,
      height: preview.target.registeredGeometry.height,
    };
  }
  if (targetGeometry) {
    const geom = countPageGeometry(targetGeometry);
    return { width: geom.width, height: geom.height };
  }
  if (targetInspectSize && targetInspectSize.width > 0 && targetInspectSize.height > 0) {
    return { width: targetInspectSize.width, height: targetInspectSize.height };
  }
  return null;
}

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
  const [sourceJobs, setSourceJobs] = useState<ReadonlyMap<string, string>>(new Map());
  const [record, setRecord] = useState<TransferRecord | null>(null),
    [busy, setBusy] = useState(false);
  const [applyBusy, setApplyBusy] = useState(false);
  const [message, setMessage] = useState(""),
    [file, setFile] = useState<File | null>(null);
  const [added, setAdded] = useState(false);
  const [hasHandTraces, setHasHandTraces] = useState(false);
  const [handLoadError, setHandLoadError] = useState("");
  const [handState, setHandState] = useState<HandTraceTransferState | null>(null);
  const { text: uiText } = useUiLanguage();

  const { projectId, previousId, currentId, previousPage, currentPage, oldHash, newHash } = context;

  const isReference = (i: IntakePlanRevisionImpact) =>
    i.documentId === previousId &&
    (i.page === previousPage ||
      i.contributions?.some((entry) => entry.page === previousPage));
  const hasVectorImpacts = context.impacts.some(isReference);

  // When no vector impact exists on this page, probe once whether Indice A has manual hand traces.
  useEffect(() => {
    if (hasVectorImpacts || !oldHash || !newHash) {
      setHasHandTraces(false);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setHasHandTraces(false);
    void (async () => {
      try {
        const [resolvedOldHash, resolvedNewHash] = await Promise.all([oldHash(), newHash()]);
        if (cancelled || !resolvedOldHash || !resolvedNewHash) return;
        const preview = await createPlanTracesRevisionTransferClient(projectId).preview(
          {
            sourceSha256: resolvedOldHash,
            sourcePage: previousPage,
            targetSha256: resolvedNewHash,
            targetPage: currentPage,
            sourceDocumentId: previousId,
            targetDocumentId: currentId,
          },
          controller.signal,
        );
        if (!cancelled) {
          setHasHandTraces(preview.sourceTraces.length > 0);
        }
      } catch {
        // Ignore probe failures when no vector impacts exist.
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [hasVectorImpacts, projectId, previousId, currentId, previousPage, currentPage, oldHash, newHash]);

  if (!hasVectorImpacts && !hasHandTraces) return null;

  function projectPreview(
    preview: PlanTraceRevisionTransferPreview,
    siteTarget: ImageSize | null,
    targetInspectStatus: "verified" | "format" | null,
    targetInspectSize: ImageSize | null,
    changed: ReturnType<typeof changedRegion>,
  ) {
    return projectHandTracesForRevision({
      traces: preview.sourceTraces,
      source,
      target,
      raster,
      registration,
      changed,
      siteTarget,
      targetPageSize: resolveTargetPageSize(preview, context.targetGeometry, targetInspectSize),
      targetScale: preview.target?.scale ?? null,
      targetHandScale: preview.target?.handScale ?? null,
      enforceTargetTraceScale: Boolean(preview.target),
      targetInspectStatus,
      existingTargetTraces: preview.target?.existingTraces ?? [],
      sentItemIds: preview.target?.sentItemIds ?? [],
    });
  }

  async function prepare() {
    setBusy(true);
    setMessage("");
    try {
      const [oldHash, newHash] = await Promise.all([context.oldHash?.(), context.newHash?.()]);
      if (!oldHash || !newHash) throw new Error("Les empreintes des deux plans sont nécessaires au report.");
      const handClient = createPlanTracesRevisionTransferClient(context.projectId);
      const [current, scaleResult, handResult] = await Promise.all([
        readAffaireDossier(context.projectId),
        inspectRevisionScale({
          projectId: context.projectId,
          documentId: context.currentId,
          page: context.currentPage,
          hash: newHash,
        }),
        handClient
          .preview({
            sourceSha256: oldHash,
            sourcePage: context.previousPage,
            targetSha256: newHash,
            targetPage: context.currentPage,
            sourceDocumentId: context.previousId,
            targetDocumentId: context.currentId,
          })
          .then((data) => ({ ok: true as const, data }))
          .catch((error: unknown) => ({ ok: false as const, error })),
      ]);

      const impacts =
        current.workspace.documents
          .find((doc) => doc.documentId === context.currentId)
          ?.planRevisionImpacts?.filter(isReference) ?? [];
      const handPreview = handResult.ok ? handResult.data : null;

      if (!impacts.length && !handPreview?.sourceTraces.length) {
        if (!handResult.ok && handResult.error instanceof Error) {
          throw handResult.error;
        }
        throw new Error("Aucune contribution géométrique retenue.");
      }

      const targetScale = scaleResult.ok ? scaleResult.data : null;
      const targetInspectStatus = targetScale?.scaleStatus ?? null;
      const targetInspectSize =
        targetScale && targetScale.width > 0 && targetScale.height > 0
          ? { width: targetScale.width, height: targetScale.height }
          : null;
      const siteTarget = targetScale?.denominator
        ? {
            width: pointsToMetres(targetScale.width, targetScale.denominator),
            height: pointsToMetres(targetScale.height, targetScale.denominator),
          }
        : null;
      const changed = changedRegion(raster),
        jobs = new Map<string, TakeoffVectorReadingResponse | null>();
      const vectorRows: TransferRow[] = [];
      for (const impact of impacts) {
        const base = { itemId: impact.itemId, answerId: impact.answerId, label: impact.label };
        const items = impact.contributions?.filter((c) => c.page === context.previousPage) ?? [];
        if (!items.length)
          vectorRows.push({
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
        const pages = jobs
          .get(impact.jobId)
          ?.pages.filter(
            (p) =>
              p.source_page === context.previousPage &&
              p.plan_file_id === impact.planFileId &&
              p.source_sha256 === oldHash,
          );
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
            vectorRows.push({ ...previous, shape: null, review: "Géométrie, source ou échelle à vérifier." });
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
          if (!matching.test(entry.unit ?? "") || !matchesRevisionQuantity(entry, measured)) {
            result.review = "La quantité retenue diffère de la géométrie mesurée.";
          }
          if (!siteTarget || !preservesPhysicalScale(source, target, frame, siteTarget, registration))
            result.review = "L’échelle physique du nouvel indice reste à vérifier.";
          vectorRows.push({ ...previous, ...result });
        }
      }

      let handRows: TransferRow[] = [];
      if (!handResult.ok) {
        setHandState(null);
        setHandLoadError(
          handResult.error instanceof Error
            ? `Les tracés à la main n’ont pas pu être chargés : ${handResult.error.message}`
            : "Les tracés à la main n’ont pas pu être chargés.",
        );
      } else if (handPreview && handPreview.sourceTraces.length > 0) {
        setHandLoadError("");
        const projected = projectPreview(
          handPreview,
          siteTarget,
          targetInspectStatus,
          targetInspectSize,
          changed,
        );
        handRows = projected.map(handTraceToTransferRow);
        setHandState({
          preview: handPreview,
          projected,
          siteTarget,
          targetInspectStatus,
          targetInspectSize,
          pendingApply: buildPendingApply(projected),
          appliedMessage: "",
          errorMessage: "",
        });
      } else {
        setHandLoadError("");
        setHandState(null);
      }

      setFile(null);
      setAdded(false);
      setSourceJobs(new Map(impacts.map(impact => [impact.answerId, impact.jobId])));
      setRecord({
        schema: 1,
        source: { documentId: context.previousId, page: context.previousPage, sha256: oldHash },
        target: { documentId: context.currentId, page: context.currentPage, sha256: newHash },
        alignment: registration,
        comparison_px: [raster.width, raster.height],
        rows: [...vectorRows, ...handRows],
      });
    } catch (e) {
      setMessage(actionErrorMessage(e, "Report indisponible."));
    } finally {
      setBusy(false);
    }
  }

  async function refreshHandPreview(
    currentHand: HandTraceTransferState,
    feedback: { appliedMessage?: string; errorMessage?: string },
  ) {
    const handClient = createPlanTracesRevisionTransferClient(context.projectId);
    const refreshed = await handClient.preview({
      sourceSha256: currentHand.preview.sourceSha256,
      sourcePage: currentHand.preview.sourcePage,
      targetSha256: currentHand.preview.targetSha256,
      targetPage: currentHand.preview.targetPage,
      sourceDocumentId: context.previousId,
      targetDocumentId: context.currentId,
    });
    const projected = projectPreview(
      refreshed,
      currentHand.siteTarget,
      currentHand.targetInspectStatus,
      currentHand.targetInspectSize,
      changedRegion(raster),
    );
    const handRows = projected.map(handTraceToTransferRow);
    setHandState({
      preview: refreshed,
      projected,
      siteTarget: currentHand.siteTarget,
      targetInspectStatus: currentHand.targetInspectStatus,
      targetInspectSize: currentHand.targetInspectSize,
      pendingApply: buildPendingApply(projected),
      appliedMessage: feedback.appliedMessage ?? "",
      errorMessage: feedback.errorMessage ?? "",
    });
    setFile(null);
    setRecord((prev) =>
      prev
        ? {
            ...prev,
            rows: [...prev.rows.filter((row) => row.sourceKind !== "hand_trace"), ...handRows],
          }
        : prev,
    );
  }

  const targetCommandPage = handState?.preview.target
    ? handMeasureCommandPage({
        plan: {
          logicalId: handState.preview.target.planLogicalId,
          planFileId: handState.preview.target.planFileId,
          generation: handState.preview.target.planGeneration,
          contentSha256: handState.preview.target.planContentSha256,
        },
        page: handState.preview.target.page,
        registered: handState.preview.target.registeredGeometry,
        frameGeometry: context.targetGeometry ?? null,
      })
    : null;

  async function applyHandTraces() {
    if (!handState || !handState.preview.target || !handState.pendingApply || !targetCommandPage) return;
    setApplyBusy(true);
    setHandState((prev) => (prev ? { ...prev, appliedMessage: "", errorMessage: "" } : prev));
    try {
      const handClient = createPlanTracesRevisionTransferClient(context.projectId);
      const result = await handClient.apply({
        intentKey: handState.pendingApply.intentKey,
        target: targetCommandPage,
        seenRevision: handState.preview.target.seenRevision,
        traces: handState.pendingApply.traces,
      });

      if (result.outcome === "stale") {
        const staleMessage =
          result.appliedCount > 0
            ? `${plural(result.appliedCount, "tracé reporté", "tracés reportés")}, puis les tracés du nouvel indice ont changé : la liste a été actualisée, vérifiez avant de continuer.`
            : "Les tracés du nouvel indice ont changé : la liste a été actualisée, vérifiez avant de reporter.";
        await refreshHandPreview(handState, { errorMessage: staleMessage });
        return;
      }

      const appliedText = `${plural(result.appliedCount, "tracé reporté", "tracés reportés")} sur le nouvel indice.`;
      try {
        await refreshHandPreview(handState, { appliedMessage: appliedText });
      } catch {
        setHandState((prev) => {
          if (!prev) return prev;
          const updatedProjected = prev.projected.map((entry) =>
            entry.status === "transferable"
              ? {
                  ...entry,
                  status: "already_present" as const,
                  statusReason: HAND_TRACE_TRANSFER_SENTENCES.alreadyPresent,
                }
              : entry,
          );
          return {
            ...prev,
            projected: updatedProjected,
            pendingApply: null,
            appliedMessage: appliedText,
            errorMessage: "",
          };
        });
      }
    } catch (e) {
      const errorText =
        e instanceof Error ? e.message : "Impossible de reporter les tracés à la main sur le nouvel indice.";
      const deterministicRefusal = isTakeoffApiError(e) && (e.status === 400 || e.status === 409);
      if (deterministicRefusal) {
        try {
          await refreshHandPreview(handState, { errorMessage: errorText });
          return;
        } catch {
          // Fall through to keep the refusal visible if reload also fails.
        }
      }
      // Keep `pendingApply` untouched on retryable/network errors so retrying reuses intentKey and trace IDs.
      setHandState((prev) => (prev ? { ...prev, errorMessage: errorText } : prev));
    } finally {
      setApplyBusy(false);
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

  const vectorRows = record ? record.rows.filter((row) => row.sourceKind !== "hand_trace") : [];
  const projectedHand = handState?.projected ?? [];
  const transferableCount = projectedHand.filter((entry) => entry.status === "transferable").length;
  const reviewHandCount = projectedHand.filter((entry) => entry.status === "review").length;
  const alreadyPresentCount = projectedHand.filter((entry) => entry.status === "already_present").length;
  const frozenHandCount = projectedHand.filter((entry) => entry.status === "frozen").length;
  const targetSealed = handState?.preview.target ?? null;

  return (
    <section aria-label="Report du métré" className="space-y-2">
      {!record ? (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void prepare()}>
          Confirmer le calage et préparer le report du métré
        </Button>
      ) : (
        <>
          {vectorRows.length > 0 && (
            <>
              <p>
                {vectorRows.filter((r) => !r.review).length} contribution(s) reportée(s) ·{" "}
                {vectorRows.filter((r) => r.review).length} à revoir à la résolution comparée.
              </p>
              <ul>
                {vectorRows.map((r, i) => (
                  <li key={i}>
                    <Link prefetch={false} className="underline underline-offset-2" href={takeoffItemDetailHref({ projectId, itemId: r.itemId,
                      answerId: r.answerId, jobId: sourceJobs.get(r.answerId), planKey: previousId, page: previousPage }) + "#poste-detail-preuve"}>{r.label} · {r.quantity} {r.unit} · {r.review ? uiText(r.review) : uiText("Tracé reporté")}</Link>
                  </li>
                ))}
              </ul>
            </>
          )}
          {handLoadError && <p role="alert">{handLoadError}</p>}
          {handState && projectedHand.length > 0 && (
            <div className="space-y-2 rounded border border-border/60 p-4">
              <h3 className="text-sm font-medium">Tracés à la main</h3>
              <p>
                {transferableCount} tracé(s) intact(s) reportable(s) · {reviewHandCount} à re-mesurer
                {alreadyPresentCount > 0 ? ` · ${alreadyPresentCount} déjà présent(s)` : ""}
                {frozenHandCount > 0 ? ` · ${frozenHandCount} figé(s)` : ""}
              </p>
              <ul>
                {projectedHand.map((entry) => (
                  <li key={entry.source.id}>
                    <Link prefetch={false} className="underline underline-offset-2" aria-label={`Ouvrir le poste ${entry.source.itemLabel}`}
                      href={takeoffItemDetailHref({ projectId, itemId: entry.source.itemId })}>{entry.source.itemLabel} · {entry.source.kind === "length" ? "Longueur" : "Surface"} ·{" "}
                    {formatPlanTraceValue(entry.source.value)} · {entry.statusReason}</Link>
                    {entry.status === "already_present" && entry.review ? ` (${entry.review})` : ""}
                  </li>
                ))}
              </ul>
              {!targetSealed ? (
                <p role="status">
                  Le nouvel indice n’a pas encore été lu dans le métré : la copie PDF inclut les tracés projetés, et le
                  report direct dans l’outil sera disponible après une lecture du nouvel indice.
                </p>
              ) : !targetSealed.edit.allowed ? (
                <p role="status">
                  {targetSealed.edit.reason
                    ? PLAN_TRACE_READ_ONLY_LABELS[targetSealed.edit.reason]
                    : PLAN_TRACE_READ_ONLY_LABELS.forbidden}
                </p>
              ) : transferableCount > 0 ? (
                <div className="space-y-1">
                  <Button
                    size="sm"
                    disabled={busy || applyBusy || !targetCommandPage || !handState.pendingApply}
                    onClick={() => void applyHandTraces()}
                  >
                    {transferableCount === 1
                      ? "Reporter le tracé intact sur le nouvel indice"
                      : `Reporter les ${transferableCount} tracés intacts sur le nouvel indice`}
                  </Button>
                  {!targetCommandPage && (
                    <p role="status">
                      La géométrie de la page du nouvel indice est nécessaire pour reporter directement les tracés.
                    </p>
                  )}
                </div>
              ) : null}
              {handState.appliedMessage && <p role="status">{handState.appliedMessage}</p>}
              {handState.errorMessage && <p role="alert">{handState.errorMessage}</p>}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy || applyBusy} onClick={() => void save(false)}>
              Télécharger le plan avec les métrés
            </Button>
            {context.canManage && (
              <Button size="sm" disabled={busy || applyBusy || added} onClick={() => void save(true)}>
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
