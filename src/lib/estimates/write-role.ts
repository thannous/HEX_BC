import type { Database } from "@/types/database";

export type EstimateTenantRole = Database["public"]["Enums"]["tenant_role"];

export function canWriteEstimateWorkflows(role: EstimateTenantRole | null | undefined) {
  return role === "admin" || role === "engineer";
}
