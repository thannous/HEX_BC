"use server";

import { savePlanComparison } from "@/lib/affaires/plan-set-comparison-server";
import { isAffaireId } from "@/lib/affaires/affaire-route";
import { ApiError } from "@/lib/http/api-error";

export async function savePlanComparisonAction(projectId: string, input: unknown) {
  if (!isAffaireId(projectId)) return { error: "Affaire introuvable." };
  try {
    return await savePlanComparison(projectId, input);
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) return { error: error.message };
    console.error("Plan comparison save", error);
    return { error: "Impossible d’enregistrer la comparaison." };
  }
}
