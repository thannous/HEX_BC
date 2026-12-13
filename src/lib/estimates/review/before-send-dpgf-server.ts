import "server-only";

import type { AffaireAccess } from "@/lib/affaires/access-server";
import { loadLatestDpgfMappingForImport } from "@/lib/estimates/linked-dpgf-read-server";
import { IMPORT_ROW_PROVENANCE_KEY, IMPORT_ROW_STRUCTURE_KEY } from "@/lib/imports/payload";
import { readAllRows } from "@/lib/supabase/read-all";
import { asRecord, toNonEmptyString } from "@/lib/value-guards";

/** One provenance hint per import for the selector. The selected import must still prove every row below. */
export async function reviewDpgfHead({ context: { tenantId, supabase }, project }: AffaireAccess, selected?: string) {
  const imports = await readAllRows(() => supabase.from("dpgf_imports")
    .select("id,filename,status,created_at,updated_at,row_count,sheet_first_row,dpgf_rows_raw(provenance:payload->_timax_provenance)", { count: "exact" })
    .eq("tenant_id", tenantId).eq("project_id", project.id).order("created_at", { ascending: false })
    .order("row_index", { referencedTable: "dpgf_rows_raw" }).limit(1, { referencedTable: "dpgf_rows_raw" }));
  if (imports.error) throw imports.error;
  const candidates = (imports.data ?? []).map(({ dpgf_rows_raw, ...row }) => ({
    ...row, documentId: toNonEmptyString(asRecord(dpgf_rows_raw[0]?.provenance)?.source_document_id),
  }));
  // Never query an arbitrary id received from the client or silently replace a missing choice.
  const source = selected ? candidates.find(c => c.id === selected) ?? null : candidates.length === 1 ? candidates[0] : null;
  const mapping = source && await loadLatestDpgfMappingForImport({ supabase, tenantId, importId: source.id });
  return { candidates, source, mapping };
}

type Head = Awaited<ReturnType<typeof reviewDpgfHead>>;
export async function reviewDpgfRows({ context: { tenantId, supabase } }: AffaireAccess, head: Head, document: string | null) {
  const { source, mapping } = head;
  if (!source || !mapping || source.status !== "completed" || mapping.status !== "validated" || !source.row_count) return null;
  const [raw, mapped] = await Promise.all([
    readAllRows(() => supabase.from("dpgf_rows_raw")
      .select("id,row_index,structure:payload->_timax_structure,provenance:payload->_timax_provenance", { count: "exact" })
      .eq("tenant_id", tenantId).eq("import_id", source.id).order("row_index")),
    readAllRows(() => supabase.from("dpgf_rows_mapped")
      .select("id,raw_row_id,designation:payload->mapped_row->designation,reference:payload->mapped_row->reference,unit:payload->mapped_row->unit,quantity:payload->mapped_row->quantity,flat_designation:payload->designation,flat_reference:payload->reference,flat_quantity:payload->quantity,flat_unit:payload->unit", { count: "exact" })
      .eq("tenant_id", tenantId).eq("import_id", source.id).eq("status", "mapped").gte("created_at", mapping.created_at)),
  ]);
  if (raw.error || mapped.error) throw raw.error ?? mapped.error;
  if (raw.data?.length !== source.row_count || mapped.data?.length !== source.row_count) return null;
  const byRaw = new Map(mapped.data.map(row => [row.raw_row_id, row]));
  if (byRaw.size !== raw.data.length) return null;
  const rows = [];
  for (const original of raw.data) {
    const row = byRaw.get(original.id);
    if (!row || toNonEmptyString(asRecord(original.provenance)?.source_document_id) !== document) return null;
    rows.push({ id: row.id, payload: { row_index: original.row_index,
      raw_row: { [IMPORT_ROW_STRUCTURE_KEY]: original.structure, [IMPORT_ROW_PROVENANCE_KEY]: original.provenance },
      mapped_row: { designation: row.designation ?? row.flat_designation, reference: row.reference ?? row.flat_reference,
        unit: row.unit ?? row.flat_unit, quantity: row.quantity ?? row.flat_quantity },
    } });
  }
  return rows;
}
