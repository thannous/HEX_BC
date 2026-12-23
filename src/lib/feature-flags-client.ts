import { resolveEnvelopeErrorMessage, type ApiEnvelope } from "@/lib/estimates/client-errors";

export type FeatureFlagRecord = {
  tenant_id: string;
  flag_key: string;
  enabled: boolean;
  value: string | null;
};

export type FeatureFlagsResponse = {
  tenant_id: string;
  flags: FeatureFlagRecord[];
};

/** The cache key of `fetchAllFeatureFlags`, never that of `useFeatureFlag`, whose entry holds the active flags only. */
export function allFeatureFlagsKey(tenantId: string) {
  return ["/api/feature-flags", tenantId, "include-inactive"] as const;
}

/** Every flag of the tenant, inactive ones included: the admin screens' read. */
export async function fetchAllFeatureFlags([
  route,
  tenantId,
]: readonly [string, string, ...unknown[]]): Promise<FeatureFlagsResponse> {
  const query = new URLSearchParams({
    tenant_id: tenantId,
    include_inactive: "true",
  }).toString();
  const response = await fetch(`${route}?${query}`, { cache: "no-store" });
  const payload = (await response.json().catch(() => null)) as unknown;

  if (!response.ok) {
    throw new Error(
      resolveEnvelopeErrorMessage(payload, "Impossible de charger les fonctionnalités.")
    );
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Réponse des fonctionnalités invalide.");
  }

  const envelope = payload as ApiEnvelope<FeatureFlagsResponse>;
  if (!envelope.ok || !envelope.data) {
    throw new Error(
      resolveEnvelopeErrorMessage(payload, "Réponse des fonctionnalités invalide.")
    );
  }
  if (!Array.isArray(envelope.data.flags)) {
    throw new Error("Réponse des fonctionnalités invalide.");
  }
  return envelope.data;
}

export async function patchFeatureFlag(input: {
  tenantId: string;
  flagKey: string;
  enabled: boolean;
  value?: string | null;
}) {
  const requestBody: {
    tenant_id: string;
    flag_key: string;
    enabled: boolean;
    value?: string | null;
  } = {
    tenant_id: input.tenantId,
    flag_key: input.flagKey,
    enabled: input.enabled,
  };

  if (Object.prototype.hasOwnProperty.call(input, "value")) {
    requestBody.value = input.value ?? null;
  }

  const response = await fetch("/api/feature-flags", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody),
  });
  const payload = (await response.json().catch(() => null)) as unknown;

  if (!response.ok) {
    throw new Error(
      resolveEnvelopeErrorMessage(payload, "Impossible de mettre à jour la fonctionnalité.")
    );
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Réponse des fonctionnalités invalide.");
  }

  const envelope = payload as ApiEnvelope<{ flag: FeatureFlagRecord }>;
  if (!envelope.ok || !envelope.data?.flag) {
    throw new Error(
      resolveEnvelopeErrorMessage(payload, "Réponse des fonctionnalités invalide.")
    );
  }
  return envelope.data.flag;
}
