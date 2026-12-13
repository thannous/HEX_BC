import type { BadgeProps } from "@/components/ui/badge";
import type { ModelCheckStatus } from "@/lib/takeoff/model-check/model-comparison";
import type { MatchVerdict } from "@/lib/takeoff/model-check/model-identity";

/** Wording and tones of the comparison with a BIM model (« Comparer à la maquette »). */

const amount = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });

export function formatModelQuantity(value: number | null, unit = "", digits = 2) {
  if (value === null) return "—";
  const number = digits === 2 ? amount.format(value) : digits === 1 ? percent.format(value)
    : value.toLocaleString("fr-FR", { maximumFractionDigits: digits });
  return unit ? `${number} ${unit}` : number;
}

export function formatModelGap(value: number | null, unit = "", digits = 2) {
  if (value === null) return "—";
  const text = formatModelQuantity(Math.abs(value), unit, digits);
  return value > 0 ? `+${text}` : value < 0 ? `−${text}` : text;
}

export const MODEL_CHECK_STATUS_TONES: Record<ModelCheckStatus, NonNullable<BadgeProps["variant"]>> = {
  ok: "success",
  gap: "warning",
  model_partial: "warning",
  absent_takeoff: "danger",
  absent_model: "danger",
  unmatched: "neutral",
  unit_mismatch: "neutral",
};

/** The rows that need a look: every row but those within the threshold. */
export const isFlaggedModelRow = (status: ModelCheckStatus) => status !== "ok";

export function verdictText(verdict: MatchVerdict, excluded: boolean) {
  if (excluded) return "Réseau exclu";
  switch (verdict.status) {
    case "matched":
      return `${verdict.network === "section" ? "Réseau lu dans la section, même diamètre" : "Même réseau et diamètre"}${
        verdict.how === "series" ? " (équivalent dans la série)" : ""}`;
    case "ambiguous":
      return verdict.reason === "networks" ? "Deux réseaux dans la désignation" : "Plusieurs lignes de la maquette possibles";
    case "absent":
      return "Aucune ligne de la maquette";
    case "unread":
      return "Pas de tube lu (réseau ou diamètre manquant)";
  }
}
