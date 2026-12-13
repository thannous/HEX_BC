"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { consultationDeadline, type ConsultationDeadline } from "@/lib/affaires/consultation-deadline";
import { dossierDocumentState, dossierPreviewFormat, savedCategory, type DossierDocument } from "@/lib/affaires/document-triage";
import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import { deadlineFromInput, formatSubmissionDeadline } from "@/lib/affaires/submission-deadline";

/** Use the authenticated preview in the browser. No OCR or partial-document guesses. */
async function readDeadline(url: string, signal: AbortSignal) {
  const { openPlanPdf } = await import("@/lib/takeoff/plan-pdf-client");
  if (signal.aborted) return null;
  const task = await openPlanPdf(url);
  const close = () => { void task.destroy().catch(() => undefined); };
  signal.addEventListener("abort", close, { once: true });
  try {
    const opened = task.promise;
    if (signal.aborted) {
      close();
      return await opened.then(() => null, () => null);
    }
    const pdf = await opened;
    if (pdf.numPages > 40) return null;
    const pages: string[] = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      if (signal.aborted) return null;
      const page = await pdf.getPage(index);
      const content = await page.getTextContent();
      const text = content.items.flatMap(item => "str" in item ? [item.str] : []).join(" ").trim();
      page.cleanup();
      if (!text || text.length > 50_000) return null;
      pages.push(text);
    }
    return consultationDeadline(pages);
  } finally {
    signal.removeEventListener("abort", close);
    if (!signal.aborted) close();
  }
}

function DeadlineFromPdf({ url, fileName, onChoose }: {
  url: string; fileName: string; onChoose: (deadline: string) => void;
}) {
  const [proposal, setProposal] = useState<ConsultationDeadline | null>();
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setProposal(null);
    }, 15_000);
    void readDeadline(url, controller.signal).catch(() => null).then(result => {
      window.clearTimeout(timeout);
      if (!controller.signal.aborted) setProposal(result);
    });
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [url]);

  return <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground" role="status">
    {proposal ? (
      <Button variant="link" size="xs" className="whitespace-normal text-left" type="button" onClick={() => onChoose(proposal.value)}>
        Reprendre le {formatSubmissionDeadline(deadlineFromInput(proposal.value))}
      </Button>
    ) : proposal === undefined ? "Lecture du règlement…" : "Date à vérifier dans le règlement"}
    <a href={proposal ? url + "#page=" + proposal.page : url} target="_blank" rel="noopener noreferrer"
      className="wrap-anywhere underline">{fileName}{proposal && ` · p. ${proposal.page}`} ↗</a>
  </div>;
}

export function ConsultationDeadlineSuggestion({ projectId, documents, onChoose }: {
  projectId: string; documents: readonly DossierDocument[]; onChoose: (deadline: string) => void;
}) {
  const rules = documents.filter(doc => savedCategory(doc) === "reglement" && !doc.isBeingDeleted);
  if (rules.length !== 1) return null;
  const [rule] = rules;
  if (dossierDocumentState(rule) !== "valid" || dossierPreviewFormat(rule) !== "pdf" ||
    rule.driveSource?.connectionAvailable === false || (rule.sizeBytes ?? 0) > 16 * 1024 ** 2) return null;
  const url = affaireIntakeFileUrl(projectId, rule.documentId, "preview");
  return <DeadlineFromPdf key={url + (rule.classificationUpdatedAt ?? "")} url={url} fileName={rule.fileName} onChoose={onChoose} />;
}
