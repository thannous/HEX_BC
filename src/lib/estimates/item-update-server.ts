import { randomUUID } from "node:crypto";

import { executeEstimateBatch, getEstimateBatchReceipt, type ExecuteEstimateBatchResult } from "@/lib/estimates/batch";
import {
  prepareEstimateSectionUpdate,
  prepareEstimateLineUpdate,
  calculateEstimateLineUpdate,
} from "@/lib/estimates/item-update-plan";
import {
  DEFAULT_MAX_SECTION_DEPTH,
  clampMaxSectionDepth,
  buildHierarchyIndex,
  isAncestorOrSelf,
} from "@/lib/estimates/hierarchy";
import { ApiError, badRequest, conflict, internalError, mapSupabaseError, notFound } from "@/lib/http/api-response";
import {
  assertDraftLockOwnedByCurrentUser,
  assertDraftStatus,
  getAuthenticatedContext,
  getVersionAccessOrThrow,
} from "@/lib/estimates/server-context";
import { assertVersionConcurrencyToken } from "@/lib/estimates/version-concurrency";
import {
  fetchEstimateVersionToken,
  resolveEstimateItemAidRegex,
  ensureSupplyTypeIsValid,
  ensureSupplierPriceIsValid,
  ensureProductIsValid,
  resolveLaborRateCents,
} from "@/lib/estimates/item-write-context";
import {
  assertLinePlacementAllowed,
  assertSectionPlacementAllowed,
  assertSectionSubtreePlacementAllowed,
  ensureParentIsValid,
  loadHierarchyItems,
  resolveSectionLevelFromParent,
} from "@/lib/estimates/estimate-placement-helpers";
import { ensureCategoryIsValid } from "@/lib/estimates/estimate-reference-helpers";

import {
  resolveCalcEngineVersion,
  resolveEstimateEngineVersion,
} from "@/lib/estimates/calc-engine-version";
import { usesPerUnitLabor } from "@/lib/estimates/engine/capabilities";


import { type UpdateEstimateItemInput } from "@/lib/estimates/schemas";
import { ESTIMATE_V3_ITEM_CONVERSION_REASON } from "@/lib/estimates/v3-editor";

