import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { SupabaseClient } from "@supabase/supabase-js";

import { finalizeAssemblyCalculation } from "@/lib/estimates/assembly-calculation";
import { computeAssemblyMetrics } from "@/lib/estimates/assembly-metrics";
import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";
import { countLinesWithoutReferencePrice } from "@/lib/estimates/assembly-article-link";
import {
  attachLinkedArticles,
  loadAssemblyItemCountsByAssemblyId,
  loadAssemblyMemberCountByAssemblyId,
  loadEstimateAssemblyItems,
  loadEstimateAssemblyMembers,
  loadEstimateAssemblyOrThrow,
  loadValidLaborRoleIdsForOwner,
} from "@/lib/estimates/estimate-assembly-helpers";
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
  templateHoursWithoutQuantityMessage,
  throwAssemblyCompositionErrorIfNeeded,
  throwAssemblyNameConflictIfNeeded,
  toAssemblySummary,
} from "@/lib/estimates/estimate-template-helpers";
import {
  DEFAULT_MAX_SECTION_DEPTH,
  buildHierarchyIndex,
  clampMaxSectionDepth,
} from "@/lib/estimates/hierarchy";
import {
  assertDraftLockOwnedByCurrentUser,
  assertDraftStatus,
  getAuthenticatedContext,
  getVersionAccessOrThrow,
  errorMessageContains,
} from "@/lib/estimates/server-context";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import {
  badRequest,
  conflict,
  internalError,
  mapSupabaseError,
  notFound,
} from "@/lib/http/api-response";
import type {
  CreateEstimateAssemblyInput,
  ListEstimateAssembliesQueryInput,
  UpdateEstimateAssemblyInput,
} from "@/lib/estimates/schemas";
import { listTemplateLinesConvertedForV3 } from "@/lib/estimates/template-v3-hours";
import type { Database, Json } from "@/types/database";
import { parseEstimateLinePriceSources, parseKitPriceOptions, type KitPriceChoice } from "@/lib/estimates/kit-price-sources";
import { readSelectedReferencePrices } from "./reference-quantity-server";
import { toNonEmptyString } from "@/lib/value-guards";
import { assemblyLibrarySearchFilter } from "@/lib/estimates/assembly-library-search";

type Supabase = SupabaseClient<Database>;
type EstimateAssemblyRow =
  Database["public"]["Tables"]["estimate_assemblies"]["Row"];
type EstimateAssemblyInsert =
  Database["public"]["Tables"]["estimate_assemblies"]["Insert"];
type EstimateAssemblyUpdate =
  Database["public"]["Tables"]["estimate_assemblies"]["Update"];
type EstimateAssemblyItemInsert =
  Database["public"]["Tables"]["estimate_assembly_items"]["Insert"];
type EstimateAssemblyMemberInsert =
  Database["public"]["Tables"]["estimate_assembly_members"]["Insert"];
type LaborRoleRow = Database["public"]["Tables"]["labor_roles"]["Row"];
type SupplyTypeRow = Database["public"]["Tables"]["supply_types"]["Row"];
type EstimateItemRow = Database["public"]["Tables"]["estimate_items"]["Row"] & {
  labor_role_atelier_id?: string | null;
  labor_role_chantier_id?: string | null;
};

function readInsertionReceipt(value: unknown): EstimateItemRow[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw internalError("Reçu d’insertion incomplet.");
  }
  const receipt = value as { items?: unknown; count?: unknown };
  if (!Array.isArray(receipt.items) || !Number.isSafeInteger(receipt.count) ||
    receipt.count !== receipt.items.length || receipt.items.some(item =>
      !item || typeof item !== "object" || typeof item.id !== "string") ||
    new Set(receipt.items.map(item => item.id)).size !== receipt.items.length) {
    throw internalError("Reçu d’insertion incomplet ou incohérent.");
  }
  return receipt.items as EstimateItemRow[];
}

