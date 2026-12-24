import { cache } from "react";
import { isLikelyLargeEstimate } from "./large-estimate-hint";
import { byPositionThenId, readEstimateItemBlocks } from "./read-item-blocks-server";
import {
  foPriceOriginSchema,
  SITE_COST_DOCUMENT_MAX,
  SITE_COST_REFERENCE_MAX,
  SITE_COST_SUPPLIER_MAX,
  type FoPriceOrigin,
} from "@/lib/estimates/fo-price-origin";
import {
  ESTIMATE_OFFER_RESERVE_BASES,
  ESTIMATE_OFFER_RESERVE_CODES,
  estimateOfferChoiceSchema,
  type EstimateOfferChoice,
} from "@/lib/estimates/offer-choice";
import { provisionalTextError } from "@/lib/estimates/provisional-quantity";
import {
  ESTIMATE_STATUS_REASON_CODES,
  estimateStatusReasonSchema,
  type EstimateStatusReason,
} from "@/lib/estimates/status-reason";
import type { PostgrestResponse, SupabaseClient } from "@supabase/supabase-js";

import { ESTIMATE_VERSION_CONFLICT_MESSAGE } from "@/lib/estimates/constants";
import { ApiError, conflict, internalError, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { scopedSupabaseReadClient } from "@/lib/supabase/read-scope";
import { isRecord, UUID_PATTERN } from "@/lib/value-guards";
import type { Database } from "@/types/database";

type Supabase = SupabaseClient<Database>;
type Item = Database["public"]["Tables"]["estimate_items"]["Row"];
type Version = Pick<Database["public"]["Tables"]["estimate_versions"]["Row"],
  "id" | "tenant_id" | "project_id" | "status" | "updated_at" | "content_revision">;

type ItemsScope = { supabase: Supabase; tenantId: string; versionId: string };
type ReadRevision = Partial<Pick<Version, "updated_at" | "content_revision">>;
/**
 * The version a caller has just read, to pick the reader of a large estimate. Never part of the
 * request cache identity: a document reads its items with readers that know no revision, and a
 * `revision` on one of them alone would read the whole estimate twice.
 */
type ReadSize = { sizeHint?: Pick<ReadRevision, "content_revision"> | null };
/**
 * TI-682, lot C: the lines whose stored offer choice this application cannot read are collected here when asked. Their
 * `offer_choice` is read as null everywhere (no reserve shown, never a refused read); the send gate alone must know
 * that a declaration is there, and blocks.
 */
type UnreadableOfferChoices = { unreadableOfferChoiceIds?: Set<string>; fresh?: boolean };

const MIN_PAGE_SIZE = 500;
const PAGE_SIZE = 1000;
const PAGE_CONCURRENCY = 4;
// Each page of the RPC walks the whole version. Halve those walks on full
// reads while keeping at most 2,000 rows of provenance in flight, as before.
const FULL_ROW_BUDGET = 2000;
/** Identifiers per `in` filter: about 3,7 Ko of query string. */
const IN_FILTER_CHUNK = 100;
/** Far above any section depth: a deeper walk means a cyclic or corrupt hierarchy. */
const MAX_SUBTREE_LEVELS = 64;

const RFC_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SITE_TEXT_PATTERN = /^[^\x00-\x1f ](?:[^\x00-\x1f]*[^\x00-\x1f ])?$/u;
const ISO_DATE_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const NULLABLE_FO_PRICE_ORIGIN_SCHEMA = foPriceOriginSchema.nullable().default(null);
const NULLABLE_STATUS_REASON_SCHEMA = estimateStatusReasonSchema.nullable().default(null);
const NULLABLE_OFFER_CHOICE_SCHEMA = estimateOfferChoiceSchema.nullable().default(null);

function isValidSiteText(value: unknown, max: number): value is string {
  return typeof value === "string" && SITE_TEXT_PATTERN.test(value) && [...value].length <= max;
}

function parseFoPriceOriginFast(value: unknown): FoPriceOrigin | null {
  if (value === null || value === undefined) return null;
  if (isRecord(value)) {
    const kind = value.kind;
    const selectionId = value.selection_id;
    const sourceId = value.source_id;
    const transportMode = value.transport_mode;
    const validTransport =
      transportMode === null || transportMode === "included" || transportMode === "excluded";
    if (
      validTransport &&
      typeof selectionId === "string" &&
      RFC_UUID_PATTERN.test(selectionId) &&
      typeof sourceId === "string" &&
      RFC_UUID_PATTERN.test(sourceId)
    ) {
      const keys = Object.keys(value);
      if ((kind === "supplier" || kind === "reference") && keys.length === 4) {
        return {
          selection_id: selectionId,
          kind,
          source_id: sourceId,
          transport_mode: transportMode,
        };
      }
      if (kind === "site" && keys.length === 5 && sourceId === selectionId && isRecord(value.site)) {
        const site = value.site;
        if (
          Object.keys(site).length === 4 &&
          isValidSiteText(site.supplier, SITE_COST_SUPPLIER_MAX) &&
          (site.offer_reference === null || isValidSiteText(site.offer_reference, SITE_COST_REFERENCE_MAX)) &&
          typeof site.offer_date === "string" &&
          ISO_DATE_PATTERN.test(site.offer_date) &&
          (site.document === null || isValidSiteText(site.document, SITE_COST_DOCUMENT_MAX))
        ) {
          return {
            selection_id: selectionId,
            kind: "site",
            source_id: sourceId,
            transport_mode: transportMode,
            site: {
              supplier: site.supplier,
              offer_reference: site.offer_reference,
              offer_date: site.offer_date,
              document: site.document,
            },
          };
        }
      }
    }
  }
  return NULLABLE_FO_PRICE_ORIGIN_SCHEMA.parse(value);
}

function parseStatusReasonFast(value: unknown): EstimateStatusReason | null {
  if (value === null || value === undefined) return null;
  if (isRecord(value)) {
    const keys = Object.keys(value);
    const code = value.code;
    const note = value.note;
    if (
      keys.length === 2 &&
      typeof code === "string" &&
      Object.hasOwn(ESTIMATE_STATUS_REASON_CODES, code) &&
      (note === null || typeof note === "string")
    ) {
      return {
        code: code as EstimateStatusReason["code"],
        note,
      };
    }
  }
  return NULLABLE_STATUS_REASON_SCHEMA.parse(value);
}

function safeParseOfferChoiceFast(value: unknown): { success: true; data: EstimateOfferChoice | null } | { success: false } {
  if (value === null || value === undefined) return { success: true, data: null };
  if (isRecord(value)) {
    const kind = value.kind;
    const basis = value.basis;
    const note = value.note;
    const decidedBy = value.decided_by;
    const decidedAt = value.decided_at;
    if (
      typeof basis === "string" &&
      Object.hasOwn(ESTIMATE_OFFER_RESERVE_BASES, basis) &&
      (note === null || typeof note === "string") &&
      typeof decidedBy === "string" &&
      UUID_PATTERN.test(decidedBy) &&
      typeof decidedAt === "string" &&
      decidedAt.length > 0
    ) {
      const keys = Object.keys(value);
      if (
        kind === "reserve" &&
        keys.length === 6 &&
        typeof value.code === "string" &&
        Object.hasOwn(ESTIMATE_OFFER_RESERVE_CODES, value.code)
      ) {
        return {
          success: true,
          data: {
            kind: "reserve",
            basis: basis as EstimateOfferChoice["basis"],
            code: value.code as Extract<EstimateOfferChoice, { kind: "reserve" }>["code"],
            note,
            decided_by: decidedBy,
            decided_at: decidedAt,
          },
        };
      }
      if (
        kind === "provisional_quantity" &&
        keys.length === 7 &&
        typeof value.established_on === "string" &&
        provisionalTextError(value.established_on) === null &&
        typeof value.to_confirm_by === "string" &&
        provisionalTextError(value.to_confirm_by) === null
      ) {
        return {
          success: true,
          data: {
            kind: "provisional_quantity",
            basis: basis as EstimateOfferChoice["basis"],
            note,
            established_on: value.established_on,
            to_confirm_by: value.to_confirm_by,
            decided_by: decidedBy,
            decided_at: decidedAt,
          },
        };
      }
    }
  }
  const fallback = NULLABLE_OFFER_CHOICE_SCHEMA.safeParse(value);
  return fallback.success ? { success: true, data: fallback.data } : { success: false };
}

type OutlineRow = Readonly<Pick<Item, "id" | "title" | "position" | "item_type" | "parent_id" | "source_provider">>;

export type EstimateOutlineCheck = {
  before: Version | null;
  after: Promise<{ version: Version; receipt: symbol | null } | null>;
};

type CachedItemsRead = {
  items: Item[];
  unreadableOfferChoiceIds: readonly string[];
};

async function loadAllEstimateItemsOnce(input: ItemsScope & ReadSize & { revision?: ReadRevision }): Promise<CachedItemsRead> {
  const unreadable = new Set<string>();
  // A size hint only: both readers check their own exact counts, even after edits.
  const packed = isLikelyLargeEstimate(input.revision) || isLikelyLargeEstimate(input.sizeHint)
    ? await readEstimateItemBlocks(input, item => checkedItem(item, unreadable))
    : null;
  const items = packed ?? await readItemPages({ ...input, unreadableOfferChoiceIds: unreadable });
  return { items, unreadableOfferChoiceIds: [...unreadable] };
}

// Approval can read the items before the detail page selects the displayed version.
// Share only within a request, client, tenant, version and observed revision. A
// snapshot or an approval can advance the timestamp without changing the content.
// Evicted on read failure or VERSION_CONFLICT so readUnchangedEstimateVersion retries read fresh data.
type ItemRead = ReadRevision & {
  pending: Promise<CachedItemsRead>;
  loaded?: { items: Item[]; receipt: symbol; outline?: readonly OutlineRow[] };
};
const getRequestEstimateItemsCache = cache(
  () => new WeakMap<object, Map<string, ItemRead>>()
);

function estimateItemsCacheKey(tenantId: string, versionId: string) {
  return `${tenantId}:${versionId}`;
}

function cachedItemsRead(input: ItemsScope) {
  return getRequestEstimateItemsCache().get(input.supabase)?.get(estimateItemsCacheKey(input.tenantId, input.versionId));
}

const VERSION_IDENTITY_KEYS = ["id", "tenant_id", "project_id", "status", "updated_at", "content_revision"] as const;

function versionChanged(a: Pick<Version, typeof VERSION_IDENTITY_KEYS[number]>, b: Pick<Version, typeof VERSION_IDENTITY_KEYS[number]>) {
  return VERSION_IDENTITY_KEYS.some((key) => a[key] !== b[key]);
}

function invalidateEstimateItemsReadCache(supabase: Supabase, tenantId: string, versionId: string) {
  getRequestEstimateItemsCache().get(supabase as object)?.delete(estimateItemsCacheKey(tenantId, versionId));
}

/** Capture the identity of a completed load before starting a fresh version check.
 * A failed approval can leave some item pages in flight. */
export function loadedEstimateItemsReceipt(input: ItemsScope): symbol | null {
  if (scopedSupabaseReadClient()) return null;
  return cachedItemsRead(input)?.loaded?.receipt ?? null;
}

/** After the caller's own access check. Never initiate or join a full read here:
 * the items must have finished loading before the independent version check. */
export async function readLoadedEstimateOutline(
  input: ItemsScope & { projectId: string },
  check: EstimateOutlineCheck
): Promise<readonly OutlineRow[] | null> {
  const { before } = check;
  if (!before || scopedSupabaseReadClient() || before.tenant_id !== input.tenantId ||
    before.project_id !== input.projectId || before.id !== input.versionId ||
    !Number.isSafeInteger(before.content_revision) || !before.updated_at) return null;
  const checked = await check.after;
  if (!checked?.receipt) return null;
  if (versionChanged(checked.version, before)) return null;

  const entry = cachedItemsRead(input);
  if (entry?.loaded?.receipt !== checked.receipt || entry.content_revision !== before.content_revision ||
    entry.updated_at !== before.updated_at) return null;
  // Same position/id order as the register. Keep price and provenance out of the outline.
  return entry.loaded.outline ??= entry.loaded.items.map(({ id, title, position, item_type, parent_id, source_provider }) =>
    ({ id, title, position, item_type, parent_id, source_provider }));
}

/** Call after version authorization; never return a partially read estimate. */
export async function readAllEstimateItems(input: ItemsScope & UnreadableOfferChoices & ReadSize & { revision?: ReadRevision }): Promise<Item[]> {
  let cached: CachedItemsRead;
  if (input.fresh || scopedSupabaseReadClient()) {
    cached = await loadAllEstimateItemsOnce(input);
  } else {
    const requestCache = getRequestEstimateItemsCache();
    const clientKey = input.supabase as object;
    let byScope = requestCache.get(clientKey);
    if (!byScope) {
      byScope = new Map();
      requestCache.set(clientKey, byScope);
    }
    const key = estimateItemsCacheKey(input.tenantId, input.versionId);
    const { content_revision, updated_at } = input.revision ?? {};
    const entry = byScope.get(key);
    if (entry && entry.content_revision === content_revision && entry.updated_at === updated_at) {
      cached = await entry.pending;
    } else {
      const pending = loadAllEstimateItemsOnce(input);
      const next: ItemRead = { content_revision, updated_at, pending };
      byScope.set(key, next);
      try {
        cached = await pending;
        next.loaded = { items: cached.items, receipt: Symbol() };
      } catch (error) {
        if (byScope.get(key)?.pending === pending) byScope.delete(key);
        throw error;
      }
    }
  }
  if (input.unreadableOfferChoiceIds) {
    for (const id of cached.unreadableOfferChoiceIds) {
      input.unreadableOfferChoiceIds.add(id);
    }
  }
  return cached.items.slice();
}

/**
 * Lot 3.1: the items `ids` names in the version (the selected sections of a copy) and all their descendants, level
 * by level, each level by pages; never a partial subtree. A copy no longer reads the whole source version: IO13 read
 * 4 000 items (6,7 Mo) to copy one section of 999 lines. Call after version authorization, then
 * assertEstimateVersionUnchanged: a write between two reads changes the version's content revision. Items come in the
 * order of a full read (position, then id). An item reached twice (a selected section inside another selected one)
 * is kept once.
 */
export async function readEstimateItemSubtrees(input: ItemsScope & { ids: readonly string[] }): Promise<Item[]> {
  const items: Item[] = [];
  const seen = new Set<string>();
  let level = await readItemsWhereIn(input, "id", [...new Set(input.ids)]);
  for (let depth = 0; level.length > 0; depth += 1) {
    if (depth > MAX_SUBTREE_LEVELS) throw internalError("La hiérarchie des lignes est incohérente. Rechargez le chiffrage.");
    const parents: string[] = [];
    for (const item of level) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
      if (item.item_type === "section") parents.push(item.id);
    }
    if (parents.length === 0) break;
    level = await readItemsWhereIn(input, "parent_id", parents);
  }
  // A selected sub-section is read before its parent's other children: restore the order of a full read (position,
  // then id), which the copies keep for each parent's children (merge mode renumbers its lines in that order).
  return items.sort(byPositionThenId);
}

