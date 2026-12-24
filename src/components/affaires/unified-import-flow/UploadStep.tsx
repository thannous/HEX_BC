"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { TabularPdfReviewPanel } from "@/components/imports/TabularPdfReviewPanel";
import type { ReviewedDpgfZone } from "@/lib/imports/pdf-zone-contract";
import { loadPdfForRegion, useImportFlow, type TabularPdfReviewPayload } from "@/hooks/useImportFlow";

import {
  ACCEPTED_FILE_TYPES,
  TERMINAL_IMPORT_STATUSES,
  VALID_EXTENSIONS,
  type IntakeDpgfCandidate,
} from "./types";
import { UploadIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { getFileExtension } from "@/components/imports/importWizardFileScan";

type UploadStepProps = {
  projectId: string;
  autoStartDossierFile?: boolean;
  onImportReady: (importId: string, fileName: string, notice: string | null) => void;
  intakeDpgfCandidates?: IntakeDpgfCandidate[];
};

const NO_INTAKE_CANDIDATES: IntakeDpgfCandidate[] = [];

/** MergeOne errors carry a message worth showing, such as a Google account removed from the link. */
async function dossierErrorMessage(response: Response, fallback: string) {
  const payload = await response.json().catch(() => null) as { error?: { message?: unknown } } | null;
  return typeof payload?.error?.message === "string" && payload.error.message ? payload.error.message : fallback;
}

export function UploadStep({ projectId, onImportReady, autoStartDossierFile = false, intakeDpgfCandidates = NO_INTAKE_CANDIDATES }: UploadStepProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dossierRequestRef = useRef<AbortController | null>(null);
  const [dossierDocumentId, setDossierDocumentId] = useState(
    intakeDpgfCandidates.length === 1 ? intakeDpgfCandidates[0].documentId : ""
  );
  const [isLoadingDossierFile, setIsLoadingDossierFile] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  // A Drive-linked DPGF has no bytes in the browser: its size comes from Drive.
  const [selectedFileSize, setSelectedFileSize] = useState(0);
  const [sourceDocumentId, setSourceDocumentId] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [isReviewingPdf, setIsReviewingPdf] = useState(false);
  const [pdfReview, setPdfReview] = useState<TabularPdfReviewPayload | null>(null);
  const [approvedPdfTables, setApprovedPdfTables] = useState<
    Array<{ sourcePage: number; tableIndex: number }>
  >([]);
  const pdfReviewRequestIdRef = useRef(0);

  const invalidatePendingPdfReview = useCallback(() => {
    pdfReviewRequestIdRef.current += 1;
    setIsReviewingPdf(false);
  }, []);

  const {
    imports,
    isSubmitting,
    uploadProgress,
    isPolling,
    submitError,
    lastImportId,
    pastHeadingsNotice,
    importFile,
    importReviewedPdfFile,
    reviewTabularPdfFile,
  } = useImportFlow({ projectId });

  useEffect(() => {
    if (!lastImportId) {
      return;
    }

    const match = imports.find((item) => item.id === lastImportId);
    if (match && TERMINAL_IMPORT_STATUSES.has(match.status)) {
      onImportReady(lastImportId, match.fileName, pastHeadingsNotice);
    }
  }, [imports, lastImportId, onImportReady, pastHeadingsNotice]);

  const handleFileSelect = useCallback((file: File, sourceDocumentId?: string | null, sizeBytes = file.size) => {
    invalidatePendingPdfReview();
    setFileError(null);
    setPdfReview(null);
    setApprovedPdfTables([]);

    const ext = getFileExtension(file.name);
    if (!ext || !VALID_EXTENSIONS.has(ext)) {
      setFileError(
        `Le format .${ext ?? "inconnu"} n’est pas pris en charge. Utilisez CSV, XLSX, XLS ou PDF.`,
      );
      setSelectedFile(null);
      return;
    }

    setSelectedFile(file);
    setSelectedFileSize(sizeBytes);
    setSourceDocumentId(sourceDocumentId ?? null);
    if (ext !== "pdf") {
      return;
    }

    const requestId = pdfReviewRequestIdRef.current;
    setIsReviewingPdf(true);
    void (sourceDocumentId ? reviewTabularPdfFile(file, sourceDocumentId) : reviewTabularPdfFile(file))
      .then((review) => {
        if (pdfReviewRequestIdRef.current !== requestId) {
          return;
        }

        setPdfReview(review);
        setApprovedPdfTables(review.review.suggested_approved_tables);
      })
      .catch((error) => {
        if (pdfReviewRequestIdRef.current !== requestId) {
          return;
        }

        setFileError(
          error instanceof Error
            ? error.message
            : "Analyse du PDF tabulaire impossible.",
        );
        setSelectedFile(null);
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      })
      .finally(() => {
        if (pdfReviewRequestIdRef.current === requestId) {
          setIsReviewingPdf(false);
        }
      });
  }, [invalidatePendingPdfReview, reviewTabularPdfFile]);

  useEffect(() => {
    if (!dossierDocumentId) return;
    const controller = new AbortController();
    dossierRequestRef.current = controller;
    setSelectedFile(null);
    setPdfReview(null);
    setFileError(null);
    setIsLoadingDossierFile(true);

    void (async () => {
      try {
        const response = await fetch(
          `/api/affaires/${encodeURIComponent(projectId)}/intake/files/${encodeURIComponent(dossierDocumentId)}`,
          { signal: controller.signal, cache: "no-store" }
        );
        if (!response.ok) throw new Error(await dossierErrorMessage(response, "Impossible de récupérer cette DPGF. Actualisez le dossier ou choisissez un autre fichier."));
        const payload = await response.json() as { data?: {
          documentId: string; fileName: string; mimeType: string | null; sizeBytes: number; downloadUrl: string | null;
        } };
        const source = payload.data;
        if (!source || source.documentId !== dossierDocumentId) {
          throw new Error("Réponse invalide pour la DPGF du dossier.");
        }
        if (!source.downloadUrl) {
          // Drive link: the server reads the file for the review and the import.
          if (!controller.signal.aborted) {
            setIsLoadingDossierFile(false);
            handleFileSelect(new File([], source.fileName, { type: source.mimeType ?? "" }), source.documentId, source.sizeBytes);
          }
          return;
        }
        const download = await fetch(source.downloadUrl, { signal: controller.signal, cache: "no-store" });
        if (!download.ok) throw new Error("Impossible de télécharger la DPGF du dossier.");
        const blob = await download.blob();
        if (blob.size !== source.sizeBytes) throw new Error("La copie DPGF est incomplète. Actualisez le dossier.");
        if (!controller.signal.aborted) {
          setIsLoadingDossierFile(false);
          handleFileSelect(new File([blob], source.fileName, { type: source.mimeType ?? blob.type }), source.documentId);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setIsLoadingDossierFile(false);
          setFileError(error instanceof Error ? error.message : "Impossible de récupérer la DPGF du dossier.");
        }
      }
    })();
    return () => controller.abort();
  }, [dossierDocumentId, handleFileSelect, projectId]);

  const selectLocalFile = useCallback((file: File) => {
    dossierRequestRef.current?.abort();
    setDossierDocumentId("");
    setIsLoadingDossierFile(false);
    handleFileSelect(file);
  }, [handleFileSelect]);

  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      setIsDragOver(false);
      const file = event.dataTransfer.files?.[0];
      if (file) {
        selectLocalFile(file);
      }
    },
    [selectLocalFile],
  );

  const handleSubmit = useCallback(async (zones?: ReviewedDpgfZone[]) => {
    if (!selectedFile || isSubmitting) {
      return;
    }

    const extension = getFileExtension(selectedFile.name);
    let success = false;

    if (extension === "pdf") {
      if (!pdfReview) {
        setFileError("Analyse PDF indisponible. Rechargez le fichier avant de continuer.");
        return;
      }
      if (approvedPdfTables.length === 0 && !zones?.length) {
        setFileError("Retenez au moins un tableau avant d’associer les colonnes.");
        return;
      }

      success = await importReviewedPdfFile({
        file: selectedFile,
        pdfReview: zones?.length ? { ...pdfReview, reviewedZones: zones } : pdfReview,
        approvedTables: approvedPdfTables,
        ...(sourceDocumentId ? { sourceDocumentId } : {}),
      });
    } else {
      success = sourceDocumentId
        ? await importFile(selectedFile, { sourceDocumentId })
        : await importFile(selectedFile);
    }

    if (success) {
      setSelectedFile(null);
      setPdfReview(null);
      setApprovedPdfTables([]);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }, [
    approvedPdfTables,
    importFile,
    importReviewedPdfFile,
    isSubmitting,
    pdfReview,
    selectedFile,
    sourceDocumentId,
  ]);

  // Direct action from the dossier only. A PDF must always go through explicit table review.
  // Never resubmit after an error, a change of file or back navigation.
  const startedDocument = useRef(false);
  useEffect(() => {
    if (!autoStartDossierFile || startedDocument.current || !selectedFile || !sourceDocumentId ||
      sourceDocumentId !== dossierDocumentId || isSubmitting || fileError || lastImportId ||
      getFileExtension(selectedFile.name) === "pdf") return;
    startedDocument.current = true;
    void handleSubmit();
  }, [autoStartDossierFile, dossierDocumentId, fileError, handleSubmit, isSubmitting, lastImportId, selectedFile, sourceDocumentId]);

  const waitingForParse = Boolean(lastImportId) && !isSubmitting && isPolling;

  return (
    <div className="space-y-4">
      {waitingForParse ? (
        <div data-slot="card" className="rounded-card border border-border bg-surface shadow-card p-card">
          <div className="flex items-center gap-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-primary/10">
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
            </div>
            <div>
              <p className="text-sm font-semibold text-foreground">
                Traitement en cours…
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Le serveur analyse votre fichier. Cela peut prendre quelques secondes.
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div data-slot="card" className="rounded-card border border-border bg-surface shadow-card p-card">
          {intakeDpgfCandidates.length > 1 ? (
            <div className="mb-4">
              <label htmlFor="intake-dpgf-selection" className="text-sm font-medium">Choisir une DPGF du dossier</label>
              <NativeSelect
                id="intake-dpgf-selection"
                size="sm"
                wrapperClassName="mt-2"
                value={dossierDocumentId}
                onChange={(event) => {
                  dossierRequestRef.current?.abort();
                  invalidatePendingPdfReview();
                  setSelectedFile(null);
                  setFileError(null);
                  setIsLoadingDossierFile(false);
                  setDossierDocumentId(event.target.value);
                }}
                disabled={isSubmitting}
              >
                <option value="">Sélectionner une pièce</option>
                {intakeDpgfCandidates.map((candidate) => <option key={candidate.documentId} value={candidate.documentId}>{candidate.label}</option>)}
              </NativeSelect>
            </div>
          ) : intakeDpgfCandidates.length === 1 && dossierDocumentId && (!autoStartDossierFile || getFileExtension(intakeDpgfCandidates[0].fileName) === "pdf") ? (
            <p className="mb-4 text-sm text-foreground-secondary">DPGF du dossier : {intakeDpgfCandidates[0].label}</p>
          ) : null}
          {isLoadingDossierFile && <p role="status" className="mb-4 text-sm">Chargement de la DPGF du dossier…</p>}
          <div
            onDrop={handleDrop}
            onDragOver={(event) => {
              event.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            hidden={Boolean(sourceDocumentId && selectedFile && !fileError)}
            className={`relative rounded-card border-2 border-dashed p-8 text-center transition-colors ${
              isDragOver
                ? "border-primary bg-primary/5"
                : "border-border-strong bg-surface-subtle hover:border-border-strong"
            }`}
          >
            <div className="flex flex-col items-center gap-4">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                <UploadIcon aria-hidden="true" stroke="var(--slate-400)" strokeWidth="1.5" />
              </div>
              <div>
                <p className="text-sm font-medium text-foreground-secondary">
                  Glissez-déposez votre fichier DPGF ici
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  CSV, XLSX, XLS ou PDF tabulaire — ou cliquez pour parcourir
                </p>
              </div>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept={ACCEPTED_FILE_TYPES}
              className="absolute inset-0 cursor-pointer opacity-0"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) {
                  selectLocalFile(file);
                }
              }}
              disabled={isSubmitting}
            />
          </div>

          {selectedFile && !fileError && getFileExtension(selectedFile.name) !== "pdf" && (
            <div className="mt-4 flex items-center justify-between gap-4 rounded-control border border-border px-4 py-4">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {!sourceDocumentId || autoStartDossierFile ? selectedFile.name : "Pièce sélectionnée"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {(selectedFileSize / 1024).toFixed(1)} Ko
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  className={cn(buttonVariants({ variant: "outline", size: "md" }))}
                  onClick={() => {
                    invalidatePendingPdfReview();
                    setDossierDocumentId("");
                    setSourceDocumentId(null);
                    setSelectedFile(null);
                    setFileError(null);
                    if (fileInputRef.current) {
                      fileInputRef.current.value = "";
                    }
                  }}
                  disabled={isSubmitting}
                >
                  Changer de fichier
                </button>
                <button
                  type="button"
                  className={buttonVariants({ variant: "primary", size: "md" })}
                  onClick={() => void handleSubmit()}
                  disabled={isSubmitting}
                >
                  {isSubmitting ? (
                    <span className="flex items-center gap-2">
                      <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-on-dark/30 border-t-on-dark" />
                      Import…
                    </span>
                  ) : (
                    "Lancer l'import"
                  )}
                </button>
              </div>
            </div>
          )}

          {selectedFile && getFileExtension(selectedFile.name) === "pdf" && !fileError ? (
            isReviewingPdf ? (
              <div className="mt-4 rounded-control border border-primary bg-primary/5 px-4 py-4">
                <div className="flex items-center gap-4 text-sm text-foreground-secondary">
                  <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
                  Détection des tableaux puis validation explicite…
                </div>
              </div>
            ) : pdfReview ? (
              <div className="mt-4">
                <TabularPdfReviewPanel
                  fileName={selectedFile.name}
                  fileSizeLabel={`${(selectedFileSize / 1024).toFixed(1)} Ko`}
                  pdfReview={pdfReview}
                  approvedTables={approvedPdfTables}
                  onToggleTable={(table) => {
                    setFileError(null);
                    setApprovedPdfTables((current) => {
                      const alreadySelected = current.some(
                        (entry) =>
                          entry.sourcePage === table.sourcePage &&
                          entry.tableIndex === table.tableIndex,
                      );
                      if (alreadySelected) {
                        return current.filter(
                          (entry) =>
                            !(
                              entry.sourcePage === table.sourcePage &&
                              entry.tableIndex === table.tableIndex
                            ),
                        );
                      }

                      return [...current, table];
                    });
                  }}
                  onClearFile={() => {
                    invalidatePendingPdfReview();
                    setDossierDocumentId("");
                    setSourceDocumentId(null);
                    setSelectedFile(null);
                    setPdfReview(null);
                    setApprovedPdfTables([]);
                    setFileError(null);
                    if (fileInputRef.current) {
                      fileInputRef.current.value = "";
                    }
                  }}
                  loadFile={() => loadPdfForRegion(selectedFile, sourceDocumentId ? {
                    url: `/api/affaires/${encodeURIComponent(projectId)}/intake/files/${encodeURIComponent(sourceDocumentId)}/preview`,
                    sha256: pdfReview.source_sha256,
                  } : undefined)}
                  onSubmit={(zones) => void handleSubmit(zones)}
                  isSubmitting={isSubmitting}
                />
              </div>
            ) : null
          ) : null}
        </div>
      )}

      {fileError && (
        <Alert variant="danger">
          <AlertDescription className="text-danger">{fileError}</AlertDescription>
        </Alert>
      )}
      {submitError && (
        <Alert variant="danger">
          <AlertDescription className="text-danger">{submitError}</AlertDescription>
        </Alert>
      )}

      {isSubmitting && (
        <div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-border">
            {uploadProgress !== null ? (
              <div
                className="h-full rounded-full bg-primary transition-all duration-300"
                style={{ width: `${uploadProgress}%` }}
              />
            ) : (
              <div
                className="h-full rounded-full bg-primary"
                style={{
                  width: "100%",
                  animation: "uif-indeterminate 1.5s ease-in-out infinite",
                }}
              />
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {uploadProgress !== null
              ? `Envoi en cours… ${uploadProgress}%`
              : "Envoi et traitement en cours…"}
          </p>
          {uploadProgress === null && (
            <style>{`@keyframes uif-indeterminate { 0% { transform: translateX(-100%); } 100% { transform: translateX(100%); } }`}</style>
          )}
        </div>
      )}
    </div>
  );
}
