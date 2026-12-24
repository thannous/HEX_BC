import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { SupabaseClient } from "@supabase/supabase-js";

import { isPriceStale } from "@/lib/catalogue/stale-prices";
import {
  ESTIMATE_QUALITY_FLAG_META,
  computeEstimateQualityFlagsByItemId,
  type EstimateQualityFlagKey,
} from "@/lib/estimate-quality";
import {
  ESTIMATE_GATING_FLAG_META,
  GATING_BLOCKING_FLAGS_KEY,
  GATING_WARNING_FLAGS_KEY,
  hasStoredLaborSplit,
  resolveSeverityByFlag,
  type EstimateGatingFlagKey,
  type EstimateGatingSeverity,
} from "@/lib/estimates/gating-policy";
import { detectEstimateOutliers } from "@/lib/estimates/outlier-detection";
import type { EstimateOutlierFlagKey } from "@/lib/estimates/outlier-detection";
import {
  getFeatureFlagValueForTenant,
  getStalePriceDaysForTenant,
} from "@/lib/feature-flags";
import type { Database } from "@/types/database";

import { mapSupabaseError } from "@/lib/http/api-response";

type Supabase = SupabaseClient<Database>;
type EstimateItemRow = Database["public"]["Tables"]["estimate_items"]["Row"];

export type AnomalyFilters = {
  flag_types?: string[];
  owner_user_id?: string;
  search?: string;
  version_id?: string;
};

export type TrendFilters = {
  date_from?: string;
  date_to?: string;
};

export type CurrentAnomalyRow = {
  versionId: string;
  versionLabel: string;
  projectName: string;
  ownerUserId: string;
  ownerName: string;
  flagKey: EstimateGatingFlagKey;
  flagLabel: string;
  severity: EstimateGatingSeverity;
  itemCount: number;
};

export type AnomalyOwnerOption = {
  id: string;
  name: string;
};

export type TrendPeriod = {
  period: string;
  opened: number;
  resolved: number;
};

export type AvgResolutionByType = {
  flagKey: string;
  flagLabel: string;
  avgDays: number;
};

export type AnomalyHistoryResult = {
  summary: {
    totalAnomalies: number;
    blockingCount: number;
    warningCount: number;
    estimatesAffected: number;
    estimatesTotal: number;
  };
  currentAnomalies: CurrentAnomalyRow[];
  trend: TrendPeriod[];
  avgResolution: AvgResolutionByType[];
};

export type CurrentAnomalySummaryResult = {
  summary: AnomalyHistoryResult["summary"];
  currentAnomalies: CurrentAnomalyRow[];
  ownerOptions: AnomalyOwnerOption[];
};

type VersionMeta = {
  versionId: string;
  versionLabel: string;
  projectName: string;
  ownerUserId: string;
  ownerName: string;
};

function resolveVersionLabel(input: {
  id: string;
  title: string | null;
  version_number: number;
}): string {
  const title = input.title?.trim();
  if (title && title.length > 0) {
    return title;
  }
  if (Number.isFinite(input.version_number)) {
    return `V${input.version_number}`;
  }
  return input.id;
}