async function readItemsWhereIn(input: ItemsScope, column: "id" | "parent_id", values: readonly string[]) {
  const items: Item[] = [];
  for (let start = 0; start < values.length; start += IN_FILTER_CHUNK) {
    for (const item of await readItemPages(input, { column, values: values.slice(start, start + IN_FILTER_CHUNK) })) {
      items.push(item);
    }
  }
  return items;
}

type ItemFilter = { column: "id" | "parent_id"; values: readonly string[] };

/**
 * The items of the version as its select policy shows them, checked once per statement: run per item when
 * Postgres's statistics predate a large version, the policy exceeded the 8 s statement timeout (57014).
 * The function is not inlined, so each page reads the whole version before PostgREST filters and slices it:
 * 35-50 ms per page of a 10 000-item version locally, against 22-28 ms from the table with fresh statistics.
 * supabase/migrations/20261024130000_read_estimate_version_items.sql.
 */
export function estimateVersionItems(input: ItemsScope) {
  return input.supabase.rpc("read_estimate_version_items",
    { p_tenant_id: input.tenantId, p_version_id: input.versionId }, { count: "exact", get: true });
}

function itemPage(input: ItemsScope, start: number, pageSize: number, filter?: ItemFilter) {
  let query = estimateVersionItems(input);
  if (filter) query = query.in(filter.column, [...filter.values]);
  return query.order("position", { ascending: true }).order("id", { ascending: true })
    // The request cache already joins readers of one revision. A fresh read
    // must reach PostgREST even if Next saw the same URL before a write.
    .abortSignal(new AbortController().signal).range(start, start + pageSize - 1);
}

