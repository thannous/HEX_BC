import {
  type JsonRecord,
  toNumber,
  getRootPayload,
  extractEntity,
  libraryListPath,
  parseLibraryList,
  pickRecordArray,
} from "@/lib/estimates/client-json";
import { jsonRequest } from "@/lib/estimates/client-http";
import { parseAssemblyReview, type AssemblyReview, type AssemblyReviewState, type ReviewEntry } from "./assembly-review";
import { requestJson } from "@/lib/estimates/client-requests";
import { assemblyTargetPriceCents } from "@/lib/estimates/assembly-target-price";
import { type EstimateItem, parseEstimateItems } from "@/lib/estimates/editor-read-client";
import type { Database } from "@/types/database";
import { isRecord, toNonEmptyString } from "@/lib/value-guards";
import type { LaborRole } from "@/lib/estimates/editor-items";
import type { AssemblyLinkedArticle } from "@/lib/estimates/assembly-article-link";
import {
  parseEstimateLinePriceSources,
  parseKitPriceOptions,
  type EstimateLinePriceSources,
  type KitPriceChoice,
  type KitPriceOptions,
} from "@/lib/estimates/kit-price-sources";

type EstimateAssemblyItemRow =
  Database["public"]["Tables"]["estimate_assembly_items"]["Row"];

type SupplyType = Database["public"]["Tables"]["supply_types"]["Row"];

/** linked_article: the article of a linked line (absent from older responses). */
export type EstimateAssemblyItem = EstimateAssemblyItemRow & {
  linked_article?: AssemblyLinkedArticle | null;
};
export type EstimateAssemblyLaborRole = LaborRole;
export type EstimateAssemblySupplyType = SupplyType;
export type EstimateAssemblyMember =
  Database["public"]["Tables"]["estimate_assembly_members"]["Row"] & {
    child_assembly: {
      id: string;
      name: string;
      reference_code: string | null;
      unit: string | null;
      ds_cents: number;
      avg_time_hours: number | null;
      review_state?: AssemblyReviewState;
    } | null;
  };

export type EstimateAssemblySummary = {
  review?: AssemblyReview;
  id: string;
  name: string;
  description: string | null;
  referenceCode?: string | null;
  unit?: string | null;
  pricingSource?: string | null;
  directCostCents?: number;
  /** What the lines cost today, sub-ouvrages included; null or absent when it is not known (see `assemblyCostGap`). */
  lineCostCents?: number | null;
  /** Null when the ouvrage has no target price (see `assemblyTargetPriceCents`). */
  targetPriceCents?: number | null;
  averageOutputRate?: number | null;
  averageTimeHours?: number | null;
  sourceMetadata?: unknown;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  itemCount: number;
  memberCount?: number;
  /** Direct lines linked to an article without reference price. */
  itemsWithoutReferencePrice?: number;
};

export type EstimateAssemblyDetail = EstimateAssemblySummary & {
  items: EstimateAssemblyItem[];
  members?: EstimateAssemblyMember[];
};

export type CreateEstimateAssemblyPayload = {
  name: string;
  description?: string | null;
  referenceCode?: string | null;
  unit?: string | null;
  items: Array<{
    title: string;
    unit?: string | null;
    kFo?: number;
    kMo?: number;
    laborRoleId?: string | null;
    supplyTypeId?: string | null;
    defaultQuantity?: number | null;
    laborHours?: number;
    position: number;
    costType?: EstimateAssemblyItem["cost_type"];
    unitCostHtCents?: number;
    lossCoeffBp?: number;
    yieldValue?: number | null;
    yieldUnit?: string | null;
    sourceMetadata?: unknown;
    /** The line's article: the line is then priced at its reference price. */
    productId?: string | null;
  }>;
  members?: Array<{
    childAssemblyId: string;
    quantity: number;
    position: number;
  }>;
};

export type UpdateEstimateAssemblyPayload = Partial<CreateEstimateAssemblyPayload>;

