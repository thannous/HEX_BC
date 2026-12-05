"use client";

import { useFeatureFlag } from "@/hooks/useFeatureFlag";
import { TAKEOFF_MODULE_ENABLED_FLAG_KEY } from "@/lib/takeoff/constants";

export type TakeoffEnabledStatus = "loading" | "error" | "ready";

export function resolveTakeoffEnabledStatus(input: {
  isLoading: boolean;
  error: Error | null;
}): TakeoffEnabledStatus {
  if (input.isLoading) {
    return "loading";
  }

  if (input.error) {
    return "error";
  }

  return "ready";
}

/**
 * Whether the takeoff module may be on, from the flag the browser reads after hydration: a navigation keeps Métrés
 * until the flag says it is off, so its list does not grow under the member's pointer when the flag arrives.
 */
export function takeoffMayBeEnabled(flag: { status: TakeoffEnabledStatus; enabled: boolean }) {
  return flag.status !== "ready" || flag.enabled;
}

export function useTakeoffEnabled() {
  const featureFlag = useFeatureFlag(TAKEOFF_MODULE_ENABLED_FLAG_KEY);
  const status = resolveTakeoffEnabledStatus({
    isLoading: featureFlag.isLoading,
    error: featureFlag.error,
  });

  return {
    status,
    enabled: status === "ready" && featureFlag.enabled,
    error: featureFlag.error,
    refresh: featureFlag.refresh,
    isLoading: featureFlag.isLoading,
  };
}