/** Every item of the version, or those whose `column` is in `values`, by pages; never a partial set. */
function readItemPages(input: ItemsScope & UnreadableOfferChoices, filter?: ItemFilter) {
  return readCheckedPages(input, filter ? MIN_PAGE_SIZE : PAGE_SIZE,
    (start, size) => itemPage(input, start, size, filter), FULL_ROW_BUDGET);
}

// Include both sort keys, even when the caller does not need the position. Never populate the full-row cache.
const SEND_FIELDS = `
  category_id,fo_price_origin,fo_provision,h_mo,h_mo_atelier,h_mo_atelier_per_unit,h_mo_chantier,
  h_mo_chantier_per_unit,h_mo_majoration,h_mo_per_unit,id,imposed_pu_ht_cents,item_type,k_fo,k_mo,
  k_mo_atelier,k_mo_chantier,labor_role_atelier_id,labor_role_chantier_id,labor_role_id,line_nature,
  offer_choice,position,pricing_status,product_id,pu_ht_cents,quantity,selected_supplier_price_id,
  takeoff_provision:source_metadata->takeoff_provision,status_reason,supply_type_id,tax_rate_bp,title,
  unit_code,unit_price_ht_cents,was_not_priced
`;

export function readEstimateGatingItems(input: ItemsScope & UnreadableOfferChoices) {
  return readCheckedPages(input, PAGE_SIZE,
    (start, size) => itemPage(input, start, size).select(SEND_FIELDS)
  );
}

