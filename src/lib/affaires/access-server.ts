import "server-only";

import { getAuthenticatedContext, type AuthenticatedTenantContext, type ServerSupabaseClient, type TenantRole } from "@/lib/auth/tenant-context";
import { forbidden, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { AFFAIRE_CUSTOMER_CONTACT_EMBED } from "@/lib/customers/repository";
import { requestMemo } from "@/lib/supabase/request-memo";

export type AffaireAccessMode = "read" | "write";

/**
 * What each role of the tenant may do on an affaire of the tenant it does not own. The owner of an
 * affaire reads and writes it whatever their role.
 */
const MODES_ON_ANY_AFFAIRE: Record<TenantRole, readonly AffaireAccessMode[]> = {
  admin: ["read", "write"],
  director: ["read"],
  engineer: [],
  viewer: [],
};

export const AFFAIRE_ACCESS_PROJECT_COLUMNS = "id, tenant_id, user_id, name, reference, client_name, is_archived";
// TI-768: the affaire's fiche client and interlocutor, read with it (the interlocutor by its composite key, in the
// member's active tenant like the affaire).
const AFFAIRE_ROW_COLUMNS = `${AFFAIRE_ACCESS_PROJECT_COLUMNS}, created_at, project_type, lot_name, submission_deadline_at, site_address, site_contacts, customer_id, customer_contact_id, ${AFFAIRE_CUSTOMER_CONTACT_EMBED}`;

export type AffaireAccessProject = {
  id: string;
  tenant_id: string;
  user_id: string;
  name: string;
  reference: string | null;
  client_name: string | null;
  lot_name?: string | null;
  is_archived: boolean;
};

export type AffaireAccess = {
  context: AuthenticatedTenantContext;
  project: AffaireAccessProject;
};

type Member = Pick<AuthenticatedTenantContext, "userId" | "tenantRole">;

/**
 * The affaire's row as the member's client reads it in their tenant, whatever its owner or archive state. Read once per
 * server request and client for every check of the affaire (the hub's, each access mode, the takeoff preparation's), each
 * applying its own rule to it: no write of a page render touches estimate_projects. A failed read (an error value) is
 * never held. Its columns: the access check's and the hub's (site address and contacts).
 */
export const readAffaireRow = requestMemo(
  async (supabase: ServerSupabaseClient, tenantId: string, projectId: string) => supabase
    .from("estimate_projects")
    .select(AFFAIRE_ROW_COLUMNS)
    .eq("id", projectId)
    .eq("tenant_id", tenantId)
    .maybeSingle(),
  { failed: (answer) => answer.error !== null }
);

/** The role rule alone: the caller still checks that the affaire is in the member's tenant and not archived. */
export function canAccessAffaire(member: Member, affaireOwnerId: string, mode: AffaireAccessMode): boolean {
  return affaireOwnerId === member.userId || MODES_ON_ANY_AFFAIRE[member.tenantRole].includes(mode);
}

/**
 * The same rule as a query filter over the affaires of the tenant: the owner the rows must have,
 * or null when the member's role reaches every affaire.
 */
export function affaireOwnerFilter(member: Member, mode: AffaireAccessMode): string | null {
  return MODES_ON_ANY_AFFAIRE[member.tenantRole].includes(mode) ? null : member.userId;
}

type AffaireAccessCheck = {
  context: AuthenticatedTenantContext;
  project: AffaireAccessProject | null;
  allowed: boolean;
};

async function checkAffaireAccess(projectId: string, mode: AffaireAccessMode): Promise<AffaireAccessCheck> {
  const context = await getAuthenticatedContext();
  const { data: project, error } = await readAffaireRow(context.supabase, context.tenantId, projectId);

  // A failed read rejects, so the request memo never holds it.
  if (error) throw mapSupabaseError(error, "Impossible de charger l'affaire.");
  return {
    context,
    project: project ?? null,
    allowed: Boolean(project && canAccessAffaire(context, project.user_id, mode)),
  };
}

// Per request and member, for one affaire and one mode only. Safe for the whole render: no write of a page render
// touches estimate_projects, so its tenant, owner and archive state cannot change between two checks.
const checkRequestAffaireAccess = requestMemo(checkAffaireAccess);

/**
 * The affaire, when the signed-in member may read or write it: it is in their active tenant, it is
 * not archived (404 otherwise) and their role or ownership allows the mode (403 otherwise). The
 * check is read once per server request for the same affaire and mode; each call words its refusal.
 */
export async function requireAffaireAccess(
  projectId: string,
  mode: AffaireAccessMode,
  options: {
    /** The register has always worded its own refusal. */
    forbiddenMessage?: string;
  } = {}
): Promise<AffaireAccess> {
  const { context, project, allowed } = await checkRequestAffaireAccess(projectId, mode);

  if (!project || project.is_archived) throw notFound("Affaire introuvable.");
  if (!allowed) {
    throw forbidden(options.forbiddenMessage ?? "Accès refusé à cette affaire.");
  }

  return { context, project };
}

/**
 * Whether the signed-in member may write this affaire's item list (admin or owner engineer on an active affaire),
 * sharing the request-memoized project lookup with other checks in the same render.
 */
export async function canWriteAffaireItemList(projectId: string): Promise<boolean> {
  try {
    const { context, project } = await checkRequestAffaireAccess(projectId, "write");
    return Boolean(
      project
        && !project.is_archived
        && (context.tenantRole === "admin" || (context.tenantRole === "engineer" && project.user_id === context.userId)),
    );
  } catch {
    return false;
  }
}
