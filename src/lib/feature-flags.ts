import { cache } from "react";
import { z } from "zod";

import { getTenantMembershipOrThrow } from "@/lib/auth/tenant-context";
import {
  DEFAULT_STALE_PRICE_DAYS,
  parseStalePriceDays,
} from "@/lib/catalogue/stale-prices";
import { normalizeFeatureFlagKey } from "@/lib/feature-flag-keys";
import { badRequest, forbidden, mapSupabaseError } from "@/lib/http/api-response";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { startConcurrentRead } from "@/lib/supabase/concurrent-read";
import { scopedSupabaseReadClient } from "@/lib/supabase/read-scope";
import { toNonEmptyString } from "@/lib/value-guards";

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export type FeatureFlagRecord = {
  tenant_id: string;
  flag_key: string;
  enabled: boolean;
  value: string | null;
};

type TenantScopedInput = {
  tenantId: string;
  userId: string;
  includeInactive?: boolean;
  supabase?: Supabase;
};

type ToggleFeatureFlagInput = TenantScopedInput & {
  key: string;
  enabled: boolean;
  value?: string | null;
};

const FEATURE_FLAGS_TABLE = "feature_flags";
const featureFlagSelect = "tenant_id, flag_key, enabled, value";

const tenantIdSchema = z.string().uuid("tenant_id invalide.");
const userIdSchema = z.string().uuid("user_id invalide.");
const normalizedFlagKeySchema = z
  .string()
  .trim()
  .min(1, "flag_key invalide.")
  .max(64, "flag_key invalide.")
  .regex(/^[A-Z0-9_]+$/, "flag_key invalide.");

const featureFlagRowSchema = z.object({
  tenant_id: z.string().uuid(),
  flag_key: z.string(),
  enabled: z.boolean(),
  value: z.union([z.string(), z.null()]).optional(),
});

function parseTenantIdOrThrow(value: string) {
  const parsed = tenantIdSchema.safeParse(value);
  if (!parsed.success) {
    throw badRequest("tenant_id invalide.");
  }

  return parsed.data;
}

function parseUserIdOrThrow(value: string) {
  const parsed = userIdSchema.safeParse(value);
  if (!parsed.success) {
    throw badRequest("user_id invalide.");
  }

  return parsed.data;
}

function parseFeatureFlagKeyOrThrow(value: string) {
  const normalized = normalizeFeatureFlagKey(value);
  const parsed = normalizedFlagKeySchema.safeParse(normalized);
  if (!parsed.success) {
    throw badRequest("flag_key invalide.");
  }

  return parsed.data;
}
function parseFeatureFlagRow(value: unknown): FeatureFlagRecord | null {
  const parsed = featureFlagRowSchema.safeParse(value);
  if (!parsed.success) {
    return null;
  }

  const normalizedKey = normalizedFlagKeySchema.safeParse(
    normalizeFeatureFlagKey(parsed.data.flag_key)
  );

  if (!normalizedKey.success) {
    return null;
  }

  return {
    tenant_id: parsed.data.tenant_id,
    flag_key: normalizedKey.data,
    enabled: parsed.data.enabled,
    value: toNonEmptyString(parsed.data.value ?? null),
  };
}

async function getSupabase(inputSupabase?: Supabase) {
  if (inputSupabase) return inputSupabase;
  return createSupabaseServerClient();
}

type TenantFlagEntry = {
  enabled: boolean;
  value: string | null;
};

type TenantFlagsSnapshot =
  | { status: "ok"; byKey: Map<string, TenantFlagEntry> }
  | { status: "failed" }
  | { status: "unsupported" };

// Scoped strictly to a single React server request via React.cache so process-wide singletons
// such as createServiceRoleClient() never pin flags across requests, and keyed by (supabase, tenantId)
// so entries never leak across clients or tenants. Bypassed whenever scopedSupabaseReadClient() is active.
const getRequestTenantFlagsCache = cache(
  () => new WeakMap<object, Map<string, Promise<TenantFlagsSnapshot>>>()
);

function invalidateTenantFeatureFlagsCache(supabase: Supabase, tenantId: string) {
  getRequestTenantFlagsCache().get(supabase as object)?.delete(tenantId);
}

