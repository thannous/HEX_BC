import "server-only";
import { readSentQuantityStatuses } from "./sent-quantity-status-server";
import { applyLaborRoleDefault } from "@/lib/estimates/version-creation-plan";
import { readVerticalLineSources } from "@/lib/takeoff/vertical-line-source-server";
import { parseEstimateEditorResponse } from "@/lib/estimates/editor-read-contracts";
import { referenceProductId, type SelectedReferencePrice } from "./reference-quantity";
import { readSelectedReferencePrices } from "./reference-quantity-server";
import { type SupabaseClient } from "@supabase/supabase-js";
import { isEstimateAiDraftEnabled } from "@/lib/estimates/ai-draft-availability";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";
import { readTenantCalcPolicy } from "@/lib/estimates/calc-policy-server";
import { resolveEstimateCostingSheetSource } from "@/lib/estimates/engine/amounts-source";
import { usesSaleCoefficients } from "@/lib/estimates/engine/capabilities";
import { getTakeoffLinkedSourceVersionByJobId } from "@/lib/takeoff/version-links";
import {
  readSelectedSupplierDetails,
  type SelectedSupplierDetails,
} from "@/lib/estimates/supplier-offer-conditions";
import {
  assertEstimateVersionUnchanged,
  readAllEstimateItems,
} from "@/lib/estimates/read-all-items-server";
import { startConcurrentRead } from "@/lib/supabase/concurrent-read";
import type { Database, Json } from "@/types/database";
import { mapSupabaseError } from "@/lib/http/api-response";
import {
  enrichEstimateItemsWithGeneratedOuvrageProvenance,
  readGeneratedOuvrageApplicationsForVersion,
} from "./generated-ouvrage-provenance";
import { enrichEstimateItemsWithAiStructureProvenance, readAiStructureApplicationsForVersion } from "./structure-drafts";
import {
  enrichEstimateItemsWithVersionZeroProvenance,
  fetchVersionZeroDraftSummary,
} from "./version-zero-drafts";
import { resolveEstimateLineTruth, type EstimateLineTruth } from "./line-truth";
import {
  getAuthenticatedContext,
  getVersionAccessOrThrow,
} from "./server-context";
import type { EmbeddedProjectAccess } from "./server-context";
import { readEditorVersionAccess } from "./request-version-access";
import {
  type EstimateCategoryRow,
  type SupplyTypeRow,
  type LaborRoleRow,
  type SuggestionRuleRow,
  type MarginTierRow,
  type EstimateVersionRow,
  type EstimateVersionEventAuthor,
} from "./version-list-server";
import { isRecord, toNonEmptyString } from "@/lib/value-guards";
import { resolveEmbeddedOne } from "@/lib/supabase/embedded";

type Supabase = SupabaseClient<Database>;

export type EstimateItemRow = Database["public"]["Tables"]["estimate_items"]["Row"] & {
  h_mo_majoration?: number | null;
  h_mo_atelier?: number | null;
  k_mo_atelier?: number | null;
  labor_role_atelier_id?: string | null;
  h_mo_chantier?: number | null;
  k_mo_chantier?: number | null;
  labor_role_chantier_id?: string | null;
  supply_type_id?: string | null;
  selected_supplier_price_id?: string | null;
  source_provider?: string | null;
  source_job_id?: string | null;
  source_file_name?: string | null;
  source_page?: number | null;
};

type EstimateItemProvenanceFields = {
  source_level?: string | null;
  source_extracted_at?: string | null;
  source_version_number?: number | null;
  source_metadata?: Json | null;
};

type EstimateItemWithProvenanceRow = EstimateItemRow & EstimateItemProvenanceFields;

type EstimateItemWithTruthRow = EstimateItemWithProvenanceRow & {
  line_truth?: EstimateLineTruth | null;
};

type TakeoffJobProvenanceRow = {
  id: string;
  level: string | null;
  completed_at: string | null;
  created_at: string | null;
};

