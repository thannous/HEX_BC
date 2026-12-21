import { itemAuditResponse } from "./item-audit";
import { entryScopeResultSchema, type EntryScopeCommand } from "./entry-scope-contracts";
import { measureReviewSchema, retainedMeasureSchema, type retainCommandSchema } from "./measure-review-contracts";
import type { TakeoffPaymentChoice } from "./payment-choice";
import { findReceiptSchema, findsViewSchema, type FindCommand } from "./unlisted-finds";
import type { z } from "zod";

import {
  callTakeoffApi as call,
  TakeoffApiError,
  TAKEOFF_READ_REQUEST_TIMEOUT_MS,
  TAKEOFF_WRITE_REQUEST_TIMEOUT_MS,
} from "@/lib/takeoff/client-http";
import {
  ITEM_REVIEW_COMMAND_VERSION,
  itemRemeasurePreviewSchema,
  itemRemeasureResultSchema,
  itemMeasureReadingsSchema,
  itemReviewResultSchema,
  itemReviewStaleDetailsSchema,
  itemHistoryResponseSchema,
  itemProofResponseSchema,
  type ItemProofLookup,
  itemSelectionResponseSchema,
  itemTableLineResponseSchema,
  itemTableResponseSchema,
  retainedItemPageSchema,
  type ItemRemeasureCommand,
  type ItemRemeasureSeen,
  type ItemReviewCommand,
} from "@/lib/takeoff/item-table-contracts";
import type { ItemTableFilter, ItemTableScope } from "@/lib/takeoff/item-table";
import { itemTableAddressParams, withItemTableParams, type ItemTableAddress } from "@/lib/takeoff/item-table-query";

/** The screen's calls to the table of items of an affaire, each answer checked against its contract. */

const READ_FAILURE = "Impossible de lire les postes du métré.";
const WRITE_FAILURE = "Impossible d’enregistrer la décision sur les postes.";

const base = (projectId: string) => `/api/affaires/${encodeURIComponent(projectId)}/takeoff/items`;

