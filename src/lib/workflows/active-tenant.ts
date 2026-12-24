import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

export type WorkflowTenantClient = Pick<SupabaseClient<Database>, "from">;

export class WorkflowTenantCheckError extends Error {
  readonly code = "WORKFLOW_TENANT_CHECK_FAILED";

  constructor(
    message: string,
    readonly tenantId: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "WorkflowTenantCheckError";
  }
}

export async function isWorkflowTenantActive(
  client: WorkflowTenantClient,
  tenantId: string
) {
  const { data, error } = await client
    .from("tenants")
    .select("id")
    .eq("id", tenantId)
    .eq("is_active", true)
    .maybeSingle();

  if (error) {
    throw new WorkflowTenantCheckError(
      "Impossible de vérifier l'état du tenant avant l'effet externe.",
      tenantId,
      { cause: error }
    );
  }

  return Boolean(data);
}