type EstimateVersionDetailsRow = EstimateVersionRow & {
  estimate_projects: EmbeddedProjectAccess | EmbeddedProjectAccess[] | null;
};

type EstimateVersionEventRow = {
  id: string;
  estimate_version_id: string;
  event_type: string;
  metadata: Json;
  created_by: string | null;
  occurred_at: string;
  created_at: string;
  profiles: EstimateVersionEventAuthor | EstimateVersionEventAuthor[] | null;
};

export type EstimateVersionEvent = {
  id: string;
  estimate_version_id: string;
  event_type: string;
  metadata: Json;
  created_by: string | null;
  actor_name: string | null;
  occurred_at: string;
  created_at: string;
};

function normalizeEstimateVersionEvent(
  row: EstimateVersionEventRow
): EstimateVersionEvent {
  const profile = resolveEmbeddedOne(row.profiles);
  const actorName = toNonEmptyString(profile?.full_name) ?? null;
  const occurredAt = toNonEmptyString(row.occurred_at) ?? row.created_at;

  return {
    id: row.id,
    estimate_version_id: row.estimate_version_id,
    event_type: row.event_type,
    metadata: row.metadata,
    created_by: row.created_by,
    actor_name: actorName,
    occurred_at: occurredAt,
    created_at: row.created_at,
  };
}

function toNullablePositiveInteger(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return null;
  }

  return value > 0 ? value : null;
}

function normalizeTakeoffJobProvenanceRows(value: unknown): TakeoffJobProvenanceRow[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return null;
      }

      const record = entry as Record<string, unknown>;
      const id = toNonEmptyString(
        typeof record.id === "string" ? record.id : null
      );

      if (!id) {
        return null;
      }

      return {
        id,
        level: toNonEmptyString(
          typeof record.level === "string" ? record.level : null
        ),
        completed_at: toNonEmptyString(
          typeof record.completed_at === "string"
            ? record.completed_at
            : null
        ),
        created_at: toNonEmptyString(
          typeof record.created_at === "string" ? record.created_at : null
        ),
      } satisfies TakeoffJobProvenanceRow;
    })
    .filter((entry): entry is TakeoffJobProvenanceRow => entry !== null);
}

async function enrichEstimateItemsWithTakeoffProvenance(input: {
  supabase: Supabase;
  tenantId: string;
  targetVersionId: string;
  items: EstimateItemRow[];
}): Promise<EstimateItemWithProvenanceRow[]> {
  if (input.items.length === 0) {
    return input.items;
  }

  const sourceJobIds = [...new Set(
    input.items
      .map((item) => toNonEmptyString(item.source_job_id))
      .filter((jobId): jobId is string => jobId !== null)
  )];

  if (sourceJobIds.length === 0) {
    return input.items;
  }

  const { data, error } = await input.supabase
    .from("takeoff_jobs")
    .select("id, level, completed_at, created_at")
    .eq("tenant_id", input.tenantId)
    .in("id", sourceJobIds);

  if (error) {
    return input.items;
  }

  const takeoffJobs = normalizeTakeoffJobProvenanceRows(data);
  if (takeoffJobs.length === 0) {
    return input.items;
  }

  const takeoffJobById = new Map(
    takeoffJobs.map((job) => [job.id, job] as const)
  );

  let linkedSourceVersionByJobId = new Map<
    string,
    {
      source_version_id: string;
      source_version_number: number | null;
    }
  >();

  try {
    linkedSourceVersionByJobId = await getTakeoffLinkedSourceVersionByJobId({
      supabase: input.supabase,
      tenantId: input.tenantId,
      targetVersionId: input.targetVersionId,
      jobIds: sourceJobIds,
    });
  } catch {
    linkedSourceVersionByJobId = new Map();
  }

  return input.items.map((item) => {
    const sourceJobId = toNonEmptyString(item.source_job_id);
    if (!sourceJobId) {
      return item;
    }

    const takeoffJob = takeoffJobById.get(sourceJobId);
    if (!takeoffJob) {
      return item;
    }

    const withProvenance = item as EstimateItemWithProvenanceRow;
    const sourceLevel =
      toNonEmptyString(withProvenance.source_level) ??
      toNonEmptyString(takeoffJob.level);
    const sourceExtractedAt =
      toNonEmptyString(withProvenance.source_extracted_at) ??
      toNonEmptyString(takeoffJob.completed_at) ??
      toNonEmptyString(takeoffJob.created_at);
    const sourceVersionNumber =
      toNullablePositiveInteger(withProvenance.source_version_number) ??
      toNullablePositiveInteger(
        linkedSourceVersionByJobId.get(sourceJobId)?.source_version_number
      );

    return {
      ...item,
      source_level: sourceLevel,
      source_extracted_at: sourceExtractedAt,
      source_version_number: sourceVersionNumber,
    };
  });
}

