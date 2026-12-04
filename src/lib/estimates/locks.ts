import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

import {
  getAuthenticatedTenantContext as getAuthenticatedContext,
} from "@/lib/auth/tenant-context";
import type { Database } from "@/types/database";

import {
  conflict,
  forbidden,
  mapSupabaseError,
  notFound,
} from "@/lib/http/api-response";
import { resolveEmbeddedOne } from "@/lib/supabase/embedded";
import {
  assertDraftStatus,
  canAccessOwnerResource,
  getVersionAccessOrThrow,
  isTenantAdmin,
} from "./server-context";

type Supabase = SupabaseClient<Database>;
type TenantRole = Database["public"]["Enums"]["tenant_role"];
type DraftLockRow = Database["public"]["Tables"]["draft_locks"]["Row"] & {
  session_id: string;
};
type DraftLockInsert = Database["public"]["Tables"]["draft_locks"]["Insert"] & {
  session_id: string;
};
type VersionAccessRow = Pick<Database["public"]["Tables"]["estimate_versions"]["Row"], "status">;
type VersionWithLockRow = VersionAccessRow & {
  draft_locks: DraftLockRow | DraftLockRow[] | null;
};
type RenewedLockVersion = Pick<
  Database["public"]["Tables"]["estimate_versions"]["Row"],
  "status" | "tenant_id"
> & {
  estimate_projects:
    | Pick<Database["public"]["Tables"]["estimate_projects"]["Row"], "tenant_id" | "user_id">
    | Pick<Database["public"]["Tables"]["estimate_projects"]["Row"], "tenant_id" | "user_id">[]
    | null;
};
type RenewedLockRow = DraftLockRow & {
  estimate_versions: RenewedLockVersion | RenewedLockVersion[] | null;
};
type ProfileOwnerRow = Pick<
  Database["public"]["Tables"]["profiles"]["Row"],
  "id" | "full_name" | "work_email"
>;

type AuthenticatedContext = {
  supabase: Supabase;
  userId: string;
  tenantId: string;
  tenantRole: TenantRole;
};

const DRAFT_LOCK_TTL_SECONDS = 120;
/**
 * The acquire pre-check reads expires_at with this server's clock, the cleanup with the database's
 * now() (a PostgREST filter cannot name it). A lease closer to its expiry than this margin is left to
 * the cleanup and the insert, so clock skew up to the margin never reports an expired lease as held.
 * A live owner renews 80 s or more before expiry, so this only adds requests in a failing lease's end.
 */
const PLAINLY_HELD_MARGIN_MS = 30 * 1000;
const DRAFT_LOCK_COLUMNS =
  "id, version_id, user_id, session_id, tenant_id, locked_at, expires_at, created_at";

type LockOwner = {
  id: string;
  full_name: string | null;
  work_email: string | null;
};

export type DraftLock = {
  id: string;
  version_id: string;
  tenant_id: string;
  user_id: string;
  session_id: string;
  locked_at: string;
  expires_at: string;
  is_current_user: boolean;
  is_current_session: boolean;
  is_expired: boolean;
  owner: LockOwner | null;
};

export type AcquireDraftLockResult = {
  lock: DraftLock;
};

export type RenewDraftLockResult = {
  lock: DraftLock;
};

export type ReleaseDraftLockResult = {
  released: boolean;
  lock: DraftLock | null;
};

function toLockExpiryIsoDate() {
  return new Date(Date.now() + DRAFT_LOCK_TTL_SECONDS * 1000).toISOString();
}

function isExpiredLock(expiresAt: string) {
  const expiresTimestamp = Date.parse(expiresAt);
  if (!Number.isFinite(expiresTimestamp)) return false;
  return expiresTimestamp <= Date.now();
}

function isPlainlyHeld(expiresAt: string) {
  const expiresTimestamp = Date.parse(expiresAt);
  return Number.isFinite(expiresTimestamp) && expiresTimestamp > Date.now() + PLAINLY_HELD_MARGIN_MS;
}

function isUniqueLockError(error: PostgrestError) {
  const normalizedMessage = (error.message ?? "").toLowerCase();
  return (
    error.code === "23505" ||
    normalizedMessage.includes("duplicate key") ||
    normalizedMessage.includes("unique")
  );
}