async function loadTenantFeatureFlagsSnapshot(
  supabase: Supabase,
  tenantId: string
): Promise<TenantFlagsSnapshot> {
  try {
    const query = supabase
      .from(FEATURE_FLAGS_TABLE)
      .select("flag_key, enabled, value")
      .eq("tenant_id", tenantId);
    // Narrow unit-test mocks only implement `.eq("tenant_id", ...).eq("flag_key", ...).maybeSingle()`.
    if (typeof (query as { then?: unknown })?.then !== "function") {
      return { status: "unsupported" };
    }
    const { data, error } = await query;
    if (error) {
      return { status: "failed" };
    }
    if (!Array.isArray(data)) {
      return { status: "unsupported" };
    }
    const byKey = new Map<string, TenantFlagEntry>();
    for (const rawRow of data as unknown[]) {
      if (!rawRow || typeof rawRow !== "object") continue;
      const row = rawRow as { flag_key?: unknown; enabled?: unknown; value?: unknown };
      if (typeof row.flag_key !== "string") continue;
      const normalizedKey = normalizeFeatureFlagKey(row.flag_key);
      if (!normalizedKey) continue;
      byKey.set(normalizedKey, {
        enabled: row.enabled === true,
        value: toNonEmptyString(row.value ?? null),
      });
    }
    return { status: "ok", byKey };
  } catch {
    return { status: "failed" };
  }
}

export async function readTenantFeatureFlags(
  supabase: Supabase,
  tenantId: string
): Promise<TenantFlagsSnapshot> {
  if (scopedSupabaseReadClient()) {
    return loadTenantFeatureFlagsSnapshot(supabase, tenantId);
  }
  const tenantFlagsCache = getRequestTenantFlagsCache();
  const clientKey = supabase as object;
  let byTenant = tenantFlagsCache.get(clientKey);
  if (!byTenant) {
    byTenant = new Map();
    tenantFlagsCache.set(clientKey, byTenant);
  }
  let pending = byTenant.get(tenantId);
  if (!pending) {
    pending = loadTenantFeatureFlagsSnapshot(supabase, tenantId).then((snapshot) => {
      if (snapshot.status === "failed") {
        // Never pin a transient failure inside the request cache.
        byTenant?.delete(tenantId);
      }
      return snapshot;
    });
    byTenant.set(tenantId, pending);
  }
  return pending;
}

export async function listFeatureFlagsForTenant(
  input: TenantScopedInput
): Promise<FeatureFlagRecord[]> {
  const tenantId = parseTenantIdOrThrow(input.tenantId);
  const userId = parseUserIdOrThrow(input.userId);
  const supabase = await getSupabase(input.supabase);

  let query = supabase
    .from(FEATURE_FLAGS_TABLE)
    .select(featureFlagSelect)
    .eq("tenant_id", tenantId);

  if (!input.includeInactive) {
    query = query.eq("enabled", true);
  }

  // Read the flags alongside the membership check; they are used only once access is confirmed.
  const flagsPromise = startConcurrentRead(query.order("flag_key", { ascending: true }));
  await getTenantMembershipOrThrow(supabase, tenantId, userId);
  const { data, error } = await flagsPromise;

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les feature flags.");
  }

  const rows = (data ?? []) as unknown[];
  return rows
    .map((row) => parseFeatureFlagRow(row))
    .filter((row): row is FeatureFlagRecord => row !== null);
}

export async function toggleFeatureFlagForTenant(
  input: ToggleFeatureFlagInput
): Promise<FeatureFlagRecord> {
  const tenantId = parseTenantIdOrThrow(input.tenantId);
  const userId = parseUserIdOrThrow(input.userId);
  const key = parseFeatureFlagKeyOrThrow(input.key);
  const enabled = input.enabled === true;
  const hasExplicitValue = Object.prototype.hasOwnProperty.call(input, "value");
  const normalizedValue = toNonEmptyString(input.value);
  const supabase = await getSupabase(input.supabase);

  const membership = await getTenantMembershipOrThrow(supabase, tenantId, userId);
  if (membership.role !== "admin") {
    throw forbidden("Accès reserve aux administrateurs du tenant.");
  }

  const upsertPayload: {
    tenant_id: string;
    flag_key: string;
    enabled: boolean;
    value?: string | null;
  } = {
    tenant_id: tenantId,
    flag_key: key,
    enabled,
  };

  if (hasExplicitValue) {
    upsertPayload.value = normalizedValue;
  }

  const { data, error } = await supabase
    .from(FEATURE_FLAGS_TABLE)
    .upsert(upsertPayload as never, { onConflict: "tenant_id,flag_key" })
    .select(featureFlagSelect)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, "Impossible de mettre à jour le feature flag.");
  }

  invalidateTenantFeatureFlagsCache(supabase, tenantId);

  const parsed = parseFeatureFlagRow(data);
  if (parsed) {
    return parsed;
  }

  return {
    tenant_id: tenantId,
    flag_key: key,
    enabled,
    value: hasExplicitValue ? normalizedValue : null,
  };
}

