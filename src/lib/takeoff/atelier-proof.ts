import { UUID_PATTERN } from "@/lib/value-guards";

import type { TakeoffAnalysisTarget } from "./analysis-settings-contract";
import { itemTableReturnHref } from "./item-detail-address";
import type { ItemTableResponseLine } from "./item-table-contracts";

export const ATELIER_NO_LOCATION = "Aucun emplacement repéré pour ce poste sur cette feuille.";
export const TAKEOFF_ANALYSIS_PARAM = "lectureAnalyse";
export const TAKEOFF_ANALYSIS_POINT_PARAM = "pointAnalyse";

type AtelierProof = {
  itemId: string;
  answerId: string;
  page: number;
  hasVectorReference: boolean;
};

/** The sheets on which a response recorded an observation, in reading order. */
export function atelierProofs(row: ItemTableResponseLine, planKey?: string) {
  return row.readings.flatMap((reading): AtelierProof[] => {
    const { answer } = reading;
    if (!answer || (planKey && reading.planKey !== planKey)) return [];
    const pages = new Map<number, boolean>();
    for (const { page, vectorItemId } of answer.observations) {
      if (page !== null) pages.set(page, Boolean(pages.get(page) || vectorItemId));
    }
    return [...pages].map(([page, hasVectorReference]) => ({ itemId: row.itemId, answerId: answer.answerId, page, hasVectorReference }));
  });
}

export function atelierProofParams({ itemId, answerId, page }: AtelierProof) {
  return { ligne: itemId, lecture: answerId, feuille: String(page), repere: `${answerId}:${page}` };
}

export function atelierProofHref(projectId: string, proof: AtelierProof, query: string) {
  const next = new URLSearchParams(query);
  for (const key of ["preuve", "surface", "zoneDeduite", TAKEOFF_ANALYSIS_POINT_PARAM]) next.delete(key);
  next.set("revue", "affaire");
  next.set("depuisPostes", proof.itemId);
  for (const [key, value] of Object.entries(atelierProofParams(proof))) next.set(key, value);
  return `/dashboard/affaires/${projectId}/takeoff?${next}`;
}

export function atelierItemsReturnHref(projectId: string, query: string, focus: { itemId: string; offset: number } | null) {
  const next = new URLSearchParams(query);
  for (const key of ["revue", "depuisPostes", "ligne", "feuille", "repere", "preuve", "surface", "zoneDeduite"]) next.delete(key);
  return itemTableReturnHref(projectId, next, focus);
}

export function takeoffAnalysisSelectionKey({ kind, id }: TakeoffAnalysisTarget) {
  return `${kind}:${id}`;
}

export function atelierAnalysisPointHref(projectId: string, analysis: TakeoffAnalysisTarget, pointId: string, query: string) {
  const next = new URLSearchParams(analysisPointReturnQuery(analysis, pointId, query));
  next.set("revue", "affaire");
  return `/dashboard/affaires/${projectId}/takeoff?${next}`;
}

export function analysisPointReturnQuery(analysis: TakeoffAnalysisTarget, pointId: string, query: string) {
  const next = new URLSearchParams(query);
  next.set(TAKEOFF_ANALYSIS_PARAM, takeoffAnalysisSelectionKey(analysis));
  next.set(TAKEOFF_ANALYSIS_POINT_PARAM, pointId);
  return next.toString();
}

export function readAtelierAnalysisPoint(query: URLSearchParams) {
  const [kind, id, extra] = query.get(TAKEOFF_ANALYSIS_PARAM)?.split(":") ?? [];
  const pointId = query.get(TAKEOFF_ANALYSIS_POINT_PARAM);
  if ((kind !== "job" && kind !== "request") || !id || !UUID_PATTERN.test(id) || extra !== undefined ||
    !pointId || !UUID_PATTERN.test(pointId) || query.getAll(TAKEOFF_ANALYSIS_PARAM).length !== 1 ||
    query.getAll(TAKEOFF_ANALYSIS_POINT_PARAM).length !== 1) return null;
  const analysis: TakeoffAnalysisTarget = { kind, id };
  return { analysis, pointId };
}

export function atelierAnalysisReturnHref(projectId: string, query: string) {
  const next = new URLSearchParams(query);
  next.delete("revue");
  const embedded = next.get("view") === "takeoff";
  return `/dashboard/affaires/${projectId}${embedded ? "" : "/takeoff"}?${next}`;
}
