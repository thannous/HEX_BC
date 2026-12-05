"use client";

import { Sparkles } from "lucide-react";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import { Button } from "@/components/ui/button";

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
  const [compact, setCompact] = useState(false);
  const fullWidth = useRef(0);
  useLayoutEffect(() => {
    const button = buttonRef.current;
    const room = button?.parentElement;
    if (!button || !room) return;
    // The room is the frame's place beside the toolbar; the whole pill's width is read while it shows its words.
    const observer = new ResizeObserver(() => {
      if (!button.hasAttribute("data-compact")) fullWidth.current = button.getBoundingClientRect().width;
      setCompact(fullWidth.current > room.getBoundingClientRect().width + 0.5);
    });
    observer.observe(room);
    observer.observe(button);
    return () => observer.disconnect();
  }, [buttonRef]);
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
