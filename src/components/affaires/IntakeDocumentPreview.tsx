"use client";

import { decodeEmail, type EmailPreview } from "@/lib/email/message";
import { IntakeEmailReading } from "./IntakeEmailReading";
import { previewKind } from "@/lib/affaires/dce-preview";
import { OfficeView } from "./DcePreviewContent";

import { PlanViewport } from "@/components/plan-traces/PlanNavigation";

import { Button } from "@/components/ui/button";
import { PowerPointReading } from "./PowerPointReading";
import { affaireIntakeFileUrl, isAffaireIntakeCadDocument, powerPointFormat } from "@/lib/affaires/intake";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Download,
  ExternalLink,
  FileText,
  LoaderCircle,
  Maximize2,
  RefreshCw,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  dossierPreviewFormat,
  type DossierDocument,
} from "@/lib/affaires/document-triage";
import {
  driveVersionStatusSchema,
  type DriveVersionStatus,
} from "@/lib/affaires/google-drive/contracts";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { IntakeDocumentTranscription } from "./IntakeDocumentTranscription";
import type { PlanScaleControls } from "./PlanZoneEditor";
import { IntakePdfPreview, type IntakePdfReader, type IntakePdfView } from "./IntakePdfPreview";

// The drawing reader comes with the first CAD original opened, so that the
// pages that show the dossier do not carry it.
const IntakeCadPreview = dynamic(
  () => import("./IntakeCadPreview").then((module) => module.IntakeCadPreview),
  {
    ssr: false,
    loading: () => (
      <div className="document-preview-empty" role="status">
        <LoaderCircle className="animate-spin" size={24} />
        <p>Lecture du plan…</p>
      </div>
    ),
  },
);

function DriveVersionNotice({ projectId, documentId, revision, onReview }: {
  projectId: string;
  documentId: string;
  revision: string | null;
  onReview?: () => void;
}) {
  const [status, setStatus] = useState<DriveVersionStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const fallback = "Impossible de vérifier la version dans Google Drive.";
    void (async () => {
      try {
        const response = await fetch(`/api/affaires/${projectId}/intake/google-drive`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "check_version", documentId }),
          signal: controller.signal,
        });
        const payload = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok) {
          setStatus(driveVersionStatusSchema.parse(payload.data?.versionStatus));
        } else if (payload.error?.code !== "DRIVE_DISABLED") {
          setError(payload.error?.message ?? fallback);
        }
      } catch {
        if (!controller.signal.aborted) setError(fallback);
      }
    })();
    return () => controller.abort();
  }, [projectId, documentId]);

  return (
    <div role="status" className="px-4 text-xs">
      {status === "newer" && (
        <div className="space-y-1 py-2">
          <p className="font-semibold text-warning">Nouvelle version dans Google Drive.</p>
          <p>{revision && `Révision ${revision} enregistrée dans le dossier. `}Le fichier ouvert depuis Drive peut différer des copies de travail.</p>
          {onReview ? <Button variant="link" size="sm" type="button" className="h-auto p-0" onClick={onReview}>
            Relire la version Drive
          </Button> : <p>La relecture sera disponible une fois les opérations en cours terminées.</p>}
        </div>
      )}
      {status === "unchanged" && <p className="py-2 text-muted-foreground">Même version que dans le dossier.</p>}
      {status === "unknown" && <p className="py-2 text-muted-foreground">Comparaison des versions Drive indisponible.</p>}
      {error && <p className="py-2 text-warning">{error}</p>}
    </div>
  );
}

