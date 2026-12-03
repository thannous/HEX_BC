import "server-only";

import { randomUUID } from "node:crypto";

import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { getAuthenticatedTakeoffContext, getTakeoffJobDetailByIdOrThrow } from "@/lib/takeoff/job-read-server";
import { pageSurfaceBasisResultSchema, pageSurfaceBasisSchema, savePageSurfaceBasisSchema } from "@/lib/takeoff/page-surface-basis";
import { planPageSurfaceBasisReview } from "@/lib/takeoff/rules/recompute-server";
import { takeoffJobIdSchema } from "@/lib/takeoff/schemas";
import { assertTakeoffOperatorActionRole, parseWithSchema } from "@/lib/takeoff/server-helpers";

export async function saveTakeoffPageSurfaceBasis(jobId: string, pageId: string, body: unknown) {
  jobId = parseWithSchema(takeoffJobIdSchema, jobId, "Identifiant du métré invalide.").toLowerCase();
  pageId = parseWithSchema(takeoffJobIdSchema, pageId, "Identifiant de la feuille invalide.").toLowerCase();
  const { supabase, tenantId, tenantRole, userId } = await getAuthenticatedTakeoffContext();
  assertTakeoffOperatorActionRole(tenantRole);
  const { expected_revision, declaration } = parseWithSchema(savePageSurfaceBasisSchema, body, "Indiquez la base et sa source.");
  const job = await getTakeoffJobDetailByIdOrThrow({ supabase, tenantId, jobId });
  const conflict = (message: string) => new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, jobId, message, retryable: false });
  if (job.status !== "completed") throw conflict("Ce métré doit être terminé et encore ouvert à la revue.");

  const page = await supabase.from("takeoff_vector_pages").select("surface_basis")
    .eq("tenant_id", tenantId).eq("job_id", jobId).eq("id", pageId).maybeSingle();
  if (page.error) throw mapSupabaseError(page.error, "Impossible de relire la feuille.");
  if (!page.data) throw new TakeoffError({ status: 404, code: TakeoffErrorCode.NOT_FOUND, jobId,
    message: "Feuille introuvable dans ce métré.", retryable: false });

  const previous = page.data.surface_basis === null ? null : pageSurfaceBasisSchema.parse(page.data.surface_basis);
  const priorDeclaration = previous?.declaration ?? null;
  const unchanged = declaration === null ? priorDeclaration === null : declaration.basis === priorDeclaration?.basis
    && declaration.source === priorDeclaration.source && declaration.reference === priorDeclaration.reference;
  if (!unchanged && expected_revision !== (previous?.revision ?? null)) {
    throw conflict("La déclaration a changé. Rechargez la revue avant de la modifier.");
  }
  const value = { revision: randomUUID(), declaration };
  const writer = createServiceRoleClient();
  const allowed = await writer.rpc("takeoff_item_list_may_write", {
    p_tenant_id: tenantId, p_project_id: job.project_id, p_actor: userId,
  });
  if (allowed.error) throw mapSupabaseError(allowed.error, "Impossible de vérifier les droits sur le métré.");
  if (!allowed.data) throw new TakeoffError({ status: 403, code: TakeoffErrorCode.FORBIDDEN, jobId,
    message: "Vous ne pouvez pas modifier la déclaration de ce métré.", retryable: false });
  const review = unchanged ? { stamp: null, writes: [] } : await planPageSurfaceBasisReview({ supabase: writer,
    tenantId, projectId: job.project_id, jobId, versionId: job.estimate_version_id, pageId, value });
  const saved = await writer.rpc("save_takeoff_page_surface_basis", {
    p_tenant_id: tenantId, p_job_id: jobId, p_project_id: job.project_id, p_version_id: job.estimate_version_id,
    p_page_id: pageId, p_actor_id: userId, p_expected_revision: expected_revision, p_basis: value,
    p_stamp: review.stamp, p_items: review.writes,
  });
  if (saved.error?.code === "40001" || (!saved.error && saved.data === null)) {
    throw conflict("La feuille ou la revue a changé. Rechargez-la avant d’enregistrer la déclaration.");
  }
  if (saved.error) throw mapSupabaseError(saved.error, "Impossible d’enregistrer la base des surfaces.");
  return pageSurfaceBasisResultSchema.parse(saved.data);
}
