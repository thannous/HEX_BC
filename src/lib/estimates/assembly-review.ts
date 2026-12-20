import { plural } from "@/lib/text/plural";
import { isRecord } from "@/lib/value-guards";

export const reviewLabels = {
  legacy: "Existant",
  draft: "Brouillon",
  review: "À vérifier",
  validated: "Validé",
} as const;
export type AssemblyReviewState = keyof typeof reviewLabels;
export type AssemblyChecks = { composition: boolean; prices: boolean; time: boolean };
export const assemblyControls = [
  { key: "composition", label: "Composition", summary: "Composition, quantités et inclusions",
    hint: "Les articles, sous-kits, quantités et inclusions sont corrects." },
  { key: "prices", label: "Prix", summary: "Prix, taux horaires et K FO",
    hint: "Les prix d’achat, les taux horaires et les coefficients de fourniture sont justifiés." },
  { key: "time", label: "Temps de pose", summary: "Temps de pose, métiers et K MO",
    hint: "Les métiers, les durées et les coefficients de pose sont justifiés." },
] as const;

/** Rebuild from saved checks on every selection change. Never carry a click over to another kit. */
export function commonAssemblyChecks(rows: readonly { review?: AssemblyChecks | null }[]): AssemblyChecks {
  const shared = (key: keyof AssemblyChecks) => rows.length > 0 && rows.every(row => row.review?.[key] === true);
  return { composition: shared("composition"), prices: shared("prices"), time: shared("time") };
}

export function pendingAssemblyControls(review: AssemblyChecks) {
  return assemblyControls.filter(control => !review[control.key]).map(control => control.label).join(" · ");
}
export type AssemblyReview = AssemblyChecks & {
  state: AssemblyReviewState;
  note: string;
  score: number | null;
  at: string | null;
  issues: string[];
  parents: string[];
};
export type ReviewEntry = {
  id: string;
  updated_at: string;
  checks: AssemblyChecks;
  note?: string;
  score?: number | null;
};

const textList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

export function parseAssemblyReview(row: Record<string, unknown>): AssemblyReview {
  const data = isRecord(row.review_data) ? row.review_data : {};
  const state = row.review_state;
  return {
    state: state === "draft" || state === "review" || state === "validated" ? state : "legacy",
    note: typeof data.note === "string" ? data.note : "",
    score: typeof data.score === "number" ? data.score : null,
    composition: data.composition === true,
    prices: data.prices === true,
    time: data.time === true,
    at: typeof data.at === "string" ? data.at : null,
    issues: textList(row.review_issues),
    parents: textList(row.review_parents),
  };
}

/** The library opened on what waits for a validation: where the notice and its e-mail lead. */
export const AWAITING_REVIEW_PARAM = "statut";
export const AWAITING_REVIEW_VALUE = "a-valider";
export const ASSEMBLIES_AWAITING_REVIEW_HREF =
  `/dashboard/estimates/assemblies?${AWAITING_REVIEW_PARAM}=${AWAITING_REVIEW_VALUE}`;
export const AWAITING_REVIEW_STATES = ["draft", "review"] as const satisfies readonly AssemblyReviewState[];

export function awaitingReview(review?: AssemblyReview) {
  return (AWAITING_REVIEW_STATES as readonly (AssemblyReviewState | undefined)[]).includes(review?.state);
}

/** What the notice and its e-mail say of the ouvrages awaiting a validation: how many, why it matters, where to go. */
export function assemblyReviewWords(count: number) {
  const many = count > 1;
  return {
    waiting: `${plural(count, "ouvrage attend", "ouvrages attendent")} une validation`,
    consequence: many
      ? "Tant qu’ils ne sont pas validés, ils ne peuvent pas entrer dans un devis."
      : "Tant qu’il n’est pas validé, il ne peut pas entrer dans un devis.",
    open: `Ouvrir ${many ? "les ouvrages" : "l’ouvrage"} à valider`,
  };
}