/** Only the summary needs parent ids, to order the correction links under their sections. */
export function readEstimateGatingTree(input: ItemsScope & UnreadableOfferChoices) {
  return readCheckedPages(input, PAGE_SIZE,
    (start, size) => itemPage(input, start, size).select(`${SEND_FIELDS},parent_id`)
  );
}

type CheckedFields = "fo_price_origin" | "status_reason" | "offer_choice";

function checkedItem<Row extends { id: string } & Record<CheckedFields, unknown>>(
  item: Row, unreadable?: Set<string>
): Omit<Row, CheckedFields> & Pick<Item, CheckedFields> {
  // A future offer choice must never silently pass the send gate.
  const offerChoice = safeParseOfferChoiceFast(item.offer_choice);
  if (!offerChoice.success) unreadable?.add(item.id);
  return {
    ...item,
    fo_price_origin: parseFoPriceOriginFast(item.fo_price_origin),
    status_reason: parseStatusReasonFast(item.status_reason),
    offer_choice: offerChoice.success ? offerChoice.data : null,
  };
}

async function readCheckedPages<Row extends { id: string } & Record<CheckedFields, unknown>>(
  input: UnreadableOfferChoices,
  requestedSize: number,
  loadPage: (start: number, size: number) => PromiseLike<PostgrestResponse<Row>>,
  rowBudget = PAGE_SIZE * PAGE_CONCURRENCY
) {
  let pageSize = requestedSize;
  const items: Array<Omit<Row, CheckedFields> & Pick<Item, CheckedFields>> = [];
  const ids = new Set<string>();
  let expectedCount: number | null = null;
  for (let offset = 0; ;) {
    const concurrency = Math.min(PAGE_CONCURRENCY, Math.floor(rowBudget / pageSize));
    const offsets: number[] = Array.from({ length: expectedCount === null ? 1 : concurrency }, (_, index) => offset + index * pageSize)
      .filter(start => expectedCount === null || start < expectedCount);
    const pages = await Promise.all(offsets.map(start => loadPage(start, pageSize)));
    for (const { data, error, count } of pages) {
      if (error) throw mapSupabaseError(error, "Impossible de charger les lignes.");
      if (count === null || !Number.isSafeInteger(count) || count < 0 ||
        (expectedCount !== null && count !== expectedCount)) {
        throw internalError("Impossible de vérifier la lecture complète des lignes.");
      }
      const batch = data ?? [];
      // An installation may cap the response below 1000. Keep covering the exact count, in order, even there.
      if (expectedCount === null && batch.length >= MIN_PAGE_SIZE && batch.length < pageSize && batch.length < count) {
        pageSize = batch.length;
      }
      expectedCount = count;
      for (const item of batch) {
        if (ids.has(item.id)) {
          throw internalError("La lecture des lignes est incohérente. Rechargez le chiffrage.");
        }
        ids.add(item.id);
        items.push(checkedItem(item, input.unreadableOfferChoiceIds));
      }
      if (items.length > count || batch.length > pageSize) {
        throw internalError("La lecture des lignes est incohérente. Rechargez le chiffrage.");
      }
      if (items.length === count) return items;
      if (batch.length < pageSize) {
        throw internalError("La lecture des lignes est incomplète. Rechargez le chiffrage.");
      }
    }
    offset += offsets.length * pageSize;
  }
}