type VersionApplicationReads = {
  aiStructure: ReturnType<typeof readAiStructureApplicationsForVersion>;
  generatedOuvrage: ReturnType<typeof readGeneratedOuvrageApplicationsForVersion>;
};

function mergeEnrichedItemOverlay(
  base: EstimateItemRow,
  target: Record<string, unknown>,
  enriched: Record<string, unknown>
) {
  for (const key of Object.keys(enriched)) {
    const nextValue = enriched[key];
    const baseValue = (base as Record<string, unknown>)[key];
    if (nextValue === baseValue) continue;
    if (key === "source_metadata" && isRecord(target.source_metadata) && isRecord(nextValue)) {
      const baseMeta = isRecord(baseValue) ? baseValue : null;
      const mergedMeta: Record<string, unknown> = { ...target.source_metadata };
      for (const metaKey of Object.keys(nextValue)) {
        if (!baseMeta || nextValue[metaKey] !== baseMeta[metaKey]) {
          mergedMeta[metaKey] = nextValue[metaKey];
        }
      }
      target.source_metadata = mergedMeta;
    } else {
      target[key] = nextValue;
    }
  }
}

async function enrichEstimateItemsWithSourceMetadata(input: {
  supabase: Supabase;
  tenantId: string;
  targetVersionId: string;
  items: EstimateItemRow[];
  projectId: string;
  versionApplications?: VersionApplicationReads;
}): Promise<EstimateItemWithTruthRow[]> {
  if (input.items.length === 0) return [];
  const [withTakeoff, withAiStructure, withGeneratedOuvrage, withVersionZero, verticals, sentQuantities] = await Promise.all([
    enrichEstimateItemsWithTakeoffProvenance(input),
    enrichEstimateItemsWithAiStructureProvenance({
      supabase: input.supabase,
      tenantId: input.tenantId,
      versionId: input.targetVersionId,
      items: input.items,
      versionApplications: input.versionApplications?.aiStructure,
    }),
    enrichEstimateItemsWithGeneratedOuvrageProvenance({
      supabase: input.supabase,
      tenantId: input.tenantId,
      versionId: input.targetVersionId,
      items: input.items,
      versionApplications: input.versionApplications?.generatedOuvrage,
    }),
    enrichEstimateItemsWithVersionZeroProvenance({
      supabase: input.supabase,
      tenantId: input.tenantId,
      items: input.items,
    }),
    readVerticalLineSources(input.supabase, input.tenantId, input.projectId, input.targetVersionId),
    readSentQuantityStatuses(input),
  ]);

  const layers: ReadonlyArray<readonly EstimateItemWithProvenanceRow[]> = [
    withTakeoff,
    withAiStructure as EstimateItemWithProvenanceRow[],
    withGeneratedOuvrage as EstimateItemWithProvenanceRow[],
    withVersionZero as EstimateItemWithProvenanceRow[],
  ];

  return input.items.map((baseItem, index) => {
    let merged: Record<string, unknown> | null = null;
    for (const layer of layers) {
      const candidate = layer[index];
      if (!candidate || candidate === baseItem) continue;
      if (merged === null) merged = { ...baseItem };
      mergeEnrichedItemOverlay(baseItem, merged, candidate as Record<string, unknown>);
    }
    const finalItem = (merged ?? baseItem) as EstimateItemWithProvenanceRow;
    // The authenticated journal decides which proof is present. Editor batches can carry an older enriched metadata object.
    let metadata = finalItem.source_metadata;
    const proof = verticals.get(baseItem.id);
    if (proof || (isRecord(metadata) && "takeoff_vertical_proof" in metadata)) {
      const cleaned = { ...(isRecord(metadata) ? metadata : {}) };
      delete cleaned.takeoff_vertical_proof;
      metadata = proof ? { ...cleaned, takeoff_vertical_proof:proof } : cleaned;
    }
    return {
      ...finalItem, source_metadata:metadata,
      line_truth: resolveEstimateLineTruth(finalItem, sentQuantities.get(baseItem.id)),
    };
  });
}

