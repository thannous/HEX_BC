"use server";

import { z } from "zod";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { conflict, forbidden } from "@/lib/http/api-error";
import { nullable } from "@/lib/supabase/nullable";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { readEstimateOutline } from "@/lib/takeoff/estimate-outline-server";
import { resolveTakeoffReviewScope } from "@/lib/takeoff/version-access-server";
import { REVIEW_DECISION_UNITS, reviewDecisions } from "@/lib/takeoff/review-decisions";

const settlement = z.strictObject({
  project: z.uuid(), job: z.uuid(), viewer: z.string().max(128), revision: z.int().positive(),
  key: z.string().regex(/^[a-f0-9]{24}$/),
  measure: z.strictObject({ quantity: z.number().positive().max(999999999),
    unit: z.enum(REVIEW_DECISION_UNITS) }).nullable(),
});

export async function settleReviewDecisionAction(input: z.infer<typeof settlement>) {
  return runSafeTakeoffAction(async () => {
    const { project, job, viewer, revision, key, measure } = settlement.parse(input);
    const scope = await resolveTakeoffReviewScope({ projectId: project, jobId: job });
    if (!scope?.canEdit) throw forbidden("Revue en lecture seule.");
    const { context: { tenantId, userId } } = await requireAffaireAccess(project, "write");
    const outline = await readEstimateOutline(project, { kind: "job", id: job }, viewer);
    const pending = reviewDecisions(outline, job).find(q => q.key === key && !q.reviewed);
    const changed = () => conflict("Le métré a changé. Actualisez la revue.");
    if (!outline.canEdit || !outline.targetId || outline.revision !== revision || !pending) throw changed();
    const { data, error } = await createServiceRoleClient().rpc("review_takeoff_outline_answer", {
      p_tenant: tenantId, p_project: project, p_job: job, p_actor: userId, p_target: outline.targetId,
      p_revision: revision, p_question: key, p_title: pending.title, p_source: nullable(pending.source),
      p_section: pending.section, p_quantity: nullable(measure?.quantity ?? null), p_unit: nullable(measure?.unit ?? null),
    });
    if (error) throw error;
    if (!data) throw changed();
    return true;
  }, "Décision non enregistrée. Vérifiez la quantité et le plan.");
}
