"use server";

import { isAssistantEnabled } from "@/lib/assistant/model";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";
import { reviewDraft } from "@/lib/estimates/review/server";
import { reviewQuery } from "@/lib/estimates/review/contract";
import { AssistantToolError } from "@/lib/assistant/loop";

const request = z.strictObject({ projectId: z.uuid(), versionId: z.uuid(), token: z.iso.datetime({ offset: true }), query: reviewQuery });
const owner = z.strictObject({ userId: z.uuid(), tenantId: z.uuid() });
const memberRequest = request.extend({ owner, dpgfReference: z.union([z.uuid(), z.templateLiteral(["document:", z.uuid()])]).optional() });

export async function readDraftReview(raw: unknown) {
  return readReview(raw);
}

// Separate from the assistant and WebMCP action. No choice of audience comes from a tool argument.
export async function readBeforeSendReview(raw: unknown) {
  const parsed = memberRequest.safeParse(raw);
  if (!parsed.success || parsed.data.query.theme !== "avant_envoi") return { erreur: "Vérifiez les paramètres de la revue." } as const;
  const { owner: expected, dpgfReference, ...data } = parsed.data;
  return readReview(data, expected, dpgfReference);
}

async function readReview(raw: unknown, expected?: z.infer<typeof owner>, dpgfReference?: string) {
  try {
    if (!expected && process.env.MERGEONE_WEBMCP !== "1" && !isAssistantEnabled()) return { erreur: "Revue indisponible." } as const;
    const parsed = request.safeParse(raw);
    if (!parsed.success) return { erreur: "Vérifiez les paramètres de la revue." } as const;
    const member = await getAuthenticatedContext();
    if (expected && (expected.userId !== member.userId || expected.tenantId !== member.tenantId))
      return { erreur: "La session active a changé. Actualisez la page." } as const;
    return await reviewDraft(member, { ...parsed.data, memberReview: !!expected, dpgfReference, signal: AbortSignal.timeout(45_000) });
  } catch (error) {
    return { erreur: error instanceof AssistantToolError ? error.message : "Contrôle indisponible. Vérifiez l’accès, les données et la version du devis." } as const;
  }
}
