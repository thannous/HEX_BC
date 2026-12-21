import "server-only";

import { conflict } from "@/lib/http/api-response";
import { batchUpdateTakeoffItems } from "./item-patch-server";
import type { TakeoffJobItem } from "./item-response-contracts";
import type { QuantityEntryCategory } from "./quantity-entry";

export type ControlDecision = { status: "saved" | "validated" | "review"; message: string };
type Confirmation = {
  jobId: string;
  userId: string;
  item: TakeoffJobItem;
  answer: { quantity: number; category: Exclude<QuantityEntryCategory, "hypothesis">; note: string };
};

/** The database requires the human entry BEFORE acceptance. Keep both audited
 * writes, including the rules in between, behind one explicit human decision. */
export async function confirmControlledItem({ jobId, userId, item, answer }: Confirmation): Promise<ControlDecision> {
  const { quantity, category, note } = answer;
  const saved = await batchUpdateTakeoffItems(jobId, { items: [{
    item_id: item.id, updated_at: item.updated_at,
    fields: { quantity, quantity_entry: { category, note }, is_excluded: false },
  }] }, "record");
  const write = saved.results[0];
  if (!write?.success) throw conflict("Enregistrement refusé. Actualisez l’ouvrage et vérifiez le calcul.");

  const pending: ControlDecision = { status: "review", message: "Quantité enregistrée. Validation non confirmée. Vérifiez cette ligne dans la revue." };
  const sameEntry = (row: TakeoffJobItem) => row.id === item.id && !row.is_excluded &&
    row.quantity === quantity && row.unit === item.unit && row.source_page === item.source_page &&
    row.designation === item.designation && row.quantity_entered_by === userId &&
    row.quantity_entry_category === category && row.quantity_entry_note === note;
  if (saved.rule_states_refresh_required || !sameEntry(write.item) || write.item.updated_at === item.updated_at || write.item.is_verified) return pending;
  try {
    // The usual review guard checks the re-evaluated rules, localized proof,
    // additional justifications and the revision again under the database lock.
    const verification = await batchUpdateTakeoffItems(jobId, { items: [{
      item_id: item.id, updated_at: write.item.updated_at, fields: { is_verified: true },
    }] }, "verify");
    const result = verification.results[0];
    if (!result?.success || !sameEntry(result.item) || !result.item.is_verified ||
      result.item.verified_by !== userId || !result.item.verified_at) return pending;
    return { status: "validated", message: "Quantité validée · " + String(quantity).replace(".", ",") + " " + item.unit + ". Aucun envoi au devis." };
  } catch {
    // Never replay the entry after a partial save or an uncertain network response.
    return pending;
  }
}
