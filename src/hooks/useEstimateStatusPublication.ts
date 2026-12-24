"use client";

import { useCallback } from "react";

import type { EstimateEditorDocument, EstimateEditorDocumentScopeToken } from "@/lib/estimates/editor-document-state";
import { resolveEditorEngineContext } from "@/lib/estimates/editor-engine";
import type { EstimateVersionRow } from "@/lib/estimates/editor-items";
import { resolveEstimateActionError } from "@/lib/estimates/editor-presentation";

/**
 * Publishes a confirmed status change to the open editor. Issuing an engine 3 draft freezes the amounts of its lines on
 * the server: they are read before the version is shown as issued. If that read fails, the amounts are unavailable
 * rather than those of an earlier snapshot.
 */
export function useEstimateStatusPublication({ document, scope, rereadDocument, reportError }: {
  document: EstimateEditorDocument;
  scope: EstimateEditorDocumentScopeToken;
  /** Reads the version and its lines again into the document; rejects when the read fails. */
  rereadDocument: () => Promise<void>;
  reportError: (message: string) => void;
}) {
  return useCallback(async (updated: EstimateVersionRow) => {
    const current = document.getSnapshot().version;
    const issuesV3 = resolveEditorEngineContext(current).isV3 && current?.status === "draft" && updated.status !== "draft";
    if (issuesV3) {
      try {
        await rereadDocument();
        return;
      } catch (error) {
        if (!document.isCurrent(scope)) return;
        reportError(resolveEstimateActionError(error instanceof Error ? error.message : "Impossible de charger les lignes."));
      }
    }
    document.setConfirmedVersion((previous) =>
      previous?.id === updated.id
        ? {
            ...previous,
            status: updated.status,
            updated_at: updated.updated_at,
            seal_hash: updated.seal_hash ?? previous.seal_hash,
            ...(issuesV3 ? { calc_snapshot_context: null } : {}),
          }
        : previous, scope);
  }, [document, reportError, rereadDocument, scope]);
}
