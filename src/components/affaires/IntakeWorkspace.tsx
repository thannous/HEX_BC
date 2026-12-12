"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

import type { AffaireIntakeWorkspace as WorkspaceData } from "@/lib/affaires/intake-workspace-server";
import type {
  AffaireIntakeBriefBlockKey,
} from "@/lib/affaires/intake";
import {
  AFFAIRE_INTAKE_BRIEF_BLOCK_LABELS,
  isAffaireIntakeDocumentNeedingReview,
  isAffaireIntakeDocumentAwaitingLaunch,
  isAffaireIntakeDocumentProcessing,
} from "@/lib/affaires/intake";
import { Badge } from "@/components/ui/badge";
import { dossierLabels, savedCategory, type DossierCategory } from "@/lib/affaires/document-triage";
import {
  COCKPIT_OPEN_SURFACE_EVENT,
  type CockpitOpenSurfaceEventDetail,
} from "@/lib/cockpit/events";
import { IntakeDropzone } from "./IntakeDropzone";
import type { IntakeUploadEvent } from "./IntakeUploadFeedback";
import { IntakeDocumentCard } from "./IntakeDocumentCard";
import type { IntakeDocumentData } from "./IntakeDocumentCard";
import { IntakeCategoryCard, categorySort } from "./IntakeCategoryCard";
import { IntakeDocumentTable } from "./IntakeDocumentTable";
import { GoogleDriveImport } from "./GoogleDriveImport";
import { IntakeMissingPieces } from "./IntakeMissingPieces";
import { useDossierPoll } from "./useAffaireDossier";
import { CircleAlertIcon, CircleCheckBigIcon, FunnelIcon, PlusIcon, } from "lucide-react";

type IntakeWorkspaceProps = {
  projectId: string;
  workspace: WorkspaceData | null;
  dpgfAlreadyImported?: boolean;
  plansSynced?: boolean;
  entryMode?: boolean;
  onViewDocuments?: () => void;
  hideAddFilesAction?: boolean;
  hideMissingPiecesAction?: boolean;
  onUploadEvent?: (event: IntakeUploadEvent) => void;
  // Reads the dossier again (useAffaireDossier) without refreshing the router (TI-722).
  onReload: () => Promise<void>;
};

const FILTER_PARAM = "intakeFilter";
const FOCUS_DOCUMENT_PARAM = "intakeDocument";
const FOCUS_BRIEF_BLOCK_PARAM = "briefBlock";
const FOCUS_BRIEF_ENTRY_PARAM = "briefEntry";
const FILTER_A_REVOIR = "a_revoir";
const AUTO_REFRESH_INTERVAL_MS = 4_000;
const AUTO_REFRESH_MAX_MS = 60_000;
const UPLOAD_REFRESH_INTERVAL_MS = 2_000;
const UPLOAD_REFRESH_MAX_ATTEMPTS = 15;

function parseBriefBlockSearchParam(
  value: string | null
): AffaireIntakeBriefBlockKey | null {
  if (!value) {
    return null;
  }

  return value in AFFAIRE_INTAKE_BRIEF_BLOCK_LABELS
    ? (value as AffaireIntakeBriefBlockKey)
    : null;
}

function parseBriefEntrySearchParam(value: string | null): number | null {
  if (!value) {
    return null;
  }

  const parsedValue = Number.parseInt(value, 10);
  return Number.isInteger(parsedValue) && parsedValue >= 0 ? parsedValue : null;
}

function getFocusedBriefExcerpt(
  briefDraft: WorkspaceData["briefDraft"] | null | undefined,
  blockKey: AffaireIntakeBriefBlockKey | null,
  entryIndex: number | null
) {
  if (!briefDraft || !blockKey) {
    return null;
  }

  switch (blockKey) {
    case "summary":
      return briefDraft.summary;
    case "project_object":
      return briefDraft.projectObject;
    case "scope":
      return entryIndex !== null ? briefDraft.scope[entryIndex] ?? null : null;
    case "lots":
      return entryIndex !== null ? briefDraft.lots[entryIndex] ?? null : null;
    case "received_pieces":
      return entryIndex !== null ? briefDraft.receivedPieces[entryIndex] ?? null : null;
    case "assumptions":
      return entryIndex !== null ? briefDraft.assumptions[entryIndex] ?? null : null;
    case "vigilance_points":
      return entryIndex !== null ? briefDraft.vigilancePoints[entryIndex] ?? null : null;
    case "missing_elements":
      return entryIndex !== null ? briefDraft.missingElements[entryIndex] ?? null : null;
    default:
      return null;
  }
}