export async function getEstimateVersionDetails(
  versionId: string,
  options?: { includeExportCalculationContext?: boolean; includeItems?: boolean | "legacy"; includeEditorTaxRates?: boolean }
) {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId } = context;

  const { version, project } = await getVersionAccessOrThrow<EstimateVersionDetailsRow, EmbeddedProjectAccess>(
    supabase,
    versionId,
    context,
    {
      mode: "owner_or_admin",
      versionColumns: "*",
      projectColumns: "name, reference, estimate_reference, site_address, client_name, notes",
    }
  );

  // Contexte des feuilles de chiffrage (BDC, DPGF) : une version qu'elles lisent sur ses montants figés
  // ne reçoit ni taux, ni barème, ni drapeau du jour. Lot 2, sous-lot 2.7 : l'export d'une v3 relit son
  // propre document (v3-export.ts) et garde ce contexte (noms des rôles, ventilation).
  const exportEngine = options?.includeExportCalculationContext === true ? resolveEstimateEngineVersion(version) : null;
  const preserveStoredSnapshot =
    exportEngine !== null &&
    !usesSaleCoefficients(exportEngine) &&
    resolveEstimateCostingSheetSource(exportEngine, version) === "frozen";
  const exportLaborSplitPromise =
    options?.includeExportCalculationContext === true && !preserveStoredSnapshot
      ? isFeatureEnabled(tenantId, "EST_031_LABOR_SPLIT", { supabase })
      : Promise.resolve(null);

  const categoriesQuery = supabase
    .from("estimate_categories")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("user_id", project.user_id)
    .order("position", { ascending: true });
  const foPreferencesQuery = supabase.from("estimate_fo_preferences").select("supply_type_id, coefficient").eq("tenant_id", tenantId).eq("user_id", project.user_id);
  const supplyTypesQuery = supabase
    .from("supply_types")
    .select("*")
    .eq("tenant_id", tenantId)
    .order("name", { ascending: true });
  const laborRolesQuery = preserveStoredSnapshot
    ? Promise.resolve({ data: [], error: null })
    : supabase
        .from("labor_roles")
        .select("*")
        .eq("tenant_id", tenantId)
        .eq("user_id", project.user_id)
        .order("position", { ascending: true });
  const rulesQuery = supabase
    .from("estimate_suggestion_rules")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("user_id", project.user_id)
    .order("position", { ascending: true });
  const marginTiersQuery = preserveStoredSnapshot
    ? Promise.resolve({ data: [], error: null })
    : supabase
        .from("margin_tiers")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("threshold_cents", { ascending: true })
        .order("position", { ascending: true });

  // The provenance applications are keyed by the version alone: read them with the items instead
  // of after them. Applied to the items as before, so the result is unchanged.
  const includeItems = options?.includeItems !== false &&
    (options?.includeItems !== "legacy" || !usesSaleCoefficients(resolveEstimateEngineVersion(version)));
  const versionApplications = !includeItems ? undefined : {
    aiStructure: startConcurrentRead(readAiStructureApplicationsForVersion({ supabase, tenantId, versionId })),
    generatedOuvrage: startConcurrentRead(readGeneratedOuvrageApplicationsForVersion({ supabase, tenantId, versionId })),
  };

  const [
    rawItems,
    categoriesResult,
    supplyTypesResult,
    foPreferencesResult,
    laborRolesResult,
    rulesResult,
    marginTiersResult,
    versionZeroSummary,
    taxPolicy,
    exportLaborSplitEnabled,
  ] =
    await Promise.all([
      !includeItems ? Promise.resolve([]) : readAllEstimateItems({ supabase, tenantId, versionId, revision: version }).catch(async (error: unknown) => {
        // A write that adds or removes items between two pages fails the read before its last check (an unequal count,
        // an item twice). Answer that the version changed, which a reader may meet by reading again, when it did.
        await assertEstimateVersionUnchanged({ supabase, version });
        throw error;
      }),
      categoriesQuery,
      supplyTypesQuery,
      foPreferencesQuery,
      laborRolesQuery,
      rulesQuery,
      marginTiersQuery,
      isEstimateAiDraftEnabled()
        ? fetchVersionZeroDraftSummary({ versionId }).catch(() => null)
        : Promise.resolve(null),
      options?.includeEditorTaxRates && version.status === "draft" && usesSaleCoefficients(resolveEstimateEngineVersion(version))
        ? readTenantCalcPolicy(supabase, tenantId)
        : null,
      exportLaborSplitPromise,
    ]);

  if (categoriesResult.error) {
    throw mapSupabaseError(
      categoriesResult.error,
      "Impossible de charger les catégories."
    );
  }

  if (foPreferencesResult.error) throw mapSupabaseError(foPreferencesResult.error, "Impossible de charger les préférences fourniture.");
  if (supplyTypesResult.error) {
    throw mapSupabaseError(
      supplyTypesResult.error,
      "Impossible de charger les familles de fourniture."
    );
  }

  if (laborRolesResult.error) {
    throw mapSupabaseError(
      laborRolesResult.error,
      "Impossible de charger les rôles de main d'oeuvre."
    );
  }

  if (rulesResult.error) {
    throw mapSupabaseError(
      rulesResult.error,
      "Impossible de charger les règles de suggestion."
    );
  }

  if (marginTiersResult.error) {
    throw mapSupabaseError(
      marginTiersResult.error,
      "Impossible de charger les tranches de marge."
    );
  }

  // A CSV v3 already loads the version's complete document under the same
  // authorization boundary. Its metadata read needs no duplicate item pages
  // or provenance enrichment; ordinary editor/export callers keep both.
  const engine = resolveEstimateEngineVersion(version);
  const [items, selectedSuppliers, selectedReferences] = !includeItems
    ? [[] as EstimateItemWithTruthRow[], new Map<string, SelectedSupplierDetails>(), new Map<string, SelectedReferencePrice>()]
    : await Promise.all([
        enrichEstimateItemsWithSourceMetadata({
          supabase,
          tenantId,
          projectId: version.project_id, targetVersionId: versionId,
          items: rawItems,
          versionApplications,
        }),
        options?.includeExportCalculationContext
          ? Promise.resolve(new Map<string, SelectedSupplierDetails>())
          : readSelectedSupplierDetails(
              supabase,
              tenantId,
              rawItems.flatMap((item) => item.selected_supplier_price_id ? [item.selected_supplier_price_id] : [])
            ),
        options?.includeExportCalculationContext
          ? Promise.resolve(new Map<string, SelectedReferencePrice>())
          : readSelectedReferencePrices(supabase, tenantId,
              rawItems.flatMap(item => referenceProductId(item, engine) ?? [])),
      ]);
  const itemsWithPrices = items.map((item) => {
    const productId = selectedReferences.size ? referenceProductId(item, engine) : null;
    const reference = productId ? selectedReferences.get(productId) : undefined;
    return {
      ...item,
      selected_supplier_details: item.selected_supplier_price_id
        ? selectedSuppliers.get(item.selected_supplier_price_id) ?? null
        : null,
      ...(reference && reference.unit_price_cents === item.unit_price_ht_cents ? { selected_reference_price: reference } : {}),
    };
  });

  await assertEstimateVersionUnchanged({ supabase, version });

  const foCoefficientBySupplyTypeId = new Map(
    (foPreferencesResult.data ?? []).map((pref) => [pref.supply_type_id, pref.coefficient] as const)
  );
  const result = {
    version: {
      ...version,
      estimate_projects: project,
    },
    items: itemsWithPrices,
    categories: (categoriesResult.data ?? []) as EstimateCategoryRow[],
    supply_types: (supplyTypesResult.data ?? []).map((row) => ({
      ...row,
      user_fo_coefficient: foCoefficientBySupplyTypeId.get(row.id) ?? null,
    })) as SupplyTypeRow[],
    labor_roles: ((laborRolesResult.data ?? []) as LaborRoleRow[]).map(applyLaborRoleDefault),
    suggestion_rules: (rulesResult.data ?? []) as SuggestionRuleRow[],
    margin_tiers: (marginTiersResult.data ?? []) as MarginTierRow[],
    is_labor_split_enabled: exportLaborSplitEnabled,
    version_zero_summary: versionZeroSummary,
    ...(taxPolicy ? { allowed_tax_rates_bp: taxPolicy.allowedTaxRatesBp } : {}),
  };

  parseEstimateEditorResponse(result, versionId);
  return result;
}

