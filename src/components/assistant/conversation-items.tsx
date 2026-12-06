"use client";

import { Paperclip } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { ASSISTANT_CEILING_MESSAGE } from "@/lib/assistant/request-settings";
import type { WorkbookSnapshot } from "@/lib/assistant/session-context";

import { AnswerSources, AnswerText, FailedReadings, USER_BUBBLE } from "./AssistantAnswer";
import type { ConversationCardItem } from "./conversation-cards";
import type { ConversationMessage } from "./use-conversation-store";

/** One thing the conversation shows: a message, a card, or a word under a question. */
export type ConversationItem = { key: string; assistant: boolean; node: ReactNode; answer?: boolean };

/** Said under a question asked again after it was sent with files: a retry does not send them again. */
export const RETRY_WITHOUT_FILES = "« Réessayer » repose la question sans ses fichiers joints. Pour qu’ils soient lus, posez-la de nouveau en les joignant avec « Joindre des fichiers ».";

/**
 * The conversation's messages and cards, in order: each card after the message it followed (before any message when
 * that message is not here), a running workflow's card of another conversation after the last message.
 */
export function conversationItems({ messages, cards, full, failed, retried, workbook, onWorkbookExclusion }: {
  messages: readonly ConversationMessage[];
  cards: readonly ConversationCardItem[];
  /** The whole conversation is shown: an answer is not held to a few lines. */
  full: boolean;
  /** A failure is said under the conversation: an answer that failed says nothing more. */
  failed: boolean;
  /** The question « Réessayer » would ask again. */
  retried: ConversationMessage | null;
  workbook: { messageId: string; snapshot: WorkbookSnapshot; criterion: string } | null;
  onWorkbookExclusion(snapshot: WorkbookSnapshot, criterion: string): void;
}): ConversationItem[] {
  const shownIds = new Set(messages.map(({ id }) => id));
  const items: ConversationItem[] = cards.filter(({ after, trailing }) => !trailing && (after === null || !shownIds.has(after)));
  for (const message of messages) {
    items.push(message.role === "user" ? { key: message.id, assistant: false, node: (
      <div className={USER_BUBBLE} data-testid="assistant-message-user">
        {message.fileNames?.length ? <ul aria-label="Fichiers joints" className="m-0 flex list-none flex-col gap-1 p-0 text-xs text-(--workbook-composer-muted)">
          {message.fileNames.map((name, index) => <li key={index} className="flex items-center gap-2 break-all">
            <Paperclip aria-hidden="true" className="size-3 shrink-0" /> {name}
          </li>)}
        </ul> : null}
        <p className="m-0 whitespace-pre-wrap break-words">{message.text}</p>
      </div>
    ) } : { key: message.id, assistant: true, answer: true, node: (
      <div className="flex min-w-0 flex-col gap-1 px-2" data-testid="assistant-message-assistant" data-status={message.status ?? "complete"}>
        {message.text ? <AnswerText text={message.text} streaming={false} projectId={message.projectId}
          verified={Boolean(message.projectId) && !message.local} planProof={message.planProof} pageGuide={message.pageGuide}
          className={full ? undefined : "line-clamp-4"} /> : null}
        {message.sources?.length ? <AnswerSources sources={message.sources} /> : null}
        {/* Once answered, only a reading that failed stays said; the voice's readings leave with its session. */}
        {message.voice ? null : <FailedReadings activity={message.activity ?? []} />}
        {workbook?.messageId === message.id ? (
          <Button type="button" variant="outline" size="sm"
            className="mt-1 self-start whitespace-normal rounded-full border-(--workbook-composer-border) bg-(--workbook-composer-surface) text-(--workbook-composer-text) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text)"
            onClick={() => onWorkbookExclusion(workbook.snapshot, workbook.criterion)}>
            Préparer l’analyse du classeur
          </Button>
        ) : null}
        {message.status === "interrupted" ? <p className="m-0 text-xs text-(--workbook-composer-muted)">
          {message.errorCode === "AI_KEY_CEILING" ? ASSISTANT_CEILING_MESSAGE : "Réponse interrompue."}
        </p> : null}
        {message.status === "failed" && !failed ? <p className="m-0 text-xs text-(--workbook-composer-muted)">Cette réponse n’a pas abouti.</p> : null}
      </div>
    ) });
    if (message === retried && message.fileNames?.length) items.push({ key: message.id + ":files", assistant: false, node: (
      <p className="m-0 self-end text-end text-xs text-(--workbook-composer-muted)" data-testid="assistant-retry-files">{RETRY_WITHOUT_FILES}</p>
    ) });
    items.push(...cards.filter(({ after, trailing }) => !trailing && after === message.id));
  }
  items.push(...cards.filter(({ trailing }) => trailing));
  return items;
}
