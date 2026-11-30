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

const FEATURE_FLAGS_SWR_OPTIONS = {
  revalidateOnFocus: false,
  dedupingInterval: 300_000,
} as const;

export function useFeatureFlag(key: string) {
  const { tenantId } = useUserContext();
  const normalizedKey = useMemo(() => normalizeFeatureFlagKey(key), [key]);

  const swrKey = tenantId && normalizedKey ? (["/api/feature-flags", tenantId] as const) : null;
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
