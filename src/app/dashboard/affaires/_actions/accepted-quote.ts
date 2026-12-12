"use server";

import { revalidatePath } from "next/cache";
import { confirmQuote } from "@/lib/affaires/accepted-quote-server";
import { isAffaireId } from "@/lib/affaires/affaire-route";
import { ApiError } from "@/lib/http/api-error";

export async function confirmQuoteAction(projectId: string, documentId: string, input: unknown) {
  if (typeof projectId !== "string" || typeof documentId !== "string" || !isAffaireId(projectId) || !isAffaireId(documentId)) {
    return { error: "Pièce introuvable." };
  }
  try {
    await confirmQuote(projectId, documentId, input);
    revalidatePath(`/dashboard/affaires/${projectId}/plans/comparer`);
    revalidatePath(`/dashboard/affaires/${projectId}/devis-accepte/${documentId}`);
    return { error: null };
  } catch (error) {
    return { error: error instanceof ApiError && error.status < 500 ? error.message : "Impossible de figer ce devis." };
  }
}
