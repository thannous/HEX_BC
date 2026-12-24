"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useFileParser, type ParsedImportRow } from "@/hooks/useFileParser";
import { MAX_PDF_ZONE_REVIEW_BYTES, type ReviewedDpgfZone } from "@/lib/imports/pdf-zone-contract";
import type { TabularPdfImportReview } from "@/lib/imports/tabular-pdf";
import { OpenQuoteError } from "@/lib/text/delimited";
import { listOf } from "@/lib/text/list";
import { plural } from "@/lib/text/plural";

type RefreshOptions = {
  silent?: boolean;
};

export type ImportFileOptions = {
  headerRowNumber?: number | null;
  sourceDocumentId?: string | null;
};

export type UseImportFlowOptions = {
  projectId?: string | null;
};

export type ImportExecutionMode = "worker" | "server" | "unknown";

export type ImportListItem = {
  id: string;
  fileName: string;
  status: string;
  rowsCount: number | null;
  createdAt: string | null;
  mode: ImportExecutionMode;
};

export type TabularPdfDetectedRow = {
  rowIndex: number;
  cells: string[];
  position_uncertain?: true;
};

export type TabularPdfDetectedTable = {
  page: number;
  tableIndex: number;
  title: string | null;
  headers: string[];
  rows: TabularPdfDetectedRow[];
};

export type ApprovedPdfTable = {
  sourcePage: number;
  tableIndex: number;
};

export type TabularPdfReviewPayload = {
  source_sha256?: string;
  reviewedZones?: ReviewedDpgfZone[];
  source_file_name: string | null;
  source_document_id: string | null;
  tables: TabularPdfDetectedTable[];
  review: TabularPdfImportReview;
};

const CLIENT_PARSE_MAX_SIZE_BYTES = 5 * 1024 * 1024;

/** A file the browser read without any line: the server reads it again and decides (N13). Its own parser reads some
 * CSV files the browser's does not, such as carriage-return line ends; a file it finds empty is refused with the reason. */
class NoRowReadInBrowserError extends Error {}

/**
 * The reason a MergeOne API gives for a refusal: `{ error: { code, message } }`, or an older flat shape. An expired
 * session (« Unauthorized ») and a server failure (« Une erreur interne… ») say nothing about this request: the caller
 * keeps its own message for them.
 */
function apiErrorMessage(body: unknown, status: number): string | null {
  if (status === 401 || status >= 500 || !body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const error = record.error;
  const nested = error && typeof error === "object" ? coerceString((error as Record<string, unknown>).message) : null;
  return coerceString(error) ?? nested ?? coerceString(record.message) ?? coerceString(record.detail);
}
const POLLING_INTERVAL_MS = 3000;
const ACTIVE_IMPORT_STATUSES = new Set(["pending", "parsing", "processing"]);

function coerceString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return null;
}

function coerceNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeStatus(value: unknown): string {
  const status = coerceString(value);
  return status ? status.toLowerCase() : "unknown";
}

function normalizeMode(value: unknown): ImportExecutionMode {
  const raw = coerceString(value)?.toLowerCase();
  if (!raw) return "unknown";

  if (raw.includes("worker")) return "worker";
  if (raw.includes("server") || raw.includes("multipart")) return "server";
  return "unknown";
}

function pickListPayload(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;

  if (!payload || typeof payload !== "object") return [];
  const record = payload as Record<string, unknown>;
  const candidates = [record.imports, record.items, record.data, record.results];

  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
  }

  return [];
}

function normalizeImportItem(rawItem: unknown, index: number): ImportListItem {
  const fallbackId = `import-${index}-${Date.now()}`;

  if (!rawItem || typeof rawItem !== "object") {
    return {
      id: fallbackId,
      fileName: "Fichier inconnu",
      status: "unknown",
      rowsCount: null,
      createdAt: null,
      mode: "unknown",
    };
  }

  const item = rawItem as Record<string, unknown>;
  const id =
    coerceString(item.id) ??
    coerceString(item.import_id) ??
    coerceString(item.uuid) ??
    fallbackId;

  const fileName =
    coerceString(item.file_name) ??
    coerceString(item.fileName) ??
    coerceString(item.filename) ??
    coerceString(item.original_filename) ??
    "Fichier inconnu";

  const rowsCount =
    coerceNumber(item.rows_count) ??
    coerceNumber(item.rowsCount) ??
    coerceNumber(item.row_count) ??
    coerceNumber(item.line_count) ??
    coerceNumber(item.lines_count) ??
    coerceNumber(item.parsed_rows);

  const createdAt =
    coerceString(item.created_at) ??
    coerceString(item.createdAt) ??
    coerceString(item.updated_at) ??
    null;

  const status = normalizeStatus(item.status);
  const mode = normalizeMode(
    item.mode ?? item.parse_mode ?? item.parseMode ?? item.source
  );

  return {
    id,
    fileName,
    status,
    rowsCount,
    createdAt,
    mode,
  };
}