export async function getCurrentAnomalySummary(
  supabase: Supabase,
  tenantId: string,
  filters: AnomalyFilters
): Promise<CurrentAnomalySummaryResult> {
  let itemsQuery = supabase
    .from("estimate_items")
    .select(
      `
      *,
      estimate_versions!inner (
        id,
        title,
        version_number,
        tenant_id,
        estimate_projects!inner (
          id,
          name,
          is_archived,
          user_id,
          profiles!inner ( id, full_name )
        )
      )
    `,
      { count: "exact" }
    )
    .eq("tenant_id", tenantId)
    .eq("item_type", "line");

  if (filters.version_id) {
    itemsQuery = itemsQuery.eq("version_id", filters.version_id);
  }

  const { data: rawItems, error: itemsError } = await readAllRows(() => itemsQuery);

  if (itemsError) {
    throw mapSupabaseError(
      itemsError,
      "Impossible de charger les lignes pour l'analyse d'anomalies."
    );
  }

  // Filter out archived projects client-side (is_archived applied via join)
  const allItems = rawItems ?? [];

  const versionMetaMap = new Map<string, VersionMeta>();
  const itemsByVersionId = new Map<string, EstimateItemRow[]>();
  const ownerOptionsMap = new Map<string, AnomalyOwnerOption>();

  for (const item of allItems) {
    const version = Array.isArray(item.estimate_versions)
      ? item.estimate_versions[0]
      : item.estimate_versions;
    if (!version) continue;

    const project = Array.isArray(version.estimate_projects)
      ? version.estimate_projects[0]
      : version.estimate_projects;
    if (!project || project.is_archived) continue;

    const profile = Array.isArray(project.profiles)
      ? project.profiles[0]
      : project.profiles;
    const ownerName = profile?.full_name?.trim() || "Inconnu";
    if (!ownerOptionsMap.has(project.user_id)) {
      ownerOptionsMap.set(project.user_id, {
        id: project.user_id,
        name: ownerName,
      });
    }

    if (filters.owner_user_id && project.user_id !== filters.owner_user_id) {
      continue;
    }

    const versionLabel = resolveVersionLabel(version);
    if (filters.search) {
      const lowerSearch = filters.search.toLowerCase();
      const matchesProject = project.name.toLowerCase().includes(lowerSearch);
      const matchesVersion = versionLabel.toLowerCase().includes(lowerSearch);
      if (!matchesProject && !matchesVersion) continue;
    }

    if (!versionMetaMap.has(version.id)) {
      versionMetaMap.set(version.id, {
        versionId: version.id,
        versionLabel,
        projectName: project.name,
        ownerUserId: project.user_id,
        ownerName,
      });
    }

    const versionItems = itemsByVersionId.get(version.id) ?? [];
    versionItems.push(item);
    itemsByVersionId.set(version.id, versionItems);
  }

  const allSelectedSupplierPriceIds = new Set<string>();
  const allVersionIds = Array.from(itemsByVersionId.keys());

  for (const items of itemsByVersionId.values()) {
    for (const item of items) {
      const priceId = item.selected_supplier_price_id;
      if (typeof priceId === "string" && priceId.length > 0) {
        allSelectedSupplierPriceIds.add(priceId);
      }
    }
  }

  const supplierPriceIdsArray = Array.from(allSelectedSupplierPriceIds);

  const [
    supplierPricesResult,
    dismissalsResult,
    stalePriceDays,
    blockingOverride,
    warningOverride,
  ] = await Promise.all([
    supplierPriceIdsArray.length > 0
      ? readAllRowsInChunks(supplierPriceIdsArray, (pageIds) => supabase
          .from("supplier_pricebook")
          .select("id, updated_at, created_at", { count: "exact" })
          .eq("tenant_id", tenantId)
          .in("id", pageIds))
      : Promise.resolve({ data: [], error: null }),
    allVersionIds.length > 0
      ? readAllRowsInChunks(allVersionIds, (pageIds) => supabase
          .from("estimate_item_outlier_dismissals")
          .select("version_id, item_id, flag_key, id", { count: "exact" })
          .eq("tenant_id", tenantId)
          .in("version_id", pageIds))
      : Promise.resolve({ data: [], error: null }),
    getStalePriceDaysForTenant(tenantId, { supabase }),
    getFeatureFlagValueForTenant(tenantId, GATING_BLOCKING_FLAGS_KEY, {
      supabase,
    }),
    getFeatureFlagValueForTenant(tenantId, GATING_WARNING_FLAGS_KEY, {
      supabase,
    }),
  ]);

  if (supplierPricesResult.error) {
    throw mapSupabaseError(
      supplierPricesResult.error,
      "Impossible de charger les prix fournisseurs."
    );
  }

  const stalePriceIds = new Set<string>();
  const supplierPrices = (supplierPricesResult.data ?? []) as {
    id: string;
    updated_at: string | null;
    created_at: string;
  }[];
  for (const price of supplierPrices) {
    if (
      isPriceStale(
        { updatedAt: price.updated_at, createdAt: price.created_at },
        stalePriceDays
      )
    ) {
      stalePriceIds.add(price.id);
    }
  }

  const dismissedByVersion = new Map<
    string,
    Record<string, EstimateOutlierFlagKey[]>
  >();
  const dismissalRows = dismissalsResult.data ?? [];
  for (const row of dismissalRows) {
    const vMap = dismissedByVersion.get(row.version_id) ?? {};
    const existing = vMap[row.item_id] ?? [];
    existing.push(row.flag_key as EstimateOutlierFlagKey);
    vMap[row.item_id] = existing;
    dismissedByVersion.set(row.version_id, vMap);
  }

  const severityByFlag = resolveSeverityByFlag({
    blockingOverride,
    warningOverride,
  });

  const currentAnomalies: CurrentAnomalyRow[] = [];
  const affectedVersions = new Set<string>();
  let totalAnomalies = 0;
  let blockingCount = 0;
  let warningCount = 0;

  for (const [versionId, items] of itemsByVersionId) {
    const meta = versionMetaMap.get(versionId);
    if (!meta) continue;

    const outlierFlagsByItemId = detectEstimateOutliers({ items });
    const dismissedOutlierFlagsByItemId =
      dismissedByVersion.get(versionId) ?? {};

    const staleSupplierPriceItemIds = new Set<string>();
    for (const item of items) {
      const priceId = item.selected_supplier_price_id;
      if (typeof priceId === "string" && stalePriceIds.has(priceId)) {
        staleSupplierPriceItemIds.add(item.id);
      }
    }

    const hasAtLeastOneSplitLine = items.some(
      (item) => item.item_type === "line" && hasStoredLaborSplit(item)
    );

    const flagsByItemId = computeEstimateQualityFlagsByItemId(items, {
      outlierFlagsByItemId,
      dismissedOutlierFlagsByItemId,
      staleSupplierPriceItemIds,
      isLaborSplitEnabled: hasAtLeastOneSplitLine,
    });

    const countByFlag = new Map<EstimateQualityFlagKey, number>();
    for (const flags of Object.values(flagsByItemId)) {
      for (const flag of flags) {
        countByFlag.set(flag, (countByFlag.get(flag) ?? 0) + 1);
      }
    }

    for (const [flagKey, itemCount] of countByFlag) {
      if (
        filters.flag_types &&
        filters.flag_types.length > 0 &&
        !filters.flag_types.includes(flagKey)
      ) {
        continue;
      }

      const gatingKey = flagKey as EstimateGatingFlagKey;
      const severity = severityByFlag[gatingKey] ?? "warning";

      currentAnomalies.push({
        versionId: meta.versionId,
        versionLabel: meta.versionLabel,
        projectName: meta.projectName,
        ownerUserId: meta.ownerUserId,
        ownerName: meta.ownerName,
        flagKey: gatingKey,
        flagLabel: ESTIMATE_GATING_FLAG_META[gatingKey]?.label ?? gatingKey,
        severity,
        itemCount,
      });

      affectedVersions.add(versionId);
      totalAnomalies += itemCount;
      if (severity === "blocking") {
        blockingCount += itemCount;
      } else {
        warningCount += itemCount;
      }
    }
  }

  currentAnomalies.sort((left, right) => {
    if (left.severity !== right.severity) {
      return left.severity === "blocking" ? -1 : 1;
    }

    if (left.itemCount !== right.itemCount) {
      return right.itemCount - left.itemCount;
    }

    const projectComparison = left.projectName.localeCompare(
      right.projectName,
      "fr",
      { sensitivity: "base" }
    );
    if (projectComparison !== 0) return projectComparison;

    const versionComparison = left.versionLabel.localeCompare(
      right.versionLabel,
      "fr",
      { numeric: true, sensitivity: "base" }
    );
    if (versionComparison !== 0) return versionComparison;

    return left.flagKey.localeCompare(right.flagKey, "fr", {
      sensitivity: "base",
    });
  });

  const ownerOptions = Array.from(ownerOptionsMap.values()).sort((left, right) =>
    left.name.localeCompare(right.name, "fr", { sensitivity: "base" })
  );

  return {
    summary: {
      totalAnomalies,
      blockingCount,
      warningCount,
      estimatesAffected: affectedVersions.size,
      estimatesTotal: versionMetaMap.size,
    },
    currentAnomalies,
    ownerOptions,
  };
}

