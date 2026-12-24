"use client";

import type { ReactNode, RefObject } from "react";
import {
  ArrowRightIcon,
  CheckIcon,
  CircleXIcon,
  Loader2Icon,
  TriangleAlertIcon,
} from "lucide-react";

import type { ReviewedDpgfZone } from "@/lib/imports/pdf-zone-contract";
import { TabularPdfReviewPanel } from "@/components/imports/TabularPdfReviewPanel";
import { IMPORT_WIZARD_ACCEPTED_FILE_TYPES } from "@/components/imports/importWizardFileScan";
import type { FileStage } from "@/components/imports/useImportWizardFileStage";
import { LoadingState } from "@/components/layout/loading-state";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FilePicker } from "@/components/ui/file-picker";
import { Input } from "@/components/ui/input";
import type { ApprovedPdfTable, TabularPdfReviewPayload } from "@/hooks/useImportFlow";
import { cn } from "@/lib/utils";
import { formatFileSize } from "@/lib/file-validation";

type ImportWizardFileStageSectionProps = {
  approvedPdfTables: ApprovedPdfTable[];
  clearSelectedFile: () => void;
  detectedHeaderRow: number | null;
  detectedHeaders: string[];
  fileInputRef: RefObject<HTMLInputElement | null>;
  fileStage: FileStage;
  formatError: string | null;
  handleFileSelection: (file: File | null) => void;
  handleFormSubmit: (event: React.FormEvent<HTMLFormElement>) => Promise<void>;
  handleHeaderRowInputChange: (value: string) => void;
  handlePdfReviewSubmit: (zones?: ReviewedDpgfZone[]) => Promise<void>;
  handleTogglePdfTable: (table: ApprovedPdfTable) => void;
  headerRowError: string | null;
  headerRowInput: string;
  isSubmitting: boolean;
  pdfReview: TabularPdfReviewPayload | null;
  pdfReviewError: string | null;
  selectedFile: File | null;
  submitError: string | null;
};

type StageTone = "neutral" | "primary" | "success" | "warning" | "danger";

const STAGE_TONES: Record<StageTone, { panel: string; icon: string }> = {
  neutral: { panel: "border-border-strong bg-surface-subtle", icon: "bg-muted text-muted-foreground" },
  primary: { panel: "border-primary/40 bg-primary/5", icon: "bg-primary/10 text-primary" },
  success: { panel: "border-success-border bg-success-subtle", icon: "bg-surface text-success" },
  warning: { panel: "border-warning-border bg-warning-subtle", icon: "bg-surface text-warning" },
  danger: { panel: "border-danger-border bg-danger-subtle", icon: "bg-surface text-danger" },
};

/** One selected-file state: icon, name, status line and the action(s) on the right. */
function FileStagePanel({
  tone,
  icon,
  title,
  status,
  actions,
  children,
}: {
  tone: StageTone;
  icon: ReactNode;
  title: ReactNode;
  status: ReactNode;
  actions: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={cn("animate-fade-in rounded-control border p-4 sm:p-6", STAGE_TONES[tone].panel)}>
      <div className="flex flex-wrap items-center gap-4 sm:flex-nowrap sm:gap-4">
        <div
          aria-hidden="true"
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-control [&_svg]:size-5",
            STAGE_TONES[tone].icon
          )}
        >
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-foreground">{title}</p>
          <div className="mt-1 text-xs">{status}</div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      </div>
      {children}
    </div>
  );
}

const spinner = <Loader2Icon className="animate-spin motion-reduce:animate-none" />;

