"use client";

import { useCallback, useEffect, useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import type {
  AffaireIntakeClassificationStatus,
  AffaireIntakeDocumentUploadStatus,
  AffaireIntakeDocumentKind,
  AffaireIntakeDocumentPriority,
  AffaireIntakeExtractedMetadata,
} from "@/lib/affaires/intake";
import {
  AFFAIRE_INTAKE_DOCUMENT_PRIORITY_LABELS,
  AFFAIRE_INTAKE_AWAITING_LAUNCH_LABEL,
  isAffaireIntakeDocumentAwaitingLaunch,
  isAffaireIntakeDocumentProcessing,
  isAffaireIntakePrimaryEligibleKind,
} from "@/lib/affaires/intake";
import {
  reclassifyAffaireDocument,
  setAffaireDocumentAsPrimary,
  deleteAffaireIntakeDocument,
} from "@/app/dashboard/affaires/_actions/intake";
import { CircleAlertIcon, CircleIcon, HardDriveIcon, Trash2Icon } from "lucide-react";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from "@/components/ui/alert-dialog";
import type { DriveProvenance } from "@/lib/affaires/google-drive/contracts";
import type { IntakePlanRevisionImpact, IntakePlanRevisionNotice } from "@/lib/affaires/intake-plan-revisions";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { IntakePlanRevision } from "./IntakePlanRevision";
import { PLAN_EXPORT_SOURCES } from "@/lib/affaires/plan-export-origin";

export type IntakeDocumentData = {
  documentId: string;
  fileName: string;
  driveSource?: DriveProvenance;
  classificationStatus?: AffaireIntakeClassificationStatus;
  uploadStatus?: AffaireIntakeDocumentUploadStatus;
  sizeBytes?: number;
  detectedCategory: AffaireIntakeDocumentKind;
  documentPriority?: AffaireIntakeDocumentPriority | null;
  confidence: number;
  extractedMetadata: AffaireIntakeExtractedMetadata;
  planRevisionNotice?: IntakePlanRevisionNotice;
  planRevisionImpacts?: IntakePlanRevisionImpact[];
  issues: string[];
};

type IntakeDocumentCardProps = {
  document: IntakeDocumentData;
  projectId: string;
  onReclassified: () => void;
  compact?: boolean;
  isEmphasized?: boolean;
  canManage?: boolean;
  canClassify?: boolean;
  onPendingChange?: (pending: boolean) => void;
};

function getFileTypeIcon(fileName: string) {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (["dwg", "dxf", "rvt"].includes(ext)) return { label: ext.toUpperCase(), color: "text-info" };
  if (ext === "fcstd") return { label: "FCStd", color: "text-info" };
  if (ext === "ifc") return { label: "IFC", color: "text-info" };
  if (ext === "pdf") return { label: "PDF", color: "text-danger" };
  if (["xlsx", "xls", "csv"].includes(ext)) return { label: "XLS", color: "text-success" };
  if (["doc", "docx"].includes(ext)) return { label: "DOC", color: "text-info" };
  if (["png", "jpg", "jpeg", "gif", "svg", "webp"].includes(ext)) return { label: "IMG", color: "text-violet" };
  if (["eml", "msg"].includes(ext)) return { label: "MSG", color: "text-muted-foreground" };
  return { label: "FILE", color: "text-muted-foreground" };
}

const CATEGORY_LABELS: Record<AffaireIntakeDocumentKind, string> = {
  dpgf: "DPGF",
  plans: "Plans",
  cctp: "CCTP",
  bpu_dqe: "BPU / DQE",
  annexes: "Annexes",
  emails: "Emails / Courriers",
  a_classer: "À classer",
};

const CATEGORY_OPTIONS: AffaireIntakeDocumentKind[] = [
  "dpgf",
  "plans",
  "cctp",
  "bpu_dqe",
  "annexes",
  "emails",
  "a_classer",
];

type BadgeVariant = "neutral" | "info" | "success" | "warning" | "danger";

function getConfidenceDisplay(confidence: number): { label: string; variant: BadgeVariant } {
  if (confidence >= 0.95) return { label: "Certain", variant: "success" };
  if (confidence >= 0.80) return { label: "Confiant", variant: "success" };
  if (confidence >= 0.65) return { label: "Probable", variant: "info" };
  if (confidence >= 0.40) return { label: "À vérifier", variant: "warning" };
  return { label: "À confirmer", variant: "danger" };
}

function getCategoryBadgeVariant(category: AffaireIntakeDocumentKind): BadgeVariant {
  if (category === "a_classer") return "warning";
  if (category === "dpgf" || category === "plans") return "info";
  return "neutral";
}

function MetadataLine({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <span className="font-medium text-muted-foreground">{label}:</span> {value}
    </span>
  );
}

export function IntakeDocumentCard({
  document: doc,
  projectId,
  onReclassified,
  compact = false,
  isEmphasized = false,
  canManage = true,
  canClassify = true,
  onPendingChange,
}: IntakeDocumentCardProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState(doc.detectedCategory);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!isPending) return;
    onPendingChange?.(true);
    return () => onPendingChange?.(false);
  }, [isPending, onPendingChange]);

  const waiting = isAffaireIntakeDocumentAwaitingLaunch(doc);
  const isAmbiguous = !waiting && (doc.detectedCategory === "a_classer" || doc.confidence < 0.65);
  const isProcessing = isAffaireIntakeDocumentProcessing(doc);
  const confidenceDisplay = getConfidenceDisplay(doc.confidence);
  const fileType = getFileTypeIcon(doc.fileName);
  const isPriorityEligible = isAffaireIntakePrimaryEligibleKind(doc.detectedCategory);
  const documentPriority = doc.documentPriority ?? "secondary";

  const handleReclassify = useCallback(() => {
    if (selectedCategory === doc.detectedCategory) {
      setIsEditing(false);
      return;
    }

    setError(null);
    startTransition(async () => {
      try {
        await reclassifyAffaireDocument({
          projectId,
          documentId: doc.documentId,
          category: selectedCategory,
        });
        setIsEditing(false);
        onReclassified();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Erreur lors de la reclassification.");
      }
    });
  }, [selectedCategory, doc.detectedCategory, doc.documentId, projectId, onReclassified]);

  const handleSetPrimary = useCallback(() => {
    setError(null);
    startTransition(async () => {
      try {
        await setAffaireDocumentAsPrimary({
          projectId,
          documentId: doc.documentId,
        });
        onReclassified();
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Erreur lors du changement de document principal."
        );
      }
    });
  }, [doc.documentId, onReclassified, projectId]);

  const meta = doc.extractedMetadata;
  const origin = meta.planOrigin;
  const titleRevision = meta.planRevisionProof?.source === "title_block" && !meta.planRevisionProof.indexSource
    ? meta.planRevisionProof.identity.revision : null;
  const revision = doc.planRevisionNotice;
  const revisionNotice = revision ? <IntakePlanRevision projectId={projectId} notice={revision} impacts={doc.planRevisionImpacts} /> : null;
  const proposal = meta.aiCategoryProposal;
  const applyProposal = () => {
    if (!proposal || !canManage || !canClassify || isPending || proposal.category === doc.detectedCategory) return;
    setError(null);
    startTransition(async () => {
      try {
        await reclassifyAffaireDocument({ projectId, documentId: doc.documentId, category: proposal.category });
        setSelectedCategory(proposal.category);
        onReclassified();
      } catch (cause) { setError(cause instanceof Error ? cause.message : "Impossible d’appliquer cette catégorie."); }
    });
  };
  const hasMetadata = meta.documentNature || meta.projectName || meta.clientName || meta.deadlineAt || meta.detectedLots.length > 0 || meta.detectedVariants.length > 0;

  if (compact && !isEditing) {
    return (
      <div
        className={`flex items-center gap-4 rounded-control border bg-surface px-4 py-2 transition-colors ${
          isEmphasized
            ? "border-primary/40 ring-2 ring-primary/15"
            : "border-border"
        }`}
        data-document-id={doc.documentId}
        data-highlighted={isEmphasized ? "true" : undefined}
      >
        <span className={`text-micro font-bold uppercase leading-none ${fileType.color}`}>{fileType.label}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-foreground-secondary" title={doc.fileName}>{doc.fileName}</p>
          {origin && <p className="text-xs text-muted-foreground">{PLAN_EXPORT_SOURCES[origin.source]}</p>}
          {revisionNotice}
        </div>
        <Badge variant={getCategoryBadgeVariant(doc.detectedCategory)}>
          {waiting ? AFFAIRE_INTAKE_AWAITING_LAUNCH_LABEL : CATEGORY_LABELS[doc.detectedCategory]}
        </Badge>
        {isPriorityEligible ? (
          <Badge variant={documentPriority === "primary" ? "success" : "neutral"}>
            {AFFAIRE_INTAKE_DOCUMENT_PRIORITY_LABELS[documentPriority]}
          </Badge>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className={`rounded-card border px-4 py-4 transition-colors ${
        isEmphasized
          ? "border-primary/40 bg-primary/5 ring-2 ring-primary/15"
          : isAmbiguous && !isProcessing
          ? "border-warning/40 bg-warning-subtle"
          : "border-border bg-surface"
      }`}
      data-document-id={doc.documentId}
      data-needs-review={isAmbiguous && !isProcessing ? "true" : undefined}
      data-highlighted={isEmphasized ? "true" : undefined}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1 flex items-start gap-2">
          <span className={`mt-1 text-micro font-bold uppercase leading-none ${fileType.color}`}>{fileType.label}</span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-foreground" title={doc.fileName}>
              {doc.fileName}
            </p>
            {revisionNotice}
            {origin && <div className="mt-1 break-all text-xs text-muted-foreground">
              <p>Origine déclarée · {PLAN_EXPORT_SOURCES[origin.source]}</p>
              <p>{origin.relativePath}</p>
              {origin.sheetNumber && <p>Numéro de plan · {origin.sheetNumber}</p>}
              {origin.daluxVersion && <p>Version Dalux · {origin.daluxVersion}</p>}
              {origin.declaredRevision && <p>Indice de la liste · {origin.declaredRevision}</p>}
              {titleRevision && <p>Indice au cartouche · {titleRevision}</p>}
              {origin.declaredRevision && titleRevision && origin.declaredRevision.toUpperCase() !== titleRevision.toUpperCase() &&
                <p className="text-warning">Vérifiez l’indice avant le métré. La liste et le cartouche indiquent des indices différents.</p>}
            </div>}

            <div className="mt-2 flex flex-wrap items-center gap-2">
              {waiting ? <Badge variant="neutral">{AFFAIRE_INTAKE_AWAITING_LAUNCH_LABEL}</Badge> : isProcessing ? (
                <Badge variant="neutral">
                  <CircleIcon className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />
                  Classification en cours…
                </Badge>
              ) : (
                <>
                  <Badge variant={getCategoryBadgeVariant(doc.detectedCategory)}>
                    {CATEGORY_LABELS[doc.detectedCategory]}
                  </Badge>
                  {isPriorityEligible ? (
                    <Badge
                      variant={documentPriority === "primary" ? "success" : "neutral"}
                    >
                      {AFFAIRE_INTAKE_DOCUMENT_PRIORITY_LABELS[documentPriority]}
                    </Badge>
                  ) : null}
                  <Badge variant={confidenceDisplay.variant}>
                    {confidenceDisplay.label} ({Math.round(doc.confidence * 100)}%)
                  </Badge>
                </>
              )}
            </div>
          </div>
        </div>

        {canManage && canClassify && !isProcessing && !isEditing && (
          <div className="flex shrink-0 items-center gap-2">
            {isPriorityEligible && documentPriority !== "primary" ? (
              <button
                type="button"
                onClick={handleSetPrimary}
                disabled={isPending}
                className="rounded-control px-2 py-1 text-xs font-medium text-success transition-colors hover:bg-success-subtle disabled:opacity-60"
              >
                Définir comme principal
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => { setSelectedCategory(doc.detectedCategory); setIsEditing(true); }}
              className="rounded-control px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/5"
            >
              Reclasser
            </button>
          </div>
        )}
      </div>

      {canManage && canClassify && isEditing && (
        <div className="mt-4 flex items-center gap-2 rounded-control border border-border bg-surface-subtle p-2">
          <label htmlFor={`reclassify-${doc.documentId}`} className="sr-only">
            Nouvelle catégorie
          </label>
          <NativeSelect
            id={`reclassify-${doc.documentId}`}
            size="sm"
            wrapperClassName="flex-1"
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value as AffaireIntakeDocumentKind)}
            disabled={isPending}
          >
            {CATEGORY_OPTIONS.map((cat) => (
              <option key={cat} value={cat}>
                {CATEGORY_LABELS[cat]}
              </option>
            ))}
          </NativeSelect>
          <button
            type="button"
            onClick={handleReclassify}
            disabled={isPending}
            className={buttonVariants({ variant: "primary", size: "sm" })}
          >
            {isPending ? "Validation…" : "Valider"}
          </button>
          <button
            type="button"
            onClick={() => { setIsEditing(false); setError(null); }}
            disabled={isPending}
            className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
          >
            Annuler
          </button>
        </div>
      )}

      {error && (
        <p className="mt-2 text-xs font-medium text-danger" role="alert">{error}</p>
      )}

      {proposal && !isProcessing && (
        <section className="mt-4 rounded-control border border-primary/20 bg-primary/5 p-4" aria-label="Proposition de catégorie IA">
          <p className="text-sm font-semibold">Proposition IA : {CATEGORY_LABELS[proposal.category]}</p>
          {proposal.nature && <p className="mt-1 text-sm">{proposal.nature}</p>}
          <p className="mt-1 text-xs text-muted-foreground">
            Confiance : {Math.round(proposal.confidence * 100)} % · Analyse du {new Date(proposal.analyzedAt).toLocaleString("fr-FR")}
          </p>
          {proposal.category === doc.detectedCategory ? (
            <p className="mt-2 text-xs">La proposition correspond à votre classement actuel.</p>
          ) : (
            <>
              <p className="mt-2 text-xs">Votre classement « {CATEGORY_LABELS[doc.detectedCategory]} » reste inchangé sans validation.</p>
              {canManage && canClassify && <Button type="button" variant="primary" size="md" className="mt-2" disabled={isPending} onClick={applyProposal}>
                Appliquer la catégorie proposée
              </Button>}
            </>
          )}
        </section>
      )}

      {hasMetadata && !isProcessing && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 pl-6">
          <MetadataLine label="Nature" value={meta.documentNature ?? null} />
          <MetadataLine label="Projet" value={meta.projectName} />
          <MetadataLine label="Client" value={meta.clientName} />
          <MetadataLine label="Échéance" value={meta.deadlineAt ? new Date(meta.deadlineAt).toLocaleDateString("fr-FR") : null} />
          {meta.detectedLots.length > 0 && (
            <span className="text-xs text-muted-foreground">
              <span className="font-medium text-muted-foreground">Lots:</span>{" "}
              {meta.detectedLots.join(", ")}
            </span>
          )}
          {meta.detectedVariants.length > 0 && (
            <span className="text-xs text-muted-foreground">
              <span className="font-medium text-muted-foreground">Variantes:</span>{" "}
              {meta.detectedVariants.join(", ")}
            </span>
          )}
        </div>
      )}

      {doc.issues.length > 0 && !isProcessing && (
        <ul className="mt-2 space-y-1 pl-6">
          {doc.issues.map((issue, i) => (
            <li key={i} className="flex items-start gap-2 text-xs text-muted-foreground">
              <CircleAlertIcon className="mt-1 h-3 w-3 shrink-0 text-warning" aria-hidden="true" />
              {issue}
            </li>
          ))}
        </ul>
      )}
      {doc.driveSource && <details className="mt-4 rounded-control border border-border bg-surface-subtle p-4 text-xs">
        <summary className="flex cursor-pointer items-center gap-2 font-medium text-primary"><HardDriveIcon size={14} aria-hidden="true" />Fichier dans Google Drive</summary>
        <dl className="mt-4 grid grid-cols-[100px_minmax(0,1fr)] gap-x-4 gap-y-2 text-muted-foreground">
          <dt>Fichier</dt><dd className="break-all"><a href={doc.driveSource.sourceUrl} target="_blank" rel="noreferrer" className="text-primary underline">{doc.driveSource.sourceName}</a></dd>
          {doc.driveSource.folderId && <><dt>Dossier</dt><dd className="break-all"><a href={`https://drive.google.com/drive/folders/${doc.driveSource.folderId}`} target="_blank" rel="noreferrer" className="text-primary underline">{doc.driveSource.folderName ?? doc.driveSource.folderId}</a></dd></>}
          {doc.driveSource.revision && <><dt>Révision lue</dt><dd>{doc.driveSource.revision}</dd></>}<dt>Lié le</dt><dd>{new Date(doc.driveSource.linkedAt).toLocaleString("fr-FR")}</dd>
        </dl><p className="mt-4 text-muted-foreground">Le fichier reste dans Google Drive. MergeOne conserve son lien et peut garder une copie pour le métré ou l’import DPGF. Une modification dans Drive n’est pas réanalysée automatiquement.</p>
        {doc.detectedCategory === "plans" && <p className="mt-2 text-muted-foreground">Pour le métré, un plan PDF lié garde une copie de travail, retirée avec le lien.</p>}
        {!doc.driveSource.connectionAvailable && <p className="mt-2 text-warning">Le compte Google qui a lié ce fichier a été retiré : sélectionnez de nouveau ce fichier dans Google Drive pour le rattacher à votre compte.</p>}
      </details>}
      {canManage && <button type="button" className="mt-4 inline-flex items-center gap-2 rounded-control px-2 py-1 text-xs text-danger hover:bg-danger/5" disabled={isPending || isProcessing} onClick={() => setConfirmDelete(true)}><Trash2Icon size={14} aria-hidden="true" />{doc.driveSource ? "Retirer le lien" : "Supprimer la copie"}</button>}
      <AlertDialog open={confirmDelete} onOpenChange={(open) => { if (!isPending) setConfirmDelete(open); }}>
        <AlertDialogContent><AlertDialogTitle>{doc.driveSource ? "Retirer ce lien Google Drive de l’affaire ?" : "Supprimer cette copie de l’affaire ?"}</AlertDialogTitle><AlertDialogDescription>{doc.driveSource
            ? <>Le lien vers « {doc.fileName} » sera retiré du dossier de l’affaire{doc.detectedCategory === "plans" ? ", avec la copie de travail du plan pour le métré" : ""}. Le fichier reste dans Google Drive. Les lignes de chiffrage et les références historiques existantes restent conservées.</>
            : <>Le fichier « {doc.fileName} » et ses copies dans les plans seront retirés du stockage de l’affaire. Les lignes de chiffrage et les références historiques existantes restent conservées.</>}</AlertDialogDescription>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <AlertDialogFooter><Button type="button" variant="outline" size="lg" disabled={isPending} onClick={() => setConfirmDelete(false)}>Annuler</Button><Button type="button" variant="primary" size="lg" disabled={isPending} onClick={() => { setError(null); startTransition(async () => { try { await deleteAffaireIntakeDocument({ projectId, documentId: doc.documentId }); setConfirmDelete(false); onReclassified(); } catch (err) { setError(err instanceof Error ? err.message : "Suppression interrompue. Réessayez."); } }); }}>{isPending ? (doc.driveSource ? "Retrait…" : "Suppression…") : doc.driveSource ? "Confirmer le retrait" : "Confirmer la suppression"}</Button></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