export async function listEstimateAssemblies(
  query: ListEstimateAssembliesQueryInput
) {
  const { supabase, tenantId, userId } = await getAuthenticatedContext();

  let assembliesQuery = supabase
    .from("estimate_assemblies")
    .select("*")
    .eq("tenant_id", tenantId);

  if (!query.scope) {
    assembliesQuery = assembliesQuery.in("review_state", ["legacy", "validated"]);
  } else if (query.scope !== "library" && query.scope !== "options") {
    assembliesQuery = assembliesQuery.eq("review_state", query.scope);
  }

  const searchFilter = assemblyLibrarySearchFilter(toNonEmptyString(query.search) ?? "");
  if (searchFilter) {
    assembliesQuery = assembliesQuery.or(searchFilter);
  }

  const { data, error } = query.browse && query.scope === "library"
    ? await supabase.rpc("browse_estimate_assemblies", {
        p_search: query.search?.trim() ?? "",
        p_filters: query.browse,
        p_offset: query.browse.offset ?? 0,
        p_limit: query.limit,
      }).eq("tenant_id", tenantId)
    : await assembliesQuery.order("updated_at", { ascending: query.order === "oldest" }).limit(query.limit);

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les ouvrages.");
  }

  const assemblies = (data ?? []).slice(0, query.limit) as EstimateAssemblyRow[];
  const [
    reviewInfo,
    itemCountsByAssemblyId,
    memberCountByAssemblyId,
    { data: laborRoles, error: laborRolesError },
    { data: supplyTypes, error: supplyTypesError },
  ] = await Promise.all([
    query.scope && query.scope !== "options" && assemblies.length
      ? supabase.rpc("estimate_assembly_review_issues", { p_ids: assemblies.map(row => row.id) })
      : { data: [], error: null },
    loadAssemblyItemCountsByAssemblyId({
      supabase,
      tenantId,
      assemblyIds: assemblies.map((assembly) => assembly.id),
    }),
    loadAssemblyMemberCountByAssemblyId({
      supabase,
      tenantId,
      assemblyIds: assemblies.map((assembly) => assembly.id),
    }),
    supabase
      .from("labor_roles")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("user_id", userId)
      .eq("is_active", true)
      .order("position", { ascending: true }),
    supabase
      .from("supply_types")
      .select("*")
      .eq("tenant_id", tenantId)
      .order("name", { ascending: true }),
  ]);

  if (reviewInfo.error) throw mapSupabaseError(reviewInfo.error, "Impossible de contrôler les ouvrages.");
  const reviews = new Map((reviewInfo.data ?? []).map(row => [row.assembly_id, row]));
  if (laborRolesError) {
    throw mapSupabaseError(laborRolesError, "Impossible de charger les rôles de main-d’œuvre.");
  }

  if (supplyTypesError) {
    throw mapSupabaseError(
      supplyTypesError,
      "Impossible de charger les familles de fourniture."
    );
  }
  return {
    ...(query.browse ? { has_more: (data?.length ?? 0) > query.limit } : {}),
    assemblies: assemblies.map((assembly) => ({
      review_issues: reviews.get(assembly.id)?.issues,
      review_parents: reviews.get(assembly.id)?.parents,
      ...toAssemblySummary(
        assembly,
        itemCountsByAssemblyId.get(assembly.id)?.items ?? 0,
        memberCountByAssemblyId.get(assembly.id) ?? 0,
        itemCountsByAssemblyId.get(assembly.id)?.withoutReferencePrice ?? 0
      ),
    })),
    labor_roles: (laborRoles ?? []) as LaborRoleRow[],
    supply_types: (supplyTypes ?? []) as SupplyTypeRow[],
  };
}

export async function getEstimateAssembly(assemblyId: string) {
  const { supabase, tenantId } = await getAuthenticatedContext();

  const assembly = await loadEstimateAssemblyOrThrow({
    supabase,
    tenantId,
    assemblyId,
  });
  const [items, members] = await Promise.all([
    loadEstimateAssemblyItems({ supabase, tenantId, assemblyId }).then((rows) => attachLinkedArticles({
      supabase,
      tenantId,
      items: rows,
    })),
    loadEstimateAssemblyMembers({
      supabase,
      tenantId,
      assemblyId,
    }),
  ]);

  return {
    assembly: {
      ...toAssemblySummary(assembly, items.length, members.length, countLinesWithoutReferencePrice(items)),
      items,
      members,
    },
  };
}