export async function isFeatureEnabled(
  tenantId: string,
  key: string,
  input?: { supabase?: Supabase }
): Promise<boolean> {
  return (await readFeatureEnabled(tenantId, key, input)).enabled;
}

/**
 * Whether a flag is on, and whether its read failed. isFeatureEnabled reads a
 * failed read as off; a caller for which a temporary failure is not an answer
 * (a page that polls) tells the two apart with this one.
 */
export async function readFeatureEnabled(
  tenantId: string,
  key: string,
  input?: { supabase?: Supabase }
): Promise<{ enabled: boolean; failed: boolean }> {
  const parsedTenantId = tenantIdSchema.safeParse(tenantId);
  const parsedKey = normalizedFlagKeySchema.safeParse(normalizeFeatureFlagKey(key));

  if (!parsedTenantId.success || !parsedKey.success) {
    return { enabled: false, failed: false };
  }

  try {
    const supabase = await getSupabase(input?.supabase);
    const snapshot = await readTenantFeatureFlags(supabase, parsedTenantId.data);
    if (snapshot.status === "ok") {
      const entry = snapshot.byKey.get(parsedKey.data);
      return { enabled: entry?.enabled === true, failed: false };
    }
    if (snapshot.status === "failed") {
      return { enabled: false, failed: true };
    }

    const { data, error } = await supabase
      .from(FEATURE_FLAGS_TABLE)
      .select("enabled")
      .eq("tenant_id", parsedTenantId.data)
      .eq("flag_key", parsedKey.data)
      .maybeSingle();

    if (error) {
      return { enabled: false, failed: true };
    }

    if (!data || typeof data !== "object") {
      return { enabled: false, failed: false };
    }

    const enabledValue = (data as { enabled?: unknown }).enabled;
    return { enabled: enabledValue === true, failed: false };
  } catch {
    return { enabled: false, failed: true };
  }
}

export async function getFeatureFlagValueForTenant(
  tenantId: string,
  key: string,
  input?: { supabase?: Supabase }
): Promise<string | null> {
  const parsedTenantId = tenantIdSchema.safeParse(tenantId);
  const parsedKey = normalizedFlagKeySchema.safeParse(normalizeFeatureFlagKey(key));

  if (!parsedTenantId.success || !parsedKey.success) {
    return null;
  }

  try {
    const supabase = await getSupabase(input?.supabase);
    const snapshot = await readTenantFeatureFlags(supabase, parsedTenantId.data);
    if (snapshot.status === "ok") {
      const entry = snapshot.byKey.get(parsedKey.data);
      return entry?.enabled === true ? entry.value : null;
    }
    if (snapshot.status === "failed") {
      return null;
    }

    const { data, error } = await supabase
      .from(FEATURE_FLAGS_TABLE)
      .select("enabled, value")
      .eq("tenant_id", parsedTenantId.data)
      .eq("flag_key", parsedKey.data)
      .maybeSingle();

    if (error || !data || typeof data !== "object") {
      return null;
    }

    const enabledValue = (data as { enabled?: unknown }).enabled;
    if (enabledValue !== true) {
      return null;
    }

    return toNonEmptyString((data as { value?: unknown }).value);
  } catch {
    return null;
  }
}

export async function getStalePriceDaysForTenant(
  tenantId: string,
  input?: { supabase?: Supabase }
): Promise<number> {
  const value = await getFeatureFlagValueForTenant(tenantId, "STALE_PRICE_DAYS", input);
  return parseStalePriceDays(value, DEFAULT_STALE_PRICE_DAYS);
}
