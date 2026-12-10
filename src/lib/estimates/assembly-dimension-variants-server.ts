import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createEstimateAssembly } from "@/lib/estimates/assemblies-server";
import { readArticleLayingValues } from "@/lib/estimates/assembly-article-link";
import {
  VARIANT_ARTICLE_COLUMNS,
  buildVariantItems,
  dimensionFamilyTag,
  dimensionKey,
  modelDimensionOf,
  proposeDimensionVariants,
  readDimensionFamily,
  DIMENSION_FAMILY_KEY,
  type VariantArticle,
  type VariantCellChoice,
  type VariantCostType,
  type VariantMember,
  type VariantModelLine,
} from "@/lib/estimates/assembly-dimension-variants";
import type {
  CreateDimensionVariantsInput,
  DimensionVariantsCreation,
} from "@/lib/estimates/assembly-dimension-variants-contract";
import {
  loadEstimateAssemblyItems,
  loadEstimateAssemblyMembers,
  loadEstimateAssemblyOrThrow,
} from "@/lib/estimates/estimate-assembly-helpers";
import { createEstimateAssemblySchema } from "@/lib/estimates/schemas";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import { ApiError } from "@/lib/http/api-error";
import { badRequest, mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { Database, Json } from "@/types/database";

/**
 * « Décliner sur d'autres dimensions » (assembly-dimension-variants.ts) against the active company: the proposal reads
 * the model kit, its articles and the company's active, validated articles with a size; the creation writes each kit
 * through createEstimateAssembly (replace_estimate_assembly_contents), one after the other, without an overall
 * transaction: a kit whose name is taken or whose write is refused is reported and the others stay.
 *
 * The browser only names the sizes and the articles kept: the sizes proposed are computed again here and a size
 * outside them, the model's own or the same size twice is refused; each article is read again in the active company
 * (the database's trigger and composite foreign key refuse another company's article too), and an article other than
 * the model line's must be active and validated, as the editor's search offers them. Designations, prices and laying
 * values come from the database, never from the request.
 */

type Supabase = SupabaseClient<Database>;
type AssemblyItemRow = Database["public"]["Tables"]["estimate_assembly_items"]["Row"];
type ArticleRow = Record<string, unknown> & { id: string; is_active?: boolean; catalogue_status?: string };

const ARTICLE_STATUS_COLUMNS = `${VARIANT_ARTICLE_COLUMNS}, is_active, catalogue_status`;

function text(value: unknown) {
  return typeof value === "string" ? value : null;
}

function toVariantArticle(row: ArticleRow): VariantArticle {
  const laying = readArticleLayingValues(row);
  return {
    id: row.id,
    reference: text(row.reference),
    workbook_source_reference: text(row.workbook_source_reference),
    designation: text(row.designation) ?? "",
    material: text(row.material),
    dimensions: text(row.dimensions),
    unit: text(row.unit),
    unit_price_cents: typeof row.unit_price_cents === "number" ? row.unit_price_cents : 0,
    reference_price_validation_id: text(row.reference_price_validation_id),
    labor_hours_per_unit: laying.labor_hours_per_unit,
    labor_role_id: laying.labor_role_id,
    default_k_fo: laying.default_k_fo,
    default_k_mo: laying.default_k_mo,
  };
}

function toModelLine(row: AssemblyItemRow): VariantModelLine {
  const metadata = row.source_metadata;
  return {
    id: row.id,
    position: row.position,
    title: row.title,
    unit: row.unit,
    cost_type: row.cost_type as VariantCostType,
    default_quantity: row.default_quantity === null ? null : Number(row.default_quantity),
    h_mo: Number(row.h_mo ?? 0),
    k_fo: Number(row.k_fo ?? 1),
    k_mo: Number(row.k_mo ?? 1),
    labor_role_id: row.labor_role_id,
    supply_type_id: row.supply_type_id,
    unit_cost_ht_cents: row.unit_cost_ht_cents,
    loss_coeff_bp: row.loss_coeff_bp,
    yield_value: row.yield_value === null ? null : Number(row.yield_value),
    yield_unit: row.yield_unit,
    source_metadata: metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {},
    product_id: row.product_id,
  };
}

async function loadArticlesById(supabase: Supabase, tenantId: string, ids: readonly string[]) {
  const { data, error } = await readAllRowsInChunks(ids, (chunk) => supabase
    .from("products")
    .select(ARTICLE_STATUS_COLUMNS, { count: "exact" })
    .eq("tenant_id", tenantId)
    .in("id", chunk));
  if (error) throw mapSupabaseError(error, "Impossible de lire les articles du kit.");
  return new Map(((data ?? []) as unknown as ArticleRow[]).map((row) => [row.id, row]));
}

async function loadTakenNames(supabase: Supabase, tenantId: string) {
  const { data, error } = await readAllRows(() => supabase
    .from("estimate_assemblies")
    .select("id, name", { count: "exact" })
    .eq("tenant_id", tenantId), { pageSize: 1000 });
  if (error) throw mapSupabaseError(error, "Impossible de lire la bibliothèque d’ouvrages.");
  return new Set((data ?? []).map((row) => row.name));
}

async function loadModel(assemblyId: string) {
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { supabase, tenantId } = context;
  const model = await loadEstimateAssemblyOrThrow({ supabase, tenantId, assemblyId });
  const lines = (await loadEstimateAssemblyItems({ supabase, tenantId, assemblyId })).map(toModelLine);
  const members = await loadEstimateAssemblyMembers({ supabase, tenantId, assemblyId });
  return { context, model, lines, members };
}

function toVariantMembers(members: Awaited<ReturnType<typeof loadEstimateAssemblyMembers>>): VariantMember[] {
  return members.map((member) => ({
    child_assembly_id: member.child_assembly_id,
    name: member.child_assembly?.name ?? "Ouvrage indisponible",
    quantity: Number(member.quantity),
  }));
}

/**
 * The proposal for a model whose articles are read: the company's active, validated articles with a size and the names
 * taken are read only when the model's size is deduced.
 */
async function proposeForModel(input: {
  supabase: Supabase;
  tenantId: string;
  model: { id: string; name: string };
  lines: VariantModelLine[];
  modelArticles: ReadonlyMap<string, VariantArticle>;
  members: VariantMember[];
}) {
  const { supabase, tenantId, model, lines, modelArticles, members } = input;
  let pool: VariantArticle[] = [];
  let takenNames = new Set<string>();
  if (modelDimensionOf(lines, modelArticles, model.name).dimension) {
    const [poolRows, names] = await Promise.all([
      readAllRows(() => supabase
        .from("products")
        .select(VARIANT_ARTICLE_COLUMNS, { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("is_active", true)
        .eq("catalogue_status", "validated")
        .not("dimensions", "is", null), { pageSize: 1000 }),
      loadTakenNames(supabase, tenantId),
    ]);
    if (poolRows.error) throw mapSupabaseError(poolRows.error, "Impossible de lire les articles du catalogue.");
    pool = ((poolRows.data ?? []) as unknown as ArticleRow[]).map(toVariantArticle);
    takenNames = names;
  }

  return {
    proposal: proposeDimensionVariants({ model: { id: model.id, name: model.name }, lines, modelArticles, pool, takenNames, members }),
    takenNames,
  };
}

/** The grid of a model kit: the sizes proposed and, for each line and size, the article found or to choose. */
export async function getDimensionVariantProposal(assemblyId: string) {
  const { context: { supabase, tenantId }, model, lines, members } = await loadModel(assemblyId);
  const productIds = [...new Set(lines.flatMap((line) => line.product_id ? [line.product_id] : []))];
  const modelArticles = new Map(
    [...(await loadArticlesById(supabase, tenantId, productIds)).values()].map((row) => [row.id, toVariantArticle(row)])
  );
  const { proposal } = await proposeForModel({ supabase, tenantId, model, lines, modelArticles, members: toVariantMembers(members) });
  return proposal;
}

/** The model receives the family label once a kit of its family exists; a failure leaves the kits created. */
async function labelModelFamily(supabase: Supabase, tenantId: string, modelId: string, dimension: string) {
  try {
    // Read just before writing: a label or metadata written meanwhile is kept.
    const { data, error } = await supabase
      .from("estimate_assemblies")
      .select("source_metadata")
      .eq("tenant_id", tenantId)
      .eq("id", modelId)
      .maybeSingle();
    if (error) throw error;
    if (!data || readDimensionFamily(data.source_metadata)) return;
    const metadata = data.source_metadata && typeof data.source_metadata === "object" && !Array.isArray(data.source_metadata)
      ? data.source_metadata as Record<string, unknown>
      : {};
    const { error: updateError } = await supabase
      .from("estimate_assemblies")
      .update({ source_metadata: { ...metadata, [DIMENSION_FAMILY_KEY]: dimensionFamilyTag({ id: modelId, source_metadata: metadata }, dimension) } as NonNullable<Json> })
      .eq("tenant_id", tenantId)
      .eq("id", modelId);
    if (updateError) throw updateError;
  } catch (error) {
    console.error("estimate.assembly.dimension_family_label_failed", { assembly_id: modelId, error });
  }
}

/** Creates the kits kept in the grid; each one independent of the model, with the family label only. */
export async function createDimensionVariants(
  assemblyId: string,
  input: CreateDimensionVariantsInput
): Promise<DimensionVariantsCreation> {
  const { context: { supabase, tenantId, userId }, model, lines, members: memberRows } = await loadModel(assemblyId);
  const linesById = new Map(lines.map((line) => [line.id, line]));

  const sentIds = new Set<string>();
  for (const kit of input.kits) {
    const seen = new Set<string>();
    for (const cell of kit.lines) {
      const line = linesById.get(cell.model_item_id);
      if (!line || seen.has(cell.model_item_id)) {
        throw badRequest("Une ligne envoyée n’est pas, ou plus, une ligne du kit modèle. Rouvrez la déclinaison.", { model_item_id: cell.model_item_id }, "DIMENSION_VARIANT_LINE_UNKNOWN");
      }
      seen.add(cell.model_item_id);
      if (cell.product_id && line.cost_type === "labor") {
        throw badRequest("Une ligne de main-d’œuvre ne peut pas être liée à un article.", { model_item_id: line.id }, "DIMENSION_VARIANT_LABOR_ARTICLE");
      }
      if (cell.product_id) sentIds.add(cell.product_id);
    }
  }

  const modelProductIds = lines.flatMap((line) => line.product_id ? [line.product_id] : []);
  const rows = await loadArticlesById(supabase, tenantId, [...new Set([...modelProductIds, ...sentIds])]);
  const modelArticles = new Map(modelProductIds.flatMap((id) => {
    const row = rows.get(id);
    return row ? [[id, toVariantArticle(row)] as const] : [];
  }));

  // The sizes are the proposal's, computed again: never one the grid did not offer, the model's own, nor twice one.
  const { proposal, takenNames } = await proposeForModel({
    supabase, tenantId, model, lines, modelArticles, members: toVariantMembers(memberRows),
  });
  const proposed = new Map(proposal.dimensions.map((dimension) => [dimension.key, dimension]));
  const kitDimensions = new Map<string, string>();
  for (const kit of input.kits) {
    const key = dimensionKey(kit.dimension);
    if (key === proposal.model.dimension?.key) {
      throw badRequest(`Le kit modèle est déjà en ${proposal.model.dimension.label} : choisissez une autre dimension.`, { dimension: kit.dimension }, "DIMENSION_VARIANT_DIMENSION_MODEL");
    }
    const dimension = proposed.get(key);
    if (!dimension) {
      throw badRequest("Cette dimension n’est pas proposée pour ce kit. Rouvrez la déclinaison.", { dimension: kit.dimension }, "DIMENSION_VARIANT_DIMENSION_UNKNOWN");
    }
    if ([...kitDimensions.values()].includes(dimension.label)) {
      throw badRequest(`La dimension ${dimension.label} est demandée deux fois.`, { dimension: kit.dimension }, "DIMENSION_VARIANT_DIMENSION_DUPLICATE");
    }
    kitDimensions.set(kit.dimension, dimension.label);
  }

  for (const kit of input.kits) {
    for (const cell of kit.lines) {
      if (!cell.product_id) continue;
      const row = rows.get(cell.product_id);
      if (!row) {
        throw badRequest("Un article choisi n’existe pas dans l’entreprise active.", { product_id: cell.product_id }, "DIMENSION_VARIANT_ARTICLE_NOT_FOUND");
      }
      const isModelArticle = cell.product_id === linesById.get(cell.model_item_id)?.product_id;
      if (!isModelArticle && (row.is_active !== true || row.catalogue_status !== "validated")) {
        throw badRequest("Un article choisi n’est pas un article actif et validé du catalogue.", { product_id: cell.product_id }, "DIMENSION_VARIANT_ARTICLE_UNAVAILABLE");
      }
    }
  }
  const articlesById = new Map([...rows.values()].map((row) => [row.id, toVariantArticle(row)]));

  const { data: roles, error: rolesError } = await supabase
    .from("labor_roles")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId)
    .eq("is_active", true);
  if (rolesError) throw mapSupabaseError(rolesError, "Impossible de lire les rôles de main-d’œuvre.");
  const laborRoleIds = new Set((roles ?? []).map((role) => role.id));
  const members = memberRows.map((member) => ({
    child_assembly_id: member.child_assembly_id,
    quantity: member.quantity,
    position: member.position,
  }));

  const outcome: DimensionVariantsCreation = { created: [], not_created: [] };
  // One after the other: a handful of kits, and the shared database must not be starved.
  for (const kit of input.kits) {
    const name = kit.name.trim();
    const dimension = kitDimensions.get(kit.dimension)!;
    const refused = (reason: DimensionVariantsCreation["not_created"][number]["reason"], message: string) =>
      outcome.not_created.push({ name, dimension, reason, message });
    if (takenNames.has(name)) {
      refused("name_taken", "Un ouvrage porte déjà ce nom dans la bibliothèque.");
      continue;
    }
    const choices = new Map<string, VariantCellChoice>(kit.lines.map((cell) => [cell.model_item_id, cell]));
    const { items, roundedHours } = buildVariantItems({
      lines,
      choices,
      articlesById,
      laborRoleIds,
      dimensionLabel: dimension,
      modelAssemblyId: model.id,
    });
    const parsed = createEstimateAssemblySchema.safeParse({ name, description: model.description, unit: model.unit, items, members });
    if (!parsed.success) {
      refused("invalid", parsed.error.issues[0]?.message ?? "Kit invalide.");
      continue;
    }
    try {
      const { assembly } = await createEstimateAssembly(parsed.data, {
        sourceMetadata: { [DIMENSION_FAMILY_KEY]: dimensionFamilyTag(model, dimension) },
      });
      takenNames.add(name);
      outcome.created.push({
        id: assembly.id,
        name,
        dimension,
        rounded_hours: roundedHours.map(({ position, title, message }) => ({ position, title, message })),
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === "ESTIMATE_ASSEMBLY_NAME_CONFLICT") {
        refused("name_taken", "Un ouvrage porte déjà ce nom dans la bibliothèque.");
      } else {
        refused("write_failed", error instanceof Error ? error.message : "Impossible de créer l’ouvrage.");
      }
    }
  }

  // The model carries the family key too once a kit of its family exists, only when it has none; its own metadata is
  // kept. A failure here leaves the kits created, labelled with the model's id.
  if (outcome.created.length > 0 && proposal.model.dimension && !readDimensionFamily(model.source_metadata)) {
    await labelModelFamily(supabase, tenantId, model.id, proposal.model.dimension.label);
  }

  return outcome;
}
