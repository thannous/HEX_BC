import { HAND_ANALYSIS_ITEM_STATE, HAND_ANALYSIS_REASON } from "@/lib/takeoff/hand-analysis-contracts";
import type { ItemDetailPlanUnavailable } from "@/lib/takeoff/item-detail-contracts";
import type { ItemDetailGesture } from "@/lib/takeoff/item-detail";
import { ITEM_INELIGIBILITY_LABELS } from "@/lib/takeoff/item-table-labels";
import type { ItemIneligibility } from "@/lib/takeoff/item-table";
import type { PdfPageFailure } from "@/lib/takeoff/pdf-page-geometry";
import { QUANTITY_ENTRY_CATEGORIES } from "@/lib/takeoff/quantity-entry";
import { PARIS_DATE_TIME_FORMAT as dateFormat } from "@/lib/format/fr";

/**
 * The words of the detail of an item, in French, that the table of items has no word for: the outcome of one plan's
 * answer, the gestures its keyboard asks for, why a plan or a page is not drawn, a refused resolution. Every other code
 * (states, decisions, reasons, anomalies, set-aside reasons, units of work) is worded by the table's own labels
 * (item-table-labels.ts), never repeated here.
 */

/**
 * The plan's zoom as its toolbars say it: the scale shown over the fitted sheet, in whole percents (the fitted sheet, as
 * « Ajuster » lays it, is « 100 % »). `name` is the button's: it shows the zoom and puts it back to the fitted sheet.
 */
export function planZoomWords(zoom: number) {
  const shown = `${Math.round(zoom * 100)} %`;
  return { shown, name: `${shown} · Rétablir le zoom à 100 %` };
}

export const ITEM_DETAIL_OUTCOME_LABELS = { measured: "Mesuré", uncertain: "Incertain", not_found: "Non trouvé" } as const;

/** An answer of a plan opened by hand (« Mesurer ce plan à la main »): no reading answered it, so nothing failed. */
export const isHandAnswer = (answer: { reasonCode?: string | null } | null | undefined) => answer?.reasonCode === HAND_ANALYSIS_REASON;

/** What an answer says in a word: its outcome, or « À mesurer à la main » for a plan opened by hand. */
export function itemDetailOutcomeLabel(answer: { outcome: keyof typeof ITEM_DETAIL_OUTCOME_LABELS; reasonCode?: string | null }) {
  return isHandAnswer(answer) ? HAND_ANALYSIS_ITEM_STATE : ITEM_DETAIL_OUTCOME_LABELS[answer.outcome];
}

export const itemDetailIneligibilityLabel = (reason: ItemIneligibility | null) =>
  (reason ? ITEM_INELIGIBILITY_LABELS[reason] : null) ?? "ne s’applique pas";
/** Why the detail does not offer a gesture, in French, as the keys say it. */
export function itemDetailGestureRefusalLabel(gesture: keyof typeof ITEM_DETAIL_GESTURE_LABELS,
  offer: { offered: false; reason: "reader" | "not_shown" | "earlier_reading" | "ineligible"; ineligibility?: ItemIneligibility | null }) {
  switch (offer.reason) {
    case "reader": return "Un opérateur du métré de l’affaire peut revoir ce poste.";
    case "earlier_reading": return "Les décisions portent sur la lecture actuelle de ce plan.";
    case "not_shown": return "Ce lien ne désigne pas une lecture de ce poste.";
    case "ineligible": return `« ${ITEM_DETAIL_GESTURE_LABELS[gesture]} » ne s’applique pas à ce poste : ${itemDetailIneligibilityLabel(offer.ineligibility ?? null)}.`;
  }
}
export const itemDetailCategoryLabel = (category: string) =>
  (QUANTITY_ENTRY_CATEGORIES as Record<string, string>)[category] ?? "Saisie";

export const ITEM_DETAIL_GESTURE_LABELS: Record<Exclude<ItemDetailGesture, "reinstate" | "remeasure">, string> = {
  accept_measured: "Accepter",
  set_aside: "Écarter",
  include_entry: "Inclure l’hypothèse",
  enter_quantity: "Saisir une quantité",
};

export const ITEM_DETAIL_PLAN_UNAVAILABLE_LABELS: Record<ItemDetailPlanUnavailable, string> = {
  original_unavailable: "Plan d’origine indisponible : la copie lue par cette analyse n’est plus servie.",
  no_current_copy: "Le dossier n’a pas de copie actuelle de ce plan.",
  several_copies: "Plusieurs copies de ce plan sont actuelles : choisissez-la dans les plans de l’affaire.",
  generation_replaced: "Cette version du plan a été remplacée dans le dossier.",
  not_available_to_you: "Ce plan n’est pas accessible avec vos droits.",
  copy_missing: "Le fichier de ce plan est introuvable dans le stockage.",
};

export const ITEM_DETAIL_PAGE_FAILURE_LABELS: Record<PdfPageFailure, string> = {
  unavailable: "Le plan n’a pas d’adresse à afficher pour le moment.",
  load_failed: "Le plan n’a pas pu être ouvert.",
  page_missing: "Cette page n’existe pas sur ce plan.",
  render_failed: "La page n’a pas pu être affichée.",
};

/**
 * A refusal of the plan's resolution, by its code: never the server's text. « Réessayez. » only where the screen offers
 * to read it again (`retry`).
 */
export function itemDetailPlanErrorLabel(code: string | null, status: number | null, retry: boolean): string {
  switch (code) {
    case "TAKEOFF_ITEM_DETAIL_READING_NOT_FOUND": return "Cette lecture est introuvable sur cette affaire.";
    case "TAKEOFF_ITEM_DETAIL_PLAN_NOT_FOUND": return "Ce plan est introuvable pour ce poste.";
    case "TAKEOFF_ITEM_DETAIL_ADDRESS_INVALID": return "Ce lien ne désigne pas un plan de cette affaire.";
    case "TAKEOFF_ITEM_DETAIL_PLAN_RETRY": return "Le plan n’a pas pu être obtenu pour le moment : réessayez.";
    default:
      if (status === 401) return "Votre session a expiré : reconnectez-vous.";
      if (status === 403) return "Vous n’avez pas accès à ce plan.";
      if (status === 404) return "Ce plan est introuvable pour ce poste.";
      return retry ? "Le plan n’a pas pu être chargé. Réessayez." : "Le plan n’a pas pu être chargé.";
  }
}

export const formatItemDetailDate = (value: string) => dateFormat.format(new Date(value));
export const formatItemDetailPages = (pages: readonly number[]) => (pages.length ? pages.join(", ") : "—");