export function ImportWizardFileStageSection({
  approvedPdfTables,
  clearSelectedFile,
  detectedHeaderRow,
  detectedHeaders,
  fileInputRef,
  fileStage,
  formatError,
  handleFileSelection,
  handleFormSubmit,
  handleHeaderRowInputChange,
  handlePdfReviewSubmit,
  handleTogglePdfTable,
  headerRowError,
  headerRowInput,
  isSubmitting,
  pdfReview,
  pdfReviewError,
  selectedFile,
  submitError,
}: ImportWizardFileStageSectionProps) {
  const submitButton = (
    <Button type="submit" size="lg" loading={isSubmitting} rightIcon={<ArrowRightIcon aria-hidden="true" />}>
      Lancer l&apos;import
    </Button>
  );

  return (
    <Card>
      <CardContent>
        <form onSubmit={(event) => void handleFormSubmit(event)} className="space-y-4">
          {fileStage === "idle" && (
            <>
              <FilePicker
                ref={fileInputRef}
                id="import-file-input"
                dropzone
                accept={IMPORT_WIZARD_ACCEPTED_FILE_TYPES}
                aria-label="Fichier DPGF à importer"
                hint="CSV, XLSX, XLS ou PDF avec tableaux, 50 Mo max."
                file={null}
                onFile={handleFileSelection}
                disabled={isSubmitting}
                required
              />
              <a
                href="/exemple-dpgf.xlsx"
                download
                className={buttonVariants({ variant: "link", size: "sm", className: "px-0" })}
              >
                Télécharger un fichier exemple
              </a>
            </>
          )}

          {fileStage === "validating" && selectedFile && (
            <FileStagePanel
              tone="neutral"
              icon={spinner}
              title={selectedFile.name}
              status={<p className="text-primary" role="status">Validation du format…</p>}
              actions={
                <Button variant="outline" size="md" onClick={clearSelectedFile}>
                  Annuler
                </Button>
              }
            />
          )}

          {fileStage === "scanning" && selectedFile && (
            <FileStagePanel
              tone="primary"
              icon={<CheckIcon />}
              title={
                <>
                  {selectedFile.name}
                  <span className="ml-2 text-xs font-normal text-success">Format valide</span>
                </>
              }
              status={
                <p className="flex items-center gap-2 text-primary" role="status">
                  <Loader2Icon aria-hidden="true" className="size-3 animate-spin motion-reduce:animate-none" />
                  Analyse de la structure du fichier…
                </p>
              }
              actions={
                <Button variant="outline" size="md" onClick={clearSelectedFile}>
                  Annuler
                </Button>
              }
            />
          )}

          {fileStage === "reviewing_pdf" && selectedFile && (
            <FileStagePanel
              tone="primary"
              icon={spinner}
              title={selectedFile.name}
              status={
                <p className="text-primary" role="status">
                  Détection des tableaux…
                </p>
              }
              actions={
                <Button variant="outline" size="md" onClick={clearSelectedFile}>
                  Annuler
                </Button>
              }
            />
          )}

          {fileStage === "invalid" && selectedFile && (
            <FileStagePanel
              tone="danger"
              icon={<CircleXIcon />}
              title={selectedFile.name}
              status={<p className="text-danger">{pdfReviewError ?? formatError}</p>}
              actions={
                <Button variant="outline" size="md" onClick={clearSelectedFile}>
                  Choisir un autre fichier
                </Button>
              }
            />
          )}

          {fileStage === "pdf_review" && selectedFile && pdfReview && (
            <TabularPdfReviewPanel
              fileName={selectedFile.name}
              fileSizeLabel={formatFileSize(selectedFile.size)}
              pdfReview={pdfReview}
              approvedTables={approvedPdfTables}
              onToggleTable={handleTogglePdfTable}
              onClearFile={clearSelectedFile}
              loadFile={async () => selectedFile}
              onSubmit={(zones) => void handlePdfReviewSubmit(zones)}
              isSubmitting={isSubmitting}
            />
          )}

          {fileStage === "ready" && selectedFile && (
            <FileStagePanel
              tone="success"
              icon={<CheckIcon />}
              title={
                <>
                  {selectedFile.name}
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    {formatFileSize(selectedFile.size)}
                  </span>
                </>
              }
              status={
                detectedHeaders.length > 0 ? (
                  <p className="text-success">
                    En-tête détectée
                    {detectedHeaderRow && detectedHeaderRow > 1
                      ? ` (ligne du tableau ${detectedHeaderRow})`
                      : ""}
                    {" "}— {detectedHeaders.length} colonnes trouvées
                  </p>
                ) : (
                  <p className="text-success">Fichier prêt pour l’import</p>
                )
              }
              actions={
                <>
                  <Button variant="outline" size="md" disabled={isSubmitting} onClick={clearSelectedFile}>
                    Retirer
                  </Button>
                  {submitButton}
                </>
              }
            >
              {detectedHeaders.length > 0 ? (
                <div className="mt-4 border-t border-success-border pt-4">
                  <p className="mb-2 text-xs font-medium text-foreground-secondary">
                    Colonnes détectées :
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {detectedHeaders.slice(0, 12).map((header) => (
                      <Badge key={header} variant="outline" size="sm" className="max-w-full">
                        <span className="truncate">{header}</span>
                      </Badge>
                    ))}
                    {detectedHeaders.length > 12 ? (
                      <Badge variant="neutral" size="sm">
                        +{detectedHeaders.length - 12} autres
                      </Badge>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </FileStagePanel>
          )}

          {fileStage === "header_needed" && selectedFile && (
            <FileStagePanel
              tone="warning"
              icon={<TriangleAlertIcon />}
              title={
                <>
                  {selectedFile.name}
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    {formatFileSize(selectedFile.size)}
                  </span>
                </>
              }
              status={<p className="text-warning">En-tête non détectée automatiquement</p>}
              actions={
                <Button variant="outline" size="md" onClick={clearSelectedFile}>
                  Retirer
                </Button>
              }
            >
              <div className="mt-4 border-t border-warning-border pt-4">
                <p id="header-row-hint" className="mb-2 text-xs text-foreground-secondary">
                  Indiquez le numéro de la ligne du tableau qui contient les noms de colonnes, compté depuis la
                  première ligne remplie. Vide : détection automatique.
                </p>
                <div className="flex flex-wrap items-end gap-4">
                  <div className="w-32">
                    <label
                      htmlFor="header-row-input"
                      className="mb-1 block text-xs font-medium text-foreground-secondary"
                    >
                      Ligne d’en-tête (ligne du tableau)
                    </label>
                    <Input
                      id="header-row-input"
                      size="sm"
                      type="number"
                      min={1}
                      step={1}
                      inputMode="numeric"
                      aria-describedby="header-row-hint"
                      value={headerRowInput}
                      onChange={(event) => {
                        handleHeaderRowInputChange(event.target.value);
                      }}
                      placeholder="Ex. 3"
                      disabled={isSubmitting}
                    />
                  </div>
                  {submitButton}
                </div>
              </div>
            </FileStagePanel>
          )}
        </form>

        {isSubmitting ? (
          <LoadingState label="Envoi et traitement en cours…" className="mt-4 justify-start py-0" />
        ) : null}

        <div className="mt-4 space-y-4 empty:hidden">
          {submitError ? <Alert variant="danger">{submitError}</Alert> : null}

          {pdfReviewError && fileStage !== "invalid" ? <Alert variant="danger">{pdfReviewError}</Alert> : null}

          {headerRowError ? <Alert variant="danger">{headerRowError}</Alert> : null}
        </div>
      </CardContent>
    </Card>
  );
}