/** Check after all enrichment, without rebasing the version returned to callers. */
export async function assertEstimateVersionUnchanged(input: {
  supabase: Supabase;
  version: Version;
}): Promise<void> {
  const { data, error } = await input.supabase
    .from("estimate_versions")
    .select("id, tenant_id, project_id, status, updated_at, content_revision")
    .eq("tenant_id", input.version.tenant_id)
    .eq("id", input.version.id)
    .abortSignal(new AbortController().signal)
    .single();
  if (error) throw mapSupabaseError(error, "Impossible de vérifier la version du chiffrage.");
  if (!data) throw notFound("Version de chiffrage introuvable.");
  if (versionChanged(data, input.version)) {
    invalidateEstimateItemsReadCache(input.supabase, input.version.tenant_id, input.version.id);
    throw conflict(ESTIMATE_VERSION_CONFLICT_MESSAGE, undefined, "VERSION_CONFLICT");
  }
}

/**
 * A snapshot read that a write crossed answers VERSION_CONFLICT (assertEstimateVersionUnchanged). Nothing is wrong with
 * the version: the read only has to start again, after the write it met. Runs `read` again, three times in all; a
 * version that changes under each of them still answers the conflict. For a read that returns the snapshot to its
 * reader; a caller that compares the version with a token it was given keeps its conflict.
 */
export async function readUnchangedEstimateVersion<T>(read: () => Promise<T>): Promise<T> {
  for (let reads = 1; ; reads += 1) {
    try {
      return await read();
    } catch (error) {
      if (reads >= 3 || !(error instanceof ApiError) || error.code !== "VERSION_CONFLICT") throw error;
    }
  }
}
