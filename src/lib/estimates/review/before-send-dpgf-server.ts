import "server-only";

import type { AffaireAccess } from "@/lib/affaires/access-server";
import { loadLatestDpgfMappingForImport } from "@/lib/estimates/linked-dpgf-read-server";
import { IMPORT_ROW_PROVENANCE_KEY, IMPORT_ROW_STRUCTURE_KEY } from "@/lib/imports/payload";
import { readAllRows } from "@/lib/supabase/read-all";
import { asRecord, toNonEmptyString } from "@/lib/value-guards";

/** Member reads only. An ambiguous deposit, a half-written batch, an earlier mapping or an orphan is not a price basis. */
export async function reviewDpgfHead({ context: { tenantId, supabase }, project }: AffaireAccess) {
  const imports = await supabase.from("dpgf_imports")
    .select("id,filename,status,created_at,row_count,sheet_first_row").eq("tenant_id", tenantId)
    .eq("project_id", project.id).order("id").limit(2);
  if (imports.error) throw imports.error;
  const source = imports.data.length === 1 ? imports.data[0] : null;
  const mapping = source && await loadLatestDpgfMappingForImport({ supabase, tenantId, importId: source.id });
  return { source, mapping, ambiguous: imports.data.length > 1 };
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
