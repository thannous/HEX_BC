import "server-only";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { usesEstimateTemplateA } from "@/lib/estimates/estimate-template";

export const fields = "id, title, body, version, policy, is_active, updated_at, legal_reviewed_at" as const;

/** Read only the real tenant row. A local development example is never an active version. */
export async function readTermsSettings({ supabase, tenantId, isTenantAdmin }: AuthenticatedTenantContext) {
  const query = supabase.from("estimate_terms_templates").select(fields).eq("tenant_id", tenantId);
  const [terms, tenant] = await Promise.all([
    (isTenantAdmin ? query : query.eq("is_active", true)).maybeSingle(),
    supabase.from("tenants").select("slug").eq("id", tenantId).single(),
  ]);
  if (terms.error || tenant.error || !tenant.data) return null;
  return { current: terms.data, templateA: usesEstimateTemplateA(tenant.data) };
}

export type TermsSettings = NonNullable<Awaited<ReturnType<typeof readTermsSettings>>>;
