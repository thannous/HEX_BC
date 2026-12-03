import { createContext, type RefObject } from "react";
import type { ClipboardTsvMatrix } from "@/lib/estimates/clipboard";

export type ProposalSession = {
  token: string;
  signal: AbortSignal;
  valid(): boolean;
  finish(): void;
};
export type ExclusionsProposal = { text: string; session: ProposalSession };
export type PasteProposal = (matrix: ClipboardTsvMatrix, section: string | null, session: ProposalSession) => void;
export const PasteProposalContext = createContext<RefObject<PasteProposal | null> | null>(null);
export const ExclusionsProposalContext = createContext<ExclusionsProposal | null>(null);
