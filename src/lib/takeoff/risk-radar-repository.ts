import "server-only";

import { IN_FILTER_CHUNK_SIZE, selectInChunks } from "@/lib/supabase/in-chunks";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { getStalePriceDaysForTenant } from "@/lib/feature-flags";
import { mapSupabaseError, unprocessableEntity } from "@/lib/http/api-response";
import { TakeoffError, TakeoffErrorCode, toTakeoffError } from "@/lib/takeoff/errors";
import type { AuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import type { TakeoffRiskAlert } from "@/lib/takeoff/types";
import { normalizeRiskAlertRow } from "@/lib/takeoff/risk-radar";
import {
  buildDismissedOutlierFlagsByItemId,
  buildStaleSupplierPriceItemIds,
  getRiskSupplierPriceIds,
  normalizeExistingRiskAlertRecords,
  resolveApplicableMinMarginThresholdBp,
  type EstimateRiskItemRow,
  type EstimateRiskVersionContext,
  type RiskMarginRule,
  type RiskSupplierPriceRow,
  type TakeoffRiskRadarProjectionPlan,
  type buildTakeoffRiskAlertStatusUpdate,
} from "@/lib/takeoff/risk-radar-preparation";
import { isRecord } from "@/lib/value-guards";

const ESTIMATE_RISK_ITEMS_SELECT = [
  "id",
  "parent_id",
  "item_type",
  // Lot 2, sous-lot 2.6b (G1) : une ligne v3 non chiffrée ne lève aucun drapeau de qualité (estimate-quality.ts).
  "pricing_status",
  "title",
  "description",
  "quantity",
  "category_id",
  "selected_supplier_price_id",
  "unit_price_ht_cents",
  "tax_rate_bp",
  "h_mo",
  "labor_role_id",
  "h_mo_atelier",
  "labor_role_atelier_id",
  "k_mo_atelier",
  "h_mo_chantier",
  "labor_role_chantier_id",
  "k_mo_chantier",
].join(", ");
const ESTIMATE_RISK_VERSION_SELECT = [
  "id",
  "tenant_id",
  "project_id",
  "status",
  "updated_at",
  "content_revision",
  "calc_engine_version",
  "calc_snapshot_content_revision",
  "calc_snapshot_context",
  "discount_amount_cents",
  "margin_bp",
  "margin_multiplier",
  "discount_bp",
  "total_ht_cents",
  "tax_rate_bp",
  "estimate_projects!inner(id, user_id, name, client_name)",
].join(", ");
const ESTIMATE_RISK_ALERTS_SELECT = [
  "id",
  "created_at",
  "updated_at",
  "tenant_id",
  "project_id",
  "version_id",
  "takeoff_job_id",
  "scope_type",
  "scope_ref",
  "scope_id",
  "scope_label",
  "cause_code",
  "severity",
  "status",
  "risk_score",
  "margin_bucket",
  "line_id",
  "lot_id",
  "reason_labels",
  "provenance",
  "metadata",
  "review_note",
  "reviewed_at",
  "reviewed_by",
  "is_active",
  "first_detected_at",
  "last_detected_at",
].join(", ");
function resolveEmbeddedProjectRecord(value: unknown) {
  if (Array.isArray(value)) {
    return value.find((entry) => isRecord(entry)) ?? null;
  }

  return isRecord(value) ? value : null;
}

export async function listEstimateRiskItems(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  versionId: string;
}) {
  // One access check per statement, not one per item: supabase/migrations/20261024130000_read_estimate_version_items.sql.
  // PostgREST orders a function's rows by the selected columns only: position and created_at are selected for the order.
  const { data, error } = await readAllRows(() => input.supabase
    .rpc("read_estimate_version_items" as never,
      { p_tenant_id: input.tenantId, p_version_id: input.versionId } as never, { count: "exact", get: true })
    .select(`${ESTIMATE_RISK_ITEMS_SELECT}, position, created_at` as never)
    .order("position" as never, { ascending: true })
    .order("created_at" as never, { ascending: true })
    .order("id" as never, { ascending: true }), { pageSize: 1000 });

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger les items de risque de la version."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  return (data ?? []) as EstimateRiskItemRow[];
}

