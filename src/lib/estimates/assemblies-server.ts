import { computeAssemblyMetrics } from "@/lib/estimates/assembly-metrics";
import { loadAssemblyLineCosts } from "@/lib/estimates/assembly-line-costs";
import { countLinesWithoutReferencePrice } from "@/lib/estimates/assembly-article-link";
import {
  attachLinkedArticles,
  loadAssemblyItemCountsByAssemblyId,
  loadAssemblyMemberCountByAssemblyId,
  loadEstimateAssemblyItems,
  loadEstimateAssemblyMembers,
  loadEstimateAssemblyOrThrow,
} from "@/lib/estimates/estimate-assembly-helpers";
import {
  throwAssemblyCompositionErrorIfNeeded,
  throwAssemblyNameConflictIfNeeded,
  toAssemblySummary,
} from "@/lib/estimates/estimate-template-helpers";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import { badRequest, conflict, mapSupabaseError } from "@/lib/http/api-response";
import type {
  CreateEstimateAssemblyInput,
  ListEstimateAssembliesQueryInput,
  UpdateEstimateAssemblyInput,
} from "@/lib/estimates/schemas";
import type { Database, Json } from "@/types/database";
import { toNonEmptyString } from "@/lib/value-guards";
import { assemblyLibrarySearchFilter } from "@/lib/estimates/assembly-library-search";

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
    lineCosts,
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
    query.scope === "options" ? new Map<string, number | null>()
      : loadAssemblyLineCosts({ supabase, tenantId, assemblyIds: assemblies.map((assembly) => assembly.id) }),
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
      line_cost_cents: lineCosts.get(assembly.id) ?? null,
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
  const [items, members, lineCosts] = await Promise.all([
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
    loadAssemblyLineCosts({ supabase, tenantId, assemblyIds: [assemblyId] }),
  ]);

  return {
    assembly: {
      line_cost_cents: lineCosts.get(assemblyId) ?? null,
      ...toAssemblySummary(assembly, items.length, members.length, countLinesWithoutReferencePrice(items)),
      items,
      members,
    },
  };
}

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

  const [savedAssembly, insertedItems, insertedMembers, lineCosts] = await Promise.all([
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
    loadAssemblyLineCosts({ supabase, tenantId, assemblyIds: [assembly.id] }),
  ]);

  return {
    assembly: {
      line_cost_cents: lineCosts.get(assembly.id) ?? null,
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

  const [items, members, lineCosts] = await Promise.all([
    loadEstimateAssemblyItems({ supabase, tenantId, assemblyId })
      .then((rows) => attachLinkedArticles({ supabase, tenantId, items: rows })),
    loadEstimateAssemblyMembers({ supabase, tenantId, assemblyId }),
    loadAssemblyLineCosts({ supabase, tenantId, assemblyIds: [assemblyId] }),
  ]);

  return {
    assembly: {
      line_cost_cents: lineCosts.get(assemblyId) ?? null,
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
