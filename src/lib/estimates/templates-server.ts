import { instantiateCanonicalEstimateFromTemplate } from "@/lib/estimates/canonical-creation";
import {
  loadEstimateTemplateItems,
  loadEstimateTemplateOrThrow,
  loadTemplateLineCountByTemplateId,
  throwTemplateNameConflictIfNeeded,
  throwTemplateNotFoundIfNeeded,
  throwTemplateSourceVersionNotFoundIfNeeded,
  toTemplateSummary,
} from "@/lib/estimates/estimate-template-helpers";
import {
  getAuthenticatedContext,
  toRpcUuid,
} from "@/lib/estimates/server-context";
import type { Database } from "@/types/database";
import type { SupabaseClient } from "@supabase/supabase-js";

type Supabase = SupabaseClient<Database>;
type EstimateTemplateRow = Database["public"]["Tables"]["estimate_templates"]["Row"];
import { EstimateEngineUnavailableError } from "@/lib/estimates/engine/capabilities";
import {
  ApiError,
  badRequest,
  internalError,
  mapSupabaseError,
  notFound,
} from "@/lib/http/api-response";
import { tryCarryOverTakeoffJobsToNewVersion } from "@/lib/takeoff/carry-over";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import type {
  CreateEstimateTemplateFromVersionInput,
  DuplicateEstimateTemplateInput,
  InstantiateEstimateFromTemplateInput,
  ListEstimateTemplatesQueryInput,
  UpdateEstimateTemplateInput,
} from "@/lib/estimates/schemas";
import { toNonEmptyString } from "@/lib/value-guards";

export async function listEstimateTemplates(query: ListEstimateTemplatesQueryInput) {
  const { supabase, tenantId } = await getAuthenticatedContext();

  let templatesQuery = supabase
    .from("estimate_templates")
    .select("*")
    .eq("tenant_id", tenantId);

  const search = toNonEmptyString(query.search);
  if (search) {
    templatesQuery = templatesQuery.or(
      `name.ilike.%${search}%,description.ilike.%${search}%`
    );
  }

  const { data, error } = await templatesQuery
    .order("updated_at", { ascending: query.order === "oldest" })
    .limit(query.limit);

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les templates.");
  }

  const templates = (data ?? []) as unknown as EstimateTemplateRow[];
  const lineCountByTemplateId = await loadTemplateLineCountByTemplateId({
    supabase,
    tenantId,
    templateIds: templates.map((template) => template.id),
  });

  return {
    templates: templates.map((template) =>
      toTemplateSummary(template, lineCountByTemplateId.get(template.id) ?? 0)
    ),
  };
}

export async function getEstimateTemplate(templateId: string) {
  const { supabase, tenantId } = await getAuthenticatedContext();

  const template = await loadEstimateTemplateOrThrow({
    supabase,
    tenantId,
    templateId,
  });
  const items = await loadEstimateTemplateItems({
    supabase,
    tenantId,
    templateId,
  });
  const lineCount = items.filter((item) => item.item_type === "line").length;

  return {
    template: {
      ...toTemplateSummary(template, lineCount),
      items,
    },
  };
}

export async function createEstimateTemplateFromVersion(
  input: CreateEstimateTemplateFromVersionInput
) {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(tenantRole);

  const { data, error } = await supabase.rpc(
    "create_estimate_template_from_version",
    {
      p_source_version_id: input.source_version_id,
      p_name: input.name.trim(),
      p_description: toNonEmptyString(input.description),
    }
  );

  if (error) {
    throwTemplateNameConflictIfNeeded(error);
    throwTemplateSourceVersionNotFoundIfNeeded(error);
    // A template requires complete line totals. Look up a visible example only on that refusal,
    // never exposing the failing SQL row or substituting a priced zero.
    if (error.code === "23514" && error.message.includes('"estimate_template_items_check1"')) {
      const { data: lines } = await supabase.from("estimate_items").select("title")
        .eq("tenant_id", tenantId).eq("version_id", input.source_version_id)
        .eq("item_type", "line").is("pu_ht_cents", null).limit(1);
      const title = lines?.[0]?.title?.trim();
      if (title) throw badRequest(`Le modèle exige un prix unitaire pour chaque ligne. Vérifiez la ligne « ${title} ».`);
    }
    throw mapSupabaseError(error, "Impossible de créer le template.");
  }

  const templateId = toRpcUuid(data);
  if (!templateId) {
    throw badRequest("Impossible de créer le template.");
  }

  const template = await loadEstimateTemplateOrThrow({
    supabase,
    tenantId,
    templateId,
  });
  const lineCountByTemplateId = await loadTemplateLineCountByTemplateId({
    supabase,
    tenantId,
    templateIds: [template.id],
  });

  return {
    template: toTemplateSummary(
      template,
      lineCountByTemplateId.get(template.id) ?? 0
    ),
  };
}

export async function updateEstimateTemplate(
  templateId: string,
  input: UpdateEstimateTemplateInput
) {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(tenantRole);

  await loadEstimateTemplateOrThrow({
    supabase,
    tenantId,
    templateId,
  });

  const payload: { name?: string; description?: string | null } = {};

  if ("name" in input) {
    payload.name = (input.name ?? "").trim();
  }
  if ("description" in input) {
    payload.description = toNonEmptyString(input.description);
  }

  const { data, error } = await supabase
    .from("estimate_templates")
    .update(payload)
    .eq("tenant_id", tenantId)
    .eq("id", templateId)
    .select("*")
    .single();

  if (error || !data) {
    if (error) {
      throwTemplateNameConflictIfNeeded(error);
      throw mapSupabaseError(error, "Impossible de mettre à jour le template.");
    }
    throw badRequest("Impossible de mettre à jour le template.");
  }

  const updatedTemplate = data as unknown as EstimateTemplateRow;
  const lineCountByTemplateId = await loadTemplateLineCountByTemplateId({
    supabase,
    tenantId,
    templateIds: [updatedTemplate.id],
  });

  return {
    template: toTemplateSummary(
      updatedTemplate,
      lineCountByTemplateId.get(updatedTemplate.id) ?? 0
    ),
  };
}

