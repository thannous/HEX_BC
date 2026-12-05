"use client";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { AssistantConversationMode } from "@/lib/assistant/dock-presentation";

export type AssistantContextTab = { id: AssistantConversationMode; label: string };

/**
 * The conversation modes of the chatbox as tabs: one stop in the tab order,
 * arrows to move between them, the same choice as the former menu entry.
 */
export function AssistantContextTabs({ tabs, active, onSelect }: {
  tabs: readonly AssistantContextTab[];
  active: AssistantConversationMode;
  onSelect(mode: AssistantConversationMode): void;
}) {
  if (tabs.length < 2) return null;
  return (
    <Tabs value={active} onValueChange={(value) => onSelect(value as AssistantConversationMode)} className="min-w-0 gap-0">
      <TabsList aria-label="Contexte de l’assistant"
        className="h-auto! max-w-full flex-wrap gap-1 rounded-full bg-(--workbook-composer-control) p-1">
        {tabs.map(({ id, label }) => (
          <TabsTrigger key={id} value={id}
            className="h-auto min-h-6 flex-none rounded-full border-0 px-2 py-1 text-xs font-normal leading-reading text-(--workbook-composer-muted) shadow-none! hover:text-(--workbook-composer-text) focus-visible:ring-on-dark/60 data-[selected]:bg-(--workbook-composer-surface) data-[selected]:text-(--workbook-composer-text) dark:data-[selected]:border-transparent dark:data-[selected]:bg-(--workbook-composer-surface) dark:data-[selected]:text-(--workbook-composer-text) dark:text-(--workbook-composer-muted)">
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
