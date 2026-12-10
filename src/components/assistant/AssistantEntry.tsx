"use client";

import { Sparkles } from "lucide-react";
import { useId, type RefObject } from "react";

import { Button } from "@/components/ui/button";
import { useFitsRoom } from "@/components/workspace/WorkspacePlanOnly";

import shellStyles from "../DashboardShell.module.css";
import styles from "./assistant-entry.module.css";

export const ASSISTANT_ENTRY_LABEL = "Message à l’assistant";
/** What the dot of an answer waiting says, to a screen reader. */
export const ASSISTANT_ANSWER_WAITING = "Une réponse attend";

type EntryProps = Readonly<{
  open: boolean;
  /** The shortcut as the platform writes it (« ⌘ J », « Ctrl J »), once the platform is known. */
  shortcut: string | null;
  keyShortcuts: string;
  /** An answer ended while the assistant was folded: a dot, read in words, until it opens. */
  waiting: boolean;
  onToggle(): void;
  buttonRef: RefObject<HTMLButtonElement | null>;
}>;

/** The dot of an answer waiting, and its words for a screen reader (the button's description). */
function WaitingDot({ id }: { id: string }) {
  return <>
    <span aria-hidden="true" className={styles.dot} data-testid="assistant-answer-waiting" />
    <span id={id} className="sr-only">{ASSISTANT_ANSWER_WAITING}</span>
  </>;
}

/**
 * The folded assistant's entry in the status bar, from 64rem: a quiet action as its neighbours (« Raccourcis »), the
 * shortcut as their hint. It opens the assistant with the cursor in its message field, and says when it is open. Under
 * 64rem the bar holds none: the bottom bar's button opens the assistant.
 */
export function AssistantStatusEntry({ open, shortcut, keyShortcuts, waiting, onToggle, buttonRef }: EntryProps) {
  const waitingId = useId();
  return (
    <Button ref={buttonRef} variant="ghost" size="xs" className={shellStyles.statusAction} data-testid="assistant-entry"
      aria-expanded={open} aria-controls="mergeone-assistant" aria-keyshortcuts={keyShortcuts}
      aria-describedby={waiting ? waitingId : undefined} onClick={onToggle}>
      <Sparkles aria-hidden="true" strokeWidth={1.75} />
      <span>{ASSISTANT_ENTRY_LABEL}</span>
      {shortcut ? <kbd aria-hidden="true" className={shellStyles.statusKey}>{shortcut}</kbd> : null}
      {waiting ? <WaitingDot id={waitingId} /> : null}
    </Button>
  );
}

/**
 * The assistant's entry beside a tool screen's toolbar, in « Plan seul » only, where the status bar steps aside with
 * the shell. It opens the assistant as the bar's does. When the room beside the toolbar lacks, it keeps only its
 * sparkle, its name still read.
 */
export function AssistantEntry({ open, shortcut, keyShortcuts, waiting, onToggle, buttonRef }: EntryProps) {
  // The room is the frame's place beside the toolbar.
  const compact = !useFitsRoom(buttonRef);
  const waitingId = useId();
  return (
    // The house button, its look given by the atelier's floating parts (the module's rules sit outside the layers).
    <Button ref={buttonRef} variant="outline" className={styles.entry} data-testid="assistant-entry"
      aria-expanded={open} aria-controls="mergeone-assistant" aria-keyshortcuts={keyShortcuts}
      aria-describedby={waiting ? waitingId : undefined}
      data-compact={compact || undefined} title={compact ? ASSISTANT_ENTRY_LABEL : undefined} onClick={onToggle}>
      <Sparkles aria-hidden="true" className={styles.sparkle} />
      <span className={compact ? "sr-only" : undefined}>{ASSISTANT_ENTRY_LABEL}</span>
      {compact || !shortcut ? null : <kbd aria-hidden="true" className={styles.key}>{shortcut}</kbd>}
      {waiting ? <WaitingDot id={waitingId} /> : null}
    </Button>
  );
}