function parseEstimateAssemblySummaryEntity(
  value: unknown
): EstimateAssemblySummary | null {
  if (!isRecord(value)) return null;

  const id = toNonEmptyString(value.id);
  const name = toNonEmptyString(value.name);
  const createdAt = toNonEmptyString(value.created_at);
  const updatedAt = toNonEmptyString(value.updated_at);
  if (!id || !name || !createdAt || !updatedAt) return null;

  return {
    id,
    name,
    description: toNonEmptyString(value.description),
    review: parseAssemblyReview(value),
    createdBy:
      toNonEmptyString(value.created_by) ?? toNonEmptyString(value.createdBy) ?? null,
    createdAt,
    updatedAt,
    itemCount: toNumber(value.item_count) ?? toNumber(value.itemCount) ?? 0,
    memberCount:
      toNumber(value.member_count) ?? toNumber(value.memberCount) ?? 0,
    itemsWithoutReferencePrice: toNumber(value.items_without_reference_price) ?? 0,
    referenceCode: toNonEmptyString(value.reference_code),
    unit: toNonEmptyString(value.unit),
    pricingSource: toNonEmptyString(value.pricing_source),
    directCostCents: toNumber(value.ds_cents) ?? 0,
    lineCostCents: toNumber(value.line_cost_cents),
    targetPriceCents: assemblyTargetPriceCents(value),
    averageOutputRate: toNumber(value.avg_output_rate),
    averageTimeHours: toNumber(value.avg_time_hours),
    sourceMetadata: value.source_metadata ?? null,
  };
}

function parseEstimateAssemblyDetail(payload: unknown): EstimateAssemblyDetail {
  const root = getRootPayload(payload);
  const assemblyEntity = extractEntity(root, ["assembly"]);
  const summary = parseEstimateAssemblySummaryEntity(assemblyEntity);
  if (!summary) {
    throw new Error("Impossible de récupérer l'ouvrage.");
  }

  const items = pickRecordArray<EstimateAssemblyItem>(
    (assemblyEntity as JsonRecord | null)?.items ??
      (isRecord(root) ? root.items : null)
  );
  const members = pickRecordArray<EstimateAssemblyMember>(
    (assemblyEntity as JsonRecord | null)?.members ??
      (isRecord(root) ? root.members : null)
  );

  return {
    ...summary,
    items,
    members,
  };
}

function toAssemblyItemRequestPayload(
  item: CreateEstimateAssemblyPayload["items"][number]
) {
  return {
    title: item.title,
    unit: item.unit ?? null,
    k_fo: item.kFo ?? 1,
    k_mo: item.kMo ?? 1,
    labor_role_id: item.laborRoleId ?? null,
    supply_type_id: item.supplyTypeId ?? null,
    default_quantity: item.defaultQuantity ?? null,
    h_mo: item.laborHours ?? 0,
    position: item.position,
    cost_type: item.costType ?? "material",
    unit_cost_ht_cents: item.unitCostHtCents ?? 0,
    loss_coeff_bp: item.lossCoeffBp ?? 0,
    yield_value: item.yieldValue ?? null,
    yield_unit: item.yieldUnit ?? null,
    source_metadata: item.sourceMetadata ?? {},
    product_id: item.productId ?? null,
  };
}

function toAssemblyMemberRequestPayload(
  member: NonNullable<CreateEstimateAssemblyPayload["members"]>[number]
) {
  return {
    child_assembly_id: member.childAssemblyId,
    quantity: member.quantity,
    position: member.position,
  };
}

export async function saveAssemblyReviews(entries: ReviewEntry[], validate: boolean) {
  await requestJson("/api/estimates/assemblies/review", jsonRequest("POST", { entries, validate }),
    "Impossible d’enregistrer les contrôles.");
}