async function assertVersionAccessOrThrow(
  context: AuthenticatedContext,
  versionId: string,
  options: {
    requireDraft: boolean;
  }
) {
  const { version } = await getVersionAccessOrThrow<VersionAccessRow>(
    context.supabase,
    versionId,
    context,
    { mode: "owner_or_admin", versionColumns: "status" }
  );

  if (options.requireDraft) {
    assertDraftStatus(version.status);
  }
}

async function cleanupExpiredLocks(context: AuthenticatedContext) {
  const { error } = await context.supabase.rpc("cleanup_expired_draft_locks", {
    target_tenant_id: context.tenantId,
  });

  if (error) {
    throw mapSupabaseError(error, "Impossible de nettoyer les verrous expires.");
  }
}

async function getLockRowByVersionId(input: {
  supabase: Supabase;
  tenantId: string;
  versionId: string;
}) {
  const { data, error } = await input.supabase
    .from("draft_locks")
    .select(DRAFT_LOCK_COLUMNS)
    .eq("version_id", input.versionId)
    .eq("tenant_id", input.tenantId)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger le verrou de brouillon.");
  }

  return data as DraftLockRow | null;
}

async function getLockOwnerById(supabase: Supabase, userId: string) {
  const { data, error } = await supabase
    .from("profiles")
    .select("id, full_name, work_email")
    .eq("id", userId)
    .maybeSingle();

  if (error || !data) {
    return null;
  }

  return data as ProfileOwnerRow;
}

async function toDraftLock(input: {
  supabase: Supabase;
  row: DraftLockRow;
  currentUserId: string;
  currentSessionId?: string | null;
  /** False when the caller renewed its own lease: it already knows who holds it. */
  lookupOwner?: boolean;
}): Promise<DraftLock> {
  const owner =
    input.lookupOwner === false
      ? null
      : await getLockOwnerById(input.supabase, input.row.user_id);

  return {
    id: input.row.id,
    version_id: input.row.version_id,
    tenant_id: input.row.tenant_id,
    user_id: input.row.user_id,
    session_id: input.row.session_id,
    locked_at: input.row.locked_at,
    expires_at: input.row.expires_at,
    is_current_user: input.row.user_id === input.currentUserId,
    is_current_session: input.row.session_id === input.currentSessionId,
    is_expired: isExpiredLock(input.row.expires_at),
    owner: owner
      ? {
          id: owner.id,
          full_name: owner.full_name,
          work_email: owner.work_email,
        }
      : null,
  };
}

async function getDraftLockInfoInternal(input: {
  context: AuthenticatedContext;
  versionId: string;
  sessionId?: string | null;
}) {
  const lockRow = await getLockRowByVersionId({
    supabase: input.context.supabase,
    tenantId: input.context.tenantId,
    versionId: input.versionId,
  });

  if (!lockRow) {
    return null;
  }

  return toDraftLock({
    supabase: input.context.supabase,
    row: lockRow,
    currentUserId: input.context.userId,
    currentSessionId: input.sessionId,
  });
}

function lockHeldElsewhere(existingLock: DraftLock) {
  const message = existingLock.is_current_user
    ? "Cette version est déjà verrouillée dans une autre page d'édition."
    : "Cette version est déjà verrouillée par un autre utilisateur.";
  return conflict(message, { lock: existingLock });
}

/**
 * The same refusals as getVersionAccessOrThrow (owner_or_admin) and assertDraftStatus, read from the
 * version embedded in the renewed lock row instead of a separate request.
 */
function assertRenewedLockVersion(context: AuthenticatedContext, row: RenewedLockRow) {
  const version = resolveEmbeddedOne(row.estimate_versions);
  const project = resolveEmbeddedOne(version?.estimate_projects ?? null);
  if (
    !version ||
    !project ||
    version.tenant_id !== context.tenantId ||
    project.tenant_id !== context.tenantId ||
    !canAccessOwnerResource({ context, resourceUserId: project.user_id })
  ) {
    throw notFound("Version de chiffrage introuvable.");
  }
  assertDraftStatus(version.status);
}

