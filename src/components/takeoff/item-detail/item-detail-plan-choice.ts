import type { ItemDetailPlanChoice } from "@/lib/takeoff/item-detail";
import type { ItemDetailPlanRequest } from "@/lib/takeoff/item-detail-contracts";

export const choiceKey = (choice: ItemDetailPlanChoice) => (choice.kind === "reading" ? `r:${choice.jobId}:${choice.planKey}`
  : choice.kind === "dossier" ? `d:${choice.planKey}` : choice.kind === "source" ? `s:${choice.documentId}:${choice.generation ?? ""}`
    : choice.kind);

/** The plan to resolve for the item shown: a reading is resolved only for an item its analysis answered on that plan. */
export function planRequest(choice: ItemDetailPlanChoice, itemId: string): ItemDetailPlanRequest | null {
  switch (choice.kind) {
    case "reading": return { itemId, planKey: choice.planKey, jobId: choice.jobId, source: null };
    case "dossier": return { itemId, planKey: choice.planKey, jobId: null, source: null };
    case "source": return { itemId, planKey: null, jobId: null, source: { documentId: choice.documentId, generation: choice.generation } };
    default: return null;
  }
}

/** The plan the centre shows for the item: a reading's or the dossier's plan, a dossier piece; none otherwise. */
export function shownPlanOf(choice: ItemDetailPlanChoice) {
  return choice.kind === "reading" || choice.kind === "dossier" ? choice.planKey : choice.kind === "source" ? choice.documentId : null;
}
