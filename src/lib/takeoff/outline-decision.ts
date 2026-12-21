import { foldWords } from "@/lib/text/fold";

export const decisionLabels = {
  note: "Décision seule",
  include: "Ouvrage à prévoir",
  replace: "Remplacement à prévoir",
};
export type OutlineDecision = keyof typeof decisionLabels;

// A suggestion for the selector and a conservative fallback for earlier replies.
// Only a direct instruction can suggest a provisional work. Never interpret a quantity.
export function suggestDecision(text: string): OutlineDecision {
  const words = foldWords(text);
  if (/[?;]/u.test(text) || /\b(ne|n|non|pas|sans|aucun|aucune|sauf|si|sous reserve|peut etre|eventuellement|hors lot|exclure|conserver|garder|confirmer|verifier|verification|controle|option|uniquement|ou)\b/u.test(words)) return "note";
  const request = words.replace(/^(?:oui |merci de )/u, "");
  if (/^(?:remplacer|on remplace|nous remplacons|a remplacer|prevoir (?:le |un )?remplacement)\b/u.test(request)) return "replace";
  if (/^(?:inclure|ajouter|compter|chiffrer|installer|fournir|poser|prevoir|a prevoir|on ajoute|on inclut)\b/u.test(request)) return "include";
  return "note";
}
