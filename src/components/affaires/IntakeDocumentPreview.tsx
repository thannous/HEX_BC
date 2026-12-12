"use client";

import { affaireIntakeFileUrl, isAffaireIntakeCadDocument } from "@/lib/affaires/intake";

import { useEffect, useState } from "react";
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
import { IntakeDocumentTranscription } from "./IntakeDocumentTranscription";
import { IntakePdfPreview } from "./IntakePdfPreview";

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

function DriveVersionNotice({ projectId, documentId }: { projectId: string; documentId: string }) {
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
        <p className="py-2 font-semibold text-warning">Nouvelle version dans Google Drive.</p>
      )}
      {status === "unchanged" && <p className="py-2 text-muted-foreground">Même version que dans le dossier.</p>}
      {status === "unknown" && <p className="py-2 text-muted-foreground">Comparaison des versions Drive indisponible.</p>}
      {error && <p className="py-2 text-warning">{error}</p>}
    </div>
  );
}

export function IntakeDocumentPreview({
  target,
  projectId,
  document,
  onQuoteCover,
  canManage = false,
}: {
  projectId: string;
  document: DossierDocument;
  target?: { page: number };
  onQuoteCover?: () => void;
  /** Whether the reader may add a file to the dossier, such as the plotted PDF of a drawing. */
  canManage?: boolean;
}) {
  const [resource, setResource] = useState<{
    url: string;
    format: "pdf" | "image" | "text";
  } | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [cadEnlargeable, setCadEnlargeable] = useState(false);
  const format = dossierPreviewFormat(document);
  // A CAD original is read in the browser, where the other formats are shown as they come.
  const cad =
    isAffaireIntakeCadDocument(document.fileName) &&
    document.uploadStatus === "uploaded" &&
    !document.isBeingDeleted;
  const canExpand = cad ? cadEnlargeable : Boolean(resource);
  const endpoint = affaireIntakeFileUrl(projectId, document.documentId, "preview");
  useEffect(() => {
    if (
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
            payload?.error?.message ?? "Impossible d’ouvrir ce document.",
          );
        }
        const blob = await response.blob();
        if (abort.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setResource({ url: objectUrl, format });
      })
      .catch((cause) => {
        if (!abort.signal.aborted)
          setError(
            cause instanceof Error ? cause.message : "Aperçu indisponible.",
          );
      });
    return () => {
      abort.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [
    endpoint,
    format,
    document.uploadStatus,
    document.isBeingDeleted,
    attempt,
  ]);

  function canvas(large = false) {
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
              ? "Ce fichier n’est pas disponible."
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
    if (resource.format === "pdf")
      return <IntakePdfPreview url={resource.url} name={document.fileName} target={target} onQuoteCover={onQuoteCover} />;
    if (resource.format === "image") {
      // A private object URL is deliberately rendered without the public image optimizer.
      return (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          className="document-preview-image"
          src={resource.url}
          alt={document.fileName}
        />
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
          <span>Aperçu du document</span>
          <h2 title={document.fileName}>{document.fileName}</h2>
        </div>
        <button
          className="document-desk-icon"
          disabled={!canExpand}
          aria-label="Agrandir le document"
          onClick={() => setExpanded(true)}
        >
          <Maximize2 size={17} />
        </button>
      </div>
      {canManage && document.driveSource && document.uploadStatus === "uploaded" && !document.isBeingDeleted && (
        <DriveVersionNotice
          key={JSON.stringify([projectId, document.documentId, document.driveSource.revision, document.driveSource.connectionAvailable])}
          projectId={projectId}
          documentId={document.documentId}
        />
      )}
      <div className="document-preview-canvas">
        {cad ? (
          <IntakeCadPreview
            projectId={projectId}
            fileName={document.fileName}
            url={`${endpoint}?download=1`}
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
            projectId={projectId}
            documentId={document.documentId}
            refreshKey={`${document.classificationStatus ?? ""}:${document.classificationUpdatedAt ?? ""}`}
          />
        )}
      <div className="document-preview-footer">
        <p>
          {document.driveSource
            ? "Fichier lié depuis Google Drive"
            : "Fichier déposé dans l’affaire"}
          {document.sizeBytes
            ? ` · ${(document.sizeBytes / 1024 / 1024).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo`
            : ""}
        </p>
        <div>
          {canExpand && (
            <button
              className="document-desk-button"
              onClick={() => setExpanded(true)}
            >
              <Maximize2 size={14} />
              Agrandir
            </button>
          )}
          {document.uploadStatus === "uploaded" && !document.isBeingDeleted && (
            <a className="document-desk-button" href={`${endpoint}?download=1`}>
              <Download size={14} />
              Télécharger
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
      <Dialog open={expanded && !cad} onOpenChange={setExpanded}>
        <DialogContent size="xl" className="document-preview-dialog">
          <DialogHeader>
            <DialogTitle className="break-all">{document.fileName}</DialogTitle>
            <DialogDescription>
              Aperçu de la pièce du dossier.
            </DialogDescription>
          </DialogHeader>
          {canvas(true)}
        </DialogContent>
      </Dialog>
    </>
  );
}
