import type { AffaireRegisterEntry } from "./register";

// Suggestions guide the reader. A label, a file name or a click never decides a point.
export function registerAnswerTool(text: string) {
  const clean = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (/\b(?:cumul\w*|doublons?|double[ -]comptage|chevauch\w*|recouvrement|compter deux fois)\b/.test(clean)) return "comparison";
  if (/\b(?:indices?|revision)\b/.test(clean)) return "revision";
  if (/\b(?:reference|cartouche|numero du plan)\b/.test(clean)) return "reference";
  if (/\b(?:comme client|nom du client|client (?:est|indique|renseigne|a confirmer|du projet)|identite du client|client\s*:|maitre d.ouvrage (?:a confirmer|du projet))/.test(clean)) return "client";
  return "other";
}

export function clientSuggestion(text: string) {
  return text.match(/^([^,;:\n]{2,100}?)\s+est\s+(?:indiqué|mentionné|identifié|désigné)\s+comme\s+client\b/iu)?.[1]?.trim() ?? "";
}

export function registerSourceIds(entry: Pick<AffaireRegisterEntry, "sourceDocumentId" | "briefSourceIds">) {
  return new Set([entry.sourceDocumentId, ...(entry.briefSourceIds ?? [])].filter((id): id is string => !!id));
}

export type RegisterPlanCheck = {
  revision: number | null;
  fingerprint: string;
  reason: string | null;
  locked: boolean;
  plans: { id: string; name: string; revision: string | null; measure: boolean }[];
  answer: string | null;
};
