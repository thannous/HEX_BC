import { clientText } from "@/lib/text/client-text";
export const ESTIMATE_SERVICE_LIMITS_TITLE =
  "Précisions et limites de prestation";

/** Dernière page du devis commercial (avant les CGV) : précisions, récapitulatif financier et accord. */
export const ESTIMATE_CONDITIONS_PAGE_TITLE = "Conditions, précisions & accord";

/** Bloc de cette page que la couverture désigne pour le montant. */
export const ESTIMATE_FINANCIAL_SUMMARY_TITLE = "Récapitulatif financier";

export const ESTIMATE_RUBRIC_RECAP_TITLE = "Récapitulatif par rubrique";

export const offerTextFor = (templateA = false) => templateA ? offerText : clientText;

/** Harmoniser uniquement le texte affiché, une fois la copie client et les marqueurs lus. */
export function offerText(value: string): string {
  return clientText(value).replace(/[‐‑‒―]/gu, "-");
}

export function estimateAccordInstruction(templateA = false) {
  return templateA
    ? "Pour accepter ce devis, inscrivez « Bon pour accord - Lu et approuvé », puis datez et signez."
    : "Merci d'approuver ce devis en portant la mention « Bon pour accord - Lu et approuvé ».";
}

/**
 * EST-E27 — mention légale d'autoliquidation.
 *
 * Le mot « Autoliquidation » est celui qu'impose le 13° du I de l'article
 * 242 nonies A de l'annexe II au CGI. La seconde partie satisfait l'autre
 * obligation : indiquer distinctement que la taxe est due par le preneur.
 * Le renvoi à l'article 283, 2 nonies — fondement du mécanisme — est une
 * pratique courante, pas une exigence du texte.
 *
 * Centralisé ici parce que ce libellé doit être IDENTIQUE sur l'écran, le PDF
 * et le portail : c'est une mention légale, pas une formulation d'interface.
 */
export const ESTIMATE_VAT_REVERSE_CHARGE_NOTICE =
  "Autoliquidation - TVA due par le preneur (article 283, 2 nonies du CGI)";

/** Seul le récapitulatif indicatif de la trame A utilise la forme courte. */
export function estimateReverseChargeNotice(compactPreliminary: boolean) {
  return compactPreliminary ? "TVA : Autoliquidation" : ESTIMATE_VAT_REVERSE_CHARGE_NOTICE;
}