export async function deleteEstimateTemplate(templateId: string) {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(tenantRole);

  await loadEstimateTemplateOrThrow({
    supabase,
    tenantId,
    templateId,
  });

  const { error: deleteItemsError } = await supabase
    .from("estimate_template_items")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("template_id", templateId);

  if (deleteItemsError) {
    throw mapSupabaseError(deleteItemsError, "Impossible de supprimer le template.");
  }

  const { error: deleteTemplateError } = await supabase
    .from("estimate_templates")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("id", templateId);

  if (deleteTemplateError) {
    throw mapSupabaseError(deleteTemplateError, "Impossible de supprimer le template.");
  }

  return {
    deleted_id: templateId,
  };
}

export async function duplicateEstimateTemplate(
  templateId: string,
  input: DuplicateEstimateTemplateInput
) {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(tenantRole);

  const { data, error } = await supabase.rpc("duplicate_estimate_template", {
    p_template_id: templateId,
    p_name: toNonEmptyString(input.name) ?? "",
  });

  if (error) {
    throwTemplateNameConflictIfNeeded(error);
    throwTemplateNotFoundIfNeeded(error);
    throw mapSupabaseError(error, "Impossible de dupliquer le template.");
  }

  const duplicatedTemplateId = toRpcUuid(data);
  if (!duplicatedTemplateId) {
    throw badRequest("Impossible de dupliquer le template.");
  }

  const duplicatedTemplate = await loadEstimateTemplateOrThrow({
    supabase,
    tenantId,
    templateId: duplicatedTemplateId,
  });
  const lineCountByTemplateId = await loadTemplateLineCountByTemplateId({
    supabase,
    tenantId,
    templateIds: [duplicatedTemplate.id],
  });

  return {
    template: toTemplateSummary(
      duplicatedTemplate,
      lineCountByTemplateId.get(duplicatedTemplate.id) ?? 0
    ),
  };
}

async function resolveLatestProjectVersionId(input: {
  supabase: Supabase;
  tenantId: string;
  projectId: string;
}): Promise<string | null> {
  const { data, error } = await input.supabase
    .from("estimate_versions")
    .select("id")
    .eq("tenant_id", input.tenantId)
    .eq("project_id", input.projectId)
    .order("version_number", { ascending: false })
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger la version courante du projet.");
  }

  return data?.id ?? null;
}

export async function instantiateEstimateFromTemplate(
  templateId: string,
  input: InstantiateEstimateFromTemplateInput
) {
  const { supabase, tenantId, userId, tenantRole } = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(tenantRole);
  const targetProjectId = input.project_id ?? null;
  const projectName = toNonEmptyString(input.project_name);

  if (!targetProjectId && !projectName) {
    throw badRequest(
      "project_name ou project_id est requis.",
      undefined,
      "ESTIMATE_TEMPLATE_PROJECT_REQUIRED"
    );
  }

  const sourceVersionIdForCarryOver = targetProjectId
    ? await resolveLatestProjectVersionId({
        supabase,
        tenantId,
        projectId: targetProjectId,
      })
    : null;

  let created: Awaited<ReturnType<typeof instantiateCanonicalEstimateFromTemplate>>;
  try {
    created = await instantiateCanonicalEstimateFromTemplate({
      supabase,
      tenantId,
      actorUserId: userId,
      templateId,
      project: targetProjectId
        ? { kind: "existing", id: targetProjectId }
        : {
            kind: "new",
            name: projectName!,
            notes: toNonEmptyString(input.project_notes),
          },
      versionTitle: toNonEmptyString(input.version_title),
      dateDevis: input.date_devis ?? null,
      validiteJours: input.validite_jours ?? null,
      expectedCalcEngineVersion: input.expected_calc_engine_version,
    });
  } catch (error) {
    // Sous-lot 2.10a : un refus nommé (attente de moteur, réglage, heures sans quantité, rôle MO) garde sa cause.
    if (error instanceof ApiError || error instanceof EstimateEngineUnavailableError) throw error;
    if (
      error instanceof Error &&
      error.message === "ESTIMATE_CANONICAL_TEMPLATE_NOT_FOUND"
    ) {
      throw notFound(
        "Template introuvable.",
        error,
        "ESTIMATE_TEMPLATE_NOT_FOUND"
      );
    }
    if (
      error instanceof Error &&
      error.message === "ESTIMATE_CANONICAL_PROJECT_NOT_FOUND"
    ) {
      throw notFound(
        "Projet cible introuvable.",
        error,
        "ESTIMATE_TEMPLATE_TARGET_PROJECT_NOT_FOUND"
      );
    }
    throw internalError(
      "Impossible d'instancier le template.",
      error,
      "ESTIMATE_TEMPLATE_INSTANTIATE_FAILED"
    );
  }
  const projectId = created.project.id;
  const versionId = created.version.id;

  await tryCarryOverTakeoffJobsToNewVersion({
    supabase,
    tenantId,
    userId,
    sourceVersionId: sourceVersionIdForCarryOver,
    targetVersionId: versionId,
  });

  return {
    projectId,
    versionId,
    redirectTo: `/dashboard/estimates/${versionId}/edit`,
    // Moteur 3 (2.10a, P-12, D-h) : lignes converties et réglages du modèle non repris, affichés à l'utilisateur.
    ...(created.templateConversion ?? {}),
  };
}
