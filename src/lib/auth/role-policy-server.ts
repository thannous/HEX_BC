import "server-only";

import { z } from "zod";
import { requestMemo } from "@/lib/supabase/request-memo";
import type { ActiveTenantMembership, ServerSupabaseClient, TenantRole } from "@/lib/auth/tenant-context";
import {
  ACTION_KEYS, available, canOpen, DEFAULT_ROLES, nameIssue, ROLES, SCOPES,
  type Action, type PolicySnapshot,
} from "./role-policy";

const rights = z.object({
  name: z.string().min(1).refine((value) => Array.from(value).length <= 40),
  open: z.enum(SCOPES), edit: z.enum(SCOPES),
  assign: z.boolean(), create: z.boolean(), remove: z.boolean(),
  dossier: z.boolean(), approve: z.boolean(), send: z.boolean(),
}).strict();

// PostgreSQL counts Unicode characters, not JavaScript UTF-16 code units.
const storedPolicy = z.object({
  admin: rights, director: rights, engineer: rights, viewer: rights,
}).strict().refine((roles) => ROLES.every((role) => {
  const row = roles[role];
  return canOpen(role, row.open) && SCOPES.indexOf(row.edit) <= SCOPES.indexOf(row.open) &&
    ACTION_KEYS.every((action) => !row[action] || available(role, row, action));
}));

export const policySchema = storedPolicy.transform((roles) => {
  for (const role of ROLES) roles[role].name = roles[role].name.trim().normalize("NFC");
  return roles;
}).refine((roles) => !nameIssue(roles));

const snapshot = z.object({ revision: z.number().int().positive(), roles: storedPolicy });
const history = z.array(snapshot.extend({ at: z.string(), by: z.string() }));
export type PolicyHistory = z.infer<typeof history>;

function parsePolicy(data: unknown, installed = true) {
  if (data === null) return { revision: 0, roles: DEFAULT_ROLES, installed };
  return { ...snapshot.parse(data), installed };
}

const fetchRolePolicy = requestMemo(async (
  supabase: ServerSupabaseClient, tenantId: string,
): Promise<PolicySnapshot & { installed: boolean }> => {
  const { data, error } = await supabase.rpc("read_role_policy", { p_tenant_id: tenantId });
  // Only an absent RPC means the application has been installed before its migration.
  // Never substitute defaults for refused, corrupted or unavailable settings.
  if (error && error.code !== "PGRST202") throw new Error("Impossible de lire les permissions.");
  return parsePolicy(error ? null : data, !error);
});

export async function readRolePolicy(
  supabase: ServerSupabaseClient, tenantId: string, membership?: ActiveTenantMembership,
): Promise<PolicySnapshot & { installed: boolean }> {
  if (membership?.tenant_id === tenantId && membership.affaire_role_policy !== undefined) {
    return parsePolicy(membership.affaire_role_policy);
  }
  return fetchRolePolicy(supabase, tenantId);
}

export async function readRoleHistory(supabase: ServerSupabaseClient, tenantId: string) {
  const { data, error } = await supabase.rpc("read_role_history", { p_tenant_id: tenantId });
  if (error) throw new Error("Historique des permissions indisponible.");
  return history.parse(data);
}

export async function roleAllows(
  context: { supabase: ServerSupabaseClient; tenantId: string; tenantRole: TenantRole },
  action: Action,
) {
  const { roles } = await readRolePolicy(context.supabase, context.tenantId);
  return roles[context.tenantRole][action];
}
