import type {
  AuthError,
  PostgrestError,
  SupabaseClient,
  User,
} from "@supabase/supabase-js";
import { requestCache } from "@/lib/http/route-request-scope";

import {
  badRequest,
  forbidden,
  mapSupabaseError,
  unauthorized,
} from "@/lib/http/api-response";
import { checkSessionWithAuth, type SessionCheck } from "@/lib/auth/session-check";
import { scopedSupabaseReadClient } from "@/lib/supabase/read-scope";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Database } from "@/types/database";

export type ServerSupabaseClient = SupabaseClient<Database>;
export type TenantRole = Database["public"]["Enums"]["tenant_role"];
export type ActiveTenantMembership = Pick<
  Database["public"]["Tables"]["tenant_memberships"]["Row"],
  "id" | "tenant_id" | "user_id" | "role" | "is_default" | "created_at" | "updated_at"
> & { affaire_role_policy?: unknown };

type TenantMembershipRow = Pick<
  Database["public"]["Tables"]["tenant_memberships"]["Row"],
  "tenant_id" | "user_id" | "role"
>;

export type AuthenticatedTenantContext = {
  supabase: ServerSupabaseClient;
  userId: string;
  tenantId: string;
  tenantName?: string | null;
  tenantRole: TenantRole;
  isTenantAdmin: boolean;
  membership: ActiveTenantMembership;
};

type AuthenticatedUserLookup = {
  supabase: ServerSupabaseClient;
  user: User | null;
  error: AuthError | null;
};

type ActiveTenantMembershipLookup = {
  membership: ActiveTenantMembership | null;
  /** Name of the active tenant, read with the membership for the dashboard shell. */
  tenantName: string | null;
  error: PostgrestError | null;
};

/**
 * Low-level authentication lookup for modules that still own their HTTP error
 * contract. Authentication policy lives here; error presentation stays local.
 *
 * Auth is asked whether the session is still live (not signed out, banned or
 * deleted) at most once per request. A GET or HEAD request, marked by the proxy,
 * may reuse a positive answer given less than 60 s ago on this server instance
 * to the same user and session, after its own access token is verified locally
 * (signature, expiry). Every other request, a route outside the proxy ("route"
 * cookie mode), a symmetric token and getFreshAuthenticatedTenantContext() ask
 * Auth. Tenant, membership and role are never kept across requests; see
 * src/lib/auth/session-check.ts.
 */
async function loadAuthenticatedUser(cookieMode?: "route", check: SessionCheck = "reuse-on-read"): Promise<AuthenticatedUserLookup> {
  if (scopedSupabaseReadClient()) {
    // A background read outside any request asks Auth on every read, as before; the
    // server client is then that background client.
    const supabase = await createSupabaseServerClient();
    const { data: { user }, error } = await supabase.auth.getUser();
    return { supabase, user, error };
  }
  const supabase = cookieMode
    ? await createSupabaseServerClient(cookieMode)
    : await createSupabaseServerClient();
  const { user, error } = await checkSessionWithAuth(supabase, cookieMode === "route" ? "fresh" : check);

  return { supabase, user, error };
}

export function readAuthenticatedUser(cookieMode?: "route") {
  return loadAuthenticatedUser(cookieMode);
}

/**
 * Resolves the same active membership as public.current_tenant_id(): default
 * membership first, then oldest membership, while excluding inactive tenants.
 */
async function loadActiveTenantMembership(
  supabase: ServerSupabaseClient,
  userId: string
): Promise<ActiveTenantMembershipLookup> {
  const fields = "id, tenant_id, user_id, role, is_default, created_at, updated_at, tenants!inner(is_active, name)";
  const read = (columns: string) => supabase
    .from("tenant_memberships")
    .select(columns)
    .eq("user_id", userId)
    .eq("tenants.is_active", true)
    .order("is_default", { ascending: false })
    .order("created_at", { ascending: true })
    .limit(1);
  const result = await read(fields + ", affaire_role_policy");
  // During a rolling upgrade the computed field can still be absent. Only
  // that precise error permits the older query and separate policy RPC.
  const missingField = ["42703", "PGRST204"].includes(result.error?.code ?? "") &&
    result.error?.message.includes("affaire_role_policy");
  const { data, error } = missingField ? await read(fields) : result;
  const row = data?.[0] as unknown as
    | (ActiveTenantMembership & { tenants?: { name?: string | null } | null })
    | undefined;

  return {
    membership: row ?? null,
    tenantName: row?.tenants?.name?.trim() || null,
    error,
  };
}