// Moved without change to assembly-metrics.ts (the size variants' grid computes it in the browser).
export { computeAssemblyMetrics };

export async function createEstimateAssembly(
  input: CreateEstimateAssemblyInput,
  // The ouvrage's source_metadata: a size variant's family label (assembly-dimension-variants-server.ts).
  options: { sourceMetadata?: Record<string, unknown> } = {}
) {
  const { supabase, tenantId, userId, tenantRole } = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(tenantRole);

  const laborRoleIds = Array.from(
    new Set(
      input.items
        .map((item) => item.labor_role_id)
        .filter((roleId): roleId is string => Boolean(roleId))
    )
  );
  const laborRatesById = new Map<string, number>();
  if (laborRoleIds.length > 0) {
    const { data: laborRoles, error: laborRolesError } = await supabase
      .from("labor_roles")
      .select("id, hourly_rate_cents")
      .eq("tenant_id", tenantId)
      .in("id", laborRoleIds);

    if (laborRolesError) {
      throw mapSupabaseError(
        laborRolesError,
        "Impossible de charger les taux de main-d’œuvre."
      );
    }
    (laborRoles ?? []).forEach((role) => {
      laborRatesById.set(role.id, role.hourly_rate_cents);
    });
  }

  const supplyTypeIds = Array.from(
    new Set(
      input.items
        .map((item) => item.supply_type_id)
        .filter((typeId): typeId is string => Boolean(typeId))
    )
  );
  if (supplyTypeIds.length > 0) {
    const { data: supplyTypes, error: supplyTypesError } = await supabase
      .from("supply_types")
      .select("id")
      .eq("tenant_id", tenantId)
      .in("id", supplyTypeIds);

    if (supplyTypesError) {
      throw mapSupabaseError(
        supplyTypesError,
        "Impossible de vérifier les familles de fourniture."
      );
    }
    if ((supplyTypes ?? []).length !== supplyTypeIds.length) {
      throw badRequest("supply_type_id invalide.");
    }
  }
  const metrics = computeAssemblyMetrics(input.items, laborRatesById);
  const { data: assemblyData, error: assemblyError } = await supabase
    .from("estimate_assemblies")
    .insert({
      tenant_id: tenantId,
      created_by: userId,
      name: input.name.trim(),
      description: toNonEmptyString(input.description),
      reference_code: toNonEmptyString(input.reference_code),
      unit: toNonEmptyString(input.unit),
      pricing_source: "manual",
      review_state: "draft",
      ds_cents: metrics.directCostCents,
      indicative_target_price_cents: 0,
      avg_time_hours: metrics.laborHours,
      ...(options.sourceMetadata ? { source_metadata: options.sourceMetadata as NonNullable<Json> } : {}),
    } as EstimateAssemblyInsert)
    .select("*")
    .single();

  if (assemblyError || !assemblyData) {
    if (assemblyError) {
      throwAssemblyNameConflictIfNeeded(assemblyError);
      throw mapSupabaseError(assemblyError, "Impossible de créer l'ouvrage.");
    }
    throw badRequest("Impossible de créer l'ouvrage.");
  }

  const assembly = assemblyData as EstimateAssemblyRow;
  const itemsPayload: EstimateAssemblyItemInsert[] = input.items.map((item) => ({
    tenant_id: tenantId,
    assembly_id: assembly.id,
    title: item.title.trim(),
    unit: toNonEmptyString(item.unit),
    k_fo: item.k_fo ?? 1,
    k_mo: item.k_mo ?? 1,
    labor_role_id: item.labor_role_id ?? null,
    supply_type_id: item.supply_type_id ?? null,
    default_quantity: item.default_quantity ?? null,
    h_mo:
      item.h_mo ??
      ((item.cost_type ?? "material") === "labor"
        ? Math.max(item.default_quantity ?? 0, 0)
        : 0),
    position: item.position,
    cost_type: item.cost_type ?? "material",
    unit_cost_ht_cents: item.unit_cost_ht_cents ?? 0,
    loss_coeff_bp: item.loss_coeff_bp ?? 0,
    yield_value: item.yield_value ?? null,
    yield_unit: toNonEmptyString(item.yield_unit),
    source_metadata: (item.source_metadata ?? {}) as NonNullable<Json>,
    product_id: item.product_id ?? null,
  }));

  const membersPayload: EstimateAssemblyMemberInsert[] = input.members.map(
    (member) => ({
      tenant_id: tenantId,
      parent_assembly_id: assembly.id,
      child_assembly_id: member.child_assembly_id,
      quantity: member.quantity,
      position: member.position,
    })
  );

  const { error: contentsError } = await supabase.rpc(
    "replace_estimate_assembly_contents",
    {
      p_assembly_id: assembly.id,
      p_items: itemsPayload as unknown as Json,
      p_members: membersPayload as unknown as Json,
    }
  );

  if (contentsError) {
    await supabase
      .from("estimate_assemblies")
      .delete()
      .eq("tenant_id", tenantId)
      .eq("id", assembly.id);

    throwAssemblyCompositionErrorIfNeeded(contentsError);
    throw mapSupabaseError(contentsError, "Impossible de créer l'ouvrage.");
  }

  const [savedAssembly, insertedItems, insertedMembers] = await Promise.all([
    loadEstimateAssemblyOrThrow({
      supabase,
      tenantId,
      assemblyId: assembly.id,
    }),
    loadEstimateAssemblyItems({
      supabase,
      tenantId,
      assemblyId: assembly.id,
    }).then((items) => attachLinkedArticles({ supabase, tenantId, items })),
    loadEstimateAssemblyMembers({
      supabase,
      tenantId,
      assemblyId: assembly.id,
    }),
  ]);

  return {
    assembly: {
      ...toAssemblySummary(
        savedAssembly,
        insertedItems.length,
        insertedMembers.length,
        countLinesWithoutReferencePrice(insertedItems)
      ),
      items: insertedItems,
      members: insertedMembers,
    },
  };
}