// Simple flags derivable from audit_logs before/after JSONB
const SIMPLE_FLAG_CHECKS: {
  key: string;
  label: string;
  check: (data: Record<string, unknown>) => boolean;
}[] = [
  {
    key: "missing_price",
    label: ESTIMATE_QUALITY_FLAG_META.missing_price.label,
    check: (d) => {
      const v = d.unit_price_ht_cents;
      return typeof v !== "number" || !Number.isFinite(v) || v <= 0;
    },
  },
  {
    key: "missing_quantity",
    label: ESTIMATE_QUALITY_FLAG_META.missing_quantity.label,
    check: (d) => {
      const v = d.quantity;
      return typeof v !== "number" || !Number.isFinite(v) || v <= 0;
    },
  },
  {
    key: "missing_labor_time",
    label: ESTIMATE_QUALITY_FLAG_META.missing_labor_time.label,
    check: (d) => {
      const v = d.h_mo;
      return typeof v !== "number" || !Number.isFinite(v) || v <= 0;
    },
  },
  {
    key: "missing_labor_role",
    label: ESTIMATE_QUALITY_FLAG_META.missing_labor_role.label,
    check: (d) => {
      const hmo = d.h_mo;
      const hasHmo =
        typeof hmo === "number" && Number.isFinite(hmo) && hmo > 0;
      const roleId = d.labor_role_id;
      const hasRole =
        typeof roleId === "string" && roleId.length > 0;
      return hasHmo && !hasRole;
    },
  },
];