function normalizeImportList(payload: unknown): ImportListItem[] {
  const rawList = pickListPayload(payload);
  return rawList.map((item, index) => normalizeImportItem(item, index));
}

async function extractErrorMessage(
  response: Response,
  fallbackMessage: string
): Promise<string> {
  let responseBody: unknown;
  try {
    responseBody = await response.json();
  } catch {
    responseBody = null;
  }

  const detailedMessage = apiErrorMessage(responseBody, response.status);
  if (detailedMessage) return detailedMessage;

  return `${fallbackMessage} (HTTP ${response.status})`;
}

async function fetchImportsList(): Promise<ImportListItem[]> {
  const response = await fetch("/api/imports", {
    method: "GET",
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(await extractErrorMessage(response, "Impossible de charger les imports."));
  }

  if (response.status === 204) return [];

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = [];
  }

  return normalizeImportList(payload);
}

async function extractCreatedImportId(response: Response): Promise<string | null> {
  if (response.status === 204) return null;

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return null;
  }

  const pickId = (value: unknown): string | null => {
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    return (
      coerceString(record.id) ??
      coerceString(record.import_id) ??
      coerceString(record.uuid) ??
      null
    );
  };

  if (Array.isArray(payload)) {
    return pickId(payload[0] ?? null);
  }

  if (!payload || typeof payload !== "object") {
    return null;
  }

  const record = payload as Record<string, unknown>;
  return (
    pickId(record.data) ??
    pickId(record.import) ??
    pickId(record.result) ??
    pickId(record) ??
    null
  );
}

/** The rows of a DPGF whose quantity or price may stand in another column, said on every step that follows the upload. */
function pastHeadingsSentence(lines: readonly number[]) {
  const named = lines.slice(0, 5).map(String);
  if (lines.length > named.length) named.push(plural(lines.length - named.length, "autre"));
  return lines.length > 1
    ? `Les lignes ${listOf(named)} du fichier continuent après la dernière colonne titrée : vérifiez leurs guillemets et leurs séparateurs, leurs quantités et leurs prix peuvent être décalés.`
    : `La ligne ${lines[0]} du fichier continue après la dernière colonne titrée : vérifiez ses guillemets et ses séparateurs, sa quantité et son prix peuvent être décalés.`;
}

async function postWorkerImport(
  file: File,
  rows: ParsedImportRow[],
  parser: "csv" | "xlsx",
  headerRowNumber?: number | null,
  projectId?: string | null,
  sheetFirstRow?: number | null
): Promise<string | null> {
  const response = await fetch("/api/imports", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      mode: "worker",
      parseMode: "worker",
      parser,
      filename: file.name,
      sourceFormat: parser,
      mimeType: file.type || null,
      fileSizeBytes: file.size,
      headerRowNumber: headerRowNumber ?? null,
      projectId: projectId ?? null,
      sheetFirstRow: sheetFirstRow ?? null,
      rows,
    }),
  });

  if (!response.ok) {
    throw new Error(await extractErrorMessage(response, "Création de l'import impossible."));
  }

  return extractCreatedImportId(response);
}

