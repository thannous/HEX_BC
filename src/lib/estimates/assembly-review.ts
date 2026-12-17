import { isRecord } from "@/lib/value-guards";

export const reviewLabels = {
  legacy: "Existant",
  draft: "Brouillon",
  review: "À vérifier",
  validated: "Validé",
} as const;
export type AssemblyReviewState = keyof typeof reviewLabels;
export type AssemblyChecks = { composition: boolean; prices: boolean; time: boolean };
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

export function awaitingReview(review?: AssemblyReview) {
  return review?.state === "draft" || review?.state === "review";
}
