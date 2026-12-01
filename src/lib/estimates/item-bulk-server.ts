import { resolveCalcEngineVersion } from "@/lib/estimates/calc-engine-version";
import { conflict, mapSupabaseError } from "@/lib/http/api-response";
import { parseBulkUpdateCountDetails, prepareEstimateBulkItems } from "@/lib/estimates/item-bulk-plan";
import {
  ensureProductIsValid,
  ensureSupplierPriceIsValid,
  fetchEstimateVersionToken,
  resolveEstimateItemAidRegex,
} from "@/lib/estimates/item-write-context";
import type { BulkUpdateEstimateItemsInput, BulkUpdateEstimateVersionPatchInput } from "@/lib/estimates/schemas";
import {
  assertDraftLockOwnedByCurrentUser,
  assertDraftStatus,
  getAuthenticatedContext,
  getVersionAccessOrThrow,
} from "@/lib/estimates/server-context";
import { assertVersionConcurrencyToken } from "@/lib/estimates/version-concurrency";
import type { EstimateTotals } from "@/lib/estimates/version-totals-invariant";
import { assertEstimateTotalsInvariantForPatch } from "@/lib/estimates/version-totals-invariant-server";
import type { Json } from "@/types/database";

const STALE_BULK_UPDATE_ERROR_MESSAGE = "STALE_BULK_UPDATE_ITEMS";

export async function bulkUpdateEstimateItems(
  versionId: string,
  input: BulkUpdateEstimateItemsInput,
  concurrencyToken?: string,
  versionPatch?: BulkUpdateEstimateVersionPatchInput
) {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId, userId } = context;
  const { version } = await getVersionAccessOrThrow(supabase, versionId, context);

  assertDraftStatus(version.status);
  await assertDraftLockOwnedByCurrentUser({
    supabase,
    tenantId,
    versionId,
    userId,
  });
  assertVersionConcurrencyToken(version.updated_at, concurrencyToken);

  // Nothing to write: the checks above are the whole call (the takeoff apply uses it
  // as its lock check), so it answers before resolving the engine, v3 included.
  if (input.length === 0 && !versionPatch) {
    return {
      updated_count: 0,
      version: {
        id: version.id,
        updated_at: version.updated_at,
        content_revision: version.content_revision,
      },
    };
  }

  resolveCalcEngineVersion(version);
  if (versionPatch) {
    const persistedTotals: EstimateTotals = {
      total_ht_cents: version.total_ht_cents ?? null,
      total_tax_cents: version.total_tax_cents ?? null,
      total_ttc_cents: version.total_ttc_cents ?? null,
    };

    await assertEstimateTotalsInvariantForPatch({
      supabase,
      tenantId,
      versionId,
      userId,
      persistedTotals,
      patch: versionPatch,
    });
  }

  const requestedUpdates = input.map((item) => ({ ...item }));
  const aidRegex = await resolveEstimateItemAidRegex({ tenantId, supabase });
  const { updatesPayload, productIdsToValidate, supplierPriceIdsToValidate } =
    prepareEstimateBulkItems(requestedUpdates, aidRegex);

  await Promise.all(
    [
      ...Array.from(productIdsToValidate).map((productId) =>
        ensureProductIsValid(supabase, productId, context)
      ),
      ...Array.from(supplierPriceIdsToValidate).map((supplierPriceId) =>
        ensureSupplierPriceIsValid(supabase, supplierPriceId, context)
      ),
    ]
  );

  const { data: rpcUpdatedCount, error: bulkUpdateError } = await supabase.rpc(
    "bulk_update_estimate_items",
    {
      target_version_id: versionId,
      item_updates: updatesPayload as Json,
      version_patch: versionPatch ?? null,
      expected_version_updated_at: version.updated_at,
    }
  );

  if (bulkUpdateError) {
    if (
      bulkUpdateError.code === "P0001" &&
      bulkUpdateError.message === STALE_BULK_UPDATE_ERROR_MESSAGE
    ) {
      const parsedDetails = parseBulkUpdateCountDetails(bulkUpdateError.details);
      throw conflict(
        "La liste de mise à jour est obsolete.",
        parsedDetails ?? {
          expected_count: input.length,
        }
      );
    }

    throw mapSupabaseError(
      bulkUpdateError,
      "Impossible de mettre à jour les lignes."
    );
  }

  return {
    updated_count: rpcUpdatedCount ?? 0,
    version: await fetchEstimateVersionToken({ supabase, tenantId, versionId }),
  };
}