export async function loadEstimateRiskVersionContext(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  versionId: string;
}): Promise<EstimateRiskVersionContext> {
  const { data, error } = await input.supabase
    .from("estimate_versions" as never)
    .select(ESTIMATE_RISK_VERSION_SELECT as never)
    .eq("tenant_id" as never, input.tenantId as never)
    .eq("id" as never, input.versionId as never)
    .maybeSingle();

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger le contexte de risque de la version."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  if (!data || !isRecord(data)) {
    throw new TakeoffError({
      status: 404,
      code: TakeoffErrorCode.NOT_FOUND,
      message: "Version cible introuvable.",
      details: {
        version_id: input.versionId,
      },
      retryable: false,
    });
  }

  const versionRow = data as Record<string, unknown>;
  const embeddedProject = resolveEmbeddedProjectRecord(versionRow.estimate_projects);
  if (!embeddedProject) {
    throw new TakeoffError({
      status: 404,
      code: TakeoffErrorCode.NOT_FOUND,
      message: "Projet de la version introuvable.",
      details: {
        version_id: input.versionId,
      },
      retryable: false,
    });
  }

  return {
    id: typeof versionRow.id === "string" ? versionRow.id : input.versionId,
    tenant_id: typeof versionRow.tenant_id === "string" ? versionRow.tenant_id : "",
    status: typeof versionRow.status === "string" ? versionRow.status : "",
    updated_at: typeof versionRow.updated_at === "string" ? versionRow.updated_at : "",
    content_revision: typeof versionRow.content_revision === "number" ? versionRow.content_revision : 0,
    calc_engine_version: typeof versionRow.calc_engine_version === "number" ? versionRow.calc_engine_version : null,
    calc_snapshot_content_revision: typeof versionRow.calc_snapshot_content_revision === "number" ? versionRow.calc_snapshot_content_revision : null,
    calc_snapshot_context: (versionRow.calc_snapshot_context ?? null) as EstimateRiskVersionContext["calc_snapshot_context"],
    discount_amount_cents: typeof versionRow.discount_amount_cents === "number" ? versionRow.discount_amount_cents : null,
    project_user_id: typeof embeddedProject.user_id === "string" ? embeddedProject.user_id : "",
    project_id:
      typeof versionRow.project_id === "string"
        ? versionRow.project_id
        : (typeof embeddedProject.id === "string" ? embeddedProject.id : ""),
    margin_bp:
      typeof versionRow.margin_bp === "number" ? versionRow.margin_bp : null,
    margin_multiplier:
      typeof versionRow.margin_multiplier === "number"
        ? versionRow.margin_multiplier
        : null,
    discount_bp:
      typeof versionRow.discount_bp === "number" ? versionRow.discount_bp : null,
    total_ht_cents:
      typeof versionRow.total_ht_cents === "number"
        ? versionRow.total_ht_cents
        : null,
    tax_rate_bp:
      typeof versionRow.tax_rate_bp === "number" ? versionRow.tax_rate_bp : null,
    project_name:
      typeof embeddedProject.name === "string" && embeddedProject.name.trim().length > 0
        ? embeddedProject.name
        : "Affaire",
    client_name:
      typeof embeddedProject.client_name === "string" ? embeddedProject.client_name : null,
  };
}

export async function loadDismissedOutlierFlagsByItemId(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  versionId: string;
}) {
  const { data, error } = await readAllRows(() => input.supabase
    .from("estimate_item_outlier_dismissals" as never)
    .select("item_id, flag_key, id" as never, { count: "exact" })
    .eq("tenant_id" as never, input.tenantId as never)
    .eq("version_id" as never, input.versionId as never)
    .order("dismissed_at" as never, { ascending: true }));

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger les outliers dismiss."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  return buildDismissedOutlierFlagsByItemId(
    ((data ?? []) as Array<{ item_id: string; flag_key: "price_outlier" | "quantity_outlier" }>)
      .filter(
        (row) =>
          row.flag_key === "price_outlier" || row.flag_key === "quantity_outlier"
      )
  );
}

