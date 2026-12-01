"use client";

import { useMemo } from "react";
import useSWR from "swr";

import { useUserContext } from "@/lib/auth/user-context";
import { resolveEnvelopeErrorMessage } from "@/lib/estimates/client-errors";
import { normalizeFeatureFlagKey } from "@/lib/feature-flag-keys";

type FeatureFlagListItem = {
  flag_key: string;
  enabled: boolean;
  value?: string | null;
};

type FeatureFlagsResponse = {
  tenant_id: string;
  flags: FeatureFlagListItem[];
};

type ApiEnvelope<T> = {
  ok?: boolean;
  data?: T;
  error?: {
    message?: string;
  };
};

async function fetchFeatureFlags([
  route,
  tenantId,
]: readonly [string, string]): Promise<FeatureFlagsResponse> {
  const query = new URLSearchParams({ tenant_id: tenantId }).toString();
  const response = await fetch(`${route}?${query}`, {
    cache: "no-store",
  });

  const payload = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    throw new Error(resolveEnvelopeErrorMessage(payload, "Impossible de charger les feature flags."));
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Réponse feature flags invalide.");
  }

  const envelope = payload as ApiEnvelope<FeatureFlagsResponse>;
  if (!envelope.ok || !envelope.data) {
    throw new Error(resolveEnvelopeErrorMessage(payload, "Réponse feature flags invalide."));
  }

  return envelope.data;
}

/** The cache key of a tenant's active flags, shared by every useFeatureFlag of the tab and the flag settings screens. */
export function featureFlagsKey(tenantId: string) {
  return ["/api/feature-flags", tenantId] as const;
}

/** Five minutes, in milliseconds. */
export const FEATURE_FLAGS_REFRESH_MS = 300_000;

/**
 * The flags are read at most once every 5 minutes per tab: by the first screen that needs them, then by a screen that
 * mounts once they are 5 minutes old; never on focus, never on a timer, and a failed read is tried again after about
 * 5 minutes. A change made in this tab (the flag settings screens, `refresh`) is read at once. The browser's copy only
 * shapes the screens: every server decision reads the tenant's flag itself. (#815 set the same 5-minute window and no
 * focus revalidation; this adds no reconnection read, the slow error retry and the shared key.)
 */
const FEATURE_FLAGS_SWR_OPTIONS = {
  dedupingInterval: FEATURE_FLAGS_REFRESH_MS,
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
  errorRetryInterval: FEATURE_FLAGS_REFRESH_MS,
} as const;

export function useFeatureFlag(key: string) {
  const { tenantId } = useUserContext();
  const normalizedKey = useMemo(() => normalizeFeatureFlagKey(key), [key]);

  const swrKey = tenantId && normalizedKey ? featureFlagsKey(tenantId) : null;
  const { data, error, isLoading, mutate } = useSWR<FeatureFlagsResponse>(
    swrKey,
    fetchFeatureFlags,
    FEATURE_FLAGS_SWR_OPTIONS
  );

  const enabled = useMemo(() => {
    if (!data) return false;

    const flag = data.flags.find(
      (entry) => normalizeFeatureFlagKey(entry.flag_key) === normalizedKey
    );

    return flag?.enabled === true;
  }, [data, normalizedKey]);

  const value = useMemo(() => {
    if (!data) return null;

    const flag = data.flags.find(
      (entry) => normalizeFeatureFlagKey(entry.flag_key) === normalizedKey
    );

    return typeof flag?.value === "string" && flag.value.trim().length > 0
      ? flag.value
      : null;
  }, [data, normalizedKey]);

  return {
    enabled,
    value,
    isLoading: Boolean(swrKey && isLoading),
    error: error instanceof Error ? error : null,
    refresh: mutate,
  };
}
