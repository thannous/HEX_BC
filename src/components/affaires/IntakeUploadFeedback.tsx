"use client";

import { useCallback, useEffect, useState } from "react";
import { LoaderCircleIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { dossierDocumentState, type DossierDocument } from "@/lib/affaires/document-triage";
import { useDossierPoll } from "./useAffaireDossier";

export type IntakeUploadResult = {
  documentId: string;
  fileName: string;
  status: "uploaded" | "rejected";
  rejectionReason: string | null;
};

export type IntakeUploadEvent =
  | { type: "started"; batchId: string; fileNames: string[]; rejectedFiles: { fileName: string; message: string }[] }
  | { type: "completed"; batchId: string; files: IntakeUploadResult[] }
  | { type: "failed"; batchId: string; message: string };

type UploadEntry = {
  key: string;
  projectId: string;
  batchId: string;
  fileName: string;
  phase: "uploading" | "integrating" | "failed";
  documentId?: string;
  message?: string;
};

const EMPTY_DOCUMENTS: DossierDocument[] = [];

// `reload` reads the dossier again (useAffaireDossier): the documents it brings come back through
// `documents`, which retire the entries they integrate. `batchPending`: a batch of the affaire is still
// analysed (its brief is written after its pieces are classified); the reads go on until it ends.
export function useIntakeUploadFeedback(projectId: string, dossierDocuments: DossierDocument[] | undefined, reload: () => Promise<unknown>,
  batchPending = false) {
  const documents = dossierDocuments ?? EMPTY_DOCUMENTS;
  const [entries, setEntries] = useState<UploadEntry[]>([]);
  const integrated = new Set(documents.filter((document) => document.uploadStatus === "uploaded" && dossierDocumentState(document) !== "processing").map((document) => document.documentId));
  const files = entries.filter((entry) => entry.projectId === projectId && !(entry.phase === "integrating" && entry.documentId && integrated.has(entry.documentId))).map((entry) => ({ ...entry,
    label: entry.phase === "uploading" ? "Chargement en cours…" : entry.phase === "failed" ? entry.message ?? "Ajout impossible. Réessayez."
      : documents.some((document) => document.documentId === entry.documentId) ? "Analyse en cours…" : "Intégration au dossier…",
  }));
  const awaitingIntegration = files.some((entry) => entry.phase === "integrating");

  const onUploadEvent = useCallback((event: IntakeUploadEvent) => {
    setEntries((prior) => {
      if (event.type === "started") return [...prior, ...event.fileNames.map((fileName, index): UploadEntry => ({
        key: `${event.batchId}:${index}`, projectId, batchId: event.batchId, fileName, phase: "uploading",
      })), ...event.rejectedFiles.map((file, index): UploadEntry => ({
        key: `${event.batchId}:rejected:${index}`, projectId, batchId: `${event.batchId}:rejected`, fileName: file.fileName, phase: "failed", message: file.message,
      }))];
      if (event.type === "failed") return prior.map((entry) => entry.batchId === event.batchId ? { ...entry, phase: "failed", message: event.message } : entry);
      return [...prior.filter((entry) => entry.batchId !== event.batchId), ...event.files.map((file, index): UploadEntry => ({
        key: `${event.batchId}:${index}`, projectId, batchId: event.batchId, fileName: file.fileName, documentId: file.documentId,
        phase: file.status === "uploaded" ? "integrating" : "failed", message: file.rejectionReason ?? undefined,
      }))];
    });
  }, [projectId]);

  useEffect(() => {
    // Retire by server identity, so another file with the same name cannot finish an upload.
    const completed = new Set(documents.filter((document) => document.uploadStatus === "uploaded" && dossierDocumentState(document) !== "processing").map((document) => document.documentId));
    const retired = (entry: UploadEntry) => entry.projectId === projectId && entry.phase === "integrating" && Boolean(entry.documentId) && completed.has(entry.documentId!);
    // Ask for nothing when nothing retires. While React holds an earlier update back behind a
    // server render in flight, it replays the later ones at every render and the entries change
    // identity each time: an update asked here on every change would then render without end.
    if (!entries.some(retired)) return;
    setEntries((prior) => prior.filter((entry) => !retired(entry)));
  }, [documents, entries, projectId]);

  // One read at a time, two seconds after the previous answer: on a fixed two-second rhythm, a
  // server that answers in two seconds or more would pile its reads up.
  useDossierPoll(awaitingIntegration || batchPending, reload, { intervalMs: 2000 });

  const dismissFailure = useCallback((key: string) => setEntries((prior) => prior.filter((entry) => entry.key !== key || entry.phase !== "failed")), []);
  return { files, onUploadEvent, dismissFailure };
}

export type IntakeUploadFeedbackState = ReturnType<typeof useIntakeUploadFeedback>;

export function IntakeUploadFeedback({ feedback }: { feedback: IntakeUploadFeedbackState }) {
  if (feedback.files.length === 0) return null;
  return <div className="mb-4 space-y-2 rounded-card border border-border bg-surface p-4" aria-label="Ajout de documents">
    <p className="text-sm font-medium" role="status">{feedback.files.some((file) => file.phase !== "failed") ? "Ajout des documents au dossier…" : "Certains documents n’ont pas pu être ajoutés."}</p>
    {feedback.files.map((file) => <div key={file.key} className="flex items-center gap-2 text-sm" role={file.phase === "failed" ? "alert" : undefined}>
      {file.phase !== "failed" ? <LoaderCircleIcon className="h-4 w-4 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" /> : null}
      <span className="min-w-0 flex-1 break-words">{file.fileName} — {file.label}</span>
      {file.phase === "failed" ? <Button type="button" variant="ghost" size="sm" onClick={() => feedback.dismissFailure(file.key)}>Masquer</Button> : null}
    </div>)}
  </div>;
}