export async function loadStaleSupplierPriceItemIds(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  items: EstimateRiskItemRow[];
  now: Date;
}) {
  const stalePriceDays = await getStalePriceDaysForTenant(input.tenantId, {
    supabase: input.supabase as never,
  });
  const selectedSupplierPriceIds = getRiskSupplierPriceIds(input.items);

  if (selectedSupplierPriceIds.length === 0) {
    return new Set<string>();
  }

  const { data, error } = await readAllRowsInChunks(selectedSupplierPriceIds, (pageIds) => input.supabase
    .from("supplier_pricebook" as never)
    .select("id, updated_at, created_at" as never, { count: "exact" })
    .eq("tenant_id" as never, input.tenantId as never)
    .in("id" as never, pageIds as never));

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger les prix fournisseurs sélectionnés."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  return buildStaleSupplierPriceItemIds({
    items: input.items,
    prices: (data ?? []) as RiskSupplierPriceRow[],
    stalePriceDays,
    now: input.now,
  });
}

export async function loadApplicableMinMarginThresholdBp(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  projectId: string;
  categoryIds: Set<string>;
}) {
  const { data, error } = await readAllRows(() => input.supabase
    .from("estimate_rules" as never)
    .select("scope_type, scope_id, threshold_value, id" as never, { count: "exact" })
    .eq("tenant_id" as never, input.tenantId as never)
    .eq("is_active" as never, true as never)
    .eq("rule_type" as never, "min_margin" as never));

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger les seuils de marge applicables."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  return resolveApplicableMinMarginThresholdBp({
    rules: (data ?? []) as RiskMarginRule[],
    projectId: input.projectId,
    categoryIds: input.categoryIds,
  });
}

type TakeoffRiskAlertsScope = {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  versionId: string;
  jobId: string;
};

/**
 * The alerts of the job for the version, with one access check per statement: the select policy of the table runs an
 * EXISTS per alert, twice per page for its exact count, and a page of the 2 937 alerts of V3E20 crossed the 8 s
 * statement_timeout of the API roles in CI (57014). supabase/migrations/20261121160259_read_takeoff_risk_alerts.sql.
 */
function selectTakeoffRiskAlerts(input: TakeoffRiskAlertsScope) {
  // PostgREST orders a function's rows by the selected columns only: updated_at and id are selected.
  return input.supabase
    .rpc("read_takeoff_risk_alerts" as never,
      { p_tenant_id: input.tenantId, p_version_id: input.versionId, p_job_id: input.jobId } as never,
      { count: "exact", get: true })
    .select(ESTIMATE_RISK_ALERTS_SELECT as never);
}

export async function listActiveTakeoffRiskAlerts(input: TakeoffRiskAlertsScope) {
  const { data, error } = await readAllRows(() => selectTakeoffRiskAlerts(input)
    .eq("is_active" as never, true as never)
    .order("updated_at" as never, { ascending: false })
    .order("id" as never, { ascending: false }), { concurrency: 4 });

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger les alertes de risque actives."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
        jobId: input.jobId,
      }
    );
  }

  return ((data ?? []) as Record<string, unknown>[])
    .map((row) => normalizeRiskAlertRow(row))
    .filter((row): row is TakeoffRiskAlert => row !== null);
}

export async function listExistingRiskAlertRecords(input: TakeoffRiskAlertsScope) {
  // Active and inactive alerts: an inactive one detected again returns with its review. Pages of the API's 1 000-row
  // cap, with the complete-read guards and the recency ordering.
  const { data, error } = await readAllRows(() => selectTakeoffRiskAlerts(input)
    .order("updated_at" as never, { ascending: false })
    .order("id" as never, { ascending: false }), { concurrency: 4, pageSize: 1000 });

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger la projection existante du radar de risque."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
        jobId: input.jobId,
      }
    );
  }

  return normalizeExistingRiskAlertRecords((data ?? []) as Record<string, unknown>[]);
}

// Inserts go by chunks of the read page size: each statement stays well below the API roles' statement
// timeout (8 s), and each response below max_rows (1 000, supabase/config.toml).
const RISK_ALERT_INSERT_CHUNK_SIZE = 500;
// Each request in flight holds a PostgREST pool connection: the rewrites of changed alerts go a few at a time.
const RISK_ALERT_UPDATE_CONCURRENCY = 4;
const RISK_ALERT_REFRESH_CONCURRENCY = 4;
const RISK_ALERT_WRITE_CONCURRENCY = 8;

