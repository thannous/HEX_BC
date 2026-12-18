import "server-only";

// Same company key as private.order_template_bank. Only use the tenant joined
// to the authorized version or portal token. Never a logo, user or query option.
export function usesEstimateTemplateA(tenant?: { slug: string } | null): boolean {
  return tenant?.slug === "hydro-express";
}
