import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  ASSEMBLY_LINKED_ARTICLE_COLUMNS,
  countLinesWithoutReferencePrice,
  toAssemblyLinkedArticle,
  type AssemblyLinkedArticle,
  type AssemblyLinkedArticleRow,
} from "@/lib/estimates/assembly-article-link";
import { mapSupabaseError, notFound } from "@/lib/http/api-response";
import type { Database } from "@/types/database";

type Supabase = SupabaseClient<Database>;
type EstimateAssemblyRow =
  Database["public"]["Tables"]["estimate_assemblies"]["Row"];
type EstimateAssemblyItemRow =
  Database["public"]["Tables"]["estimate_assembly_items"]["Row"];
type EstimateAssemblyMemberRow =
  Database["public"]["Tables"]["estimate_assembly_members"]["Row"];

export async function loadEstimateAssemblyOrThrow(input: {
  supabase: Supabase;
  tenantId: string;
  assemblyId: string;
}) {
  const { data, error } = await input.supabase
    .from("estimate_assemblies")
    .select("*")
    .eq("tenant_id", input.tenantId)
    .eq("id", input.assemblyId)
    .single();

  if (error || !data) {
    if (error && error.code !== "PGRST116") {
      throw mapSupabaseError(error, "Impossible de charger l'ouvrage.");
    }

    throw notFound(
      "Ouvrage introuvable.",
      undefined,
      "ESTIMATE_ASSEMBLY_NOT_FOUND"
    );
  }

  return data as EstimateAssemblyRow;
}

export async function loadEstimateAssemblyItems(input: {
  supabase: Supabase;
  tenantId: string;
  assemblyId: string;
}) {
  const { data, error } = await input.supabase
    .from("estimate_assembly_items")
    .select("*")
    .eq("tenant_id", input.tenantId)
    .eq("assembly_id", input.assemblyId)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les lignes de l'ouvrage.");
  }

  return (data ?? []) as EstimateAssemblyItemRow[];
}

export async function loadEstimateAssemblyMembers(input: {
  supabase: Supabase;
  tenantId: string;
  assemblyId: string;
}) {
  const { data, error } = await input.supabase
    .from("estimate_assembly_members")
    .select("*")
    .eq("tenant_id", input.tenantId)
    .eq("parent_assembly_id", input.assemblyId)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    throw mapSupabaseError(
      error,
      "Impossible de charger les sous-ouvrages."
    );
  }

  const members = (data ?? []) as EstimateAssemblyMemberRow[];
  const childIds = members.map((member) => member.child_assembly_id);
  if (childIds.length === 0) return [];

  const { data: childAssemblies, error: childError } = await input.supabase
    .from("estimate_assemblies")
    .select("*")
    .eq("tenant_id", input.tenantId)
    .in("id", childIds);

  if (childError) {
    throw mapSupabaseError(
      childError,
      "Impossible de charger les sous-ouvrages."
    );
  }

  const childrenById = new Map(
    ((childAssemblies ?? []) as EstimateAssemblyRow[]).map((assembly) => [
      assembly.id,
      assembly,
    ])
  );

  return members.map((member) => ({
    ...member,
    child_assembly: childrenById.get(member.child_assembly_id) ?? null,
  }));
}

/** The articles of the company named by these ids, as the ouvrage screens show them. */
async function loadLinkedArticlesById(input: {
  supabase: Supabase;
  tenantId: string;
  productIds: string[];
}) {
  const articles = new Map<string, AssemblyLinkedArticle>();
  if (input.productIds.length === 0) return articles;

  const { data, error } = await readAllRowsInChunks(input.productIds, (pageIds) => input.supabase
    .from("products")
    .select(ASSEMBLY_LINKED_ARTICLE_COLUMNS, { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .in("id", pageIds));

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les articles des lignes de l'ouvrage.");
  }

  for (const row of (data ?? []) as AssemblyLinkedArticleRow[]) {
    articles.set(row.id, toAssemblyLinkedArticle(row));
  }
  return articles;
}

/** Each line with the article it is linked to (null for a free line). */
export async function attachLinkedArticles<Item extends { product_id: string | null }>(input: {
  supabase: Supabase;
  tenantId: string;
  items: Item[];
}): Promise<Array<Item & { linked_article: AssemblyLinkedArticle | null }>> {
  const articles = await loadLinkedArticlesById({
    supabase: input.supabase,
    tenantId: input.tenantId,
    productIds: input.items.flatMap((item) => item.product_id ? [item.product_id] : []),
  });
  return input.items.map((item) => ({
    ...item,
    linked_article: item.product_id ? articles.get(item.product_id) ?? null : null,
  }));
}

/** Per ouvrage: its direct lines, and those without reference price (linked article without one, or left « à choisir »). */
export async function loadAssemblyItemCountsByAssemblyId(input: {
  supabase: Supabase;
  tenantId: string;
  assemblyIds: string[];
}) {
  const counts = new Map<string, { items: number; withoutReferencePrice: number }>();

  if (input.assemblyIds.length === 0) {
    return counts;
  }

  const { data, error } = await readAllRowsInChunks(input.assemblyIds, (pageIds) => input.supabase
    .from("estimate_assembly_items")
    .select("assembly_id, id, product_id, unit_cost_ht_cents, source_metadata", { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .in("assembly_id", pageIds));

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger le comptage des ouvrages.");
  }

  const items = await attachLinkedArticles({
    supabase: input.supabase,
    tenantId: input.tenantId,
    items: (data ?? []) as Array<{ assembly_id: string; product_id: string | null; unit_cost_ht_cents: number; source_metadata: unknown }>,
  });
  const itemsByAssemblyId = Map.groupBy(items, (item) => item.assembly_id);
  for (const [assemblyId, assemblyItems] of itemsByAssemblyId) {
    counts.set(assemblyId, {
      items: assemblyItems.length,
      withoutReferencePrice: countLinesWithoutReferencePrice(assemblyItems),
    });
  }

  return counts;
}

export async function loadAssemblyMemberCountByAssemblyId(input: {
  supabase: Supabase;
  tenantId: string;
  assemblyIds: string[];
}) {
  const counts = new Map<string, number>();

  if (input.assemblyIds.length === 0) {
    return counts;
  }

  const { data, error } = await readAllRowsInChunks(input.assemblyIds, (pageIds) => input.supabase
    .from("estimate_assembly_members")
    .select("parent_assembly_id, id", { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .in("parent_assembly_id", pageIds));

  if (error) {
    throw mapSupabaseError(
      error,
      "Impossible de charger le comptage des sous-ouvrages."
    );
  }

  for (const row of (data ?? []) as Array<{ parent_assembly_id: string }>) {
    counts.set(
      row.parent_assembly_id,
      (counts.get(row.parent_assembly_id) ?? 0) + 1
    );
  }

  return counts;
}

export async function loadValidLaborRoleIdsForOwner(input: {
  supabase: Supabase;
  tenantId: string;
  ownerUserId: string;
  laborRoleIds: string[];
}) {
  if (input.laborRoleIds.length === 0) {
    return new Set<string>();
  }

  const uniqueRoleIds = [...new Set(input.laborRoleIds)];
  const { data, error } = await input.supabase
    .from("labor_roles")
    .select("id")
    .eq("tenant_id", input.tenantId)
    .eq("user_id", input.ownerUserId)
    .in("id", uniqueRoleIds);

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les rôles MO.");
  }

  return new Set((data ?? []).map((row) => row.id));
}