export function IntakeWorkspace({
  projectId,
  workspace,
  dpgfAlreadyImported,
  plansSynced,
  entryMode = false,
  onViewDocuments,
  hideAddFilesAction = false,
  hideMissingPiecesAction = false,
  onUploadEvent,
  onReload,
}: IntakeWorkspaceProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [showDropzone, setShowDropzone] = useState(!workspace?.uploadId);
  const [announcement, setAnnouncement] = useState("");
  const [activeFilter, setActiveFilter] = useState<string | null>(
    searchParams.get(FILTER_PARAM)
  );
  const [focusDocumentId, setFocusDocumentId] = useState<string | null>(
    searchParams.get(FOCUS_DOCUMENT_PARAM)
  );
  const [focusBriefBlock, setFocusBriefBlock] = useState<AffaireIntakeBriefBlockKey | null>(
    parseBriefBlockSearchParam(searchParams.get(FOCUS_BRIEF_BLOCK_PARAM))
  );
  const [focusBriefEntry, setFocusBriefEntry] = useState<number | null>(
    parseBriefEntrySearchParam(searchParams.get(FOCUS_BRIEF_ENTRY_PARAM))
  );
  const [pendingUploadId, setPendingUploadId] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement>(null);

  const isFilterActive = activeFilter === FILTER_A_REVOIR;

  const handleUploadComplete = useCallback((uploadId: string) => {
    setShowDropzone(false);
    setPendingUploadId(uploadId);
    setAnnouncement("Pièces reçues. Actualisation du dossier…");
    void onReload();
  }, [onReload]);

  const handleReclassified = useCallback(() => {
    void onReload();
  }, [onReload]);

  const lastScrolledFocusKeyRef = useRef<string | null>(null);
  const hasProcessingDocs = workspace?.documents.some(isAffaireIntakeDocumentProcessing) ?? false;

  useEffect(() => {
    setActiveFilter(searchParams.get(FILTER_PARAM));
    setFocusDocumentId(searchParams.get(FOCUS_DOCUMENT_PARAM));
    setFocusBriefBlock(
      parseBriefBlockSearchParam(searchParams.get(FOCUS_BRIEF_BLOCK_PARAM))
    );
    setFocusBriefEntry(
      parseBriefEntrySearchParam(searchParams.get(FOCUS_BRIEF_ENTRY_PARAM))
    );
  }, [searchParams]);

  useEffect(() => {
    if (!focusDocumentId) {
      lastScrolledFocusKeyRef.current = null;
      return;
    }

    const focusKey = `${focusDocumentId}:${focusBriefBlock ?? ""}:${focusBriefEntry ?? ""}`;
    if (lastScrolledFocusKeyRef.current === focusKey) {
      return;
    }

    const hasMatchingDocument = (workspace?.documents ?? []).some(
      (document) => document.documentId === focusDocumentId
    );

    if (!hasMatchingDocument) {
      return;
    }

    const highlightDocument = () => {
      const documentNode = document.querySelector<HTMLElement>(
        `[data-document-id="${focusDocumentId}"]`
      );

      if (!documentNode) {
        return false;
      }

      documentNode.scrollIntoView({ behavior: "auto", block: "center" });
      lastScrolledFocusKeyRef.current = focusKey;
      setAnnouncement("Pièce source ouverte dans le dossier.");
      return true;
    };

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const rafId = requestAnimationFrame(() => {
      if (highlightDocument()) {
        return;
      }

      timeoutId = setTimeout(() => {
        highlightDocument();
      }, 120);
    });

    return () => {
      cancelAnimationFrame(rafId);
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    };
  }, [focusBriefBlock, focusBriefEntry, focusDocumentId, workspace?.documents]);

  // Follows the classification, then the upload, through reads of the dossier.
  const classification = useDossierPoll(hasProcessingDocs || (workspace?.pendingUploadIds?.length ?? 0) > 0, onReload,
    { intervalMs: AUTO_REFRESH_INTERVAL_MS, maxMs: AUTO_REFRESH_MAX_MS });
  useEffect(() => {
    if (classification.expired) setAnnouncement("La classification prend plus de temps que prévu. Rafraichissez la page manuellement.");
  }, [classification.expired]);

  const upload = useDossierPoll(pendingUploadId !== null && workspace?.uploadId !== pendingUploadId, onReload, {
    intervalMs: UPLOAD_REFRESH_INTERVAL_MS, maxMs: UPLOAD_REFRESH_INTERVAL_MS * UPLOAD_REFRESH_MAX_ATTEMPTS,
  });
  useEffect(() => {
    if (!pendingUploadId) {
      return;
    }

    if (workspace?.uploadId === pendingUploadId) {
      setPendingUploadId(null);
      setAnnouncement("");
      return;
    }

    if (upload.expired) {
      setPendingUploadId(null);
      setAnnouncement(
        "L'upload est terminé mais le workspace n'est pas encore à jour. Rafraîchissez la page si nécessaire."
      );
    }
  }, [pendingUploadId, upload.expired, workspace?.uploadId]);

  useEffect(() => {
    const handleOpenSurface = (event: Event) => {
      const detail = (event as CustomEvent<CockpitOpenSurfaceEventDetail>).detail;
      if (!detail || detail.projectId !== projectId || detail.surfaceId !== "intake-upload") {
        return;
      }

      setShowDropzone(true);
      requestAnimationFrame(() => {
        const trigger = document.querySelector<HTMLElement>(
          `[data-intake-dropzone-trigger="${projectId}"]`,
        );
        if (detail.triggerFilePicker) {
          trigger?.click();
          return;
        }
        trigger?.focus();
      });
    };

    document.addEventListener(COCKPIT_OPEN_SURFACE_EVENT, handleOpenSurface);
    return () =>
      document.removeEventListener(COCKPIT_OPEN_SURFACE_EVENT, handleOpenSurface);
  }, [projectId]);

  const documents = useMemo(() => workspace?.documents ?? [], [workspace?.documents]);
  const needsReviewCount = documents.filter(isAffaireIntakeDocumentNeedingReview).length;
  const waitingCount = documents.filter(isAffaireIntakeDocumentAwaitingLaunch).length;
  const processingCount = documents.filter(isAffaireIntakeDocumentProcessing).length;
  const hasDocuments = documents.length > 0;

  const reviewDocs = useMemo(() => documents.filter(isAffaireIntakeDocumentNeedingReview), [documents]);
  const classifiedDocs = useMemo(
    () => documents.filter((d) => !isAffaireIntakeDocumentAwaitingLaunch(d) && !isAffaireIntakeDocumentProcessing(d) && !isAffaireIntakeDocumentNeedingReview(d)),
    [documents]
  );
  const classifiedCount = classifiedDocs.length;

  const docsByCategory = useMemo(() => {
    const grouped = new Map<DossierCategory, IntakeDocumentData[]>();
    for (const doc of classifiedDocs) {
      const category = savedCategory(doc);
      const list = grouped.get(category) ?? [];
      list.push(doc);
      grouped.set(category, list);
    }
    return grouped;
  }, [classifiedDocs]);

  const sortedCategories = useMemo(
    () => [...docsByCategory.keys()].sort(categorySort),
    [docsByCategory],
  );

  const filteredDocuments = isFilterActive ? reviewDocs : documents;
  const focusedDocument =
    focusDocumentId !== null
      ? documents.find((document) => document.documentId === focusDocumentId) ?? null
      : null;

  const hasCriticalMissing = workspace?.missingPieces.some((p) => p.severity === "critical") ?? false;

  const { classifiedPct, reviewPct, processingPct } = useMemo(() => {
    const total = documents.length;
    if (total === 0) return { classifiedPct: 0, reviewPct: 0, processingPct: 0 };
    return {
      classifiedPct: (classifiedCount / total) * 100,
      reviewPct: (needsReviewCount / total) * 100,
      processingPct: (processingCount / total) * 100,
    };
  }, [documents.length, classifiedCount, needsReviewCount, processingCount]);

  const triageComplete = hasDocuments && waitingCount === 0 && processingCount === 0 && needsReviewCount === 0 && !hasCriticalMissing;

  const toggleFilter = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());

    if (activeFilter === FILTER_A_REVOIR) {
      params.delete(FILTER_PARAM);
      setActiveFilter(null);
    } else {
      params.set(FILTER_PARAM, FILTER_A_REVOIR);
      setActiveFilter(FILTER_A_REVOIR);
    }

    const query = params.toString();
    const nextUrl = query ? `${pathname}?${query}` : pathname;

    window.history.replaceState(window.history.state, "", nextUrl);
  }, [activeFilter, pathname, searchParams]);

  const progressLegend = useMemo(() => {
    const parts: string[] = [];
    if (classifiedCount > 0) parts.push(`${classifiedCount} valide${classifiedCount > 1 ? "s" : ""}`);
    if (needsReviewCount > 0) parts.push(`${needsReviewCount} à confirmer`);
    if (waitingCount > 0) parts.push(`${waitingCount} en attente de lancement`);
    if (processingCount > 0) parts.push(`${processingCount} en cours`);
    return parts.join(", ");
  }, [classifiedCount, needsReviewCount, processingCount, waitingCount]);

  const shouldRenderEntryShell = entryMode && !hasDocuments;
  // Same condition as the flow panel's empty upload card, which then offers Google Drive itself.
  const driveOfferedByFlowPanel =
    !hasDocuments && (workspace?.missingPieces.length ?? 0) === 0;
  const focusBannerTitle = focusBriefBlock
    ? AFFAIRE_INTAKE_BRIEF_BLOCK_LABELS[focusBriefBlock]
    : null;
  const focusBannerEntryLabel =
    focusBriefBlock &&
    focusBriefBlock !== "summary" &&
    focusBriefBlock !== "project_object" &&
    focusBriefEntry !== null
      ? `Élément ${focusBriefEntry + 1}`
      : null;
  const focusBannerExcerpt = getFocusedBriefExcerpt(
    workspace?.briefDraft,
    focusBriefBlock,
    focusBriefEntry
  );
  const focusBannerCategory = focusedDocument
    ? dossierLabels[savedCategory(focusedDocument)]
    : null;

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      className={
        shouldRenderEntryShell
          ? "animate-fade-in outline-none"
          : "rounded-card border border-border bg-surface shadow-card p-card animate-fade-in outline-none"
      }
      aria-label="Intake dossier affaire"
    >
      {shouldRenderEntryShell ? null : (
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Dossier de consultation
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {hasDocuments
                ? `${documents.length} document${documents.length > 1 ? "s" : ""} — classés automatiquement`
                : "Déposez vos pièces (CCTP, DPGF, plans, courriers) pour lancer l'analyse"}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {needsReviewCount > 0 && (
              <button
                type="button"
                onClick={toggleFilter}
                className={`inline-flex items-center gap-2 rounded-control px-2 py-1 text-xs font-medium transition-colors ${
                  isFilterActive
                    ? "bg-warning-subtle text-warning ring-1 ring-warning/30"
                    : "text-muted-foreground hover:bg-muted"
                }`}
                aria-pressed={isFilterActive}
              >
                <FunnelIcon aria-hidden="true" size={12} />
                À revoir ({needsReviewCount})
              </button>
            )}

            {hasDocuments && !hideAddFilesAction && (
              <button
                type="button"
                onClick={() => setShowDropzone((v) => !v)}
                className="inline-flex items-center gap-2 rounded-control px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/5"
              >
                <PlusIcon aria-hidden="true" size={12} />
                {showDropzone ? "Masquer" : "Ajouter des fichiers"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* The dialog keeps its tree position when the first copies end the entry shell. */}
      <div className={driveOfferedByFlowPanel ? undefined : "mb-4 flex flex-wrap items-center justify-between gap-4 rounded-card border border-border bg-surface-subtle px-4 pb-4 pt-1"}>
        {driveOfferedByFlowPanel ? null : <div className="pt-2"><p className="text-sm font-semibold text-foreground">Vos documents Drive, liés à l’affaire</p><p className="mt-1 text-xs text-muted-foreground">Le fichier reste dans Drive. Une copie de travail peut être conservée pour le métré ou l’import DPGF.</p></div>}
        <GoogleDriveImport key={projectId} onViewDocuments={onViewDocuments} projectId={projectId} onUploadComplete={handleUploadComplete} onRefresh={handleReclassified} showTrigger={!driveOfferedByFlowPanel} fallbackFocus={sectionRef} />
      </div>

      {hasDocuments && (
        <div className="mb-4">
          <div
            className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={classifiedCount}
            aria-valuemin={0}
            aria-valuemax={documents.length}
            aria-label={`Triage : ${progressLegend}`}
          >
            {classifiedPct > 0 && (
              <div
                className="h-full bg-success transition-all duration-500"
                style={{ width: `${classifiedPct}%` }}
              />
            )}
            {reviewPct > 0 && (
              <div
                className="h-full bg-warning transition-all duration-500"
                style={{ width: `${reviewPct}%` }}
              />
            )}
            {processingPct > 0 && (
              <div
                className="h-full bg-primary transition-all duration-500"
                style={{ width: `${processingPct}%` }}
              />
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">{progressLegend}</p>
        </div>
      )}

      {(showDropzone || !hasDocuments) && (
        <div className={hasDocuments ? "mb-4" : ""}>
          <IntakeDropzone
            projectId={projectId}
            onUploadComplete={handleUploadComplete}
            onRefresh={handleReclassified}
            compact={hasDocuments}
            hideSurface={shouldRenderEntryShell}
            onUploadEvent={onUploadEvent}
          />
        </div>
      )}

      {workspace && workspace.missingPieces.length > 0 && (
        <div className="mb-4">
          <IntakeMissingPieces
            pieces={workspace.missingPieces}
            onAddFile={
              hideMissingPiecesAction ? undefined : () => setShowDropzone(true)
            }
          />
        </div>
      )}

      {focusedDocument && (
        <div className="mb-4 rounded-card border border-primary/20 bg-primary/5 px-4 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold text-foreground">
              Source du brief
            </p>
            {focusBannerTitle ? (
              <Badge variant="info">
                {focusBannerTitle}
              </Badge>
            ) : null}
            {focusBannerEntryLabel ? (
              <Badge variant="neutral">
                {focusBannerEntryLabel}
              </Badge>
            ) : null}
            {focusBannerCategory ? (
              <Badge variant="neutral">
                {focusBannerCategory}
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {focusBannerTitle
              ? `${focusBannerTitle} s'appuie sur cette pièce du dossier.`
              : "Cette pièce du dossier est utilisée comme source du brief."}{" "}
            <span className="font-medium text-foreground">
              {focusedDocument.fileName}
            </span>
          </p>
          {focusBannerExcerpt ? (
            <p className="mt-2 text-xs text-muted-foreground">
              Enonce cible :{" "}
              <span className="font-medium text-foreground-secondary">
                {focusBannerExcerpt}
              </span>
            </p>
          ) : null}
        </div>
      )}

      {!isFilterActive && hasDocuments && <div className="mt-4 space-y-4">
        <IntakeDocumentTable documents={documents} projectId={projectId} onRefresh={handleReclassified} canManage={workspace?.canManageDocuments ?? false} focusDocumentId={focusDocumentId} />
        <details className="rounded-control border border-border p-4 text-xs"><summary className="cursor-pointer font-medium text-primary">Classement et actions métier</summary>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">{sortedCategories.map((cat) => <IntakeCategoryCard key={cat} category={cat} canManage={workspace?.canManageDocuments ?? false} documents={docsByCategory.get(cat)!} projectId={projectId} onReclassified={handleReclassified} dpgfAlreadyImported={cat === "dpgf" ? dpgfAlreadyImported : undefined} plansSynced={cat === "plans" ? plansSynced : undefined} focusDocumentId={focusDocumentId} />)}</div>
        </details>
      </div>}

      {isFilterActive && filteredDocuments.length > 0 && (
        <div className="space-y-2">
          {filteredDocuments.map((doc) => (
            <IntakeDocumentCard
              key={doc.documentId}
              canManage={workspace?.canManageDocuments ?? false}
              document={doc}
              projectId={projectId}
              onReclassified={handleReclassified}
              isEmphasized={focusDocumentId === doc.documentId}
            />
          ))}
        </div>
      )}

      {isFilterActive && filteredDocuments.length === 0 && hasDocuments && (
        <div className="py-6 text-center">
          <p className="text-sm text-muted-foreground">
            Tous les documents sont correctement valides.
          </p>
          <button
            type="button"
            onClick={toggleFilter}
            className="mt-2 text-xs font-medium text-primary hover:underline"
          >
            Voir tous les documents
          </button>
        </div>
      )}

      {hasDocuments && triageComplete && (
        <div className="mt-4 flex items-center gap-2 rounded-control border border-success/20 bg-success/5 px-4 py-2 text-sm text-success">
          <CircleCheckBigIcon className="shrink-0" aria-hidden="true" size={16} />
          Triage termine — Tous les documents sont validés.
        </div>
      )}
      {hasDocuments && !triageComplete && (needsReviewCount > 0 || processingCount > 0) && (
        <div className="mt-4 flex items-center gap-2 rounded-control border border-border bg-surface-subtle px-4 py-2 text-sm text-muted-foreground">
          <CircleAlertIcon className="shrink-0" aria-hidden="true" size={16} />
          <span>
            Triage en cours — {needsReviewCount + processingCount} document{(needsReviewCount + processingCount) > 1 ? "s" : ""} restent à confirmer.
            {!isFilterActive && needsReviewCount > 0 && (
              <button
                type="button"
                onClick={toggleFilter}
                className="ml-1 font-medium text-primary hover:underline"
              >
                Filtrer
              </button>
            )}
          </span>
        </div>
      )}

      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
    </section>
  );
}