export async function updateEstimateAssembly(
  assemblyId: string,
  input: UpdateEstimateAssemblyInput
) {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(tenantRole);

  await loadEstimateAssemblyOrThrow({
    supabase,
    tenantId,
    assemblyId,
  });

  const assemblyPayload: EstimateAssemblyUpdate = {};
  if ("name" in input) {
    assemblyPayload.name = (input.name ?? "").trim();
  }
  if ("description" in input) {
    assemblyPayload.description = toNonEmptyString(input.description);
  }
  if ("reference_code" in input) {
    assemblyPayload.reference_code = toNonEmptyString(input.reference_code);
  }
  if ("unit" in input) {
    assemblyPayload.unit = toNonEmptyString(input.unit);
  }
  let updatedAssembly: EstimateAssemblyRow;
  if (Object.keys(assemblyPayload).length > 0) {
    const { data, error } = await supabase
      .from("estimate_assemblies")
      .update(assemblyPayload)
      .eq("tenant_id", tenantId)
      .eq("id", assemblyId)
      .select("*")
      .single();

    if (error || !data) {
      if (error) {
        throwAssemblyNameConflictIfNeeded(error);
        throw mapSupabaseError(error, "Impossible de mettre à jour l'ouvrage.");
      }
      throw badRequest("Impossible de mettre à jour l'ouvrage.");
    }
    updatedAssembly = data as EstimateAssemblyRow;
  } else {
    updatedAssembly = await loadEstimateAssemblyOrThrow({
      supabase,
      tenantId,
      assemblyId,
    });
  }

  if (
    ("items" in input && input.items) ||
    ("members" in input && input.members)
  ) {
    const requestedItems =
      input.items ??
      (await loadEstimateAssemblyItems({ supabase, tenantId, assemblyId }));
    const itemsPayload = requestedItems.map((item) => ({
      title: item.title.trim(),
      unit: toNonEmptyString(item.unit),
      k_fo: item.k_fo ?? 1,
      k_mo: item.k_mo ?? 1,
      labor_role_id: item.labor_role_id ?? null,
      supply_type_id: item.supply_type_id ?? null,
      default_quantity: item.default_quantity ?? null,
      h_mo:
        item.h_mo ??
        ((item.cost_type ?? "material") === "labor"
          ? Math.max(item.default_quantity ?? 0, 0)
          : 0),
      position: item.position,
      cost_type: item.cost_type ?? "material",
      unit_cost_ht_cents: item.unit_cost_ht_cents ?? 0,
      loss_coeff_bp: item.loss_coeff_bp ?? 0,
      yield_value: item.yield_value ?? null,
      yield_unit: toNonEmptyString(item.yield_unit),
      source_metadata: (item.source_metadata ?? {}) as Json,
      product_id: item.product_id ?? null,
    }));

    const requestedMembers =
      input.members ??
      (await loadEstimateAssemblyMembers({
        supabase,
        tenantId,
        assemblyId,
      }));
    const membersPayload = requestedMembers.map((member) => ({
      child_assembly_id: member.child_assembly_id,
      quantity: member.quantity,
      position: member.position,
    }));

    const { error: replaceContentsError } = await supabase.rpc(
      "replace_estimate_assembly_contents",
      {
        p_assembly_id: assemblyId,
        p_items: itemsPayload as unknown as Json,
        p_members: membersPayload as unknown as Json,
      }
    );

    if (replaceContentsError) {
      throwAssemblyCompositionErrorIfNeeded(replaceContentsError);
      throw mapSupabaseError(
        replaceContentsError,
        "Impossible de mettre à jour l'ouvrage."
      );
    }

    updatedAssembly = await loadEstimateAssemblyOrThrow({
      supabase,
      tenantId,
      assemblyId,
    });
  }

  const items = await attachLinkedArticles({
    supabase,
    tenantId,
    items: await loadEstimateAssemblyItems({ supabase, tenantId, assemblyId }),
  });
  const members = await loadEstimateAssemblyMembers({
    supabase,
    tenantId,
    assemblyId,
  });

  return {
    assembly: {
      ...toAssemblySummary(updatedAssembly, items.length, members.length, countLinesWithoutReferencePrice(items)),
      items,
      members,
    },
  };
}