async function renewLockInternal(
  context: AuthenticatedContext,
  versionId: string,
  options: {
    sessionId: string;
    force: boolean;
  }
): Promise<RenewDraftLockResult> {
  if (options.force && !isTenantAdmin(context.tenantRole)) {
    throw forbidden("Seuls les admins peuvent forcer le verrou de brouillon.");
  }

  if (options.force) {
    await assertVersionAccessOrThrow(context, versionId, { requireDraft: true });
    const { data, error } = await context.supabase.rpc(
      "takeover_estimate_draft_lock",
      {
        p_version_id: versionId,
        p_session_id: options.sessionId,
      }
    );

    if (error) {
      if (error.message === "DRAFT_LOCK_SESSION_RETIRED") throw retiredSessionConflict();
      throw mapSupabaseError(
        error,
        "Impossible de reprendre le verrou de brouillon."
      );
    }

    const takeoverData = Array.isArray(data) ? data[0] : data;
    const lockRow = takeoverData as DraftLockRow | null;
    if (!lockRow) {
      throw notFound("Aucun verrou actif pour cette version.");
    }

    return {
      lock: await toDraftLock({
        supabase: context.supabase,
        row: lockRow,
        currentUserId: context.userId,
        currentSessionId: options.sessionId,
      }),
    };
  }

  // The heartbeat: one request renews this page's own lease and reads its version for the access
  // and draft checks. A refused renewal has still pushed back this page's own expiry (only its own
  // row matches); the page stops renewing on that refusal, so the lease lapses one TTL later.
  // PostgREST cannot filter an UPDATE on an embedded table: writing nothing on a refusal would
  // need an SQL function whose UPDATE ... FROM estimate_versions requires status = 'draft'.
  const { data, error } = await context.supabase
    .from("draft_locks")
    .update({
      expires_at: toLockExpiryIsoDate(),
    })
    .eq("version_id", versionId)
    .eq("tenant_id", context.tenantId)
    .eq("user_id", context.userId)
    .eq("session_id", options.sessionId)
    .select(
      `${DRAFT_LOCK_COLUMNS}, estimate_versions(status, tenant_id, estimate_projects(tenant_id, user_id))`
    )
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, "Impossible de renouveler le verrou de brouillon.");
  }

  const renewedRow = data as RenewedLockRow | null;

  if (renewedRow) {
    assertRenewedLockVersion(context, renewedRow);
    return {
      lock: await toDraftLock({
        supabase: context.supabase,
        row: renewedRow,
        currentUserId: context.userId,
        currentSessionId: options.sessionId,
        lookupOwner: false,
      }),
    };
  }

  // Nothing renewed: the same refusals, in the same order, as before the renewal.
  await assertVersionAccessOrThrow(context, versionId, { requireDraft: true });

  const existingLock = await getDraftLockInfoInternal({
    context,
    versionId,
    sessionId: options.sessionId,
  });

  if (existingLock) {
    throw lockHeldElsewhere(existingLock);
  }

  throw notFound("Aucun verrou actif pour cette version.");
}

async function deleteSessionLock(
  context: AuthenticatedContext, versionId: string, options: { sessionId: string; force: boolean; retire: boolean }
) {
  if (options.retire && !options.force) {
    const result = await context.supabase.rpc("retire_estimate_draft_lock_session", {
      p_version_id: versionId, p_session_id: options.sessionId,
    }).maybeSingle();
    // During an application-first rollout the older schema can only release the existing lease.
    if (result.error?.code !== "PGRST202") return result;
  }
  let query = context.supabase
    .from("draft_locks")
    .delete()
    .eq("version_id", versionId)
    .eq("tenant_id", context.tenantId);

  if (!options.force) {
    query = query
      .eq("user_id", context.userId)
      .eq("session_id", options.sessionId);
  }

  return query
    .select(DRAFT_LOCK_COLUMNS)
    .maybeSingle();
}