export async function updateEstimateItem(
  versionId: string,
  input: UpdateEstimateItemInput,
  concurrencyToken?: string
) {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId, userId } = context;
  const { version, project } = await getVersionAccessOrThrow(
    supabase,
    versionId,
    context
  );

  assertDraftStatus(version.status);
  if (concurrencyToken !== undefined) {
    assertVersionConcurrencyToken(version.updated_at, concurrencyToken);
  }
  await assertDraftLockOwnedByCurrentUser({
    supabase,
    tenantId,
    versionId,
    userId,
  });

  const { data: currentItem, error: currentItemError } = await supabase
    .from("estimate_items")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("id", input.id)
    .eq("version_id", versionId)
    .single();

  if (currentItemError || !currentItem) {
    throw notFound("Élément de chiffrage introuvable.");
  }

  const nextParentId =
    "parent_id" in input ? (input.parent_id ?? null) : currentItem.parent_id;

  const nextParent = await ensureParentIsValid({
    supabase,
    tenantId,
    versionId,
    parentId: nextParentId,
    itemId: currentItem.id,
  });
  const maxSectionDepth = clampMaxSectionDepth(
    version.max_section_depth,
    DEFAULT_MAX_SECTION_DEPTH
  );
  const parentSectionLevel = await resolveSectionLevelFromParent({
    supabase,
    tenantId,
    versionId,
    parent: nextParent,
  });
  const aidRegex = await resolveEstimateItemAidRegex({ tenantId, supabase });

  const targetItemType =
    "item_type" in input ? input.item_type : currentItem.item_type;
  const isConvertingLineToSection =
    currentItem.item_type === "line" && targetItemType === "section";
  const isConvertingSectionToLine =
    currentItem.item_type === "section" && targetItemType === "line";
  // Lot 2, sous-lot 2.8b (A8, D-b) : cette route ne recalcule rien ; la conversion d'une v3 y reste refusée par son nom,
  // avant toute écriture. Lot 3.2, entrée 1 : elle passe par un lot de l'écrivain v3 (suppression puis recréation).
  if ((isConvertingLineToSection || isConvertingSectionToLine) && usesPerUnitLabor(resolveEstimateEngineVersion(version))) {
    throw conflict(ESTIMATE_V3_ITEM_CONVERSION_REASON, undefined, "ESTIMATE_V3_ITEM_CONVERSION_UNAVAILABLE");
  }
  // A tiered v1 draft takes its multiplier from the cost of the whole draft: an edit can move every other line to
  // another tier. Its line edits go through the batch writer, which prices every line at the applied tier and writes
  // the footer in the same transaction, as the editor, the creation of a line and the generated assemblies do.
  const tieredLegacyDraft = version.margin_mode === "tiered" && !usesPerUnitLabor(resolveEstimateEngineVersion(version));

  let hierarchyIndexForStructureChecks:
    | ReturnType<typeof buildHierarchyIndex>
    | null = null;
  const resolveHierarchyIndexForStructureChecks = async () => {
    if (hierarchyIndexForStructureChecks) {
      return hierarchyIndexForStructureChecks;
    }

    const hierarchyItems = await loadHierarchyItems({
      supabase,
      tenantId,
      versionId,
    });
    hierarchyIndexForStructureChecks = buildHierarchyIndex(hierarchyItems);
    return hierarchyIndexForStructureChecks;
  };

  if (targetItemType === "section") {
    const nextSectionLevel = parentSectionLevel === null ? 1 : parentSectionLevel + 1;
    assertSectionPlacementAllowed({
      maxSectionDepth,
      nextSectionLevel,
    });

    if (currentItem.item_type === "section") {
      const hierarchyIndex = await resolveHierarchyIndexForStructureChecks();
      if (isAncestorOrSelf(hierarchyIndex, currentItem.id, nextParentId)) {
        throw badRequest(
          "Une section ne peut pas être déplacée dans sa propre descendance."
        );
      }
      assertSectionSubtreePlacementAllowed({
        hierarchyIndex,
        sectionId: currentItem.id,
        nextSectionLevel,
        maxSectionDepth,
      });
    }

    const payload = prepareEstimateSectionUpdate({
      input, aidRegex, convertingLineToSection: isConvertingLineToSection,
    });

    const { data, error } = await supabase
      .from("estimate_items")
      .update(payload)
      .eq("tenant_id", tenantId)
      .eq("id", currentItem.id)
      .eq("version_id", versionId)
      .select("*")
      .single();

    if (error || !data) {
      if (error) {
        throw mapSupabaseError(error, "Impossible de mettre à jour la section.");
      }
      throw badRequest("Impossible de mettre à jour la section.");
    }

    const versionToken = await fetchEstimateVersionToken({ supabase, tenantId, versionId });
    if (isConvertingLineToSection && tieredLegacyDraft) {
      // The converted line no longer counts: the batch re-prices the remaining lines and the footer.
      return { ...await writeTieredLegacyDraft({ supabase, tenantId, versionId, expectedUpdatedAt: versionToken.updated_at,
        id: data.id, data: { position: data.position } }), converted_from_item_type: "line" as const };
    }
    return {
      item: data,
      version: versionToken,
      ...(isConvertingLineToSection
        ? { converted_from_item_type: "line" as const }
        : {}),
    };
  }

  resolveCalcEngineVersion(version);
  const preparedLine = prepareEstimateLineUpdate({
    input, currentItem, versionTaxRateBp: version.tax_rate_bp, aidRegex,
  });
  const { fields } = preparedLine;

  assertLinePlacementAllowed({
    maxSectionDepth,
    parentSectionLevel,
  });

  if (isConvertingSectionToLine) {
    const { data: sectionChildren, error: sectionChildrenError } = await supabase
      .from("estimate_items")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("version_id", versionId)
      .eq("parent_id", currentItem.id)
      .limit(1);

    if (sectionChildrenError) {
      throw mapSupabaseError(
        sectionChildrenError,
        "Impossible de vérifier les enfants de la section."
      );
    }

    if ((sectionChildren ?? []).length > 0) {
      throw badRequest(
        "Une section avec enfants ne peut pas être convertie en ligne."
      );
    }
  }

  const [
    laborRateLegacyCents,
    laborRateAtelierCents,
    laborRateChantierCents,
  ] = await Promise.all([
    (async () => {
      await Promise.all([
        ensureCategoryIsValid(supabase, fields.category_id, context, project.user_id),
        ensureSupplyTypeIsValid(supabase, fields.supply_type_id, context),
        ensureProductIsValid(supabase, fields.product_id, context),
        ensureSupplierPriceIsValid(supabase, fields.selected_supplier_price_id, context),
      ]);
      return resolveLaborRateCents(
        supabase,
        fields.labor_role_id,
        context,
        project.user_id
      );
    })(),
    resolveLaborRateCents(
      supabase,
      fields.labor_role_atelier_id,
      context,
      project.user_id
    ),
    resolveLaborRateCents(
      supabase,
      fields.labor_role_chantier_id,
      context,
      project.user_id
    ),
  ]);

  if (tieredLegacyDraft && !isConvertingSectionToLine) {
    const { id, item_type: _itemType, ...patch } = input;
    void _itemType;
    // A patch that only restates the line type still re-prices the draft, as the direct route re-prices its line.
    return writeTieredLegacyDraft({ supabase, tenantId, versionId, expectedUpdatedAt: version.updated_at, id,
      data: Object.keys(patch).length > 0 ? patch : { position: currentItem.position } });
  }

  const payload = calculateEstimateLineUpdate({
    preparedLine,
    marginMultiplier: version.margin_multiplier,
    laborRateLegacyCents, laborRateAtelierCents, laborRateChantierCents,
  });


  const { data, error } = await supabase
    .from("estimate_items")
    .update(payload)
    .eq("tenant_id", tenantId)
    .eq("id", currentItem.id)
    .eq("version_id", versionId)
    .select("*")
    .single();

  if (error || !data) {
    if (error) {
      throw mapSupabaseError(error, "Impossible de mettre à jour la ligne.");
    }
    throw badRequest("Impossible de mettre à jour la ligne.");
  }

  const versionToken = await fetchEstimateVersionToken({ supabase, tenantId, versionId });
  if (tieredLegacyDraft) {
    // The new line counts in the cost of the draft: the batch prices it and every other line at the applied tier.
    return { ...await writeTieredLegacyDraft({ supabase, tenantId, versionId, expectedUpdatedAt: versionToken.updated_at,
      id: data.id, data: { position: data.position } }), converted_from_item_type: "section" as const };
  }
  return {
    item: data,
    version: versionToken,
    ...(isConvertingSectionToLine
      ? { converted_from_item_type: "section" as const }
      : {}),
  };
}

