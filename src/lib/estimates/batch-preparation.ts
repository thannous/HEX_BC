import { isKitSection } from "@/lib/estimates/kit-presentation";
import { resizeOuvrage } from "@/lib/estimates/ouvrage-quantity";
import { sameEstimateVersionToken as sameEstimateBatchTimestamp } from "@/lib/estimates/version-token";
export { sameEstimateVersionToken as sameEstimateBatchTimestamp } from "@/lib/estimates/version-token";

import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

import type { EstimateLineBreakdown } from "@/lib/estimate-calculations";
import { legacyLineProjections } from "@/lib/estimates/stored-line-amounts";
import type { EstimateBatchPreview } from "@/lib/estimates/batch-contracts";
import { projectEstimateBatchPreview, type BatchPreviewSnapshot } from "@/lib/estimates/batch-preview";
import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";
import { usesPerUnitLabor } from "@/lib/estimates/engine/capabilities";
import { ESTIMATE_AMOUNT_OVERFLOW, ESTIMATE_V3_INPUT_INVALID, ESTIMATE_V3_STORED_INCOHERENT } from "@/lib/estimates/engine-v3/errors";
import { ApiError, badRequest, conflict, estimateAnalysisOutOfScope, internalError, notFound } from "@/lib/http/api-response";
import {
  assertLinePlacementAllowed, assertSectionPlacementAllowed, assertSectionSubtreePlacementAllowed,
} from "@/lib/estimates/estimate-placement-helpers";
import { applyOfferChoiceRules, OFFER_LINE_DELETE_BLOCKED_MESSAGE, requiresOfferLineDeletionProof } from "@/lib/estimates/offer-choice";
import { createFoPriceResolver } from "@/lib/estimates/fo-price-origin-server";
import { isTransportSensitiveFoType, sameFoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import { projectUnifiedKfo, deriveFoProvision, poseOnlyChanged, supplyTypeChanged, type FoProvisionValue } from "@/lib/estimates/fo-provision";
import { applyStatusReasonRules, isEstimateExcludedPricingStatus, sameStatusReason } from "@/lib/estimates/status-reason";
import { applyImposedPuStatusRule } from "@/lib/estimates/imposed-pu-rules";
import {
  clampMaxSectionDepth, getDefaultSectionTitleForLevel,
  isAncestorOrSelf, resolveSectionLevel, type HierarchyIndex,
} from "@/lib/estimates/hierarchy";
import { estimateVersionItems } from "@/lib/estimates/read-all-items-server";
import { readAllRows } from "@/lib/supabase/read-all";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { resolveEstimateLineNature, resolvePromotedEstimateLineNature } from "@/lib/estimates/line-nature";
import { DEFAULT_TAX_RATE_BP } from "@/lib/estimates/constants";
import { ESTIMATE_V3_ITEM_CONVERSION_REASON } from "@/lib/estimates/v3-editor";
import { resolveKitLineTariffPrice, selectedKitLineTariff } from "@/lib/estimates/item-write-context";
import { estimateLineUnit } from "@/lib/estimates/supplier-offer-units";
import {
  DEFAULT_ESTIMATE_ITEM_AID_REGEX_PATTERN, ESTIMATE_ITEM_AID_REGEX_FEATURE_FLAG_KEY,
  parseEstimateItemAidRegexPattern, type BatchOperationInput,
} from "@/lib/estimates/schemas";
import type { AuthenticatedContext } from "@/lib/estimates/server-context";
import { normalizeStoredItemNumerics } from "@/lib/estimates/stored-item-numeric";
import {
  assertHistoricalItemHasNoV3Columns, type EstimateV3VersionTotals, normalizeV3ItemWrite,
  toEstimateV3LineProjections, toEstimateV3VersionTotals, V3_ITEM_INPUT_KEYS,
} from "@/lib/estimates/v3-persistence";
import {
  calculateEstimateSnapshotForItems, calculateEstimateV3SnapshotForItems, type CalculatedEstimateTotals,
  type EstimateCalculationDependencies,
} from "@/lib/estimates/version-totals";
import type { Database } from "@/types/database";

/** What the engine refuses in a starting state (a role of another owner, an input or amount out of bounds). */
const ENGINE_REFUSALS: ReadonlySet<string> = new Set([
  "ESTIMATE_LABOR_ROLE_OWNER_MISMATCH", ESTIMATE_V3_INPUT_INVALID, ESTIMATE_AMOUNT_OVERFLOW, ESTIMATE_V3_STORED_INCOHERENT,
]);

export type EstimateBatchItem = Database["public"]["Tables"]["estimate_items"]["Row"];
type Item = Omit<EstimateBatchItem, `snapshot_${string}` | "created_at" | "updated_at" |
  "tenant_id" | "version_id" | "source_file_name" | "source_page">;

// The calculator needs the kit flag to count levels. Only resizing an assembly also reads its
// quantity and composition. In that case keep the whole metadata for all operations in the batch.
const BATCH_FIELDS = `
  aid,category_id,description,fo_price_origin,fo_provision,h_mo,h_mo_atelier,h_mo_atelier_per_unit,
  h_mo_chantier,h_mo_chantier_per_unit,h_mo_majoration,h_mo_per_unit,id,imposed_pu_ht_cents,
  item_type,k_fo,k_fo_manual,k_mo,k_mo_atelier,k_mo_chantier,labor_role_atelier_id,
  labor_role_chantier_id,labor_role_id,line_nature,line_tax_cents,line_total_ht_cents,
  line_total_ttc_cents,offer_choice,parent_id,position,pricing_status,product_id,pu_ht_cents,
  quantity,selected_supplier_price_id,source_job_id,kit_metier:source_metadata->kit_metier,
  source_provider,status_reason,supply_type_id,tax_rate_bp,title,unit_code,unit_price_ht_cents,
  was_not_priced
`;
type Version = Database["public"]["Tables"]["estimate_versions"]["Row"];
/** `pu_ht_cents` nul pour une ligne v3 non chiffrée (décision 3 du sous-lot 2.5). */
type ItemProjection = { id: string; pu_ht_cents: number | null; line_total_ht_cents: number;
  line_tax_cents: number; line_total_ttc_cents: number };
export type EstimateBatchAidPolicy = { id: string; enabled: boolean; value: string | null } | null;
/** Identity of a created item; `source_metadata` only from the server-side copies into a v3 (2.8b). */
export type EstimateBatchCreatedId = { index: number; id: string; source_metadata?: Record<string, unknown> };
export type PreparedEstimateBatch = {
  createdIds: EstimateBatchCreatedId[];
  itemUpdates: ItemProjection[];
  /** v1 : trois totaux ; v3 : les six totaux de `EstimateV3VersionTotals`. */
  versionPatch: CalculatedEstimateTotals | EstimateV3VersionTotals;
  calculationContext: EstimateCalculationDependencies;
  expectedAidPolicy: EstimateBatchAidPolicy;
  preview?: EstimateBatchPreview;
};

export class EstimateBatchPreparationError extends Error {
  constructor(readonly index: number, readonly operation: BatchOperationInput["op"], readonly failure: ApiError) {
    super(failure.message);
  }
}

/**
 * TI-682, lot C: the CHECK estimate_items_status_reason_check, refused by name before the database refuses it as a
 * generic invalid batch. A reason left unchanged on a line priced again is cleared (applyStatusReasonRules), never refused.
 */
function assertStatusReasonMatchesStatus(item: Pick<Item, "pricing_status" | "status_reason">,
  current: Pick<Item, "status_reason"> | null) {
  if (item.status_reason == null || isEstimateExcludedPricingStatus(item.pricing_status)) return;
  if (current && sameStatusReason(item.status_reason, current.status_reason)) return;
  throw badRequest(
    "Un motif interne ne se donne qu'à une ligne Inclus, Pour mémoire, Hors lot ou Sans objet.",
    { status_reason: item.status_reason, pricing_status: item.pricing_status },
    "ESTIMATE_STATUS_REASON_STATUS_MISMATCH",
  );
}

function unavailable() {
  return new ApiError({ status: 503, code: "ESTIMATE_BATCH_READ_UNAVAILABLE",
    message: "Impossible de vérifier les éléments du batch. Réessayez la même demande." });
}

const LINE_FIELDS = new Set([
  "line_nature", "description", "quantity", "unit_price_ht_cents", "tax_rate_bp", "k_fo",
  "h_mo", "h_mo_majoration", "k_mo", "h_mo_atelier", "k_mo_atelier", "labor_role_atelier_id",
  "h_mo_chantier", "k_mo_chantier", "labor_role_chantier_id", "pu_ht_cents", "labor_role_id",
  "category_id", "supply_type_id", "product_id", "selected_supplier_price_id",
  "line_total_ht_cents", "line_tax_cents", "line_total_ttc_cents", ...V3_ITEM_INPUT_KEYS,
]);
const DERIVED_FIELDS = ["pu_ht_cents", "line_total_ht_cents", "line_tax_cents", "line_total_ttc_cents"] as const;
/** What a line converted into a section carries, as commit_estimate_batch writes it (estimate_items_item_type_payload_check). */
const CONVERTED_SECTION_CLEARED = {
  h_mo_majoration: 1, k_mo_atelier: 1, k_mo_chantier: 1,
  line_nature: null, description: null, quantity: null, unit_price_ht_cents: null, tax_rate_bp: null, k_fo: null,
  h_mo: null, k_mo: null, h_mo_atelier: null, labor_role_atelier_id: null, h_mo_chantier: null,
  labor_role_chantier_id: null, labor_role_id: null, category_id: null, supply_type_id: null,
  product_id: null, selected_supplier_price_id: null, pu_ht_cents: null, line_total_ht_cents: null, line_tax_cents: null,
  line_total_ttc_cents: null,
} satisfies Partial<Item>;
const STRUCTURAL_FIELDS = new Set(["parent_id", "position", "title", "aid", "item_type"]);

function allocationLineId(batchIdentity: string, operationIndex: number) {
  const bytes = createHash("sha256").update(batchIdentity).update(String(operationIndex)).digest();
  // RFC 9562 UUIDv8 with a SHA-256 payload.
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function sortedBatchLines(items: Iterable<Item>) {
  return [...items].filter((item) => item.item_type === "line")
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

function legacyLineSale(line: EstimateLineBreakdown) {
  return { pu_ht_cents: line.puNetHtCents, line_total_ht_cents: line.saleGrossCents };
}

/** Simulate ordered operations and calculate their final projection; never write. */
export async function prepareEstimateBatch(input: {
  context: AuthenticatedContext;
  versionId: string;
  projectUserId: string;
  expectedUpdatedAt: string;
  operations: BatchOperationInput[];
  /** Internal aggregate preparation only; never populated by the HTTP batch API. */
  createdIds?: EstimateBatchCreatedId[];
  /** Server-side copies only (lot 3.1): every item of the version, read by the caller at `expectedUpdatedAt`. */
  targetItems?: readonly EstimateBatchItem[];
  /** Already-authorized version row loaded by the caller, skipping a duplicate `estimate_versions` read. */
  version?: Version;
  /** Capture the amounts exposed by a successful HTTP simulation. */
  dryRun?: boolean;
}): Promise<PreparedEstimateBatch> {
  const { context, versionId } = input;
  const { supabase, tenantId } = context;
  let version: Version;
  if (input.version) {
    version = input.version;
  } else {
    const { data: versionData, error: versionError } = await supabase.from("estimate_versions")
      .select("*").eq("tenant_id", tenantId).eq("id", versionId).single();
    if (versionError) throw unavailable();
    if (!versionData) throw notFound("Version de chiffrage introuvable.");
    version = versionData;
  }
  // Lot 2, sous-lot 2.5 : une v3 reçoit ses colonnes de saisie (D4, D9) ; une v1 aucune.
  const engine = resolveEstimateEngineVersion(version);
  const perUnitLabor = usesPerUnitLabor(engine);
  const engineItemWrite = <T extends Record<string, unknown>>(data: T, itemType: "section" | "line"): T => {
    if (perUnitLabor) return normalizeV3ItemWrite(data, itemType);
    assertHistoricalItemHasNoV3Columns(data);
    return data;
  };
  if (!sameEstimateBatchTimestamp(version.updated_at, input.expectedUpdatedAt)) {
    throw conflict("Le devis a changé. Rechargez avant de réessayer.", undefined, "VERSION_CONFLICT");
  }
  // The v3 discount and commercial rounding allocator breaks ties by item ID.
  // A new line needs the same ID in a simulation and its subsequent commit.
  const allocationIdentity = perUnitLabor && input.createdIds === undefined &&
    ((version.discount_amount_cents ?? 0) > 0 || version.discount_bp > 0 || version.rounding_mode !== "none") &&
    input.operations.some((operation) => operation.op === "create" && operation.data.item_type === "line")
    ? JSON.stringify([versionId, version.updated_at, input.operations]) : undefined;
  const undoProofs = perUnitLabor ? input.operations.flatMap((operation) => {
    if (operation.op !== "delete") return [];
    return Object.entries({
      ...(operation.undo_creation_operation_key ? { [operation.id]: operation.undo_creation_operation_key } : {}),
      ...operation.undo_creation_proofs,
    }).map(([id, creation_key]) => ({ id, creation_key }));
  }) : [];

  async function loadUndoEligible(): Promise<Set<string>> {
    const eligible = new Set<string>();
    for (let offset = 0; offset < undoProofs.length; offset += 1000) {
      const { data, error } = await supabase.rpc("read_estimate_batch_undo_eligible", {
        p_version_id: versionId, p_proofs: undoProofs.slice(offset, offset + 1000),
      });
      if (error || !data) throw unavailable();
      data.forEach((key) => eligible.add(key));
    }
    return eligible;
  }

  type RefTable = "estimate_categories" | "labor_roles" | "supply_types" | "products" | "supplier_pricebook";
  type SupplyTypeRow = {
    id: string;
    code: string;
    name: string;
    default_fo_provision: number;
    transport_fo_coefficient: number | null;
  };
  const checkedTableIds: Record<RefTable, Set<string>> = {
    estimate_categories: new Set(),
    labor_roles: new Set(),
    supply_types: new Set(),
    products: new Set(),
    supplier_pricebook: new Set(),
  };
  const validTableIds: Record<RefTable, Set<string>> = {
    estimate_categories: new Set(),
    labor_roles: new Set(),
    supply_types: new Set(),
    products: new Set(),
    supplier_pricebook: new Set(),
  };
  const loadedSupplyTypeRows: SupplyTypeRow[] = [];

  function collectRefIdsFromRecord(record: Partial<Item>, pending: Record<RefTable, Set<string>>) {
    const add = (table: RefTable, value: unknown) => {
      if (typeof value !== "string") return;
      const normalized = value.toLowerCase();
      if (!checkedTableIds[table].has(normalized)) pending[table].add(normalized);
    };
    add("estimate_categories", record.category_id);
    add("labor_roles", record.labor_role_id);
    add("labor_roles", record.labor_role_atelier_id);
    add("labor_roles", record.labor_role_chantier_id);
    add("supply_types", record.supply_type_id);
    add("products", record.product_id);
    add("supplier_pricebook", record.selected_supplier_price_id);
  }

  async function bulkPreloadReferences(pending: Record<RefTable, Set<string>>) {
    const categories = [...pending.estimate_categories];
    const laborRoles = [...pending.labor_roles];
    const supplyTypes = [...pending.supply_types];
    const products = [...pending.products];
    const supplierPrices = [...pending.supplier_pricebook];
    for (const id of categories) checkedTableIds.estimate_categories.add(id);
    for (const id of laborRoles) checkedTableIds.labor_roles.add(id);
    for (const id of supplyTypes) checkedTableIds.supply_types.add(id);
    for (const id of products) checkedTableIds.products.add(id);
    for (const id of supplierPrices) checkedTableIds.supplier_pricebook.add(id);

    const [catRes, roleRes, supplyRes, prodRes, priceRes] = await Promise.all([
      categories.length > 0
        ? selectInChunks(categories, (chunk) => supabase.from("estimate_categories").select("id")
            .eq("tenant_id", tenantId).eq("user_id", input.projectUserId).in("id", chunk))
        : Promise.resolve({ data: [] as Array<{ id: string }>, error: null }),
      laborRoles.length > 0
        ? selectInChunks(laborRoles, (chunk) => supabase.from("labor_roles").select("id")
            .eq("tenant_id", tenantId).eq("user_id", input.projectUserId).in("id", chunk))
        : Promise.resolve({ data: [] as Array<{ id: string }>, error: null }),
      supplyTypes.length > 0
        ? selectInChunks(supplyTypes, (chunk) => supabase.from("supply_types")
            .select("id, code, name, default_fo_provision, transport_fo_coefficient").eq("tenant_id", tenantId).in("id", chunk))
        : Promise.resolve({ data: [] as SupplyTypeRow[], error: null }),
      products.length > 0
        ? selectInChunks(products, (chunk) => supabase.from("products").select("id")
            .eq("tenant_id", tenantId).in("id", chunk))
        : Promise.resolve({ data: [] as Array<{ id: string }>, error: null }),
      supplierPrices.length > 0
        ? selectInChunks(supplierPrices, (chunk) => supabase.from("supplier_pricebook").select("id")
            .eq("tenant_id", tenantId).in("id", chunk))
        : Promise.resolve({ data: [] as Array<{ id: string }>, error: null }),
    ]);

    if (catRes.error || roleRes.error || supplyRes.error || prodRes.error || priceRes.error) {
      throw unavailable();
    }
    for (const row of catRes.data) validTableIds.estimate_categories.add(row.id.toLowerCase());
    for (const row of roleRes.data) validTableIds.labor_roles.add(row.id.toLowerCase());
    for (const row of supplyRes.data) {
      validTableIds.supply_types.add(row.id.toLowerCase());
      loadedSupplyTypeRows.push(row);
    }
    for (const row of prodRes.data) validTableIds.products.add(row.id.toLowerCase());
    for (const row of priceRes.data) validTableIds.supplier_pricebook.add(row.id.toLowerCase());
  }

  const initialPendingRefs: Record<RefTable, Set<string>> = {
    estimate_categories: new Set(),
    labor_roles: new Set(),
    supply_types: new Set(),
    products: new Set(),
    supplier_pricebook: new Set(),
  };
  for (const operation of input.operations) {
    if (operation.op === "create" || operation.op === "update") {
      collectRefIdsFromRecord(operation.data as Partial<Item>, initialPendingRefs);
    }
  }

  async function loadAllItemsIntoMap(): Promise<Map<string, Item>> {
    const loaded = new Map<string, Item>();
    if (input.targetItems) {
      // Lot 3.1: the copy already read every item of this version at this token; same order as the read below.
      if (input.targetItems.some((item) => item.tenant_id !== tenantId || item.version_id !== versionId)) {
        throw internalError("Les éléments de la version cible sont incohérents.");
      }
      for (const item of [...input.targetItems].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
        loaded.set(item.id, { ...item });
      }
      return loaded;
    }
    const resize = input.operations.some(op => op.op === "update" && op.data.assembly_quantity !== undefined);
    const page = { pageSize: 1000, concurrency: 4 } as const;
    // The signal keeps Next from answering with a read of the same URL made before another write.
    const items = () => estimateVersionItems({ supabase, tenantId, versionId }).abortSignal(new AbortController().signal);
    const rows = resize
      ? readAllRows(() => items().select("*"), page)
      : readAllRows(() => items().select(BATCH_FIELDS), page);
    const result = await rows.catch(() => null);
    if (!result?.data || result.error) {
      // A concurrent edit can change the count or remove a page. Report a stale
      // version before a retryable read error so the editor can reload the draft.
      await assertBatchVersionUnchanged();
      throw unavailable();
    }
    for (const item of result.data) {
      const source_metadata = "source_metadata" in item
        ? item.source_metadata : { kit_metier: item.kit_metier === true };
      loaded.set(item.id, { ...item, source_metadata });
    }
    return loaded;
  }

  const [items, aidPolicyRes, preferences, undoEligible] = await Promise.all([
    loadAllItemsIntoMap(),
    supabase.from("feature_flags")
      .select("id, enabled, value").eq("tenant_id", tenantId)
      .eq("flag_key", ESTIMATE_ITEM_AID_REGEX_FEATURE_FLAG_KEY).maybeSingle(),
    perUnitLabor
      ? supabase.from("estimate_fo_preferences").select("supply_type_id, coefficient")
          .eq("tenant_id", tenantId).eq("user_id", input.projectUserId)
      : Promise.resolve({ data: [] as Array<{ supply_type_id: string; coefficient: number }>, error: null }),
    loadUndoEligible(),
    bulkPreloadReferences(initialPendingRefs),
  ]);
  const initialLines = input.dryRun ? sortedBatchLines(items.values()) : undefined;
  const deletedPreviewLines = input.dryRun ? new Set<string>() : undefined;
  const initialSectionIds = new Set(input.dryRun
    ? [...items.values()].filter((item) => item.item_type === "section").map((item) => item.id) : []);

  if (aidPolicyRes.error) throw unavailable();
  if (preferences.error) throw unavailable();
  const aidPolicy = aidPolicyRes.data;
  const expectedAidPolicy = aidPolicy ?? null;
  const aidRegex = parseEstimateItemAidRegexPattern(aidPolicy?.enabled ? aidPolicy.value : null);
  const maximumDepth = clampMaxSectionDepth(version.max_section_depth);

  // Incremental live structural indexes maintained in O(1) alongside `items`.
  const childrenIdsByParent = new Map<string | null, Set<string>>();
  const positionMapByParent = new Map<string | null, Map<number, string>>();
  const maxPositionByParent = new Map<string | null, number | null>();

  function addItemToIndexes(item: Item) {
    let children = childrenIdsByParent.get(item.parent_id);
    if (!children) {
      children = new Set();
      childrenIdsByParent.set(item.parent_id, children);
    }
    children.add(item.id);

    let positions = positionMapByParent.get(item.parent_id);
    if (!positions) {
      positions = new Map();
      positionMapByParent.set(item.parent_id, positions);
    }
    positions.set(item.position, item.id);

    const currentMax = maxPositionByParent.get(item.parent_id);
    if (currentMax === undefined) {
      maxPositionByParent.set(item.parent_id, item.position);
    } else if (currentMax !== null && item.position > currentMax) {
      maxPositionByParent.set(item.parent_id, item.position);
    }
  }

  function removeItemFromIndexes(item: Item) {
    const children = childrenIdsByParent.get(item.parent_id);
    if (children) {
      children.delete(item.id);
      if (children.size === 0) childrenIdsByParent.delete(item.parent_id);
    }

    const positions = positionMapByParent.get(item.parent_id);
    if (positions) {
      if (positions.get(item.position) === item.id) {
        positions.delete(item.position);
      }
      if (positions.size === 0) {
        positionMapByParent.delete(item.parent_id);
        maxPositionByParent.delete(item.parent_id);
        return;
      }
    }

    const currentMax = maxPositionByParent.get(item.parent_id);
    if (currentMax === item.position) {
      maxPositionByParent.set(item.parent_id, null);
    }
  }

  function getMaxPosition(parentId: string | null): number {
    const cached = maxPositionByParent.get(parentId);
    if (typeof cached === "number") return cached;
    const positions = positionMapByParent.get(parentId);
    if (!positions || positions.size === 0) {
      maxPositionByParent.delete(parentId);
      return 0;
    }
    let max = 0;
    for (const pos of positions.keys()) {
      if (pos > max) max = pos;
    }
    maxPositionByParent.set(parentId, max);
    return max;
  }

  function buildSubtreeHierarchyIndex(rootId: string): HierarchyIndex {
    const childrenByParentId = new Map<string, Item[]>();
    const stack = [rootId];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const currentId = stack.pop()!;
      if (visited.has(currentId)) continue;
      visited.add(currentId);
      const childIds = childrenIdsByParent.get(currentId);
      if (!childIds || childIds.size === 0) continue;
      const children: Item[] = [];
      for (const childId of childIds) {
        const child = items.get(childId);
        if (!child) continue;
        children.push(child);
        stack.push(childId);
      }
      if (children.length > 0) childrenByParentId.set(currentId, children);
    }
    return { byId: items, childrenByParentId };
  }

  for (const item of items.values()) {
    addItemToIndexes(item);
  }
  const idIndex: HierarchyIndex = { byId: items, childrenByParentId: new Map() };

  const createdIds: PreparedEstimateBatch["createdIds"] = [];
  const suppliedIds = new Map<number, string>();
  const suppliedMetadata = new Map<number, Record<string, unknown>>();
  if (input.createdIds !== undefined) {
    const parsed = z.array(z.object({ index: z.number().int().nonnegative(), id: z.string().uuid(),
      source_metadata: z.record(z.string(), z.unknown()).optional() }).strict()).parse(input.createdIds);
    if (parsed.length !== input.operations.filter((operation) => operation.op === "create").length ||
      new Set(parsed.map((entry) => entry.index)).size !== parsed.length ||
      new Set(parsed.map((entry) => entry.id.toLowerCase())).size !== parsed.length ||
      parsed.some((entry) => input.operations[entry.index]?.op !== "create" || items.has(entry.id.toLowerCase()))) {
      throw badRequest("Les identités de création préparées sont invalides.");
    }
    for (const entry of parsed) {
      suppliedIds.set(entry.index, entry.id.toLowerCase());
      if (entry.source_metadata) suppliedMetadata.set(entry.index, entry.source_metadata);
    }
  }
  const changedLineIds = new Set<string>();
  const checkedReferences = new Map<string, Promise<void>>();
  // TI-534: the supply type provisions read by the reference checks, for the mirror of
  // private.derive_estimate_item_fo_provision (1.000 on v1 and on sections).
  const supplyTypeProvisions = new Map<string, FoProvisionValue>();
  const userCoefficients = new Map((preferences.data ?? []).map(row => [row.supply_type_id, row.coefficient]));
  const registerSupplyTypeProvision = (found: SupplyTypeRow) => {
    supplyTypeProvisions.set(found.id.toLowerCase(), {
      value: Number(found.default_fo_provision),
      transportSensitive: isTransportSensitiveFoType(found),
      unified: true,
      user: userCoefficients.get(found.id),
      transportIncluded: found.transport_fo_coefficient ?? undefined,
    });
  };

  // Preload any FK IDs retained on existing items touched by sparse update operations, alongside FO price preloading.
  const existingItemPendingRefs: Record<RefTable, Set<string>> = {
    estimate_categories: new Set(),
    labor_roles: new Set(),
    supply_types: new Set(),
    products: new Set(),
    supplier_pricebook: new Set(),
  };
  for (const operation of input.operations) {
    if (operation.op === "update") {
      const current = items.get(operation.id);
      if (current) collectRefIdsFromRecord(current, existingItemPendingRefs);
    }
  }
  const resolveFoPrice = createFoPriceResolver(supabase, tenantId);
  const foPreloadLines = perUnitLabor ? input.operations.flatMap<import("./fo-price-origin").FoPriceLine>(operation => {
    if (operation.op === "create") return operation.data.item_type === "line" &&
      (operation.data.product_id || operation.data.selected_supplier_price_id || operation.data.fo_price_origin) ? [operation.data] : [];
    if (operation.op !== "update") return [];
    const current = items.get(operation.id);
    return current && (operation.data.fo_price_origin ||
      operation.data.product_id && operation.data.product_id !== current.product_id ||
      operation.data.selected_supplier_price_id && operation.data.selected_supplier_price_id !== current.selected_supplier_price_id)
      ? [{ ...current, ...operation.data }] : [];
  }) : [];

  await Promise.all([
    bulkPreloadReferences(existingItemPendingRefs),
    foPreloadLines.length > 0 ? resolveFoPrice.preload(foPreloadLines) : Promise.resolve(),
  ]);
  for (const found of loadedSupplyTypeRows) {
    registerSupplyTypeProvision(found);
  }
  const foProvisionOf = (supplyTypeId: string | null, origin?: unknown, lineNature?: string | null) =>
    perUnitLabor ? deriveFoProvision(supplyTypeId, supplyTypeProvisions, origin, lineNature) : 1;

  async function references(data: Partial<Item>, previousAnalysis?: Item["source_job_id"]) {
    const refFields: ReadonlyArray<readonly [keyof Item, RefTable, boolean]> = [
      ["category_id", "estimate_categories", true],
      ["labor_role_id", "labor_roles", true],
      ["labor_role_atelier_id", "labor_roles", true],
      ["labor_role_chantier_id", "labor_roles", true],
      ["supply_type_id", "supply_types", false],
      ["product_id", "products", false],
      ["selected_supplier_price_id", "supplier_pricebook", false],
    ];
    // Fast synchronous pass over bulk-preloaded FK existence sets before launching any fallback queries.
    for (const [field, table] of refFields) {
      const id = data[field];
      if (typeof id === "string") {
        const normalizedId = id.toLowerCase();
        if (checkedTableIds[table].has(normalizedId) && !validTableIds[table].has(normalizedId)) {
          throw badRequest(`${field} invalide.`);
        }
      }
    }
    const checks: Promise<void>[] = [];
    for (const [field, table, owner] of refFields) {
      const id = data[field];
      if (typeof id !== "string") continue;
      const normalizedId = id.toLowerCase();
      if (checkedTableIds[table].has(normalizedId)) continue;
      const cacheKey = `${table}:${normalizedId}`;
      let promise = checkedReferences.get(cacheKey);
      if (!promise) {
        promise = (async () => {
          if (owner) {
            const ownerTable = table as "estimate_categories" | "labor_roles";
            const { data: found, error } = await supabase.from(ownerTable).select("id")
              .eq("tenant_id", tenantId).eq("user_id", input.projectUserId).eq("id", normalizedId).maybeSingle();
            if (error) throw unavailable();
            checkedTableIds[table].add(normalizedId);
            if (!found) throw badRequest(`${field} invalide.`);
            validTableIds[table].add(found.id.toLowerCase());
          } else if (table === "supply_types") {
            const { data: found, error } = await supabase.from("supply_types").select("id, code, name, default_fo_provision, transport_fo_coefficient")
              .eq("tenant_id", tenantId).eq("id", normalizedId).maybeSingle();
            if (error) throw unavailable();
            checkedTableIds[table].add(normalizedId);
            if (!found) throw badRequest(`${field} invalide.`);
            validTableIds[table].add(found.id.toLowerCase());
            registerSupplyTypeProvision(found);
          } else {
            const { data: found, error } = await supabase.from(table).select("id")
              .eq("tenant_id", tenantId).eq("id", normalizedId).maybeSingle();
            if (error) throw unavailable();
            checkedTableIds[table].add(normalizedId);
            if (!found) throw badRequest(`${field} invalide.`);
            validTableIds[table].add(found.id.toLowerCase());
          }
        })();
        checkedReferences.set(cacheKey, promise);
      }
      checks.push(promise);
    }
    if (typeof data.source_job_id === "string" && data.source_job_id !== previousAnalysis) {
      const jobId = data.source_job_id;
      const cacheKey = `takeoff_jobs:${jobId}`;
      let promise = checkedReferences.get(cacheKey);
      if (!promise) {
        promise = (async () => {
          const { data: held, error } = await supabase.rpc("estimate_version_holds_analysis", {
            p_tenant: tenantId, p_version: versionId, p_job: jobId,
          });
          if (error) throw unavailable();
          if (!held) throw estimateAnalysisOutOfScope();
        })();
        checkedReferences.set(cacheKey, promise);
      }
      checks.push(promise);
    }
    if (checks.length > 0) await Promise.all(checks);
  }

  function validatePlacement(item: Item) {
    const parent = item.parent_id === null ? null : items.get(item.parent_id);
    if (item.parent_id !== null && (!parent || parent.item_type !== "section")) {
      throw badRequest("Le parent doit être une section de cette version.");
    }
    if (isAncestorOrSelf(idIndex, item.id, item.parent_id)) {
      throw badRequest("Un élément ne peut pas être déplacé dans sa descendance.");
    }
    const parentLevel = parent ? resolveSectionLevel(idIndex, parent.id) : null;
    if (parent && parentLevel === null) throw badRequest("Hiérarchie invalide.");
    if (item.item_type === "line") {
      assertLinePlacementAllowed({ maxSectionDepth: maximumDepth, parentSectionLevel: parentLevel });
    } else {
      const nextSectionLevel = (parentLevel ?? 0) + (isKitSection(item) ? 0 : 1);
      assertSectionPlacementAllowed({ maxSectionDepth: maximumDepth, nextSectionLevel });
      if (items.has(item.id)) assertSectionSubtreePlacementAllowed({
        hierarchyIndex: buildSubtreeHierarchyIndex(item.id),
        sectionId: item.id, nextSectionLevel, maxSectionDepth: maximumDepth,
      });
    }
    const occupant = positionMapByParent.get(item.parent_id)?.get(item.position);
    if (occupant !== undefined && occupant !== item.id) {
      throw conflict("Cette position est déjà occupée.");
    }
  }

  async function assertBatchVersionUnchanged() {
    const { data: latest, error: latestError } = await supabase.from("estimate_versions")
      .select("updated_at").eq("tenant_id", tenantId).eq("id", versionId).single();
    if (latestError || !latest) throw unavailable();
    if (!sameEstimateBatchTimestamp(latest.updated_at, input.expectedUpdatedAt)) throw conflict("Le devis a changé.", undefined, "VERSION_CONFLICT");
  }

  function validateAid(data: { aid?: string | null }) {
    if (data.aid && !aidRegex.test(data.aid)) {
      throw badRequest(`AID invalide. Format attendu: ${DEFAULT_ESTIMATE_ITEM_AID_REGEX_PATTERN}.`);
    }
  }

  for (let index = 0; index < input.operations.length; index += 1) {
    const operation = input.operations[index];
    try {
      if (operation.op === "create") {
        let data = engineItemWrite(normalizeStoredItemNumerics(operation.data), operation.data.item_type);
        if (perUnitLabor && data.item_type === "line") data = await resolveFoPrice(data);
        const parentId = data.parent_id ?? null;
        const position = data.position ?? getMaxPosition(parentId) + 1;
        const isLine = data.item_type === "line";
        const parentLevel = data.title != null || isLine ? 0 : parentId ? resolveSectionLevel(idIndex, parentId) : 0;
        const item: EstimateBatchItem = {
          h_mo_atelier_per_unit: null,
          h_mo_chantier_per_unit: null,
          h_mo_per_unit: null,
          pricing_status: "priced",
          snapshot_gross_fo_ht_cents: null,
          snapshot_gross_ht_cents: null,
          unit_code: null,
          id: suppliedIds.get(index) ?? (isLine && allocationIdentity
            ? allocationLineId(allocationIdentity, index) : randomUUID()),
          tenant_id: tenantId, version_id: versionId,
          created_at: version.updated_at, updated_at: version.updated_at,
          parent_id: parentId, item_type: data.item_type, position,
          title: data.title ?? (isLine ? "Nouvelle ligne" : getDefaultSectionTitleForLevel((parentLevel ?? 0) + 1)),
          aid: data.aid ?? null, description: null, line_nature: null,
          quantity: null, unit_price_ht_cents: null, tax_rate_bp: null, k_fo: null, fo_provision: 1, fo_price_origin: null, h_mo: null,
          h_mo_majoration: 1, k_mo: null, labor_role_id: null, category_id: null,
          h_mo_atelier: null, k_mo_atelier: null, labor_role_atelier_id: null,
          h_mo_chantier: null, k_mo_chantier: null, labor_role_chantier_id: null,
          supply_type_id: null, product_id: null, selected_supplier_price_id: null,
          pu_ht_cents: null, line_total_ht_cents: null, line_tax_cents: null, line_total_ttc_cents: null,
          source_provider: data.source_provider ?? "manual", source_job_id: data.source_job_id ?? null,
          source_file_name: data.source_file_name ?? null, source_page: data.source_page ?? null,
          source_metadata: {}, snapshot_pu_ht_cents: null, snapshot_fo_ht_cents: null,
          snapshot_mo_ht_cents: null, snapshot_mo_atelier_ht_cents: null, snapshot_mo_chantier_ht_cents: null,
          status_reason: null, was_not_priced: false, offer_choice: null,
        };
        if (data.item_type === "line") Object.assign(item, {
          ...data, id: item.id, parent_id: parentId, position, title: item.title,
          source_provider: item.source_provider, description: data.description ?? null,
          quantity: data.quantity ?? 1, unit_price_ht_cents: data.unit_price_ht_cents ?? 0,
          tax_rate_bp: data.tax_rate_bp ?? version.tax_rate_bp, k_fo: data.k_fo ?? 1,
          h_mo: perUnitLabor ? null : data.h_mo ?? 0, h_mo_majoration: data.h_mo_majoration ?? 1, k_mo: data.k_mo ?? 1,
          pu_ht_cents: 0, line_total_ht_cents: 0, line_tax_cents: 0, line_total_ttc_cents: 0,
          line_nature: data.line_nature ?? resolveEstimateLineNature(data),
        });
        validateAid(item);
        validatePlacement(item);
        await references(item);
        if (isLine) {
          item.fo_provision = foProvisionOf(item.supply_type_id, item.fo_price_origin, item.line_nature);
          if (perUnitLabor) Object.assign(item, projectUnifiedKfo(item, supplyTypeProvisions));
        }
        if (isLine) item.was_not_priced = item.pricing_status === "not_priced";
        assertStatusReasonMatchesStatus(item, null);
        items.set(item.id, item);
        addItemToIndexes(item);
        const sourceMetadata = suppliedMetadata.get(index);
        createdIds.push(sourceMetadata ? { index, id: item.id, source_metadata: sourceMetadata } : { index, id: item.id });
        if (isLine) changedLineIds.add(item.id);
      } else if (operation.op === "update") {
        if (operation.data.assembly_quantity !== undefined) {
          let resized: Item[];
          try { resized = resizeOuvrage([...items.values()], operation.id, operation.data.assembly_quantity, perUnitLabor); }
          catch (error) { throw badRequest(error instanceof Error ? error.message : "Quantité d’ouvrage invalide."); }
          for (const item of resized) {
            const previous = items.get(item.id);
            if (item !== previous) {
              if (item.item_type === "line") changedLineIds.add(item.id);
              if (previous && (previous.parent_id !== item.parent_id || previous.position !== item.position)) {
                removeItemFromIndexes(previous);
                items.set(item.id, item);
                addItemToIndexes(item);
              } else {
                items.set(item.id, item);
              }
            }
          }
        }
        const current = items.get(operation.id);
        if (!current) throw notFound("Élément de chiffrage introuvable.");
        const rawPatch = normalizeStoredItemNumerics(Object.fromEntries(Object.entries(operation.data).filter(([key]) => key !== "assembly_quantity")));
        const targetType = operation.data.item_type ?? current.item_type;
        const converting = targetType !== current.item_type;
        if (converting) {
          // Engine 3 deletes then recreates the item in one batch (lot 3.2): a v3 item never changes type in place.
          if (perUnitLabor) throw conflict(ESTIMATE_V3_ITEM_CONVERSION_REASON, undefined, "ESTIMATE_V3_ITEM_CONVERSION_UNAVAILABLE");
          if (operation.data.assembly_quantity !== undefined) throw badRequest("Une conversion ne change pas la quantité d’un ouvrage.");
          if (targetType === "line" && (childrenIdsByParent.get(current.id)?.size ?? 0) > 0) {
            throw badRequest("Une section avec enfants ne peut pas être convertie en ligne.");
          }
        }
        if (converting ? targetType === "section" && Object.keys(rawPatch).some((key) => !STRUCTURAL_FIELDS.has(key))
          : current.item_type === "section" && Object.keys(rawPatch).some((key) => LINE_FIELDS.has(key))) {
          throw badRequest("Les champs de ligne ne sont pas applicables à une section.");
        }
        const patch = engineItemWrite(rawPatch, targetType);
        if (perUnitLabor && "k_fo" in rawPatch && !("k_fo_manual" in rawPatch)) patch.k_fo_manual = true;
        validateAid(patch);
        await references(patch, current.source_job_id);
        const proposed = { ...current, ...patch };
        const tariffId = selectedKitLineTariff(current, operation.data);
        if (targetType === "line" && tariffId) {
          const currentPrice = await resolveKitLineTariffPrice({
            supabase, tenantId, supplierPriceId: tariffId, productId: proposed.product_id,
            lineUnit: estimateLineUnit(proposed, engine), currency: version.currency,
          });
          // The SQL writer uses the original operations for its receipt and to persist inputs.
          // Until it resolves the tariff in its transaction, only an exact match can be committed.
          if (currentPrice !== proposed.unit_price_ht_cents) {
            throw conflict("Le prix de ce tarif a changé. Rouvrez la source du prix pour choisir le tarif à jour.",
              undefined, "ESTIMATE_KIT_LINE_TARIFF_PRICE_CHANGED");
          }
        }
        const next = perUnitLabor && current.item_type === "line"
          ? await resolveFoPrice(proposed, current, operation.data.fo_price_origin === null) : proposed;
        // Derived values in old client buffers are never a pricing authority.
        for (const field of DERIVED_FIELDS) next[field] = current[field];
        // The same conversion defaults as commit_estimate_batch, so the projection prices what the database stores.
        if (converting && targetType === "section") {
          Object.assign(next, CONVERTED_SECTION_CLEARED);
          // Its amounts leave the draft as a deleted line's do: the preview shows them with no amount after.
          deletedPreviewLines?.add(current.id);
        }
        if (converting && targetType === "line") {
          Object.assign(next, { quantity: next.quantity ?? 1, unit_price_ht_cents: next.unit_price_ht_cents ?? 0,
            tax_rate_bp: next.tax_rate_bp ?? version.tax_rate_bp ?? DEFAULT_TAX_RATE_BP, k_fo: next.k_fo ?? 1,
            h_mo: next.h_mo ?? 0, k_mo: next.k_mo ?? 1 });
        }
        // A sparse patch may keep the same type while changing its price origin.
        // Load that type's provision before deriving the TS projection, as SQL does.
        await references(next, current.source_job_id);
        if (next.item_type === "line") {
          next.line_nature = converting
            ? resolveEstimateLineNature({ ...next, line_nature: patch.line_nature ?? null })
            : resolvePromotedEstimateLineNature(current, patch);
          if (supplyTypeChanged(current.supply_type_id, next.supply_type_id) ||
              !sameFoPriceOrigin(current.fo_price_origin, next.fo_price_origin) ||
              poseOnlyChanged(current.line_nature, next.line_nature)) {
            next.fo_provision = foProvisionOf(next.supply_type_id, next.fo_price_origin, next.line_nature);
          }
          if (perUnitLabor) Object.assign(next, projectUnifiedKfo(next, supplyTypeProvisions, current));
          changedLineIds.add(next.id);
          Object.assign(next, applyImposedPuStatusRule(applyOfferChoiceRules(current, applyStatusReasonRules(current, next))));
          assertStatusReasonMatchesStatus(next, current);
        }
        const placementChanged =
          next.parent_id !== current.parent_id ||
          next.position !== current.position ||
          next.item_type !== current.item_type ||
          isKitSection(next) !== isKitSection(current);
        if (placementChanged) {
          validatePlacement(next);
          removeItemFromIndexes(current);
          items.set(next.id, next);
          addItemToIndexes(next);
        } else {
          items.set(next.id, next);
        }
      } else if (operation.op === "delete") {
        if (!items.has(operation.id)) throw notFound("Élément de chiffrage introuvable.");
        const pending = [operation.id];
        while (pending.length) {
          const id = pending.pop()!;
          const item = items.get(id);
          if (!item) continue;
          const key = operation.undo_creation_proofs?.[id] ?? (id === operation.id ? operation.undo_creation_operation_key : undefined);
          const canUndoCreation = key && undoEligible.has(`${id.toLowerCase()}:${key.toLowerCase()}`) && !changedLineIds.has(id);
          if (perUnitLabor && !canUndoCreation && requiresOfferLineDeletionProof(item)) {
            throw conflict(OFFER_LINE_DELETE_BLOCKED_MESSAGE, { item_id: id }, "ESTIMATE_OFFER_LINE_DELETE_REQUIRES_CLASSIFICATION");
          }
          const childIds = childrenIdsByParent.get(id);
          if (childIds) {
            for (const childId of childIds) pending.push(childId);
          }
          if (item.item_type === "line") deletedPreviewLines?.add(id);
          removeItemFromIndexes(item);
          items.delete(id);
        }
      } else {
        const parentId = operation.data.parent_id ?? null;
        if (parentId !== null && items.get(parentId)?.item_type !== "section") throw badRequest("parent_id invalide.");
        const siblingIds = childrenIdsByParent.get(parentId);
        const requested = new Set(operation.data.ordered_ids);
        if (!siblingIds || siblingIds.size === 0) throw notFound("Aucun élément à réordonner pour ce parent.");
        if (requested.size !== operation.data.ordered_ids.length || requested.size !== siblingIds.size) {
          throw conflict("La liste de réordonnancement est obsolète.");
        }
        for (const id of siblingIds) {
          if (!requested.has(id)) throw conflict("La liste de réordonnancement est obsolète.");
        }
        const positions = new Map<number, string>();
        operation.data.ordered_ids.forEach((id, itemIndex) => {
          const position = itemIndex + 1;
          items.set(id, { ...items.get(id)!, position });
          positions.set(position, id);
        });
        positionMapByParent.set(parentId, positions);
        maxPositionByParent.set(parentId, operation.data.ordered_ids.length);
      }
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) throw new EstimateBatchPreparationError(index, operation.op, error);
      throw error;
    }
  }
  const sortedLines = sortedBatchLines(items.values());
  const calculationInput = { supabase, tenantId, projectUserId: input.projectUserId, version };

  async function complete(
    prepared: PreparedEstimateBatch,
    readAfterCost: () => (id: string) => number | undefined,
    readBefore: (lines: Item[], referenceDependencies: EstimateCalculationDependencies) => Promise<BatchPreviewSnapshot>,
  ) {
    if (initialLines && deletedPreviewLines) {
      let before: BatchPreviewSnapshot;
      try {
        before = await readBefore(initialLines, prepared.calculationContext);
      } catch (error) {
        // The real lot may repair a starting state the engine refuses. Its final calculation already passed. Any other
        // failure (a read, a timeout) stays an error to retry, never stored amounts.
        if (!(error instanceof ApiError) || error.status !== 400 || !ENGINE_REFUSALS.has(error.code)) throw error;
        before = { basis: "stored", totalHt: version.total_ht_cents,
          lines: new Map(initialLines.map(({ id, pu_ht_cents, line_total_ht_cents }) =>
            [id, { pu_ht_cents, line_total_ht_cents }])) };
      }
      prepared.preview = projectEstimateBatchPreview({
        lineIds: new Set([...changedLineIds, ...deletedPreviewLines]), formerSectionIds: initialSectionIds,
        itemUpdates: prepared.itemUpdates, createdIds,
        before,
        afterCost: readAfterCost(), totalHtAfter: prepared.versionPatch.total_ht_cents,
      });
    }
    await assertBatchVersionUnchanged();
    return prepared;
  }

  if (perUnitLabor) {
    // v3 : remise et TVA par taux touchent toutes les lignes, donc toutes sont projetées.
    const calculated = await calculateEstimateV3SnapshotForItems({
      ...calculationInput, lineItems: sortedLines, captureDependencies: true,
    });
    if (!calculated.dependencies) throw internalError("Contexte de calcul indisponible.");
    return complete({ createdIds, itemUpdates: toEstimateV3LineProjections(calculated.breakdown),
      calculationContext: calculated.dependencies, expectedAidPolicy,
      versionPatch: toEstimateV3VersionTotals(calculated.breakdown) },
    () => {
      const costs = new Map(calculated.breakdown.lines.map((line) => [line.id, line.cost_ht_cents]));
      return (id) => costs.get(id);
    },
    async (lineItems, referenceDependencies) => {
      const before = await calculateEstimateV3SnapshotForItems({ ...calculationInput, lineItems, referenceDependencies });
      return { basis: "computed", lines: new Map(before.breakdown.lines.map((line) => [line.id, line])),
        totalHt: before.breakdown.totals.total_ht_cents };
    });
  }
  const { breakdown, dependencies } = await calculateEstimateSnapshotForItems({
    ...calculationInput, lineItems: sortedLines, captureDependencies: true,
  });
  if (!dependencies) throw internalError("Contexte de calcul indisponible.");
  // A tiered margin can move untouched lines to another tier: they are projected when their amounts change.
  const itemUpdates: ItemProjection[] = legacyLineProjections({
    lines: sortedLines, written: (id) => changedLineIds.has(id), marginMode: version.margin_mode,
    breakdown: (id) => breakdown.lineById.get(id), missing: () => internalError("Projection de ligne indisponible."),
  });
  return complete({ createdIds, itemUpdates, calculationContext: dependencies, expectedAidPolicy,
    versionPatch: { total_ht_cents: breakdown.totals.saleTotalCents,
      total_tax_cents: breakdown.totals.adjustedTaxCents, total_ttc_cents: breakdown.totals.roundedTtcCents } },
  () => (id) => breakdown.lineById.get(id)?.costLineCents,
  async (lineItems, referenceDependencies) => {
    const before = await calculateEstimateSnapshotForItems({ ...calculationInput, lineItems, referenceDependencies });
    const lines = new Map([...before.breakdown.lineById].map(([id, line]) => [
      id, { ...legacyLineSale(line), cost_ht_cents: line.costLineCents },
    ]));
    return { basis: "computed", lines, totalHt: before.breakdown.totals.saleTotalCents };
  });
}