function computeSimpleFlags(data: Record<string, unknown> | null): Set<string> {
  if (!data) return new Set();
  const flags = new Set<string>();
  for (const check of SIMPLE_FLAG_CHECKS) {
    if (check.check(data)) {
      flags.add(check.key);
    }
  }
  return flags;
}

const MAX_AUDIT_ROWS = 50_000;
const TREND_MONTHS = 12;

export async function getAnomalyTrend(
  supabase: Supabase,
  tenantId: string,
  filters: TrendFilters
): Promise<{
  trend: TrendPeriod[];
  avgResolution: AvgResolutionByType[];
}> {
  const now = new Date();
  const twelveMonthsAgo = new Date(now);
  twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - TREND_MONTHS);

  const { data: rawLogs, error: logsError } = await readAllRows(() => supabase
    .from("audit_logs")
    .select("id, created_at, record_id, action, before_data, after_data", { count: "exact" })
    .eq("tenant_id", tenantId)
    .eq("table_name", "estimate_items")
    .in("action", ["INSERT", "UPDATE", "DELETE"])
    .gte("created_at", twelveMonthsAgo.toISOString())
    .order("created_at", { ascending: false })
    .limit(MAX_AUDIT_ROWS), { limit: MAX_AUDIT_ROWS });

  if (logsError) {
    throw mapSupabaseError(
      logsError,
      "Impossible de charger l'historique des audits."
    );
  }

  // Query keeps newest rows; replay in chronological order for correct transitions.
  const logs = (rawLogs ?? []).sort(
    (a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );

  // Running state: tracks which flags are currently "open" for each item
  // key = `${record_id}::${flag_key}`, value = opened_at timestamp
  const openFlags = new Map<string, string>();

  type Transition = {
    date: string;
    type: "opened" | "resolved";
    flagKey: string;
    resolutionMs?: number;
  };
  const transitions: Transition[] = [];

  for (const log of logs) {
    const beforeData = (log.before_data ?? null) as Record<string, unknown> | null;
    const afterData = (log.after_data ?? null) as Record<string, unknown> | null;
    const recordId = log.record_id;
    const createdAt = log.created_at;

    let beforeFlags: Set<string>;
    let afterFlags: Set<string>;

    if (log.action === "INSERT") {
      beforeFlags = new Set();
      afterFlags = computeSimpleFlags(afterData);
    } else if (log.action === "DELETE") {
      beforeFlags = computeSimpleFlags(beforeData);
      afterFlags = new Set();
    } else {
      beforeFlags = computeSimpleFlags(beforeData);
      afterFlags = computeSimpleFlags(afterData);
    }

    for (const flag of afterFlags) {
      if (!beforeFlags.has(flag)) {
        const compositeKey = `${recordId}::${flag}`;
        if (!openFlags.has(compositeKey)) {
          openFlags.set(compositeKey, createdAt);
          transitions.push({
            date: createdAt,
            type: "opened",
            flagKey: flag,
          });
        }
      }
    }

    for (const flag of beforeFlags) {
      if (!afterFlags.has(flag)) {
        const compositeKey = `${recordId}::${flag}`;
        const openedAt = openFlags.get(compositeKey);
        let resolutionMs: number | undefined;
        if (openedAt) {
          resolutionMs =
            new Date(createdAt).getTime() - new Date(openedAt).getTime();
          openFlags.delete(compositeKey);
        }
        transitions.push({
          date: createdAt,
          type: "resolved",
          flagKey: flag,
          resolutionMs,
        });
      }
    }
  }

  const periodMap = new Map<string, { opened: number; resolved: number }>();

  for (const t of transitions) {
    const d = new Date(t.date);
    const period = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const entry = periodMap.get(period) ?? { opened: 0, resolved: 0 };
    if (t.type === "opened") {
      entry.opened += 1;
    } else {
      entry.resolved += 1;
    }
    periodMap.set(period, entry);
  }

  // Build sorted trend array and apply date filter AFTER building running state
  let trend = Array.from(periodMap.entries())
    .map(([period, counts]) => ({
      period,
      opened: counts.opened,
      resolved: counts.resolved,
    }))
    .sort((a, b) => a.period.localeCompare(b.period));

  if (filters.date_from || filters.date_to) {
    trend = trend.filter((t) => {
      if (filters.date_from && t.period < filters.date_from.slice(0, 7)) {
        return false;
      }
      if (filters.date_to && t.period > filters.date_to.slice(0, 7)) {
        return false;
      }
      return true;
    });
  }

  const resolutionsByFlag = new Map<string, number[]>();
  for (const t of transitions) {
    if (t.type === "resolved" && t.resolutionMs !== undefined) {
      const existing = resolutionsByFlag.get(t.flagKey) ?? [];
      existing.push(t.resolutionMs);
      resolutionsByFlag.set(t.flagKey, existing);
    }
  }

  const avgResolution: AvgResolutionByType[] = [];
  for (const [flagKey, durations] of resolutionsByFlag) {
    if (durations.length === 0) continue;
    const avgMs = durations.reduce((s, v) => s + v, 0) / durations.length;
    const avgDays = Math.round((avgMs / (1000 * 60 * 60 * 24)) * 10) / 10;

    const label =
      (ESTIMATE_QUALITY_FLAG_META as Record<string, { label: string }>)[flagKey]
        ?.label ?? flagKey;

    avgResolution.push({ flagKey, flagLabel: label, avgDays });
  }

  avgResolution.sort((a, b) => a.flagKey.localeCompare(b.flagKey));

  return { trend, avgResolution };
}
