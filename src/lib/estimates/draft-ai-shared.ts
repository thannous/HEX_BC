import { getVersionAccessOrThrow, type AuthenticatedContext } from "@/lib/estimates/server-context";
import type { Database, Json } from "@/types/database";

/** Small helpers shared by the AI draft servers (estimate structure and generated ouvrages). */

export type DraftProjectAccess = Pick<
  Database["public"]["Tables"]["estimate_projects"]["Row"],
  "id" | "tenant_id" | "user_id" | "name" | "reference" | "client_name" | "notes" | "is_archived"
>;

export type DraftVersionAccessRow = Pick<
  Database["public"]["Tables"]["estimate_versions"]["Row"],
  "id" | "project_id" | "status" | "margin_multiplier" | "tax_rate_bp" | "updated_at" | "calc_engine_version"
> & {
  estimate_projects: DraftProjectAccess | DraftProjectAccess[] | null;
};

/** The version and its project, for their owner or a tenant admin, on an active project. */
export function getDraftVersionAccessOrThrow(context: AuthenticatedContext, versionId: string) {
  return getVersionAccessOrThrow<DraftVersionAccessRow, DraftProjectAccess>(context.supabase, versionId, context, {
    mode: "owner_or_admin_on_active_project",
    versionColumns: "id, project_id, status, margin_multiplier, tax_rate_bp, updated_at, calc_engine_version",
    projectColumns: "name, reference, client_name, notes",
  });
}

export function getConfidenceLabel(value: number): "elevee" | "moyenne" | "faible" {
  if (value >= 0.75) return "elevee";
  if (value >= 0.55) return "moyenne";
  return "faible";
}

export function toJson(value: Record<string, unknown> | unknown[]): NonNullable<Json>;
export function toJson(value: unknown): Json;
export function toJson(value: unknown): Json {
  return value as Json;
}

/** The trimmed, non-empty strings of an array; only the first `limit` of them when a limit is given. */
export function pickStringArray(value: unknown, limit?: number) {
  if (!Array.isArray(value)) return [] as string[];
  const entries = value
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter((entry) => entry.length > 0);
  return limit === undefined ? entries : entries.slice(0, limit);
}