async function postTabularPdfReview(file: File, sourceDocumentId?: string | null): Promise<TabularPdfReviewPayload> {
  const formData = new FormData();
  formData.append("file", file);
  if (sourceDocumentId) formData.append("sourceDocumentId", sourceDocumentId);

  const response = await fetch("/api/imports/tabular-pdf/review-file", {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    throw new Error(
      await extractErrorMessage(
        response,
        "Analyse du PDF tabulaire impossible."
      )
    );
  }

  const payload = (await response.json()) as unknown;
  if (!payload || typeof payload !== "object") {
    throw new Error("Réponse invalide lors de l'analyse du PDF tabulaire.");
  }

  const data =
    (payload as { data?: TabularPdfReviewPayload }).data ??
    (payload as TabularPdfReviewPayload);

  if (!data || typeof data !== "object" || !Array.isArray(data.tables)) {
    throw new Error("Réponse invalide lors de l'analyse du PDF tabulaire.");
  }

  return data;
}

async function pdfDigest(file: File) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function loadPdfForRegion(file: File, dossier?: { url: string; sha256?: string }) {
  if (!dossier) return file;
  let source = file;
  if (!file.size) {
    const response = await fetch(dossier.url, { cache: "no-store" });
    if (!response.ok) throw new Error("Impossible de charger le PDF du dossier.");
    source = new File([await response.blob()], file.name, { type: "application/pdf" });
  }
  if (!dossier.sha256 || await pdfDigest(source) !== dossier.sha256) {
    throw new Error("Le PDF du dossier a changé. Rouvrez la pièce avant de sélectionner une zone.");
  }
  return source;
}

async function postIntakeDpgfAction(projectId: string, documentId: string, body: object) {
  const response = await fetch(`/api/affaires/${encodeURIComponent(projectId)}/intake/files/${encodeURIComponent(documentId)}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    // This route answers { ok: false, error: { code, message } }, such as a Drive file changed since its link.
    throw new Error(await extractErrorMessage(response, "Impossible de traiter la DPGF du dossier."));
  }
  return response;
}

async function postReviewedPdfImport(input: {
  file: File;
  pdfReview: TabularPdfReviewPayload;
  approvedTables: ApprovedPdfTable[];
  projectId?: string | null;
}): Promise<string | null> {
  const response = await fetch("/api/imports", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      mode: "server",
      parseMode: "server",
      filename: input.file.name,
      sourceFormat: "pdf",
      sourceKind: "tabular_pdf",
      sourceFileName: input.pdfReview.source_file_name ?? input.file.name,
      sourceDocumentId: input.pdfReview.source_document_id,
      projectId: input.projectId ?? null,
      validation: {
        approvedTables: input.approvedTables,
      },
      tables: input.pdfReview.tables,
    }),
  });

  if (!response.ok) {
    throw new Error(await extractErrorMessage(response, "Création de l'import PDF impossible."));
  }

  return extractCreatedImportId(response);
}

type UploadProgressCallback = (progress: number) => void;

async function postServerFallback(
  file: File,
  reason: "worker_error" | "file_too_large",
  headerRowNumber?: number | null,
  projectId?: string | null,
  onProgress?: UploadProgressCallback
): Promise<string | null> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("mode", "server");
  formData.append("parseMode", "server");
  formData.append("fallbackReason", reason);
  if (typeof headerRowNumber === "number" && Number.isInteger(headerRowNumber)) {
    formData.append("headerRowNumber", String(headerRowNumber));
  }
  if (typeof projectId === "string" && projectId.trim().length > 0) {
    formData.append("projectId", projectId.trim());
  }

  // UX-6: Use XHR for upload progress on large files
  if (onProgress && typeof XMLHttpRequest !== "undefined") {
    return new Promise<string | null>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/imports");

      xhr.upload.addEventListener("progress", (e) => {
        if (e.lengthComputable && e.total > 0) {
          onProgress(Math.round((e.loaded / e.total) * 100));
        }
      });

      xhr.addEventListener("load", async () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress(100);
          try {
            const payload = JSON.parse(xhr.responseText) as unknown;
            // Mimic extractCreatedImportId inline
            const pickId = (value: unknown): string | null => {
              if (!value || typeof value !== "object") return null;
              const record = value as Record<string, unknown>;
              return coerceString(record.id) ?? coerceString(record.import_id) ?? coerceString(record.uuid) ?? null;
            };
            if (Array.isArray(payload)) {
              resolve(pickId(payload[0] ?? null));
            } else if (payload && typeof payload === "object") {
              const record = payload as Record<string, unknown>;
              resolve(pickId(record.data) ?? pickId(record.import) ?? pickId(record.result) ?? pickId(record) ?? null);
            } else {
              resolve(null);
            }
          } catch {
            resolve(null);
          }
        } else {
          let message = `Création de l'import impossible. (HTTP ${xhr.status})`;
          try {
            message = apiErrorMessage(JSON.parse(xhr.responseText), xhr.status) ?? message;
          } catch { /* keep default */ }
          reject(new Error(message));
        }
      });

      xhr.addEventListener("error", () => reject(new Error("Erreur réseau lors de l'envoi du fichier.")));
      xhr.addEventListener("abort", () => reject(new Error("Envoi du fichier annulé.")));

      xhr.send(formData);
    });
  }

  const response = await fetch("/api/imports", {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    throw new Error(await extractErrorMessage(response, "Création de l'import impossible."));
  }

  return extractCreatedImportId(response);
}

