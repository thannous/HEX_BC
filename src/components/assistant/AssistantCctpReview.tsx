"use client";

import { PdfNavigation } from "@/components/plan-traces/PdfNavigation";

import { useEffect, useRef, useState } from "react";

import { readAssistantCctpFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { readSourceCoverageCitationPdf } from "@/components/estimates/source-reference/source-reference-client";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { AssistantCctpCitation, AssistantCctpReview as CctpReview } from "@/lib/assistant/workflow-contract";
import type { AssistantWorkflowOwner } from "@/lib/assistant/workflow-server";
import { userErrorMessage } from "@/lib/http/user-error-message";

function CitationPdf({ versionId, citation }: { versionId: string; citation: AssistantCctpCitation }) {
  const [preview, setPreview] = useState<{ url: string; name: string } | { error: string }>();
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    void readSourceCoverageCitationPdf(versionId, citation, controller.signal).then(({ blob, copy }) => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setPreview({ url, name: copy.fileName });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setPreview({ error: userErrorMessage(error, "La copie du CCTP est indisponible.") });
      }
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [versionId, citation]);

  if (!preview) return <p role="status">Ouverture du PDF à la page {citation.page}…</p>;
  if ("error" in preview) return <p role="alert" className="text-destructive">{preview.error}</p>;
  const title = `${preview.name} · page PDF ${citation.page}`;
  return (
    <PdfNavigation url={preview.url} name={preview.name} page={citation.page}>
      <iframe title={title} src={`${preview.url}#page=${citation.page}`}
        className="h-[50vh] min-h-64 w-full rounded-control border" />
    </PdfNavigation>
  );
}

export default function AssistantCctpReview({ owner, workflow, onClose }: {
  owner: AssistantWorkflowOwner; workflow: CctpReview; onClose(): void;
}) {
  const content = useRef<HTMLDivElement>(null);
  const [report, setReport] = useState(workflow.report);
  // A card's link opens its own requirement's citation; a model's request opens the first one.
  const [citation, setCitation] = useState<AssistantCctpCitation | null>(
    workflow.focus ? workflow.report.items.find((item) => item.id === workflow.focus)?.citation ?? null
      : workflow.openFirst ? workflow.report.items.find((item) => item.citation)?.citation ?? null : null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const nextAfterId = report.nextAfterId;

  async function nextPage(after: string) {
    setLoading(true);
    setError(undefined);
    try {
      const result = await readAssistantCctpFromPage(owner, workflow.versionId, { apres: after });
      if (!result.ok) return setError(result.message);
      setCitation(null);
      setReport(result.data);
    } catch {
      setError("Les exigences suivantes n’ont pas pu être lues.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Sheet open modal={false} closeOnOutsidePress={false} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent overlayProps={{ className: "pointer-events-none bg-transparent supports-backdrop-filter:backdrop-blur-none" }}
        className="w-full gap-0 sm:w-[min(48rem,55vw)] sm:max-w-none">
        <SheetHeader>
          <SheetTitle>Revue du CCTP</SheetTitle>
          <SheetDescription>Exigences du CCTP encore à arbitrer pour le devis ouvert.</SheetDescription>
        </SheetHeader>
        <div ref={content} className="min-h-0 flex-1 space-y-4 overflow-auto px-4 pb-4">
          {citation ? <CitationPdf versionId={workflow.versionId} citation={citation}
            key={`${citation.copyId}:${citation.page}`} /> : null}
          {report.items.length ? (
            <ul className="space-y-4">
              {report.items.map((item) => (
                <li key={item.id} className="space-y-2 rounded-control border p-4">
                  <p className="break-words font-medium">{item.prescription}</p>
                  {item.citation ? (
                    <>
                      <p className="break-words text-muted-foreground">{item.citation.excerpt}</p>
                      <Button type="button" variant="outline" size="sm" onClick={() => {
                        setCitation(item.citation);
                        content.current?.scrollTo({ top: 0 });
                      }}>
                        Ouvrir la page PDF {item.citation.page}
                      </Button>
                    </>
                  ) : <p className="text-muted-foreground">Aucune citation consultable</p>}
                </li>
              ))}
            </ul>
          ) : <p>Aucune exigence à arbitrer sur cette page de résultats.</p>}
          {nextAfterId ? (
            <Button type="button" variant="outline" disabled={loading} onClick={() => void nextPage(nextAfterId)}>
              {loading ? "Chargement…" : "Exigences suivantes"}
            </Button>
          ) : null}
          {error ? <p role="alert" className="text-destructive">{error}</p> : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
