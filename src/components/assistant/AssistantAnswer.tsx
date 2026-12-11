"use client";

import { memo } from "react";
import Link from "next/link";
import { X } from "lucide-react";

import { useUiLanguage } from "@/components/i18n/ui-copy";
import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import { splitAssistantText } from "@/lib/assistant/client-stream";
import { assistantPageDestinationLink } from "@/lib/assistant/page-context";
import type { AssistantActivity } from "@/lib/assistant/threads-server";
import { cn } from "@/lib/utils";

/**
 * An answer with its citations. A cited line opens in the estimate it belongs
 * to. A cited page opens the dossier's own preview of the document at that
 * page, in a new tab so that the editor stays as it was. Document citations are
 * links only once the server checked the answer: it keeps only the pages the
 * answer read. While the answer is written, or if it was kept on screen without
 * the server's word, they stay plain text.
 */
// Previously answered messages keep their citations while the next answer streams.
export const AnswerText = memo(function AnswerText({ text, streaming, projectId, verified, planProof, pageGuide, className }: {
  text: string; streaming: boolean; projectId?: string; verified: boolean; planProof?: boolean; pageGuide?: boolean;
  className?: string;
}) {
  return (
    <p className={cn("m-0 whitespace-pre-wrap break-words text-sm leading-reading text-foreground", className)}>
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
});

/** An answer as the member reads it, to be said: its citations by their labels, never their ids. */
export function answerReading(text: string) {
  return splitAssistantText(text, false).map((part) => part.type === "text" ? part.value : part.label).join("");
}

/** The user's question in the conversation: a Sable block at the end side. */
export const USER_BUBBLE = "flex w-fit max-w-[85%] flex-col gap-1 self-end rounded-control bg-(--workbook-composer-control) p-2 text-sm leading-reading text-(--workbook-composer-text)";

/**
 * While the assistant reads: one quiet line naming the reading (« Lecture du devis… »), else that it answers. It takes
 * the place of a list of readings: once the answer is there, nothing of it stays (`FailedReadings` keeps what failed).
 */
export function ReadingLine({ text }: { text: string }) {
  // A tool's activity is a catalogued sentence (PAGE_TOOL_ACTIVITY_LABELS), shown with its ellipsis.
  const translate = useUiLanguage().text;
  const shown = text.endsWith("…") ? translate(text.slice(0, -1)) + "…" : translate(text);
  return (
    <p className="m-0 flex min-w-0 items-center gap-2 text-xs text-(--workbook-composer-muted)" data-testid="assistant-reading">
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-(--workbook-composer-muted)" />
      <span className="min-w-0 truncate">{shown}</span>
    </p>
  );
}

/** The readings of an answer that failed, said under it once answered; those that worked leave no trace. */
export function FailedReadings({ activity }: { activity: readonly AssistantActivity[] }) {
  const translate = useUiLanguage().text;
  const failed = activity.filter((entry) => !entry.ok);
  if (!failed.length) return null;
  return (
    <ul aria-label="Lectures refusées" className="m-0 flex list-none flex-col gap-1 p-0 text-xs text-(--workbook-composer-muted)"
      data-testid="assistant-activity">
      {failed.map((entry, index) => (
        <li key={`${entry.name}-${index}`} className="flex items-center gap-2">
          <X aria-hidden="true" className="size-3 shrink-0" />
          <span>{translate(entry.activity)} ({translate("refusée")})</span>
        </li>
      ))}
    </ul>
  );
}

/** The sources under an answer, in the figures' type (mono 12): each opens the document at its page. */
export function AnswerSources({ sources }: { sources: readonly { href: string; label: string }[] }) {
  if (!sources.length) return null;
  return (
    <ul aria-label="Sources" className="m-0 flex list-none flex-wrap items-center gap-x-4 gap-y-1 p-0">
      {sources.map(({ href, label }) => <li key={href} className="min-w-0">
        <Link href={href} className="typo-data text-(--workbook-composer-accent) underline underline-offset-2 hover:text-(--workbook-composer-accent-hover) max-lg:inline-flex max-lg:min-h-11 max-lg:items-center">
          {label}
        </Link>
      </li>)}
    </ul>
  );
}
