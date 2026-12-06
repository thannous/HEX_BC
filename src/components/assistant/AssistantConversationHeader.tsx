"use client";

import { History, Minus, Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  DropdownMenu, DropdownMenuChoiceItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import type { AssistantThread } from "@/lib/assistant/threads-server";
import { cn } from "@/lib/utils";

const HEADER_CONTROL = "text-(--workbook-composer-text) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text)";

/**
 * The chatbox's header: the conversation's title, the affaire's conversations (absent outside an affaire), a new
 * conversation, what the page adds (the workbook's way in and out) and the fold. The chatbox's name is its region's.
 */
export function AssistantConversationHeader({ title, conversations, busy, canStartNew, onNew, actions, onCollapse, hidden, docked }: {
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
  onCollapse(): void;
  hidden: boolean;
  docked: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const threadId = conversations?.threadId ?? null;
  return (
    <header hidden={hidden} className={cn("flex min-w-0 items-center gap-1 border-b border-(--workbook-composer-border) py-1 pe-2 ps-4 text-(--workbook-composer-text)",
      docked && "sticky top-0 z-10 bg-(--workbook-composer-surface)")}>
      <p className="me-auto min-w-0 truncate font-semibold" title={title}>{title}</p>
      {conversations ? (
        <DropdownMenu onOpenChange={(open) => { if (!open) setConfirming(false); }}>
          <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label="Conversations de l’affaire"
            disabled={busy} className={HEADER_CONTROL} data-testid="assistant-conversations" />}>
            <History aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Conversations de l’affaire</DropdownMenuLabel>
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
      <IconButton label="Nouvelle conversation" icon={<Plus aria-hidden="true" />} disabled={busy || !canStartNew} onClick={onNew}
        className={HEADER_CONTROL} data-testid="assistant-new-thread" />
      {actions}
      <IconButton label="Réduire l’assistant" icon={<Minus aria-hidden="true" />} onClick={onCollapse} className={HEADER_CONTROL} />
    </header>
  );
}