export async function deleteEstimateAssembly(assemblyId: string) {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(tenantRole);

  await loadEstimateAssemblyOrThrow({
    supabase,
    tenantId,
    assemblyId,
  });

  const { error } = await supabase
    .from("estimate_assemblies")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("id", assemblyId);

  if (error) {
    if (error.code === "23503") {
      throw conflict(
        "Cet ouvrage est utilisé comme sous-ouvrage. Retirez d'abord ses références.",
        error
      );
    }
    throw mapSupabaseError(error, "Impossible de supprimer l'ouvrage.");
  }

  return {
    deleted_id: assemblyId,
  };
}

/** Parcourt l'arbre d'un ouvrage (sous-ouvrages inclus). */
async function collectEstimateAssemblyTreeIds(input: {
  supabase: Supabase;
  tenantId: string;
  rootAssemblyId: string;
}): Promise<string[]> {
  const visited = new Set<string>();
  const queue: string[] = [input.rootAssemblyId];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    visited.add(current);

    const members = await loadEstimateAssemblyMembers({
      supabase: input.supabase,
      tenantId: input.tenantId,
      assemblyId: current,
    });

    for (const member of members) {
      const childId = (member as { child_assembly_id?: string | null })
        .child_assembly_id;
      if (childId && !visited.has(childId)) {
        queue.push(childId);
      }
    }
  }

  return Array.from(visited);
}