export async function fetchAssemblyLibraryPage(search: string, filters: import("./schemas").AssemblyLibraryBrowse) {
  const params = new URLSearchParams({ scope: "library", limit: "100", browse: JSON.stringify(filters) });
  if (search.trim()) params.set("search", search.trim());
  const payload = await requestJson<unknown>("/api/estimates/assemblies?" + params, { method: "GET" },
    "Impossible de charger la bibliothèque.");
  const root = getRootPayload(payload);
  return {
    rows: parseLibraryList(payload, "assemblies", parseEstimateAssemblySummaryEntity),
    laborRoles: isRecord(root) && Array.isArray(root.labor_roles)
      ? pickRecordArray<EstimateAssemblyLaborRole>(root.labor_roles)
      : undefined,
    hasMore: isRecord(root) && root.has_more === true,
  };
}

export async function fetchEstimateAssemblies(options?: {
  scope?: "library" | AssemblyReviewState;
  search?: string;
  limit?: number;
  order?: "recent" | "oldest";
}): Promise<EstimateAssemblySummary[]> {
  const path = libraryListPath("/api/estimates/assemblies", options);
  const payload = await requestJson<unknown>(
    options?.scope ? path + (path.includes("?") ? "&" : "?") + "scope=" + options.scope : path,
    {
      method: "GET",
    },
    "Impossible de charger les ouvrages."
  );

  return parseLibraryList(payload, "assemblies", parseEstimateAssemblySummaryEntity);
}

export async function fetchEstimateAssemblyOptions(): Promise<{
  laborRoles: EstimateAssemblyLaborRole[];
  supplyTypes: EstimateAssemblySupplyType[];
  assemblies: EstimateAssemblySummary[];
}> {
  const payload = await requestJson<unknown>(
    "/api/estimates/assemblies?limit=100&scope=options",
    {
      method: "GET",
    },
    "Impossible de charger les options des ouvrages."
  );
  const root = getRootPayload(payload);
  if (!isRecord(root)) {
    return { laborRoles: [], supplyTypes: [], assemblies: [] };
  }

  return {
    assemblies: parseLibraryList(payload, "assemblies", parseEstimateAssemblySummaryEntity),
    laborRoles: pickRecordArray<EstimateAssemblyLaborRole>(root.labor_roles),
    supplyTypes: pickRecordArray<EstimateAssemblySupplyType>(root.supply_types),
  };
}
export async function fetchEstimateAssembly(
  assemblyId: string
): Promise<EstimateAssemblyDetail> {
  const payload = await requestJson<unknown>(
    `/api/estimates/assemblies/${assemblyId}`,
    {
      method: "GET",
    },
    "Impossible de charger l'ouvrage."
  );

  return parseEstimateAssemblyDetail(payload);
}

export async function createEstimateAssembly(
  input: CreateEstimateAssemblyPayload
): Promise<EstimateAssemblyDetail> {
  const payload = await requestJson<unknown>(
    "/api/estimates/assemblies",
    jsonRequest("POST", {
      name: input.name,
      description: input.description ?? null,
      reference_code: input.referenceCode ?? null,
      unit: input.unit ?? null,
      items: input.items.map((item) => toAssemblyItemRequestPayload(item)),
      members: (input.members ?? []).map((member) =>
        toAssemblyMemberRequestPayload(member)),
    }),
    "Impossible de créer l'ouvrage."
  );

  return parseEstimateAssemblyDetail(payload);
}

export async function updateEstimateAssembly(
  assemblyId: string,
  updates: UpdateEstimateAssemblyPayload
): Promise<EstimateAssemblyDetail> {
  const body: Record<string, unknown> = {};

  if ("name" in updates) {
    body.name = updates.name;
  }
  if ("description" in updates) {
    body.description = updates.description ?? null;
  }
  if ("referenceCode" in updates) {
    body.reference_code = updates.referenceCode ?? null;
  }
  if ("unit" in updates) {
    body.unit = updates.unit ?? null;
  }
  if ("items" in updates && updates.items) {
    body.items = updates.items.map((item) => toAssemblyItemRequestPayload(item));
  }
  if ("members" in updates && updates.members) {
    body.members = updates.members.map((member) =>
      toAssemblyMemberRequestPayload(member)
    );
  }

  const payload = await requestJson<unknown>(
    `/api/estimates/assemblies/${assemblyId}`,
    jsonRequest("PATCH", body),
    "Impossible de mettre à jour l'ouvrage."
  );

  return parseEstimateAssemblyDetail(payload);
}

