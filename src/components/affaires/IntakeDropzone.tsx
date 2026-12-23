"use client";

import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  AFFAIRE_INTAKE_ALLOWED_EXTENSIONS,
  AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES,
  AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL,
} from "@/lib/affaires/intake";
import {
  COCKPIT_OPEN_SURFACE_EVENT,
  type CockpitOpenSurfaceEventDetail,
} from "@/lib/cockpit/events";
import { AFFAIRE_INTAKE_MAX_BATCH_FILE_BYTES, AFFAIRE_INTAKE_MAX_BATCH_FILES } from "@/lib/affaires/intake-limits";
import { AffaireFileDropSurface } from "./AffaireFileDropSurface";
import { PlanExportImport } from "./PlanExportImport";
import type { PlanExportOrigin } from "@/lib/affaires/plan-export-origin";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { CheckIcon } from "lucide-react";
import type { IntakeUploadEvent, IntakeUploadResult } from "./IntakeUploadFeedback";

type FileResult = IntakeUploadResult;

type DropzoneState =
  | { phase: "idle" }
  | { phase: "uploading"; fileCount: number }
  | { phase: "done"; results: FileResult[] }
  | { phase: "error"; message: string };

type IntakeDropzoneProps = {
  projectId: string;
  onUploadComplete: (uploadId: string) => void;
  onRefresh?: () => void;
  compact?: boolean;
  hideSurface?: boolean;
  onUploadEvent?: (event: IntakeUploadEvent) => void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeFileResult(value: unknown): FileResult | null {
  if (!isRecord(value)) {
    return null;
  }

  if (
    typeof value.documentId !== "string" ||
    typeof value.fileName !== "string" ||
    (value.status !== "uploaded" && value.status !== "rejected")
  ) {
    return null;
  }

  return {
    documentId: value.documentId,
    fileName: value.fileName,
    status: value.status,
    rejectionReason:
      typeof value.rejectionReason === "string" ? value.rejectionReason : null,
  };
}

function extractUploadResponseData(payload: unknown): {
  uploadId: string;
  files: FileResult[];
} | null {
  const candidate =
    isRecord(payload) && payload.ok === true && isRecord(payload.data)
      ? payload.data
      : payload;

  if (!isRecord(candidate) || typeof candidate.uploadId !== "string") {
    return null;
  }

  if (!Array.isArray(candidate.files)) {
    return null;
  }

  const files = candidate.files
    .map(normalizeFileResult)
    .filter((file): file is FileResult => file !== null);

  if (files.length !== candidate.files.length) {
    return null;
  }

  return {
    uploadId: candidate.uploadId,
    files,
  };
}

function extractUploadErrorMessage(payload: unknown, status: number) {
  if (isRecord(payload)) {
    if (typeof payload.error === "string") {
      return payload.error;
    }

    if (isRecord(payload.error) && typeof payload.error.message === "string") {
      return payload.error.message;
    }
  }

  return `Erreur serveur (${status})`;
}

function validateFile(file: File): string | null {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!AFFAIRE_INTAKE_ALLOWED_EXTENSIONS.includes(ext as (typeof AFFAIRE_INTAKE_ALLOWED_EXTENSIONS)[number])) {
    return `"${file.name}" : extension .${ext} non supportee.`;
  }
  if (file.size <= 0) {
    return `"${file.name}" est vide.`;
  }
  if (file.size > AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES) {
    return `"${file.name}" depasse ${AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL}.`;
  }
  return null;
}