type ItemRow = Awaited<ReturnType<typeof fetchItemRow>>;

async function fetchItemRow(supabase: Awaited<ReturnType<typeof getAuthenticatedContext>>["supabase"],
  tenantId: string, versionId: string, id: string) {
  const { data, error } = await supabase.from("estimate_items").select("*")
    .eq("tenant_id", tenantId).eq("id", id).eq("version_id", versionId).single();
  if (error) throw mapSupabaseError(error, "Impossible de relire l'élément mis à jour.");
  if (!data) throw internalError("Impossible de relire l'élément mis à jour.");
  return data;
}

/**
 * Write one item of a tiered v1 draft through the batch writer: every line at the applied tier and the footer in one
 * transaction. An outcome lost in transport is settled by the receipt of its operation key before answering.
 */
async function writeTieredLegacyDraft({ supabase, tenantId, versionId, expectedUpdatedAt, id, data }: {
  supabase: Awaited<ReturnType<typeof getAuthenticatedContext>>["supabase"];
  tenantId: string;
  versionId: string;
  expectedUpdatedAt: string;
  id: string;
  data: Omit<UpdateEstimateItemInput, "id" | "item_type">;
}) {
  const operationKey = randomUUID();
  let result: ExecuteEstimateBatchResult;
  try {
    result = await executeEstimateBatch(versionId, [{ op: "update", id, data }], {
      concurrencyToken: expectedUpdatedAt, operationKey, currentContentRevision: true, throwPreparationErrors: true,
    });
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "BATCH_OUTCOME_UNKNOWN") throw error;
    const receipt = await getEstimateBatchReceipt(versionId, operationKey).catch(() => null);
    if (!receipt) throw error;
    result = receipt;
  }
  if (!result.committed) throw internalError("Impossible de mettre à jour l'élément.");
  // The committed row, as the transaction wrote it; read again only if the response does not carry it.
  const committed = (result.results[0]?.status === "ok"
    ? (result.results[0].data as { item?: ItemRow } | null)?.item : undefined);
  const item = committed?.id?.toLowerCase() === id.toLowerCase() ? committed : await fetchItemRow(supabase, tenantId, versionId, id);
  const { content_revision: contentRevision } = result.current_version;
  return {
    item,
    version: { id: result.current_version.id, updated_at: result.current_version.updated_at,
      ...(contentRevision !== undefined ? { content_revision: contentRevision } : {}) },
  };
}
