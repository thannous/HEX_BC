"use client";

import { Sparkles } from "lucide-react";
import { type RefObject } from "react";

import { Button } from "@/components/ui/button";
import { useFitsRoom } from "@/components/workspace/WorkspacePlanOnly";

import styles from "./assistant-entry.module.css";

export const ASSISTANT_ENTRY_LABEL = "Message à l’assistant";

/**
 * The assistant's entry beside a tool screen's toolbar: it opens the chatbox with the cursor in its message field, and
 * says when the chatbox is open. When the room beside the toolbar lacks, it keeps only its sparkle, its name still read.
 */
export function AssistantEntry({ open, shortcut, keyShortcuts, onToggle, buttonRef }: Readonly<{
  open: boolean;
  /** The shortcut as the platform writes it: « ⌘ J », « Ctrl J ». */
  shortcut: string;
  keyShortcuts: string;
  onToggle(): void;
  buttonRef: RefObject<HTMLButtonElement | null>;
}>) {
  // The room is the frame's place beside the toolbar.
  const compact = !useFitsRoom(buttonRef);
  return (
    // The house button, its look given by the atelier's floating parts (the module's rules sit outside the layers).
    <Button ref={buttonRef} variant="outline" className={styles.entry} data-testid="assistant-entry"
      aria-expanded={open} aria-controls="mergeone-assistant" aria-keyshortcuts={keyShortcuts}
      data-compact={compact || undefined} title={compact ? ASSISTANT_ENTRY_LABEL : undefined} onClick={onToggle}>
      <Sparkles aria-hidden="true" className={styles.sparkle} />
      <span className={compact ? "sr-only" : undefined}>{ASSISTANT_ENTRY_LABEL}</span>
      {compact ? null : <kbd aria-hidden="true" className={styles.key}>{shortcut}</kbd>}
    </Button>
  );
}