/** Runs `run` on every item, at most `limit` at a time, and keeps the results in item order. */
async function mapWithConcurrency<Item, Result>(
  items: readonly Item[],
  limit: number,
  run: (item: Item) => PromiseLike<Result>,
): Promise<Result[]> {
  const results = new Array<Result>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await run(items[index]);
    }
  }));
  return results;
}

/** Share a pool bound across rewrites, refreshes, inserts and deactivation. */
function limitRiskAlertWrites() {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <Result>(request: () => PromiseLike<Result>): Promise<Result> => {
    if (active >= RISK_ALERT_WRITE_CONCURRENCY) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      active += 1;
    }
    try {
      return await request();
    } finally {
      // Hand the occupied slot directly to the next request; a new caller must
      // not claim it before that waiter resumes.
      const resume = waiting.shift();
      if (resume) resume();
      else active -= 1;
    }
  };
}

type RiskAlertWriteResult = { data?: unknown; error?: unknown } | null | undefined;

function returnedRiskAlertRows(result: RiskAlertWriteResult) {
  return Array.isArray(result?.data) ? (result.data as Record<string, unknown>[]) : [];
}

/** The order of `listActiveTakeoffRiskAlerts`: most recently updated first, then id descending. */
function compareRiskAlertsByRecency(left: TakeoffRiskAlert, right: TakeoffRiskAlert) {
  if (left.updated_at !== right.updated_at) return left.updated_at < right.updated_at ? 1 : -1;
  if (left.alert_id !== right.alert_id) return left.alert_id < right.alert_id ? 1 : -1;
  return 0;
}

/**
 * Writes the projection and returns the active alerts it leaves, taken from the rows the writes return.
 * Every candidate is a rewrite, a refresh or an insert, so these rows are the whole active projection.
 * Unchanged alerts are refreshed by chunks of ids, the changed ones rewritten a few at a time, and the
 * inserts sent one chunk after another: a radar of any size keeps a handful of requests in flight.
 * Reading them all again page by page re-evaluated the per-row select policy for each page's exact
 * count, which took most of a large radar call (V3E20: 30 s timeout in CI for about 1 100 lines).
 * Returns null when a write changed fewer rows than planned, so the caller reads the stored projection:
 * the restrictive update policy silently skips a non-operator owner's updates, and an alert can be
 * deleted meanwhile.
 */
