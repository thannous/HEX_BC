import "server-only";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { conflict, forbidden, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { annotationRevisionSchema, annotationViewSchema, type AnnotationCommand, type AnnotationSheet } from "./contracts";

export async function personalAnnotations(projectId: string, sheet: AnnotationSheet, command?: AnnotationCommand) {
  await getAuthenticatedTakeoffContext();
  const { context, project } = await requireAffaireAccess(projectId, command ? "write" : "read");
  // A tab left open across a session change must not copy the former member's work into the new account.
  if (command && command.viewer !== context.userId) throw forbidden("Compte modifié. Rouvrez ce plan.");
  const { data, error } = await createServiceRoleClient().rpc("takeoff_personal_plan_annotations", {
    p_tenant_id: context.tenantId, p_actor_id: context.userId, p_project_id: project.id,
    p_sheet: sheet, p_module_default: takeoffModuleDefault(),
    ...(command && { p_seen: command.revision, p_marks: command.marks }),
  });
  if (error) {
    if (error.message === "ANNOTATIONS_STALE") throw conflict("Ces annotations ont changé dans une autre fenêtre.", undefined, error.message);
    if (error.message === "ANNOTATIONS_FORBIDDEN") throw forbidden("Vous ne pouvez plus annoter ce plan.");
    if (error.message === "ANNOTATIONS_NOT_FOUND") throw notFound("Cette page du plan n’est plus disponible.");
    throw mapSupabaseError(error, "Annotations indisponibles.");
  }
  return command ? annotationRevisionSchema.parse(data) : annotationViewSchema.parse(data);
}
