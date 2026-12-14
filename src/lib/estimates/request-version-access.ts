import { requestCache } from "@/lib/http/route-request-scope";

import type { EmbeddedApprovalProjectAccess, VersionAccessRow } from "@/lib/estimates/approval-types";
import { APPROVAL_VERSION_ACCESS } from "@/lib/estimates/approval-version-access";
import { getAuthenticatedContext, getEditorVersionAccessOrThrow, getVersionAccessOrThrow } from "@/lib/estimates/server-context";
import { requestMemo } from "@/lib/supabase/request-memo";

/**
 * Version access read once per server request, one memo per column list. A page render can write the version (the
 * approval projection, approval-summary-server.ts), so each memo is keyed on how many times this request wrote it: a
 * row read before a write is never served after it, whatever order the page calls its readers in.
 */

// Per request and version. Only an object: nothing outlives the request.
const versionWrites = requestCache((versionId: string): { count: number } => {
  void versionId;
  return { count: 0 };
});

/** Called by every write of the version during a render: later reads of it in the request read it again. */
export function recordVersionWrite(versionId: string) {
  versionWrites(versionId).count += 1;
}

async function loadApprovalVersionAccess(versionId: string, writes: number) {
  const context = await getAuthenticatedContext();
  return getVersionAccessOrThrow<VersionAccessRow, EmbeddedApprovalProjectAccess>(
    context.supabase, versionId, context, { ...APPROVAL_VERSION_ACCESS, afterWrite: writes > 0 }
  );
}

const readRequestApprovalVersionAccess = requestMemo(loadApprovalVersionAccess);

/** The version with the approval columns (approval summary, decision journal). */
export function readApprovalVersionAccess(versionId: string) {
  return readRequestApprovalVersionAccess(versionId, versionWrites(versionId).count);
}

async function loadEditorVersionAccess(versionId: string, writes: number) {
  const context = await getAuthenticatedContext();
  return getEditorVersionAccessOrThrow(context.supabase, versionId, context, writes > 0);
}

const readRequestEditorVersionAccess = requestMemo(loadEditorVersionAccess);

/** The version with the editor's columns and rule (send gating, order readiness). */
export function readEditorVersionAccess(versionId: string) {
  return readRequestEditorVersionAccess(versionId, versionWrites(versionId).count);
}
