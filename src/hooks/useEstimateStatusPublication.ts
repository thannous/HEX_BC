"use client";

import { useCallback } from "react";

import type { EstimateEditorDocument, EstimateEditorDocumentScopeToken } from "@/lib/estimates/editor-document-state";
import { resolveEditorEngineContext } from "@/lib/estimates/editor-engine";
import type { EstimateVersionRow } from "@/lib/estimates/editor-items";
import { isOlderEstimateVersionToken } from "@/lib/estimates/version-token";

const AMOUNTS_NOT_READ_MESSAGE = "Le devis est envoyé, mais ses montants n’ont pas pu être relus. Rechargez la page.";

/**
 * Publishes a confirmed status change to the open editor. Issuing an engine 3 draft freezes the amounts of its lines on
 * the server: they are read before the version is shown as issued, with one retry. If they still cannot be read, the
 * amounts are unavailable rather than those of an earlier snapshot.
 */
export function useEstimateStatusPublication({ document, scope, rereadDocument, reportError }: {
  document: EstimateEditorDocument;
  scope: EstimateEditorDocumentScopeToken;
  /** Reads the version and its lines again into the document; rejects when the read fails. */
  rereadDocument: () => Promise<void>;
  reportError: (message: string) => void;
}) {
  return useCallback(async (updated: EstimateVersionRow) => {
    const readsIssuedVersion = async () => {
      try {
        await rereadDocument();
      } catch {
        return false;
      }
      const reread = document.getSnapshot().version;
      // A read answered from before the issue, or set aside by the document, does not hold the frozen amounts.
      return reread != null && reread.status !== "draft" && !isOlderEstimateVersionToken(reread.updated_at, updated.updated_at);
    };
    const current = document.getSnapshot().version;
    const issuesV3 = resolveEditorEngineContext(current).isV3 && current?.status === "draft" && updated.status !== "draft";
    if (issuesV3) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const isRead = await readsIssuedVersion();
        if (isRead || !document.isCurrent(scope)) return;
      }
      reportError(AMOUNTS_NOT_READ_MESSAGE);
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