export function fetchItemProofs(projectId: string, lookup: ItemProofLookup, signal: AbortSignal) {
  return call(`${base(projectId)}/proofs`, { method: "POST", body: JSON.stringify(lookup), signal, cache: "no-store" },
    itemProofResponseSchema, READ_FAILURE, TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

export function fetchItemAudit(projectId: string, section: string | null, signal: AbortSignal) {
  const query = new URLSearchParams({ auditMetre: "1", detailEcart: "1" });
  if (section) query.set("section", section);
  return call(`${base(projectId)}?${query}`, { method: "GET", signal, cache: "no-store" },
    itemAuditResponse, READ_FAILURE, TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

export function fetchItemTable(projectId: string, address: ItemTableAddress, detail = false,
  options?: { includeDpgfReference?: boolean; includeProofPlanNames?: boolean; includeProofPlanRevisions?: boolean; signal?: AbortSignal }) {
  const params = withItemTableParams("", itemTableAddressParams(address));
  if (detail) params.set("detail", "1");
  // Asked for by name: a tab still running the client from before the section filter, the list's origin, the gap's unit or
  // the vertical part refuses a property it does not know.
  params.set("sectionFacet", "1");
  params.set("listOrigin", "1");
  params.set("gapUnit", "1");
  params.set("verticalPart", "1");
  params.set("drawingPages", "1");
  params.set("quantityCheck", "1");
  if (address.filter.gap === "review") params.set("gapVersion", "1");
  if (options?.includeDpgfReference) params.set("includeDpgfReference", "1");
  if (options?.includeProofPlanRevisions) params.set("proofPlanRevisions", "1");
  if (options?.includeProofPlanNames) params.set("proofPlanNames", "1");
  return call(`${base(projectId)}?${params.toString()}`, { method: "GET",
    ...(options?.includeDpgfReference && { cache: "no-store" }),
    signal: options?.signal,
  }, itemTableResponseSchema, READ_FAILURE,
    TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

/** A server from before this projection returns its ordinary table. The comparison can then use its paged reader. */
export function fetchRetainedItemPage(projectId: string, offset: number, signal?: AbortSignal) {
  const params = new URLSearchParams({ retainedByLevel: "1", offset: String(offset) });
  return call(`${base(projectId)}?${params}`, { method: "GET", signal, cache: "no-store" },
    retainedItemPageSchema.or(itemTableResponseSchema), READ_FAILURE, TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

const measurePath = (project: string, answer: string) => `${base(project)}/measures/${encodeURIComponent(answer)}`;

export function fetchMeasureReview(project: string, answer: string) {
  return call(measurePath(project, answer), { method: "GET", cache: "no-store" }, measureReviewSchema, READ_FAILURE,
    TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

export function sendMeasureRetention(project: string, answer: string, command: z.infer<typeof retainCommandSchema>) {
  return call(measurePath(project, answer), { method: "POST", body: JSON.stringify(command) }, retainedMeasureSchema,
    WRITE_FAILURE, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
}

/** The review history of one item, newest first, by pages. */
export function fetchItemHistory(projectId: string, itemId: string, page: { offset: number; limit: number }) {
  return call(`${base(projectId)}/${encodeURIComponent(itemId)}/history?offset=${page.offset}&limit=${page.limit}&verticalPart=1`, { method: "GET" },
    itemHistoryResponseSchema, READ_FAILURE, TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

/** One item of the list outside any filter (a link of the radar, the detail of an item). */
export function fetchItemLine(projectId: string, itemId: string, detail = false, options?: { signal?: AbortSignal }) {
  // The list's origin, the gap's unit and the vertical part are asked for by name: a tab still running the client from
  // before them refuses a property it does not know.
  return call(`${base(projectId)}/${encodeURIComponent(itemId)}?${detail ? "detail=1&" : ""}listOrigin=1&gapUnit=1&verticalPart=1&drawingPages=1&quantityCheck=1`, { method: "GET", signal: options?.signal }, itemTableLineResponseSchema, READ_FAILURE,
    TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

export function fetchFrozenItemSelection(projectId: string, scope: ItemTableScope,
  selection: { kind: "filter"; filter: ItemTableFilter } | { kind: "items"; itemIds: string[] }, entryPlans = false) {
  return call(`${base(projectId)}/selection`, { method: "POST", body: JSON.stringify({
    command_version: ITEM_REVIEW_COMMAND_VERSION, scope, ...(entryPlans && { entry_plans: true }), vertical_part: true,
    selection: selection.kind === "filter" ? selection : { kind: "items", item_ids: selection.itemIds },
  }) }, itemSelectionResponseSchema, READ_FAILURE, TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

export function sendEntryScope(project: string, item: string, command: EntryScopeCommand) {
  return call(`${base(project)}/${encodeURIComponent(item)}/entry-scope`, { method: "POST", body: JSON.stringify(command) },
    entryScopeResultSchema, "Impossible de modifier la portée de la saisie.", TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
}

export function sendItemReviewCommand(projectId: string, command: ItemReviewCommand) {
  return call(`${base(projectId)}/review`, { method: "POST", body: JSON.stringify(command) }, itemReviewResultSchema,
    WRITE_FAILURE, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
}

/** The preview of a new measure of the selection, with what the member saw of it (the list revision, each line's readings). */
export function previewItemRemeasure(projectId: string, scope: ItemTableScope, itemIds: string[], seen: ItemRemeasureSeen, detail?: import("./item-table-contracts").ItemMeasureScope, fromFinds?: true,
  paymentChoice?: TakeoffPaymentChoice) {
  return call(`${base(projectId)}/remeasure/preview`, { method: "POST", body: JSON.stringify({
    command_version: ITEM_REVIEW_COMMAND_VERSION, scope, item_ids: itemIds, seen, detail, from_finds: fromFinds, payment_choice: paymentChoice,
  }) }, itemRemeasurePreviewSchema, "Impossible de préparer la nouvelle mesure.", TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

export function sendItemRemeasure(projectId: string, command: ItemRemeasureCommand) {
  return call(`${base(projectId)}/remeasure`, { method: "POST", body: JSON.stringify(command) }, itemRemeasureResultSchema,
    "Impossible de demander la nouvelle mesure.", TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
}

/** The lines of a refusal that names what changed since the selection was frozen, or null for any other error. */
export function itemReviewStaleLines(error: unknown) {
  if (!(error instanceof TakeoffApiError) || error.status !== 409) return null;
  const parsed = itemReviewStaleDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data.stale : null;
}

export function fetchItemMeasureReadings(projectId: string, item: string, plan: string, receipt?: { jobId: string; requestId: string }) {
  return call(`${base(projectId)}/remeasure?${new URLSearchParams({ item, plan, ...receipt })}`, { method: "GET", cache: "no-store" },
    itemMeasureReadingsSchema, "Impossible de lire la dernière mesure de ce poste.", TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

/** The ouvrages seen outside the list: the whole affaire's, or one reading's of one plan (the poste's detail). */
export function fetchUnlistedFinds(projectId: string, reading?: { jobId: string; planKey: string }) {
  const query = reading ? `?${new URLSearchParams({ lecture: reading.jobId, plan: reading.planKey })}` : "";
  return call(`${base(projectId)}/finds${query}`, { method: "GET", cache: "no-store" }, findsViewSchema, READ_FAILURE,
    TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}
export function sendFindDecision(projectId: string, command: FindCommand) {
  return call(`${base(projectId)}/finds`, { method: "POST", body: JSON.stringify(command) }, findReceiptSchema, WRITE_FAILURE, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
}
