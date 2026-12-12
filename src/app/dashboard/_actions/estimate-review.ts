"use server";

import { isAssistantEnabled } from "@/lib/assistant/model";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";
import { reviewDraft } from "@/lib/estimates/review/server";
import { reviewQuery } from "@/lib/estimates/review/contract";
import { AssistantToolError } from "@/lib/assistant/loop";

const request = z.strictObject({ projectId: z.uuid(), versionId: z.uuid(), token: z.iso.datetime({ offset: true }), query: reviewQuery });

export async function readDraftReview(raw: unknown) {
  return readReview(raw, false);
}

// Separate from the assistant and WebMCP action. No choice of audience comes from a tool argument.
export async function readBeforeSendReview(raw: unknown) {
  return readReview(raw, true);
}

async function readReview(raw: unknown, memberReview: boolean) {
  try {
    if (process.env.MERGEONE_WEBMCP !== "1" && !isAssistantEnabled()) return { erreur: "Revue indisponible." } as const;
    const parsed = request.safeParse(raw);
    if (!parsed.success || (memberReview && parsed.data.query.theme !== "avant_envoi"))
      return { erreur: "Vérifiez les paramètres de la revue." } as const;
    const member = await getAuthenticatedContext();
    return await reviewDraft(member, { ...parsed.data, memberReview, signal: AbortSignal.timeout(45_000) });
  } catch (error) {
    return { erreur: error instanceof AssistantToolError ? error.message : "Contrôle indisponible. Vérifiez l’accès, les données et la version du devis." } as const;
  }
}