/**
 * The version's item rows without the source provenance (four more sequential reads), for a
 * caller that never reads it: the purchase preparation and its hub counts.
 */
export async function listEstimateItemRows(versionId: string) {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId } = context;
  // Shared with the send gating of the same request: both read after the approval projection.
  const { version } = await readEditorVersionAccess(versionId);
  const items = await readAllEstimateItems({ supabase, tenantId, versionId, revision: version });

  await assertEstimateVersionUnchanged({
    supabase,
    version: { ...version, tenant_id: tenantId },
  });

  return { items, engine: resolveEstimateEngineVersion(version) };
}

export async function listEstimateItems(versionId: string) {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId } = context;
  const { version } = await getVersionAccessOrThrow(supabase, versionId, context);
  const versionApplications: VersionApplicationReads = {
    aiStructure: startConcurrentRead(readAiStructureApplicationsForVersion({ supabase, tenantId, versionId })),
    generatedOuvrage: startConcurrentRead(readGeneratedOuvrageApplicationsForVersion({ supabase, tenantId, versionId })),
  };
  const rawItems = await readAllEstimateItems({ supabase, tenantId, versionId, revision: version });

  const items = await enrichEstimateItemsWithSourceMetadata({
    supabase,
    tenantId,
    projectId: version.project_id, targetVersionId: versionId,
    items: rawItems,
    versionApplications,
  });

  await assertEstimateVersionUnchanged({
    supabase,
    version: { ...version, tenant_id: tenantId },
  });

  return {
    items,
  };
}

export async function listEstimateVersionEvents(versionId: string) {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId } = context;

  await getVersionAccessOrThrow(supabase, versionId, context);

  const { data, error } = await supabase
    .from("estimate_version_events")
    .select(
      "id, estimate_version_id, event_type, metadata, created_by, occurred_at, created_at, profiles:created_by(full_name)"
    )
    .eq("tenant_id", tenantId)
    .eq("estimate_version_id", versionId)
    .order("occurred_at", { ascending: false })
    .order("created_at", { ascending: false });

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les événements.");
  }

  return {
    events: ((data ?? []) as unknown as EstimateVersionEventRow[]).map((row) =>
      normalizeEstimateVersionEvent(row)
    ),
  };
}