export function IntakeDropzone({
  projectId,
  onUploadComplete,
  compact = false,
  hideSurface = false,
  onUploadEvent,
}: IntakeDropzoneProps) {
  const inputId = `intake-dropzone-input-${projectId}`;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [state, setState] = useState<DropzoneState>({ phase: "idle" });
  const [announcement, setAnnouncement] = useState("");
  const [clientErrors, setClientErrors] = useState<string[]>([]);

  const isUploading = state.phase === "uploading";

  const handleFiles = useCallback(
    async (fileList: FileList | File[], origins?: ReadonlyMap<File, PlanExportOrigin>) => {
      const files = Array.from(fileList);
      if (files.length === 0) return false;

      const errors: string[] = [];
      const rejectedFiles: { fileName: string; message: string }[] = [];
      const validFiles: File[] = [];

      for (const file of files) {
        const error = validateFile(file);
        if (error) {
          errors.push(error);
          rejectedFiles.push({ fileName: file.name, message: error });
        } else {
          validFiles.push(file);
        }
      }

      setClientErrors(errors);

      if (validFiles.length === 0) {
        setAnnouncement(`${errors.length} fichier${errors.length > 1 ? "s" : ""} rejete${errors.length > 1 ? "s" : ""} localement.`);
        return false;
      }

      setState({ phase: "uploading", fileCount: validFiles.length });
      setAnnouncement(`Upload de ${validFiles.length} fichier${validFiles.length > 1 ? "s" : ""} en cours…`);

      // Bound each request without imposing an aggregate limit on the selection.
      const batches: File[][] = [];
      let batch: File[] = [];
      let bytes = 0;
      for (const file of validFiles) {
        if (batch.length && (bytes + file.size > AFFAIRE_INTAKE_MAX_BATCH_FILE_BYTES || batch.length >= AFFAIRE_INTAKE_MAX_BATCH_FILES)) {
          batches.push(batch);
          batch = [];
          bytes = 0;
        }
        batch.push(file);
        bytes += file.size;
      }
      if (batch.length) batches.push(batch);
      const pending = batches.map((files, index) => {
        const batchId = crypto.randomUUID();
        onUploadEvent?.({ type: "started", batchId, fileNames: files.map((file) => file.name), rejectedFiles: index === 0 ? rejectedFiles : [] });
        return { files, batchId };
      });
      const results: FileResult[] = [];
      const failures: string[] = [];
      for (const { files, batchId } of pending) {
        const formData = new FormData();
        for (const file of files) formData.append("files", file);
        if (origins) formData.append("planOrigins", JSON.stringify(files.map(file => origins.get(file))));
        try {
          const response = await fetch(`/api/affaires/${projectId}/intake/files`, {
            method: "POST",
            body: formData,
          });
          const payload = await response.json().catch(() => null);
          if (!response.ok) throw new Error(extractUploadErrorMessage(payload, response.status));
          const data = extractUploadResponseData(payload);
          if (!data || data.files.length !== files.length) throw new Error("Réponse upload invalide.");
          results.push(...data.files);
          onUploadEvent?.({ type: "completed", batchId, files: data.files });
          onUploadComplete(data.uploadId);
          wakeAnalysisProgress();
        } catch (error) {
          const message = userErrorMessage(error, "L’envoi n’a pas abouti. Réessayez.");
          failures.push(message);
          onUploadEvent?.({ type: "failed", batchId, message });
        }
      }
      if (failures.length) {
        const message = [...new Set(failures)].join(" ");
        setState({ phase: "error", message });
        setAnnouncement(`Erreur: ${message}`);
      } else {
        setState({ phase: "done", results });
        const uploaded = results.filter((file) => file.status === "uploaded").length;
        const rejected = results.length - uploaded;
        const parts: string[] = [];
        if (uploaded > 0) parts.push(`${uploaded} téléversé${uploaded > 1 ? "s" : ""}`);
        if (rejected > 0) parts.push(`${rejected} rejete${rejected > 1 ? "s" : ""}`);
        setAnnouncement(parts.join(", ") + ".");
      }
      return !failures.length && !rejectedFiles.length && results.every(file => file.status === "uploaded");
    },
    [projectId, onUploadComplete, onUploadEvent],
  );

  useEffect(() => {
    const handleOpenSurface = (event: Event) => {
      const detail = (event as CustomEvent<CockpitOpenSurfaceEventDetail>).detail;
      if (
        !detail ||
        detail.projectId !== projectId ||
        detail.surfaceId !== "intake-upload" ||
        !detail.files?.length
      ) {
        return;
      }

      void handleFiles(detail.files);
    };

    document.addEventListener(COCKPIT_OPEN_SURFACE_EVENT, handleOpenSurface);
    return () =>
      document.removeEventListener(COCKPIT_OPEN_SURFACE_EVENT, handleOpenSurface);
  }, [handleFiles, projectId]);

  const reset = useCallback(() => {
    setState({ phase: "idle" });
    setClientErrors([]);
    setAnnouncement("");
  }, []);

  return (
    <div>
      <AffaireFileDropSurface
        inputId={inputId}
        inputRef={inputRef}
        onFilesSelected={(files: FileList | File[]) => {
          void handleFiles(files);
        }}
        disabled={isUploading}
        compact={compact}
        uploadingFileCount={state.phase === "uploading" ? state.fileCount : null}
        triggerId={projectId}
        hiddenSurface={hideSurface}
      />

      <PlanExportImport disabled={isUploading} onImport={handleFiles} />

      {clientErrors.length > 0 && (
        <ul className="mt-2 space-y-1" role="alert">
          {clientErrors.map((err, i) => (
            <li key={i} className="text-xs font-medium text-danger">
              {err}
            </li>
          ))}
        </ul>
      )}

      {state.phase === "done" && state.results.length > 0 && (
        <div className="mt-4 space-y-2">
          {state.results.map((file) => (
            <div
              key={file.documentId}
              className="flex items-center gap-2 rounded-control border border-border bg-surface px-4 py-2 text-sm"
            >
              <span className="min-w-0 flex-1 truncate text-foreground-secondary">
                {file.fileName}
              </span>
              {file.status === "uploaded" ? (
                <CheckIcon className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              ) : (
                <span className="shrink-0 text-xs font-medium text-danger">
                  {file.rejectionReason ?? "Rejete"}
                </span>
              )}
            </div>
          ))}
          <button
            type="button"
            onClick={reset}
            className="mt-1 text-xs font-medium text-primary hover:underline"
          >
            Fermer le resume
          </button>
        </div>
      )}

      {state.phase === "error" && (
        <div className="mt-2 rounded-control border border-danger/20 bg-error-light px-4 py-2 text-sm text-danger" role="alert">
          {state.message}
          <button
            type="button"
            onClick={reset}
            className="ml-2 text-xs font-medium underline"
          >
            Réessayer
          </button>
        </div>
      )}

      {/* Live announcements for screen readers */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
    </div>
  );
}
