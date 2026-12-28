"use client";

import { ChevronDown, History, Maximize2, Minimize2, Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  DropdownMenu, DropdownMenuChoiceItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import type { AssistantThread } from "@/lib/assistant/threads-server";
import { cn } from "@/lib/utils";

/** The conversation's log, which the header's « Toute la conversation » shows whole or folds to its last answer. */
export const CONVERSATION_LOG_ID = "mergeone-assistant-conversation";
const HEADER_CONTROL ="text-(--workbook-composer-muted) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text) max-lg:size-11";

/**
 * The panel's header, in both its sizes: the conversation's title (a title, not a product's name), the affaire's
 * conversations (absent outside an affaire), a new conversation, what the page adds (the workbook's way in and out),
 * the whole conversation or back to one question, and the fold. The panel's name is its region's.
 */
export function AssistantConversationHeader({ title, conversations, busy, canStartNew, onNew, actions, expanded, onExpand, onCollapse,
  hidden, docked }: {
  title: string;
  conversations: {
    threads: AssistantThread[]; threadId: string | null;
    select(threadId: string): void;
    /** Deletes the conversation shown, its messages included, once confirmed. */
    remove(threadId: string): Promise<void>;
  } | null;
  /** An answer is being written: the conversation shown cannot change. */
  busy: boolean;
  canStartNew: boolean;
  onNew(): void;
  actions?: ReactNode;
  /** The whole conversation is shown, else the last answer above the field; null when the panel offers no choice. */
  expanded: boolean | null;
  onExpand(expanded: boolean): void;
  onCollapse(): void;
  hidden: boolean;
  docked: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const threadId = conversations?.threadId ?? null;
  return (
    <header hidden={hidden} className={cn("flex min-w-0 shrink-0 items-center gap-1 py-1 pe-1 ps-4 text-(--workbook-composer-text)",
      expanded && "border-b border-(--workbook-composer-rule)", docked && "sticky top-0 z-10 bg-(--workbook-composer-surface)")}>
      {/* The conversation's name, as the panel's heading: a reader finds it, and goes to it, by its question. */}
      <h2 className={cn("m-0 me-auto min-w-0 truncate text-sm font-normal", expanded ? "font-semibold" : "text-xs text-(--workbook-composer-muted)")}
        title={title} data-testid="assistant-title">{title}</h2>
      {conversations ? (
        <DropdownMenu onOpenChange={(open) => { if (!open) setConfirming(false); }}>
          <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon" aria-label="Conversations de l'affaire"
            disabled={busy} className={HEADER_CONTROL} data-testid="assistant-conversations" />}>
            <History aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Conversations de l&apos;affaire</DropdownMenuLabel>
              {conversations.threads.length ? conversations.threads.map((thread) => (
                <DropdownMenuChoiceItem key={thread.id} checked={thread.id === threadId} onSelect={() => conversations.select(thread.id)}>
                  <span className="truncate">{thread.title}</span>
                </DropdownMenuChoiceItem>
              )) : <DropdownMenuItem disabled>Aucune conversation enregistrée</DropdownMenuItem>}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant={confirming ? "destructive" : "default"} disabled={!threadId} closeOnSelect={confirming}
              data-testid="assistant-delete-thread"
              onSelect={() => {
                if (!threadId) return;
                if (!confirming) {
                  setConfirming(true);
                  return;
                }
                return conversations.remove(threadId);
              }}>
              <Trash2 aria-hidden="true" />
              {confirming ? "Confirmer la suppression de la conversation" : "Supprimer la conversation"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <IconButton size="icon" label="Nouvelle conversation" icon={<Plus aria-hidden="true" />} disabled={busy || !canStartNew} onClick={onNew}
        className={HEADER_CONTROL} data-testid="assistant-new-thread" />
      {actions}
      {expanded === null ? null : (
        <IconButton size="icon" label="Toute la conversation" aria-expanded={expanded} aria-controls={CONVERSATION_LOG_ID}
          icon={expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />} onClick={() => onExpand(!expanded)}
          className={HEADER_CONTROL} data-testid="assistant-expand" />
      )}
      <IconButton size="icon" label="Réduire l'assistant" icon={<ChevronDown aria-hidden="true" />} onClick={onCollapse} className={HEADER_CONTROL} />
    </header>
  );
}
