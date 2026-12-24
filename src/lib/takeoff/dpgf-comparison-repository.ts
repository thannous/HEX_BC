import "server-only";

import { parseQuantity } from "@/lib/numeric-input/parsers";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { readAllRows } from "@/lib/supabase/read-all";
import { mapSupabaseError } from "@/lib/http/api-response";
import { TakeoffErrorCode, toTakeoffError } from "@/lib/takeoff/errors";
import type { AuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { ESTIMATE_DPGF_COMPARE_SELECT } from "@/lib/takeoff/estimate-line-read-contract";
import {
  normalizeTakeoffDpgfEstimateItemRow,
  normalizeTakeoffDpgfManualLinkRows,
  normalizeTakeoffDpgfMappedRows,
  resolveMappedRowPayload,
  extractDpgfMappedRowUnit,
  buildTakeoffDpgfReviewDecisionRecords,
  buildDpgfUnitByRowIndex,
  getCarriedOverVersionIds,
} from "@/lib/takeoff/dpgf-comparison-preparation";
import { selectColumns } from "@/lib/supabase/select-columns";

export const TAKEOFF_DPGF_LINKS_SELECT = selectColumns(
  "id",
  "tenant_id",
  "version_id",
  "takeoff_job_id",
  "estimate_item_id",
  "takeoff_item_id",
  "created_at",
  "updated_at",
  "linked_by",
);
export const TAKEOFF_DPGF_REVIEW_DECISIONS_SELECT = selectColumns(
  "id",
  "tenant_id",
  "version_id",
  "takeoff_job_id",
  "estimate_item_id",
  "review_reference",
  "line_label",
  "line_position",
  "source_file_name",
  "source_page",
  "carried_over_from_version_id",
  "carried_over_at",
  "decision",
  "reason",
  "decided_at",
  "quantity_snapshot",
  "updated_at",
  "decided_by",
);
export async function getEstimateVersionNumbersById(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  versionIds: string[];
}) {
  const uniqueVersionIds = [...new Set(input.versionIds)];
  if (uniqueVersionIds.length === 0) {
    return new Map<string, number>();
  }

  const { data, error } = await input.supabase
    .from("estimate_versions")
    .select("id, version_number")
    .eq("tenant_id", input.tenantId)
    .in("id", uniqueVersionIds);

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(
        error,
        "Impossible de charger les numéros de version des décisions DPGF."
      ),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  return new Map(
    ((data ?? []) as Array<{ id: string; version_number: number }>).map((row) => [
      row.id,
      row.version_number,
    ])
  );
}

export async function listTakeoffDpgfEstimateItems(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  versionId: string;
}) {
  // One access check per statement, not one per item: supabase/migrations/20261024130000_read_estimate_version_items.sql.
  // PostgREST orders a function's rows by the selected columns only: created_at is selected for the order.
  const { data, error } = await readAllRows(() => input.supabase
    .rpc("read_estimate_version_items",
      { p_tenant_id: input.tenantId, p_version_id: input.versionId }, { count: "exact", get: true })
    .select(`${ESTIMATE_DPGF_COMPARE_SELECT}, created_at`)
    .eq("item_type", "line")
    .order("position", { ascending: true })
    .order("created_at", { ascending: true })
    .order("id", { ascending: true }), { pageSize: 1000 });

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger les lignes DPGF de la version."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  return (data ?? []).map((row) => normalizeTakeoffDpgfEstimateItemRow(row));
}

/** Whether the version holds a DPGF line: the same two columns as `isDpgfTargetLine`, which the apply screen reads. */
export async function hasTakeoffDpgfTargetLines(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  versionId: string;
}) {
  const { data, error } = await input.supabase
    .from("estimate_items")
    .select("id")
    .eq("tenant_id", input.tenantId)
    .eq("version_id", input.versionId)
    .eq("item_type", "line")
    .eq("source_provider", "dpgf")
    .limit(1)
    .maybeSingle();

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(
        error,
        "Impossible de vérifier la présence de lignes DPGF avant application."
      ),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  return data !== null;
}

export async function listTakeoffDpgfManualLinks(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  versionId: string;
  jobId: string;
}) {
  const { data, error } = await readAllRows(() => input.supabase
    .from("takeoff_dpgf_links")
    .select(TAKEOFF_DPGF_LINKS_SELECT, { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .eq("version_id", input.versionId)
    .eq("takeoff_job_id", input.jobId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true }));

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger les liens manuels DPGF."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
        jobId: input.jobId,
      }
    );
  }

  return normalizeTakeoffDpgfManualLinkRows((data ?? []) as unknown[]);
}

export async function listTakeoffDpgfReviewDecisions(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  versionId: string;
  jobId: string;
}) {
  const { data, error } = await readAllRows(() => input.supabase
    .from("takeoff_dpgf_review_decisions")
    .select(TAKEOFF_DPGF_REVIEW_DECISIONS_SELECT, { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .eq("version_id", input.versionId)
    .eq("takeoff_job_id", input.jobId)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false }));

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger les décisions DPGF."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
        jobId: input.jobId,
      }
    );
  }

  const rows = (data ?? []) as unknown[];
  const carriedOverVersionNumberById = await getEstimateVersionNumbersById({
    supabase: input.supabase,
    tenantId: input.tenantId,
    versionIds: getCarriedOverVersionIds(rows),
  });

  return buildTakeoffDpgfReviewDecisionRecords({
    rows,
    carriedOverVersionNumberById,
  });
}

export async function readDpgfMappedFacts(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  projectId: string;
  mappedIds: string[];
}) {
  const facts = new Map<string, { quantity: number | null; unit: string | null }>();
  const { data, error } = await selectInChunks([...new Set(input.mappedIds)], ids =>
    input.supabase.from("dpgf_rows_mapped")
      // Keep the project filter on the inner join without sending its id once per row.
      .select("id, payload, dpgf_imports!inner()")
      .eq("tenant_id", input.tenantId)
      .eq("dpgf_imports.project_id", input.projectId)
      .in("id", ids)
  );
  if (error) throw mapSupabaseError(error, "Impossible de vérifier les quantités source du DPGF.");
  for (const row of normalizeTakeoffDpgfMappedRows(data)) {
    facts.set(row.id, { quantity: parseQuantity(resolveMappedRowPayload(row.payload).quantity),
      unit: extractDpgfMappedRowUnit(row.payload) });
  }
  return facts;
}

export async function resolveDpgfUnitByRowIndex(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  projectId: string;
  sourceFileName: string | null;
}) {
  let importQuery = input.supabase
    .from("dpgf_imports")
    .select("id")
    .eq("tenant_id", input.tenantId)
    .eq("project_id", input.projectId);

  if (input.sourceFileName) {
    importQuery = importQuery.eq("filename", input.sourceFileName);
  }

  const { data: importData, error: importError } = await importQuery
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (importError) {
    throw toTakeoffError(
      mapSupabaseError(importError, "Impossible de résoudre l'import DPGF source."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  const importRow = (importData ?? null) as { id: string } | null;

  if (!importRow || typeof importRow.id !== "string") {
    return new Map<number, string | null>();
  }

  const { data, error } = await readAllRows(() => input.supabase
    .from("dpgf_rows_mapped")
    .select("id, payload", { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .eq("import_id", importRow.id)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true }));

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger les lignes DPGF mappées."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  const rows = normalizeTakeoffDpgfMappedRows((data ?? []) as unknown[]);
  return buildDpgfUnitByRowIndex(rows);
}
