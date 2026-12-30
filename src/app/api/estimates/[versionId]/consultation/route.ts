import { hasArticleLinks, hasNetPrices, hasPrivateFields, workspaceInput, workspaceSchema } from "@/lib/estimates/consultation/drafts";
import { requireEstimateEngineVersion } from "@/lib/estimates/engine/capabilities";
import { getAuthenticatedContext, getEditorVersionAccessOrThrow } from "@/lib/estimates/server-context";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import { badRequest, conflict, forbidden, internalError, ok, toErrorResponse } from "@/lib/http/api-response";
import { readJsonBody } from "@/lib/http/json-body";
import { isJsonContentType, uuidRouteParam } from "@/lib/http/request";

type Context = { params: Promise<{ versionId: string }> };

async function access({ params }: Context) {
  const versionId = await uuidRouteParam(params, "versionId");
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { supabase, userId, tenantId } = context;
  const { version, project } = await getEditorVersionAccessOrThrow(supabase, versionId, context);
  if (version.status !== "draft" || project.is_archived || requireEstimateEngineVersion(version) !== 3)
    throw forbidden("Brouillon V3 requis.");
  return { supabase, scope: [tenantId, userId, versionId].join("/"),
    key: { user_id: userId, tenant_id: tenantId, version_id: versionId, project_id: project.id } };
}

export async function GET(_request: Request, context: Context) {
  try {
    const { supabase, scope, key } = await access(context);
    const { data, error } = await supabase.from("supplier_consultation_workspaces")
      .select("revision,workspace").match(key).maybeSingle();
    if (error) throw internalError("Lecture de la consultation impossible.");
    const response = ok({ scope, revision: data?.revision ?? null, work: data ? workspaceSchema.parse(data.workspace) : null });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) { return toErrorResponse(error); }
}

export async function PUT(request: Request, context: Context) {
  try {
    if (!isJsonContentType(request)) throw badRequest("JSON requis.");
    const { supabase, scope, key } = await access(context);
    const { data, success } = workspaceInput.safeParse(await readJsonBody(request, { maxBytes: 6 * 1024 * 1024 }));
    if (!success) throw badRequest("Consultation invalide.");
    if (scope !== data.scope) throw forbidden("Compte ou affaire modifié.");
    const table = supabase.from("supplier_consultation_workspaces");
    // Older tabs strip unknown fields even when they have read the latest revision.
    // Only those clients need this extra read. The update below still checks the same revision.
    if (data.revision && (!data.supportsArticleLinks || !data.supportsPrivateFields || !data.supportsNetPrices)) {
      const current = await table.select("workspace").match(key).eq("revision", data.revision).maybeSingle();
      if (current.error) throw internalError("Lecture de la consultation impossible.");
      const prior = current.data && workspaceSchema.parse(current.data.workspace);
      if (prior && !data.supportsArticleLinks && hasArticleLinks(prior))
        throw conflict("Rechargez la page pour conserver les liens vers les articles.");
      if (prior && ((!data.supportsPrivateFields && hasPrivateFields(prior)) || (!data.supportsNetPrices && hasNetPrices(prior)))) {
        throw conflict("Rechargez la page pour conserver les conditions des offres, les devis joints et les notes internes.");
      }
    }
    const row = { workspace: data.work };
    // A unique key arbitrates concurrent first writes. Never upsert over another device.
    const query = data.revision === null ? table.insert({ ...key, ...row })
      : table.update(row).match(key).eq("revision", data.revision);
    const result = await query.select("revision").maybeSingle();
    if (result.error?.code === "23505" || (!result.error && !result.data))
      throw conflict("Cette consultation a changé sur un autre appareil.");
    if (result.error || !result.data) throw internalError("Enregistrement impossible.");
    return ok({ revision: result.data.revision });
  } catch (error) { return toErrorResponse(error); }
}