export function IntakeDocumentPreview({
  target,
  preferDrawing,
  projectId,
  document,
  documents,
  pricingEditorId,
  onPricingSaved,
  onQuoteCover,
  onReviewDriveVersion,
  onRelinkDrive,
  planScales,
  importDpgf,
  canManage = false,
}: {
  projectId: string;
  document: DossierDocument;
  documents?: DossierDocument[];
  pricingEditorId?: string;
  onPricingSaved?: () => void;
  target?: { page: number };
  preferDrawing?: boolean;
  onQuoteCover?: () => void;
  onReviewDriveVersion?: () => void;
  onRelinkDrive?: () => void;
  planScales?: PlanScaleControls;
  importDpgf?: { busy: boolean; open: () => void };
  /** Whether the reader may add a file to the dossier, such as the plotted PDF of a drawing. */
  canManage?: boolean;
}) {
  const [resource, setResource] = useState<{
    url: string;
    format: "pdf" | "image" | "text";
  } | { format: "email"; mail: EmailPreview; url: string } | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfView, setPdfView] = useState<{ url: string; view: IntakePdfView }>();
  const pdfReader = useRef<IntakePdfReader>(null);
  const [cadEnlargeable, setCadEnlargeable] = useState(false);
  const detached = document.driveSource?.connectionAvailable === false;
  const format = dossierPreviewFormat(document);
  // A CAD original is read in the browser, where the other formats are shown as they come.
  const cad =
    isAffaireIntakeCadDocument(document.fileName) &&
    document.uploadStatus === "uploaded" &&
    !document.isBeingDeleted;
  const workbook = !detached && !cad && document.uploadStatus === "uploaded" &&
    !document.isBeingDeleted && previewKind(document.fileName) === "excel";
  const presentation = !detached && document.uploadStatus === "uploaded" && !document.isBeingDeleted && powerPointFormat(document.fileName);
  const canExpand = !pdfBusy && (cad ? cadEnlargeable : workbook || Boolean(resource) || Boolean(presentation && document.extractedMetadata.presentation));
  const isPdf = resource?.format === "pdf";
  const endpoint = affaireIntakeFileUrl(projectId, document.documentId, "preview");
  function expand(next: boolean) {
    if (expanded === next || pdfBusy) return;
    if (isPdf && pdfReader.current) setPdfView({ url: resource.url, view: pdfReader.current.snapshot() });
    setExpanded(next);
  }
  useEffect(() => {
    if (
      detached || workbook ||
      !format ||
      document.uploadStatus !== "uploaded" ||
      document.isBeingDeleted
    )
      return;
    const abort = new AbortController();
    let objectUrl: string | undefined;
    setResource(null);
    setError("");
    void fetch(endpoint, { cache: "no-store", signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) {
          const payload = await response.json().catch(() => null);
          throw new Error(
            payload?.error?.message ?? "Impossible d'ouvrir ce document.",
          );
        }
        if (format === "email") {
          const bytes = await response.arrayBuffer();
          if (abort.signal.aborted) return;
          const mail = await decodeEmail(bytes);
          if (!abort.signal.aborted) setResource({ format, mail, url: endpoint });
          return;
        }
        const blob = await response.blob();
        if (abort.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setResource({ url: objectUrl, format });
      })
      .catch((cause) => {
        if (!abort.signal.aborted)
          setError(userErrorMessage(cause, "Aperçu indisponible."));
      });
    return () => {
      abort.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [
    endpoint,
    workbook,
    detached,
    format,
    document.uploadStatus,
    document.isBeingDeleted,
    attempt,
  ]);

  function canvas(large = false) {
    if (presentation) return large || !expanded ? <PowerPointReading key={document.documentId}
      format={presentation} presentation={document.extractedMetadata.presentation} issues={document.issues} /> : null;
    if (workbook) return large || !expanded ? (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface">
        <OfficeView key={endpoint} url={endpoint} />
      </div>
    ) : null;
    if (detached) return <div className="document-preview-empty" role="status">
      <FileText size={28} />
      <p>Le compte Google de cette pièce a été retiré. Sélectionnez à nouveau ce fichier pour le rattacher.</p>
      {onRelinkDrive && <Button variant="link" size="sm" type="button" className="h-auto p-0" onClick={onRelinkDrive}>Rattacher dans Drive</Button>}
    </div>;
    if (error)
      return (
        <div className="document-preview-empty" role="alert">
          <FileText size={28} />
          <p>{error}</p>
          <button
            className="document-desk-button"
            onClick={() => setAttempt((prior) => prior + 1)}
          >
            <RefreshCw size={14} />
            Réessayer
          </button>
        </div>
      );
    if (
      !format ||
      document.uploadStatus !== "uploaded" ||
      document.isBeingDeleted
    )
      return (
        <div className="document-preview-empty">
          <FileText size={30} />
          <p>
            {document.uploadStatus !== "uploaded"
              ? "Ce fichier n'est pas disponible."
              : "Ouvrez ce format dans son application pour le consulter."}
          </p>
        </div>
      );
    if (!resource)
      return (
        <div className="document-preview-empty" role="status">
          <LoaderCircle className="animate-spin" size={24} />
          <p>Ouverture du document…</p>
        </div>
      );
    if (resource.format === "email") {
      return large === expanded && resource.url === endpoint && format === "email" && (
        <IntakeEmailReading key={endpoint + pricingEditorId} mail={resource.mail} document={document} documents={documents}
          projectId={projectId} pricingEditorId={pricingEditorId} onPricingSaved={onPricingSaved} />
      );
    }
    if (resource.format === "pdf")
      return large === expanded && <IntakePdfPreview ref={pdfReader} url={resource.url} name={document.fileName} preferDrawing={preferDrawing} target={target} onQuoteCover={onQuoteCover}
        initialView={pdfView?.url === resource.url ? pdfView.view : undefined}
        busy={pdfBusy} onBusy={setPdfBusy}
        scales={planScales ? { ...planScales, projectId, name: document.fileName, documentId: document.documentId,
          view: document.extractedMetadata.drawingView, updatedAt: document.classificationUpdatedAt } : undefined} />;
    if (resource.format === "image") {
      // A private object URL is deliberately rendered without the public image optimizer.
      return (
        <PlanViewport key={resource.url} label={"Aperçu de " + document.fileName}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="block h-auto w-full" src={resource.url} alt={document.fileName} draggable={false} />
        </PlanViewport>
      );
    }
    return (
      <iframe
        className={
          large
            ? "document-preview-frame document-preview-frame-large"
            : "document-preview-frame"
        }
        src={resource.url}
        title={`Aperçu de ${document.fileName}`}
        sandbox=""
      />
    );
  }

  return (
    <>
      <div className="document-preview-heading">
        <div>
          <h2 title={document.fileName}>{document.fileName}</h2>
          {importDpgf && <Button type="button" size="sm" variant="link" disabled={importDpgf.busy} onClick={importDpgf.open}>
            Importer cette DPGF
          </Button>}
        </div>
      </div>
      {canManage && !detached && document.driveSource && document.uploadStatus === "uploaded" && !document.isBeingDeleted && (
        <DriveVersionNotice
          key={JSON.stringify([projectId, document.documentId, document.driveSource.revision, document.driveSource.connectionAvailable])}
          projectId={projectId}
          revision={document.driveSource.revision}
          onReview={onReviewDriveVersion}
          documentId={document.documentId}
        />
      )}
      <div className="document-preview-canvas">
        {cad && !detached ? (
          <IntakeCadPreview
            projectId={projectId}
            fileName={document.fileName}
            url={`${endpoint}?download=1`}
            ifcSelectionUrl={affaireIntakeFileUrl(projectId, document.documentId, "ifc-selection")}
            drawingUrl={/\.dwg$/i.test(document.fileName.trim()) ? affaireIntakeFileUrl(projectId, document.documentId, "drawing") : undefined}
            canManage={canManage}
            expanded={expanded}
            onExpandedChange={setExpanded}
            onEnlargeableChange={setCadEnlargeable}
          />
        ) : (
          canvas()
        )}
      </div>
      {(format === "image" || format === "pdf") &&
        document.uploadStatus === "uploaded" &&
        !document.isBeingDeleted && (
          <IntakeDocumentTranscription
            linkedToDrive={Boolean(document.driveSource)}
            projectId={projectId}
            documentId={document.documentId}
            refreshKey={`${document.classificationStatus ?? ""}:${document.classificationUpdatedAt ?? ""}`}
          />
        )}
      <div className="document-preview-footer">
        <div>
          {canExpand && (
            <button
              className="document-desk-button"
              aria-label="Agrandir le document"
              onClick={() => expand(true)}
            >
              <Maximize2 size={14} />
              Agrandir
            </button>
          )}
          {!detached && document.uploadStatus === "uploaded" && !document.isBeingDeleted && (
            <a className="document-desk-button" href={`${endpoint}?download=1`}>
              <Download size={14} />
              {format === "email" ? "Télécharger le courriel" : "Télécharger"}
            </a>
          )}
          {document.driveSource && (
            <a
              className="document-desk-button"
              href={document.driveSource.sourceUrl}
              aria-label={`Ouvrir ${document.fileName} dans Google Drive`}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink size={14} />
              Ouvrir dans Drive
            </a>
          )}
        </div>
      </div>
      <Dialog open={expanded && !cad} onOpenChange={expand}>
        <DialogContent size={isPdf ? "plan" : "xl"} className={isPdf ? "overflow-hidden" : "document-preview-dialog"}>
          <DialogHeader className="min-w-0 shrink-0">
            <DialogTitle className={isPdf ? "truncate" : "break-all"} title={document.fileName}>{document.fileName}</DialogTitle>
            <DialogDescription className="sr-only">
              Aperçu de la pièce du dossier.
            </DialogDescription>
          </DialogHeader>
          {canvas(true)}
        </DialogContent>
      </Dialog>
    </>
  );
}