export const readActiveTenantMembership = requestCache(loadActiveTenantMembership);

/**
 * Canonical strict boundary for authenticated tenant-scoped server workflows.
 */
async function loadAuthenticatedTenantContext(check: SessionCheck): Promise<AuthenticatedTenantContext> {
  const { supabase, user, error: userError } = await loadAuthenticatedUser(undefined, check);

  if (userError || !user) {
    throw unauthorized();
  }

  const { membership, tenantName, error: membershipError } =
    await (scopedSupabaseReadClient() ? loadActiveTenantMembership : readActiveTenantMembership)(supabase, user.id);

  if (membershipError) {
    throw mapSupabaseError(
      membershipError,
      "Impossible de charger le tenant courant."
    );
  }

  if (!membership?.tenant_id || !membership.role) {
    throw forbidden("Aucune entreprise active pour votre compte. Contactez votre administrateur.");
  }

  return {
    supabase,
    userId: user.id,
    tenantId: membership.tenant_id,
    tenantName,
    tenantRole: membership.role,
    isTenantAdmin: membership.role === "admin",
    membership,
  };
}

const readRequestTenantContext = requestCache(loadAuthenticatedTenantContext);
export function getAuthenticatedTenantContext() {
  return scopedSupabaseReadClient() ? loadAuthenticatedTenantContext("reuse-on-read") : readRequestTenantContext("reuse-on-read");
}

/*
 * Any method other than GET and HEAD always asks Auth. Rule for a GET (route handler
 * or page) that writes:
 * - a write through the service role (past RLS) asks Auth where it happens, with
 *   confirmSessionWithAuth() inside the helper that writes, so every caller is
 *   covered and a read that writes nothing costs no Auth call (the approval summary
 *   projection in approval-summary-server.ts);
 * - a GET route handler asks Auth, with one of the two helpers below, when it changes
 *   membership, roles, collaborators, keys, credentials or money, or queues work;
 * - it keeps the reused check when its only write is a status recomputed under RLS
 *   from rows the caller can read, such as the version-zero draft status refreshed
 *   by the estimate, changelog, export and version-zero reads: the caller's access
 *   token, which PostgREST accepts until it expires, already allows that write.
 */

/** The tenant boundary, with Auth asked on this call even in a GET request. */
export function getFreshAuthenticatedTenantContext() {
  return loadAuthenticatedTenantContext("fresh");
}

/**
 * Asks Auth now about this request's session, whatever its method, and throws 401
 * when Auth refuses it, so the caller cannot go on. Later checks in the same request
 * reuse this answer. For a GET route handler that writes through helpers which load
 * the tenant context themselves.
 */
export async function confirmSessionWithAuth(): Promise<User> {
  const { user, error } = await loadAuthenticatedUser(undefined, "fresh");
  if (error || !user) throw unauthorized();
  return user;
}

export { getAuthenticatedTenantContext as getAuthenticatedContext };

/**
 * Authenticated user and active tenant for the tenant settings routes (feature
 * flags, currency rates). Unlike getAuthenticatedTenantContext, a failed
 * membership read is a 400 and a user without tenant a 401.
 */
export async function getTenantSettingsActorContext() {
  const { supabase, user, error } = await readAuthenticatedUser();

  if (error || !user) {
    throw unauthorized();
  }

  const { membership, error: membershipError } =
    await readActiveTenantMembership(supabase, user.id);

  if (membershipError) {
    throw badRequest("Impossible de charger le tenant courant.");
  }

  const defaultTenantId = membership?.tenant_id ?? null;

  if (!defaultTenantId) {
    throw unauthorized();
  }

  return {
    supabase,
    userId: user.id,
    defaultTenantId,
  };
}

/** The user's membership of a given tenant (any role); 403 when there is none. */
export async function getTenantMembershipOrThrow(
  supabase: ServerSupabaseClient,
  tenantId: string,
  userId: string
): Promise<TenantMembershipRow> {
  const { data, error } = await supabase
    .from("tenant_memberships")
    .select("tenant_id, user_id, role")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, "Impossible de vérifier le tenant courant.");
  }

  if (!data) {
    throw forbidden("Aucun accès à ce tenant.");
  }

  return data as TenantMembershipRow;
}