export async function applyTakeoffRiskRadarProjectionPlan(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  jobId: string;
  plan: TakeoffRiskRadarProjectionPlan;
}): Promise<TakeoffRiskAlert[] | null> {
  const insertChunks: Record<string, unknown>[][] = [];
  for (let start = 0; start < input.plan.inserts.length; start += RISK_ALERT_INSERT_CHUNK_SIZE) {
    insertChunks.push(input.plan.inserts.slice(start, start + RISK_ALERT_INSERT_CHUNK_SIZE));
  }
  const refreshChunks: string[][] = [];
  for (let start = 0; start < input.plan.refreshAlertIds.length; start += IN_FILTER_CHUNK_SIZE) {
    refreshChunks.push(input.plan.refreshAlertIds.slice(start, start + IN_FILTER_CHUNK_SIZE));
  }
  const write = limitRiskAlertWrites();
  const [updateResults, refreshResults, insertResults, staleResult] = await Promise.all([
    mapWithConcurrency(input.plan.updates, RISK_ALERT_UPDATE_CONCURRENCY, ({ id, payload }) =>
      write(() => input.supabase
        .from("estimate_risk_alerts" as never)
        .update(payload as never)
        .eq("tenant_id" as never, input.tenantId as never)
        .eq("id" as never, id as never)
        .select(ESTIMATE_RISK_ALERTS_SELECT as never) as PromiseLike<RiskAlertWriteResult>)
    ),
    mapWithConcurrency(refreshChunks, RISK_ALERT_REFRESH_CONCURRENCY, (chunk) =>
      write(() => input.supabase
        .from("estimate_risk_alerts" as never)
        .update(input.plan.refreshPayload as never)
        .eq("tenant_id" as never, input.tenantId as never)
        // An alert deactivated meanwhile by a concurrent radar is not refreshed: the count then differs.
        .eq("is_active" as never, true as never)
        .in("id" as never, chunk as never)
        .select(ESTIMATE_RISK_ALERTS_SELECT as never) as PromiseLike<RiskAlertWriteResult>)
    ),
    mapWithConcurrency(insertChunks, 1, (rows) =>
      write(() => input.supabase
        .from("estimate_risk_alerts" as never)
        .insert(rows as never)
        .select(ESTIMATE_RISK_ALERTS_SELECT as never) as PromiseLike<RiskAlertWriteResult>)
    ),
    selectInChunks<Record<string, unknown>, unknown>(input.plan.staleAlertIds, (chunk) =>
      write(() => input.supabase
        .from("estimate_risk_alerts" as never)
        .update(input.plan.stalePayload as never)
        .eq("tenant_id" as never, input.tenantId as never)
        .in("id" as never, chunk as never)
        .select("id" as never) as PromiseLike<{ data: Record<string, unknown>[] | null; error: unknown }>)
    ),
  ]);
  const results: RiskAlertWriteResult[] = [...updateResults, ...refreshResults, ...insertResults, staleResult];
  for (const result of results) {
    if (result && "error" in result && result.error) {
      throw toTakeoffError(
        mapSupabaseError(result.error as never, "Impossible de synchroniser le radar de risque."),
        {
          fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
          retryable: false,
          jobId: input.jobId,
        }
      );
    }
  }

  if (
    updateResults.some((result) => returnedRiskAlertRows(result).length !== 1) ||
    refreshResults.some((result, index) => returnedRiskAlertRows(result).length !== refreshChunks[index].length) ||
    insertResults.some((result, index) => returnedRiskAlertRows(result).length !== insertChunks[index].length) ||
    returnedRiskAlertRows(staleResult).length !== input.plan.staleAlertIds.length
  ) {
    return null;
  }
  return [...updateResults, ...refreshResults, ...insertResults]
    .flatMap((result) => returnedRiskAlertRows(result))
    .map((row) => normalizeRiskAlertRow(row))
    .filter((row): row is TakeoffRiskAlert => row !== null)
    .sort(compareRiskAlertsByRecency);
}

export async function assertActiveTakeoffRiskAlertExists(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  versionId: string;
  jobId: string;
  alertId: string;
}) {
  const { data: alertRow, error: alertError } = await input.supabase
    .from("estimate_risk_alerts" as never)
    .select(ESTIMATE_RISK_ALERTS_SELECT as never)
    .eq("tenant_id" as never, input.tenantId as never)
    .eq("id" as never, input.alertId as never)
    .eq("version_id" as never, input.versionId as never)
    .eq("takeoff_job_id" as never, input.jobId as never)
    .eq("is_active" as never, true as never)
    .maybeSingle();

  if (alertError) {
    throw toTakeoffError(
      mapSupabaseError(alertError, "Impossible de charger l'alerte de risque."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
        jobId: input.jobId,
      }
    );
  }

  if (!alertRow) {
    throw new TakeoffError({
      status: 404,
      code: TakeoffErrorCode.NOT_FOUND,
      message: "Alerte de risque introuvable.",
      details: {
        alert_id: input.alertId,
      },
      retryable: false,
      jobId: input.jobId,
    });
  }
}

export async function persistTakeoffRiskAlertStatus(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  jobId: string;
  alertId: string;
  payload: ReturnType<typeof buildTakeoffRiskAlertStatusUpdate>;
}) {
  const { data, error } = await input.supabase
    .from("estimate_risk_alerts" as never)
    .update(input.payload as never)
    .eq("tenant_id" as never, input.tenantId as never)
    .eq("id" as never, input.alertId as never)
    .select(ESTIMATE_RISK_ALERTS_SELECT as never)
    .single();

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de mettre à jour l'alerte de risque."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
        jobId: input.jobId,
      }
    );
  }

  const alert = normalizeRiskAlertRow((data ?? null) as Record<string, unknown>);
  if (!alert) {
    throw unprocessableEntity(
      "Alerte de risque invalide en base après mise à jour.",
      {
        alert_id: input.alertId,
      },
      "VALIDATION_ERROR"
    );
  }

  return alert;
}