export async function deleteEstimateAssembly(assemblyId: string): Promise<void> {
  await requestJson<unknown>(
    `/api/estimates/assemblies/${assemblyId}`,
    {
      method: "DELETE",
    },
    "Impossible de supprimer l'ouvrage."
  );
}

export async function duplicateEstimateAssembly(
  assemblyId: string,
  options?: { name?: string | null }
): Promise<EstimateAssemblyDetail> {
  const source = await fetchEstimateAssembly(assemblyId);

  return createEstimateAssembly({
    name: options?.name?.trim() || `${source.name} (copie)`,
    description: source.description,
    unit: source.unit,
    items: source.items.map((item) => ({
      title: item.title,
      unit: item.unit,
      kFo: item.k_fo,
      kMo: item.k_mo,
      laborRoleId: item.labor_role_id,
      supplyTypeId: item.supply_type_id,
      defaultQuantity: item.default_quantity,
      laborHours: item.h_mo,
      costType: item.cost_type,
      unitCostHtCents: item.unit_cost_ht_cents,
      lossCoeffBp: item.loss_coeff_bp,
      yieldValue: item.yield_value,
      yieldUnit: item.yield_unit,
      sourceMetadata: item.source_metadata,
      productId: item.product_id,
      position: item.position,
    })),
    members: (source.members ?? []).map((member) => ({
      childAssemblyId: member.child_assembly_id,
      quantity: member.quantity,
      position: member.position,
    })),
  });
}

export async function insertAssemblyIntoVersion(
  assemblyId: string,
  input: {
    versionId: string;
    afterItemId?: string | null;
    /** Kits lot B: the article lines taking a supplier tariff; the others keep their reference price. */
    priceChoices?: KitPriceChoice[];
  }
): Promise<EstimateItem[]> {
  const params = new URLSearchParams();
  params.set("versionId", input.versionId);

  const payload = await requestJson<unknown>(
    `/api/estimates/assemblies/${assemblyId}/insert?${params.toString()}`,
    jsonRequest("POST", {
      afterItemId: input.afterItemId ?? null,
      ...(input.priceChoices?.length ? { priceChoices: input.priceChoices } : {}),
    }),
    "Impossible d'insérer l'ouvrage.",
    undefined,
    { mutation: { versionId: input.versionId, structural: true, requireAssemblyTotals: true } }
  );

  return parseEstimateItems(payload);
}

/** Kits lot B: the article lines of the kits about to be inserted, with their reference price and valid tariffs. */
export async function fetchAssemblyPriceOptions(
  versionId: string,
  assemblyIds: readonly string[],
  signal?: AbortSignal
): Promise<KitPriceOptions> {
  const params = new URLSearchParams();
  params.set("versionId", versionId);
  params.set("assemblyIds", assemblyIds.join(","));
  const payload = await requestJson<unknown>(
    `/api/estimates/assemblies/price-options?${params.toString()}`,
    { method: "GET", signal },
    "Impossible de charger les prix des articles."
  );
  return parseKitPriceOptions(getRootPayload(payload));
}

/** Kits lot C: the price sources of an article line inserted from a kit. */
export async function fetchEstimateLinePriceSources(
  versionId: string,
  itemId: string,
  signal?: AbortSignal
): Promise<EstimateLinePriceSources> {
  const payload = await requestJson<unknown>(
    `/api/estimates/${encodeURIComponent(versionId)}/items/${encodeURIComponent(itemId)}/price-sources`,
    { method: "GET", signal },
    "Impossible de charger les sources de prix de la ligne."
  );
  return parseEstimateLinePriceSources(getRootPayload(payload));
}
