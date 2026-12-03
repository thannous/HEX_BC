import { createContext, type RefObject } from "react";
import type { ClipboardTsvMatrix } from "@/lib/estimates/clipboard";

export type PasteProposal = (matrix: ClipboardTsvMatrix, section: string | null) => void;
export const PasteProposalContext = createContext<RefObject<PasteProposal | null> | null>(null);
export const ExclusionsProposalContext = createContext<string | null>(null);
