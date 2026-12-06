"use client";

import Link from "next/link";
import { Check, X } from "lucide-react";

import { Spinner } from "@/components/ui/spinner";
import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import { splitAssistantText } from "@/lib/assistant/client-stream";
import { assistantPageDestinationLink } from "@/lib/assistant/page-context";
import type { AssistantActivity } from "@/lib/assistant/threads-server";

/**
 * An answer with its citations. A cited line opens in the estimate it belongs
 * to. A cited page opens the dossier's own preview of the document at that
 * page, in a new tab so that the editor stays as it was. Document citations are
 * links only once the server checked the answer: it keeps only the pages the
 * answer read. While the answer is written, or if it was kept on screen without
 * the server's word, they stay plain text.
 */
export function AnswerText({ text, streaming, projectId, verified, planProof, pageGuide }: {
  text: string; streaming: boolean; projectId?: string; verified: boolean; planProof?: boolean; pageGuide?: boolean;
}) {
  return (
    <p className="whitespace-pre-wrap break-words text-sm leading-reading text-foreground">
      {splitAssistantText(text, streaming).map((part, index) => {
        if (part.type === "text") return part.value;
        if (part.type === "line") {
          if (!projectId) return part.label;
          return (
            <Link
              key={`${part.id}-${index}`}
              href={`/dashboard/estimates/${part.versionId}/edit?focusItemId=${part.id}`}
              className="font-medium text-primary underline underline-offset-2"
              data-testid="assistant-line-link"
            >
              {part.label}
            </Link>
          );
        }
        if (part.type === "navigation") {
          if (!verified || !projectId || !pageGuide) return part.label;
          const { href, label } = assistantPageDestinationLink(projectId, part.destination);
          return <Link key={`${href}-${index}`} href={href} className="font-medium text-primary underline underline-offset-2">{label}</Link>;
        }
        if (!verified || !projectId || (part.type === "plan" && !planProof)) return part.label;
        const document = part.type === "document";
        const href = document ? affaireIntakeFileUrl(projectId, part.documentId, "preview")
          : `/api/takeoff/jobs/${part.jobId}/vector-plans/${part.fileId}`;
        return (
          <a
            key={`${href}-${part.page}-${index}`}
            href={`${href}#page=${part.page}`}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-primary underline underline-offset-2"
            data-testid={document ? "assistant-document-link" : "assistant-plan-link"}
          >
            {part.label}
          </a>
        );
      })}
    </p>
  );
}

/** The reads an answer made, each with whether it succeeded, and the one running while it is written. */
export function ActivityList({ activity, running, label }: { activity: AssistantActivity[]; running?: string | null; label?: string }) {
  if (activity.length === 0 && !running) return null;
  return (
    <ul aria-label={label} className="space-y-1 text-xs text-muted-foreground" data-testid="assistant-activity">
      {activity.map((entry, index) => (
        <li key={`${entry.name}-${index}`} className="flex items-center gap-2">
          {entry.ok ? <Check aria-hidden="true" className="size-3" /> : <X aria-hidden="true" className="size-3" />}
          <span>{entry.activity}{entry.ok ? "" : " (refusée)"}</span>
        </li>
      ))}
      {running ? (
        <li className="flex items-center gap-2">
          <Spinner className="size-3" aria-label="En cours" />
          <span>{running}…</span>
        </li>
      ) : null}
    </ul>
  );
}
