import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createEstimateAssembly } from "@/lib/estimates/assemblies-server";
import { readArticleLayingValues } from "@/lib/estimates/assembly-article-link";
import {
  VARIANT_ARTICLE_COLUMNS,
  buildVariantItems,
  dimensionFamilyTag,
  modelDimensionOf,
  proposeDimensionVariants,
  readDimensionFamily,
  DIMENSION_FAMILY_KEY,
  type VariantArticle,
  type VariantCellChoice,
  type VariantCostType,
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
 * The browser only names the articles kept; each one is read again here in the active company (the database's
 * trigger and composite foreign key refuse another company's article too), and an article other than the model
 * line's must be active and validated, as the editor's search offers them. Designations, prices and laying values
 * come from the database, never from the request.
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
  return { context, model, lines };
}

/** The grid of a model kit: the sizes proposed and, for each line and size, the article found or to choose. */
export async function getDimensionVariantProposal(assemblyId: string) {
  const { context: { supabase, tenantId }, model, lines } = await loadModel(assemblyId);
  const productIds = [...new Set(lines.flatMap((line) => line.product_id ? [line.product_id] : []))];
  const modelArticles = new Map(
    [...(await loadArticlesById(supabase, tenantId, productIds)).values()].map((row) => [row.id, toVariantArticle(row)])
  );

  let pool: VariantArticle[] = [];
  let takenNames = new Set<string>();
  if (modelDimensionOf(lines, modelArticles).dimension) {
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

  return proposeDimensionVariants({
    model: { id: model.id, name: model.name },
    lines,
    modelArticles,
    pool,
    takenNames,
  });
}

/** Creates the kits kept in the grid; each one independent of the model, with the family label only. */
export async function createDimensionVariants(
  assemblyId: string,
  input: CreateDimensionVariantsInput
): Promise<DimensionVariantsCreation> {
  const { context: { supabase, tenantId, userId }, model, lines } = await loadModel(assemblyId);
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
  const takenNames = await loadTakenNames(supabase, tenantId);
  const members = (await loadEstimateAssemblyMembers({ supabase, tenantId, assemblyId: model.id })).map((member) => ({
    child_assembly_id: member.child_assembly_id,
    quantity: member.quantity,
    position: member.position,
  }));

  const outcome: DimensionVariantsCreation = { created: [], not_created: [] };
  // One after the other: a handful of kits, and the shared database must not be starved.
  for (const kit of input.kits) {
    const name = kit.name.trim();
    const refused = (reason: DimensionVariantsCreation["not_created"][number]["reason"], message: string) =>
      outcome.not_created.push({ name, dimension: kit.dimension, reason, message });
    if (takenNames.has(name)) {
      refused("name_taken", "Un ouvrage porte déjà ce nom dans la bibliothèque.");
      continue;
    }
    const choices = new Map<string, VariantCellChoice>(kit.lines.map((cell) => [cell.model_item_id, cell]));
    const parsed = createEstimateAssemblySchema.safeParse({
      name,
      description: model.description,
      unit: model.unit,
      items: buildVariantItems({
        lines,
        choices,
        articlesById,
        laborRoleIds,
        dimensionLabel: kit.dimension,
        modelAssemblyId: model.id,
      }),
      members,
    });
    if (!parsed.success) {
      refused("invalid", parsed.error.issues[0]?.message ?? "Kit invalide.");
      continue;
    }
    try {
      const { assembly } = await createEstimateAssembly(parsed.data, {
        sourceMetadata: { [DIMENSION_FAMILY_KEY]: dimensionFamilyTag(model, kit.dimension) },
      });
      takenNames.add(name);
      outcome.created.push({ id: assembly.id, name, dimension: kit.dimension });
    } catch (error) {
      if (error instanceof ApiError && error.code === "ESTIMATE_ASSEMBLY_NAME_CONFLICT") {
        refused("name_taken", "Un ouvrage porte déjà ce nom dans la bibliothèque.");
      } else {
        refused("write_failed", error instanceof Error ? error.message : "Impossible de créer l’ouvrage.");
      }
    }
  }

  // The model carries the family key too once a kit of its family exists; its own metadata is kept. A failure here
  // leaves the kits created, labelled with the model's id.
  const modelDimension = modelDimensionOf(lines, articlesById).dimension;
  if (outcome.created.length > 0 && modelDimension && !readDimensionFamily(model.source_metadata)) {
    const metadata = model.source_metadata && typeof model.source_metadata === "object" && !Array.isArray(model.source_metadata)
      ? model.source_metadata as Record<string, unknown>
      : {};
    await supabase
      .from("estimate_assemblies")
      .update({ source_metadata: { ...metadata, [DIMENSION_FAMILY_KEY]: dimensionFamilyTag(model, modelDimension.label) } as NonNullable<Json> })
      .eq("tenant_id", tenantId)
      .eq("id", model.id);
  }

  return outcome;
}