// Lot 2, sous-lot 2.8 (rules 3 and 5, P-12): the named refusals of M6 reach the user with the line named.
const V3_ENTRY_REFUSALS: Record<string, (title: string) => string> = {
  ESTIMATE_V3_TEMPLATE_HOURS_WITHOUT_QUANTITY: templateHoursWithoutQuantityMessage,
  ESTIMATE_V3_ASSEMBLY_HOURS_WITHOUT_QUANTITY: (title) =>
    `Le composant « ${title} » porte des heures sans quantité par défaut : un chiffrage moteur 3 stocke des heures par unité. Renseignez sa quantité par défaut dans l'ouvrage.`,
  ESTIMATE_V3_ASSEMBLY_HOURS_PER_UNIT_INEXACT: (title) =>
    `Les heures du composant « ${title} » divisées par sa quantité par défaut ne tombent pas juste à quatre décimales : un chiffrage moteur 3 les stockerait arrondies. Ajustez ses heures ou sa quantité par défaut dans l'ouvrage.`,
};

/** Le refus nommé d'une erreur SQL de M6, ou `null` pour une autre erreur ; partagé avec l'application d'un métré (M2). */
export function describeV3EntryRefusal(error: { message?: string | null; details?: string | null }) {
  const describe = error.message ? V3_ENTRY_REFUSALS[error.message] : undefined;
  if (!describe) return null;
  const title = error.details?.trim() || "sans titre";
  return { code: error.message!, title, message: describe(title) };
}

function throwNamedV3EntryRefusal(error: { message?: string | null; details?: string | null }) {
  const refusal = describeV3EntryRefusal(error);
  if (refusal) throw badRequest(refusal.message, { title: refusal.title }, refusal.code);
}

/**
 * Un composant de main-d'oeuvre SANS role porte son taux horaire dans
 * unit_cost_ht_cents (cf. refresh_estimate_assembly_rollup). Or une ligne de
 * devis ne sait calculer la MO que via labor_role_id -> taux horaire : sans
 * role, tout le cout de main-d'oeuvre serait silencieusement perdu a
 * l'insertion (ligne a 0 EUR alors que la bibliotheque annonce un montant).
 *
 * On refuse donc l'insertion, sous-ouvrages compris, plutot que de sous-chiffrer
 * le devis sans prevenir.
 */