export function useImportFlow(options?: UseImportFlowOptions) {
  const { parseFile } = useFileParser();
  const projectId = options?.projectId ?? null;

  const [imports, setImports] = useState<ImportListItem[]>([]);
  const [isLoadingImports, setIsLoadingImports] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [workerError, setWorkerError] = useState<string | null>(null);
  const [modeMessage, setModeMessage] = useState<string | null>(null);
  const [pastHeadingsNotice, setPastHeadingsNotice] = useState<string | null>(null);
  const [lastMode, setLastMode] = useState<ImportExecutionMode | null>(null);
  const hasLoadedOnceRef = useRef(false);

  const refreshImports = useCallback(
    async (options?: RefreshOptions) => {
      const silent = options?.silent ?? false;
      const shouldShowLoader = !hasLoadedOnceRef.current;

      if (shouldShowLoader) setIsLoadingImports(true);
      if (!shouldShowLoader && !silent) setIsRefreshing(true);

      try {
        const nextImports = await fetchImportsList();
        setImports(nextImports);
        if (!silent) setLoadError(null);
      } catch (error) {
        if (!silent) {
          setLoadError(
            error instanceof Error
              ? error.message
              : "Impossible de charger la liste des imports."
          );
        }
      } finally {
        hasLoadedOnceRef.current = true;
        setIsLoadingImports(false);
        if (!silent) setIsRefreshing(false);
      }
    },
    []
  );

  const [lastImportId, setLastImportId] = useState<string | null>(null);

  const importFile = useCallback(
    async (file: File, options?: ImportFileOptions): Promise<boolean> => {
      setIsSubmitting(true);
      setUploadProgress(null);
      setSubmitError(null);
      setWorkerError(null);
      setModeMessage(null);
      setPastHeadingsNotice(null);
      setLastMode(null);
      setLastImportId(null);

      try {
        const headerRowNumber = options?.headerRowNumber ?? null;
        const shouldTryWorker = file.size <= CLIENT_PARSE_MAX_SIZE_BYTES;
        let createdImportId: string | null = null;

        if (options?.sourceDocumentId && projectId) {
          const response = await postIntakeDpgfAction(projectId, options.sourceDocumentId, { action: "import" });
          createdImportId = await extractCreatedImportId(response);
          setModeMessage("DPGF du dossier traitée par le serveur.");
          setLastMode("server");
        } else if (shouldTryWorker) {
          try {
            const parsed = await parseFile(file, { headerRowNumber });
            if (parsed.rows.length === 0) throw new NoRowReadInBrowserError();
            createdImportId = await postWorkerImport(
              file,
              parsed.rows,
              parsed.parser,
              headerRowNumber,
              projectId,
              parsed.sheetFirstRow
            );
            if (parsed.pastHeadings?.shiftedLines.length) setPastHeadingsNotice(pastHeadingsSentence(parsed.pastHeadings.shiftedLines));
            setModeMessage(
              "Fichier traité dans votre navigateur, envoi terminé."
            );
            setLastMode("worker");
          } catch (workerFailure) {
            // The server's reader would merge the rows that follow the quote into one cell, without a word.
            if (workerFailure instanceof OpenQuoteError) throw workerFailure;
            const workerFailureMessage = workerFailure instanceof NoRowReadInBrowserError
              ? null
              : workerFailure instanceof Error
                ? workerFailure.message
                : "L'analyse locale du fichier a échoué.";
            if (workerFailureMessage) setWorkerError(workerFailureMessage);
            try {
              createdImportId = await postServerFallback(
                file,
                "worker_error",
                headerRowNumber,
                projectId,
                setUploadProgress
              );
            } catch (serverRefusal) {
              // The server refused the file for the reason the browser gave: it is shown once, as the refusal.
              if (serverRefusal instanceof Error && serverRefusal.message === workerFailureMessage) setWorkerError(null);
              throw serverRefusal;
            }
            setModeMessage(
              "Fichier envoyé au serveur pour traitement."
            );
            setLastMode("server");
          }
        } else {
          createdImportId = await postServerFallback(
            file,
            "file_too_large",
            headerRowNumber,
            projectId,
            setUploadProgress
          );
          setModeMessage(
            "Fichier volumineux, envoyé au serveur pour traitement."
          );
          setLastMode("server");
        }

        if (createdImportId) {
          setLastImportId(createdImportId);
        }

        try {
          const nextImports = await fetchImportsList();
          setImports(nextImports);
          if (!createdImportId && nextImports.length > 0) {
            setLastImportId(nextImports[0].id);
          }
          setLoadError(null);
        } catch (refreshError) {
          setLoadError(
            refreshError instanceof Error
              ? refreshError.message
              : "Impossible de charger la liste des imports."
          );
        }

        return true;
      } catch (error) {
        setSubmitError(
          error instanceof Error
            ? error.message
            : "Impossible de lancer l'import."
        );
        return false;
      } finally {
        setIsSubmitting(false);
      }
    },
    [parseFile, projectId]
  );

  const reviewTabularPdfFile = useCallback(async (file: File, sourceDocumentId?: string | null) => {
    if (sourceDocumentId && projectId) {
      const response = await postIntakeDpgfAction(projectId, sourceDocumentId, { action: "review_pdf" });
      const payload = await response.json() as { data: TabularPdfReviewPayload };
      return payload.data;
    }
    return postTabularPdfReview(file, sourceDocumentId);
  }, [projectId]);

  const importReviewedPdfFile = useCallback(
    async (input: {
      file: File;
      pdfReview: TabularPdfReviewPayload;
      approvedTables: ApprovedPdfTable[];
      sourceDocumentId?: string | null;
    }): Promise<boolean> => {
      setIsSubmitting(true);
      setUploadProgress(null);
      setSubmitError(null);
      setWorkerError(null);
      setModeMessage(null);
      setPastHeadingsNotice(null);
      setLastMode(null);
      setLastImportId(null);

      try {
        let createdImportId: string | null;
        if (input.pdfReview.reviewedZones?.length) {
          const fromDossier = Boolean(input.sourceDocumentId && projectId);
          const selection = {
            approvedTables: input.approvedTables,
            reviewedZones: input.pdfReview.reviewedZones,
            sourceSha256: fromDossier ? input.pdfReview.source_sha256 : await pdfDigest(input.file),
          };
          const body = JSON.stringify({ action: "import_zones", ...selection });
          if (new Blob([body]).size > MAX_PDF_ZONE_REVIEW_BYTES) {
            throw new Error("Les zones retenues sont trop volumineuses. Réduisez la sélection.");
          }
          if (projectId && input.sourceDocumentId) {
            createdImportId = await extractCreatedImportId(await postIntakeDpgfAction(projectId, input.sourceDocumentId, {
              action: "import_zones", ...selection,
            }));
          } else {
            const form = new FormData();
            form.append("file", input.file);
            if (projectId) form.append("projectId", projectId);
            form.append("reviewedPdfSelection", JSON.stringify(selection));
            const response = await fetch("/api/imports", { method: "POST", body: form });
            if (!response.ok) throw new Error(await extractErrorMessage(response, "Import des zones impossible."));
            createdImportId = await extractCreatedImportId(response);
          }
        } else if (projectId && input.sourceDocumentId) {
          createdImportId = await extractCreatedImportId(await postIntakeDpgfAction(projectId, input.sourceDocumentId, {
            action: "import", approvedTables: input.approvedTables, sourceSha256: input.pdfReview.source_sha256,
          }));
        } else {
          createdImportId = await postReviewedPdfImport({ ...input, projectId });
        }

        if (createdImportId) {
          setLastImportId(createdImportId);
        }
        setModeMessage(
          "PDF tabulaire valide, import canonique créé."
        );
        setLastMode("server");

        try {
          const nextImports = await fetchImportsList();
          setImports(nextImports);
          if (!createdImportId && nextImports.length > 0) {
            setLastImportId(nextImports[0].id);
          }
          setLoadError(null);
        } catch (refreshError) {
          setLoadError(
            refreshError instanceof Error
              ? refreshError.message
              : "Impossible de charger la liste des imports."
          );
        }

        return true;
      } catch (error) {
        setSubmitError(
          error instanceof Error
            ? error.message
            : "Impossible de lancer l'import PDF."
        );
        return false;
      } finally {
        setIsSubmitting(false);
      }
    },
    [projectId]
  );

  useEffect(() => {
    void refreshImports();
  }, [refreshImports]);

  const isPolling = useMemo(
    () => imports.some((item) => ACTIVE_IMPORT_STATUSES.has(item.status)),
    [imports]
  );

  useEffect(() => {
    if (!isPolling) return;

    const intervalId = window.setInterval(() => {
      void refreshImports({ silent: true });
    }, POLLING_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [isPolling, refreshImports]);

  const refreshNow = useCallback(async () => {
    await refreshImports();
  }, [refreshImports]);

  return {
    imports,
    isLoadingImports,
    isRefreshing,
    isSubmitting,
    uploadProgress,
    isPolling,
    loadError,
    submitError,
    workerError,
    modeMessage,
    pastHeadingsNotice,
    lastMode,
    lastImportId,
    maxClientParseSizeBytes: CLIENT_PARSE_MAX_SIZE_BYTES,
    importFile,
    reviewTabularPdfFile,
    importReviewedPdfFile,
    refreshImports: refreshNow,
  };
}
