import { cache } from "react";

import type { EmbeddedApprovalProjectAccess, VersionAccessRow } from "@/lib/estimates/approval-types";
import { APPROVAL_VERSION_ACCESS } from "@/lib/estimates/approval-version-access";
import { getAuthenticatedContext, getVersionAccessOrThrow } from "@/lib/estimates/server-context";
import { scopedSupabaseReadClient } from "@/lib/supabase/read-scope";

/**
 * Version access read once per server request, each memo for one column list and one side of the approval
 * projection write (approval-summary-server.ts: it updates estimate_versions while a page renders). A memo never
 * serves a row read before that write to a reader after it; a background read under its own client is never shared.
 */

async function loadApprovalVersionAccess(versionId: string) {
  const context = await getAuthenticatedContext();
  return getVersionAccessOrThrow<VersionAccessRow, EmbeddedApprovalProjectAccess>(
    context.supabase, versionId, context, APPROVAL_VERSION_ACCESS
  );
}

// Before the write: its only readers are the approval summary (itself read once per request, so the row it projects
// from is never read again after its own write) and the decision journal, which keeps only the access outcome.
const readRequestApprovalVersionAccess = cache(loadApprovalVersionAccess);

/** The version with the approval columns, for the approval summary and the decision journal only. */
export function readApprovalVersionAccess(versionId: string) {
  return (scopedSupabaseReadClient() ? loadApprovalVersionAccess : readRequestApprovalVersionAccess)(versionId);
}

async function loadEditorVersionAccess(versionId: string) {
  const context = await getAuthenticatedContext();
  return getVersionAccessOrThrow(context.supabase, versionId, context);
}

// After the write: its only readers are the send gating and the order readiness, which the affaire page starts once
// the approval summary has settled; their own path writes no estimate_versions row (the V0 refresh writes its drafts).
const readRequestEditorVersionAccess = cache(loadEditorVersionAccess);

/** The version with the editor's columns and rule, for the send gating and the order readiness only. */
export function readEditorVersionAccess(versionId: string) {
  return (scopedSupabaseReadClient() ? loadEditorVersionAccess : readRequestEditorVersionAccess)(versionId);
}