async function releaseLockInternal(
  context: AuthenticatedContext,
  versionId: string,
  options: {
    sessionId: string;
    force: boolean;
    retire: boolean;
  }
): Promise<ReleaseDraftLockResult> {
  if (options.force && !isTenantAdmin(context.tenantRole)) {
    throw forbidden("Seuls les administrateurs peuvent forcer le déverrouillage.");
  }

  await assertVersionAccessOrThrow(context, versionId, { requireDraft: false });

  const { data, error } = await deleteSessionLock(context, versionId, options);

  if (error) {
    throw mapSupabaseError(error, "Impossible de libérer le verrou de brouillon.");
  }

  const lockRow = data as DraftLockRow | null;

  if (lockRow) {
    const lock = await toDraftLock({
      supabase: context.supabase,
      row: lockRow,
      currentUserId: context.userId,
      currentSessionId: options.sessionId,
    });

    return {
      released: true,
      lock,
    };
  }

  const existingLock = await getDraftLockInfoInternal({
    context,
    versionId,
    sessionId: options.sessionId,
  });

  if (existingLock && !options.force) {
    const message = existingLock.is_current_user
      ? "Cette version est déjà verrouillée dans une autre page d'édition."
      : "Cette version est déjà verrouillée par un autre utilisateur.";
    throw conflict(message, {
      lock: existingLock,
    });
  }

  return {
    released: false,
    lock: existingLock,
  };
}

function retiredSessionConflict() {
  return conflict("Cette page d’édition a libéré son verrou.", undefined, "DRAFT_LOCK_SESSION_RETIRED");
}

export async function acquireLock(
  versionId: string,
  sessionId: string
): Promise<AcquireDraftLockResult> {
  const context = await getAuthenticatedContext();

  // A page waiting for another holder retries while it waits: the version read that checks
  // access also returns the current lock, so a plainly held lock is refused without the cleanup
  // and the insert. Only a refusal is decided here; the insert below stays the sole way to hold it.
  const { version } = await getVersionAccessOrThrow<VersionWithLockRow>(
    context.supabase,
    versionId,
    context,
    { mode: "owner_or_admin", versionColumns: `status, draft_locks(${DRAFT_LOCK_COLUMNS})` }
  );
  assertDraftStatus(version.status);

  const currentLockRow = resolveEmbeddedOne(version.draft_locks);
  if (
    currentLockRow &&
    isPlainlyHeld(currentLockRow.expires_at) &&
    !(currentLockRow.user_id === context.userId && currentLockRow.session_id === sessionId)
  ) {
    throw lockHeldElsewhere(
      await toDraftLock({
        supabase: context.supabase,
        row: currentLockRow,
        currentUserId: context.userId,
        currentSessionId: sessionId,
      })
    );
  }

  await cleanupExpiredLocks(context);

  const payload: DraftLockInsert = {
    version_id: versionId,
    user_id: context.userId,
    session_id: sessionId,
    tenant_id: context.tenantId,
    expires_at: toLockExpiryIsoDate(),
  };

  const { data, error } = await context.supabase
    .from("draft_locks")
    .insert(payload)
    .select(DRAFT_LOCK_COLUMNS)
    .single();

  if (data && !error) {
    const lock = await toDraftLock({
      supabase: context.supabase,
      row: data as DraftLockRow,
      currentUserId: context.userId,
      currentSessionId: sessionId,
    });

    return {
      lock,
    };
  }

  if (error?.message === "DRAFT_LOCK_SESSION_RETIRED") throw retiredSessionConflict();

  if (error && isUniqueLockError(error)) {
    const existingLock = await getDraftLockInfoInternal({
      context,
      versionId,
      sessionId,
    });

    if (existingLock?.is_current_user && existingLock.is_current_session) {
      return renewLockInternal(context, versionId, {
        sessionId,
        force: false,
      });
    }

    const message = existingLock?.is_current_user
      ? "Cette version est déjà verrouillée dans une autre page d'édition."
      : "Cette version est déjà verrouillée par un autre utilisateur.";
    throw conflict(
      message,
      existingLock
        ? {
            lock: existingLock,
          }
        : undefined
    );
  }

  if (error) {
    throw mapSupabaseError(error, "Impossible d'acquérir le verrou de brouillon.");
  }

  throw notFound("Version de chiffrage introuvable.");
}

export async function renewLock(
  versionId: string,
  sessionId: string,
  options?: {
    force?: boolean;
  }
): Promise<RenewDraftLockResult> {
  const context = await getAuthenticatedContext();
  return renewLockInternal(context, versionId, {
    sessionId,
    force: options?.force === true,
  });
}

export async function releaseLock(
  versionId: string,
  sessionId: string,
  options?: {
    force?: boolean;
    retire?: boolean;
  }
): Promise<ReleaseDraftLockResult> {
  const context = await getAuthenticatedContext();
  return releaseLockInternal(context, versionId, {
    sessionId,
    force: options?.force === true,
    retire: options?.retire === true,
  });
}