async function assertAssemblyLaborRolesResolved(input: {
  supabase: Supabase;
  tenantId: string;
  rootAssemblyId: string;
  projectUserId: string;
}) {
  const assemblyIds = await collectEstimateAssemblyTreeIds(input);

  const { data, error } = await readAllRowsInChunks(assemblyIds, (pageIds) => input.supabase
    .from("estimate_assembly_items")
    .select("id, title, cost_type, h_mo, labor_role_id", { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .in("assembly_id", pageIds));

  if (error) {
    throw mapSupabaseError(
      error,
      "Impossible de vérifier la main-d'œuvre de l'ouvrage."
    );
  }

  const laborItems = (data ?? []) as Array<{ id: string; title: string | null; cost_type: string; h_mo: number | null; labor_role_id: string | null }>;
  const validRoles = await loadValidLaborRoleIdsForOwner({
    supabase: input.supabase, tenantId: input.tenantId, ownerUserId: input.projectUserId,
    laborRoleIds: laborItems.flatMap((item) => item.labor_role_id ? [item.labor_role_id] : []),
  });
  const offending = laborItems.filter((item) => item.labor_role_id
    ? !validRoles.has(item.labor_role_id)
    : item.cost_type === "labor" || (item.h_mo ?? 0) > 0);
  if (offending.length === 0) return;

  throw badRequest(
    "Associez les composants de main-d'œuvre à un rôle du propriétaire du devis avant insertion. Leur taux et leurs heures doivent être conservés.",
    {
      items: offending.map((item) => ({
        id: item.id,
        title: item.title ?? "Composant sans titre",
      })),
    },
    "ESTIMATE_ASSEMBLY_LABOR_ROLE_REQUIRED"
  );
}

/** Kits lot B: a tariff chosen at insertion is no longer one the line may take (checked by the database). */
export const KIT_PRICE_CHOICE_INVALID_MESSAGE =
  "Un tarif choisi n'est plus valable pour sa ligne. Rechargez les prix des articles et recommencez.";

export async function insertAssemblyIntoVersion(input: {
  assemblyId: string;
  versionId: string;
  afterItemId?: string | null;
  priceChoices?: KitPriceChoice[];
}) {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId, userId } = context;
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { version, project } = await getVersionAccessOrThrow(
    supabase,
    input.versionId,
    context
  );

  assertDraftStatus(version.status);
  const draftLock = await assertDraftLockOwnedByCurrentUser({
    supabase,
    tenantId,
    versionId: input.versionId,
    userId,
  });
  if (!draftLock.session_id) throw conflict("Un verrou actif de cette page est requis pour insérer un ouvrage.", undefined, "LOCK_REQUIRED");

  const assembly = await loadEstimateAssemblyOrThrow({
    supabase,
    tenantId,
    assemblyId: input.assemblyId,
  });
  if (assembly.review_state === "draft" || assembly.review_state === "review") {
    throw conflict("Validez cet ouvrage et ses sous-kits dans la bibliothèque avant de les utiliser en devis.");
  }
  const assemblyItems = await loadEstimateAssemblyItems({
    supabase,
    tenantId,
    assemblyId: assembly.id,
  });
  const assemblyMembers = await loadEstimateAssemblyMembers({
    supabase,
    tenantId,
    assemblyId: assembly.id,
  });

  if (assemblyItems.length === 0 && assemblyMembers.length === 0) {
    throw badRequest("Cet ouvrage ne contient aucun contenu.");
  }

  await assertAssemblyLaborRolesResolved({
    supabase,
    tenantId,
    rootAssemblyId: assembly.id,
    projectUserId: project.user_id,
  });


  const { data, error } = await supabase.rpc(
    "insert_estimate_assembly_with_receipt",
    {
      p_version_id: input.versionId,
      p_assembly_id: input.assemblyId,
      p_after_item_id: input.afterItemId ?? null,
      p_price_choices: (input.priceChoices ?? []) as unknown as Json,
    }
  );

  if (error) {
    if (errorMessageContains(error, "ASSEMBLY_NOT_VALIDATED")) {
      throw conflict("Cet ouvrage ou un sous-kit doit être contrôlé à nouveau avant insertion.");
    }
    if (errorMessageContains(error, "KIT_PRICE_CHOICE_INVALID")) {
      throw badRequest(KIT_PRICE_CHOICE_INVALID_MESSAGE, error, "KIT_PRICE_CHOICE_INVALID");
    }
    if (errorMessageContains(error, "estimate assembly not found")) {
      throw notFound(
        "Ouvrage introuvable.",
        error,
        "ESTIMATE_ASSEMBLY_NOT_FOUND"
      );
    }
    if (errorMessageContains(error, "estimate version not found")) {
      throw notFound("Version de chiffrage introuvable.", error);
    }
    if (errorMessageContains(error, "after_item_id invalide")) {
      throw badRequest("afterItemId invalide.", error);
    }
    throwNamedV3EntryRefusal(error);
    throw mapSupabaseError(error, "Impossible d'insérer l'ouvrage.");
  }

  const insertedItems = readInsertionReceipt(data);
  const insertedItemIds = insertedItems.map((item) => item.id);

  if (insertedItemIds.length === 0) {
    throw internalError(
      "Impossible d'insérer l'ouvrage.",
      { data },
      "ESTIMATE_ASSEMBLY_INSERT_FAILED"
    );
  }

  // Lot 2, 2.8 (M6): a v3 receives the v3 engine amounts in the insertion transaction itself.
  if (resolveEstimateEngineVersion(version) === 3) {
    const { data: inserted, error: insertedError } = await supabase
      .from("estimate_versions")
      .select("id, updated_at, total_ht_cents, total_tax_cents, total_ttc_cents")
      .eq("tenant_id", tenantId)
      .eq("id", input.versionId)
      .single();
    if (insertedError || !inserted) {
      throw mapSupabaseError(insertedError, "Impossible de relire le devis après l'insertion de l'ouvrage.");
    }
    return {
      items: insertedItems,
      version: { id: inserted.id, updated_at: inserted.updated_at },
      totals: {
        total_ht_cents: inserted.total_ht_cents,
        total_tax_cents: inserted.total_tax_cents,
        total_ttc_cents: inserted.total_ttc_cents,
      },
    };
  }

  return finalizeAssemblyCalculation({
    supabase,
    tenantId,
    projectUserId: project.user_id,
    versionId: input.versionId,
    draftLockSessionId: draftLock.session_id,
    insertedItemIds,
  });
}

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

/**
 * Kits lot B: the insertion form of one or several kits: their article lines (with those of nested kits), each with its
 * article's reference price and the tariffs valid today that the line may take (public.estimate_assembly_price_options,
 * active company only).
 */
export async function getAssemblyPriceOptions(input: { versionId: string; assemblyIds: string[] }) {
  const context = await getAuthenticatedContext();
  const { supabase } = context;
  assertCanWriteEstimateWorkflows(context.tenantRole);
  await getVersionAccessOrThrow(supabase, input.versionId, context);

  const { data, error } = await supabase.rpc("estimate_assembly_price_options", {
    p_version_id: input.versionId,
    p_assembly_ids: [...new Set(input.assemblyIds)],
  });
  if (error) {
    if (errorMessageContains(error, "estimate assembly not found")) {
      throw notFound("Ouvrage introuvable.", error, "ESTIMATE_ASSEMBLY_NOT_FOUND");
    }
    if (errorMessageContains(error, "estimate version not found")) {
      throw notFound("Version de chiffrage introuvable.", error);
    }
    throw mapSupabaseError(error, "Impossible de charger les prix des articles des ouvrages.");
  }
  try {
    return parseKitPriceOptions(data);
  } catch (parseError) {
    throw internalError("Prix des articles illisibles.", parseError, "KIT_PRICE_OPTIONS_UNREADABLE");
  }
}

/**
 * Kits lot C: the price sources of an article line inserted from a kit (reference price, tariffs valid today, state of
 * the tariff it holds). The line must be in this version, of the active company.
 */
export async function getEstimateLinePriceSources(input: { versionId: string; itemId: string }) {
  const context = await getAuthenticatedContext();
  const { supabase } = context;
  assertCanWriteEstimateWorkflows(context.tenantRole);
  await getVersionAccessOrThrow(supabase, input.versionId, context);

  const { data, error } = await supabase.rpc("estimate_line_price_sources", { p_item_id: input.itemId });
  if (error) {
    if (errorMessageContains(error, "estimate line not found")) {
      throw notFound("Ligne introuvable.", error);
    }
    if (errorMessageContains(error, "ESTIMATE_LINE_PRICE_SOURCES_INVALID")) {
      throw badRequest("Cette ligne ne vient pas d'un ouvrage avec article.", error, "ESTIMATE_LINE_PRICE_SOURCES_INVALID");
    }
    throw mapSupabaseError(error, "Impossible de charger les sources de prix de la ligne.");
  }
  let sources;
  try {
    sources = parseEstimateLinePriceSources(data);
  } catch (parseError) {
    throw internalError("Sources de prix illisibles.", parseError, "ESTIMATE_LINE_PRICE_SOURCES_UNREADABLE");
  }
  if (sources.version_id !== input.versionId) throw notFound("Ligne introuvable.");
  const prices = await readSelectedReferencePrices(supabase, context.tenantId, [sources.product_id]);
  const reference = prices.get(sources.product_id);
  return reference && reference.unit_price_cents === sources.reference_price_cents
    ? { ...sources, reference_price: reference } : sources;
}
