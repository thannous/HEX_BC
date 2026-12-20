import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";
import {
  assertLinePlacementAllowed,
  assertSectionPlacementAllowed,
  assertSectionSubtreePlacementAllowed,
  ensureParentIsValid,
  resolveSectionLevelFromParent,
} from "@/lib/estimates/estimate-placement-helpers";
import {
  assertTemplateLaborRolesOwnedForV3,
  loadEstimateTemplateItems,
  loadEstimateTemplateOrThrow,
} from "@/lib/estimates/estimate-template-helpers";
import { DEFAULT_MAX_SECTION_DEPTH, buildHierarchyIndex, clampMaxSectionDepth } from "@/lib/estimates/hierarchy";
import {
  assertDraftLockOwnedByCurrentUser,
  assertDraftStatus,
  getAuthenticatedContext,
  getVersionAccessOrThrow,
  errorMessageContains,
} from "@/lib/estimates/server-context";
import { badRequest, internalError, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { listTemplateLinesConvertedForV3 } from "@/lib/estimates/template-v3-hours";
import { readInsertionReceipt, throwNamedV3EntryRefusal, type EstimateItemRow } from "./library-insertion";

export async function insertTemplateIntoVersion(input: {
  templateId: string;
  versionId: string;
  afterItemId?: string | null;
}) {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId, userId } = context;
  const { version, project } = await getVersionAccessOrThrow(
    supabase,
    input.versionId,
    context
  );

  assertDraftStatus(version.status);
  await assertDraftLockOwnedByCurrentUser({
    supabase,
    tenantId,
    versionId: input.versionId,
    userId,
  });

  await loadEstimateTemplateOrThrow({
    supabase,
    tenantId,
    templateId: input.templateId,
  });
  const templateItems = await loadEstimateTemplateItems({
    supabase,
    tenantId,
    templateId: input.templateId,
  });

  if (templateItems.length === 0) {
    throw badRequest("Ce template ne contient aucun élément.");
  }
  if (resolveEstimateEngineVersion(version) === 3) {
    await assertTemplateLaborRolesOwnedForV3({ supabase, tenantId, projectUserId: project.user_id, templateItems });
  }

  let targetParentId: string | null = null;
  if (input.afterItemId) {
    const { data: anchorItem, error: anchorError } = await supabase
      .from("estimate_items")
      .select("id, parent_id")
      .eq("tenant_id", tenantId)
      .eq("version_id", input.versionId)
      .eq("id", input.afterItemId)
      .maybeSingle();

    if (anchorError) {
      throw mapSupabaseError(
        anchorError,
        "Impossible de vérifier la position d'insertion du template."
      );
    }
    if (!anchorItem) {
      throw badRequest("afterItemId invalide.");
    }

    targetParentId = anchorItem.parent_id ?? null;
  }

  const targetParent = await ensureParentIsValid({
    supabase,
    tenantId,
    versionId: input.versionId,
    parentId: targetParentId,
  });
  const maxSectionDepth = clampMaxSectionDepth(
    version.max_section_depth,
    DEFAULT_MAX_SECTION_DEPTH
  );
  const targetParentSectionLevel = await resolveSectionLevelFromParent({
    supabase,
    tenantId,
    versionId: input.versionId,
    parent: targetParent,
  });
  const templateHierarchyIndex = buildHierarchyIndex(
    templateItems.map((item) => ({
      id: item.id,
      parent_id: item.parent_id,
      item_type: item.item_type,
    }))
  );
  const templateRootItems = templateItems.filter((item) => item.parent_id === null);

  if (templateRootItems.length === 0) {
    throw badRequest("Le template est invalide : aucun élément racine.");
  }

  const rootSectionLevel =
    targetParentSectionLevel === null ? 1 : targetParentSectionLevel + 1;
  for (const rootItem of templateRootItems) {
    if (rootItem.item_type === "section") {
      assertSectionPlacementAllowed({
        maxSectionDepth,
        nextSectionLevel: rootSectionLevel,
      });
      assertSectionSubtreePlacementAllowed({
        hierarchyIndex: templateHierarchyIndex,
        sectionId: rootItem.id,
        nextSectionLevel: rootSectionLevel,
        maxSectionDepth,
      });
      continue;
    }

    assertLinePlacementAllowed({
      maxSectionDepth,
      parentSectionLevel: targetParentSectionLevel,
    });
  }

  const { data, error } = await supabase.rpc(
    "insert_estimate_template_with_receipt",
    {
      p_version_id: input.versionId,
      p_template_id: input.templateId,
      p_after_item_id: input.afterItemId ?? null,
    }
  );

  if (error) {
    if (errorMessageContains(error, "template not found")) {
      throw notFound(
        "Template introuvable.",
        error,
        "ESTIMATE_TEMPLATE_NOT_FOUND"
      );
    }
    if (errorMessageContains(error, "estimate version not found")) {
      throw notFound("Version de chiffrage introuvable.", error);
    }
    if (errorMessageContains(error, "after_item_id invalide")) {
      throw badRequest("afterItemId invalide.", error);
    }
    throwNamedV3EntryRefusal(error);
    throw mapSupabaseError(error, "Impossible d'insérer le template.");
  }

  const insertedItems = readInsertionReceipt(data);
  const insertedItemIds = insertedItems.map((item) => item.id);

  if (insertedItemIds.length === 0) {
    throw internalError(
      "Impossible d'insérer le template.",
      { data },
      "ESTIMATE_TEMPLATE_INSERT_FAILED"
    );
  }

  const { data: reloadedItems, error: reloadError } = await readAllRowsInChunks(insertedItemIds, (pageIds) => supabase
    .from("estimate_items")
    .select("*", { count: "exact" })
    .eq("tenant_id", tenantId)
    .eq("version_id", input.versionId)
    .in("id", pageIds));

  if (reloadError) {
    throw mapSupabaseError(reloadError, "Impossible d'insérer le template.");
  }

  const reloadedItemsById = new Map(
    ((reloadedItems ?? []) as EstimateItemRow[]).map((item) => [item.id, item])
  );
  const orderedItems = insertedItemIds
    .map((id) => reloadedItemsById.get(id))
    .filter((item): item is EstimateItemRow => Boolean(item));

  // Lot 2, 2.8 (P-12): into a v3, the lines whose hours change through h / Q are listed.
  if (resolveEstimateEngineVersion(version) === 3) {
    return {
      items: orderedItems,
      converted_lines: listTemplateLinesConvertedForV3(templateItems),
    };
  }

  return {
    items: orderedItems,
  };
}
