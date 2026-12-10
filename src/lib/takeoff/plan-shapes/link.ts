import { MANUAL_POSTE_UNITS } from "@/lib/takeoff/manual-poste-contracts";

/**
 * The postes « Rattacher la forme » offers a shape: every poste of the affaire's list, whatever its unit (a shape marks
 * what to measure, it measures nothing), but those whose plan was sent to the estimate (their shapes no longer change);
 * the poste shown first, then the list's order; narrowed by what the member types, on the designation and the sections,
 * whatever the case and the accents.
 */

export type PlanShapeLinkPoste = { itemId: string; label: string; sectionPath: readonly string[]; expectedUnit: string | null };

/** The units a poste created from a shape may take: the counted ones first (a shape counts one), then a length and m². */
export const PLAN_SHAPE_POSTE_UNITS = [...MANUAL_POSTE_UNITS, "m", "m²"] as const;

const folded = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

export function planShapeLinkPostes(postes: readonly PlanShapeLinkPoste[], options: { shown: string | null; sent?: readonly string[];
  query?: string }): PlanShapeLinkPoste[] {
  const sent = new Set((options.sent ?? []).map((id) => id.toLowerCase()));
  const shown = options.shown?.toLowerCase() ?? null;
  const words = folded(options.query ?? "").split(" ").filter(Boolean);
  const kept = postes.filter((poste) => !sent.has(poste.itemId.toLowerCase())).filter((poste) => {
    if (!words.length) return true;
    const text = folded([poste.label, ...poste.sectionPath].join(" "));
    return words.every((word) => text.includes(word));
  });
  const first = kept.filter((poste) => poste.itemId.toLowerCase() === shown);
  return [...first, ...kept.filter((poste) => poste.itemId.toLowerCase() !== shown)];
}
