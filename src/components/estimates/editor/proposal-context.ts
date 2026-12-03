import { createContext, useLayoutEffect, type RefObject } from "react";
import { isSaveShortcutKey } from "@/hooks/useAutoSave";
import type { ClipboardTsvMatrix } from "@/lib/estimates/clipboard";

export type ProposalSession = {
  token: string;
  signal: AbortSignal;
  valid(): boolean;
  finish(): void;
};
export type PasteSession = ProposalSession & {
  beforeSend(token: string): void;
  settled(): void;
};
export type ExclusionsProposal = { text: string; session: ProposalSession };
export type PasteProposal = (matrix: ClipboardTsvMatrix, section: string | null, session: PasteSession) => void;
export const PasteProposalContext = createContext<RefObject<PasteProposal | null> | null>(null);
export const ExclusionsProposalContext = createContext<ExclusionsProposal | null>(null);

export function useProposalSaveShortcut(open: boolean) {
  useLayoutEffect(() => {
    if (!open) return;
    const intercept = (event: KeyboardEvent) => {
      if (!isSaveShortcutKey(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", intercept, true);
    return () => window.removeEventListener("keydown", intercept, true);
  }, [open]);
}
