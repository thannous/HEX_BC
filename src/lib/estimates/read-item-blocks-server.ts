import type { SupabaseClient } from "@supabase/supabase-js";

import { ESTIMATE_LINE_NATURES } from "@/lib/estimates/line-nature";
import { ESTIMATE_LINE_PRICING_STATUSES } from "@/lib/units/normalize";
import { internalError, mapSupabaseError } from "@/lib/http/api-response";
import { isRecord, UUID_PATTERN } from "@/lib/value-guards";
import type { Database } from "@/types/database";

type Item = Database["public"]["Functions"]["read_estimate_version_items"]["Returns"][number];
type Scope = { supabase: SupabaseClient<Database>; tenantId: string; versionId: string };
type ColumnKind = "string" | "number" | "boolean" | "string?" | "number?" | "boolean?" | "json";

// Same keys and order as a row from read_estimate_version_items. A future SQL
// column must be accounted for before a packed result can replace a full row.
const fields = {
  id: "string", created_at: "string", updated_at: "string", version_id: "string", parent_id: "string?",
  item_type: "string", position: "number", title: "string", description: "string?", quantity: "number?",
  unit_price_ht_cents: "number?", tax_rate_bp: "number?", k_fo: "number?", h_mo: "number?", k_mo: "number?",
  pu_ht_cents: "number?", labor_role_id: "string?", category_id: "string?", line_total_ht_cents: "number?",
  line_tax_cents: "number?", line_total_ttc_cents: "number?", tenant_id: "string", supply_type_id: "string?",
  h_mo_majoration: "number", h_mo_atelier: "number?", k_mo_atelier: "number?",
  labor_role_atelier_id: "string?", h_mo_chantier: "number?", k_mo_chantier: "number?",
  labor_role_chantier_id: "string?", selected_supplier_price_id: "string?", aid: "string?",
  source_provider: "string?", source_job_id: "string?", source_file_name: "string?", source_page: "number?",
  source_metadata: "json", snapshot_pu_ht_cents: "number?", snapshot_fo_ht_cents: "number?",
  snapshot_mo_ht_cents: "number?", snapshot_mo_atelier_ht_cents: "number?",
  snapshot_mo_chantier_ht_cents: "number?", line_nature: "string?", product_id: "string?",
  unit_code: "string?", pricing_status: "string", h_mo_per_unit: "number?", h_mo_atelier_per_unit: "number?",
  h_mo_chantier_per_unit: "number?", snapshot_gross_ht_cents: "number?",
  snapshot_gross_fo_ht_cents: "number?", fo_provision: "number?", fo_price_origin: "json",
  status_reason: "json", was_not_priced: "boolean", offer_choice: "json", k_fo_manual: "boolean?",
  imposed_pu_ht_cents: "number?",
} as const satisfies Record<keyof Item, ColumnKind>;
const keys = Object.keys(fields) as (keyof Item)[];

function incomplete(): never {
  throw internalError("Impossible de vérifier les lignes du chiffrage. Rechargez la page.");
}

type Columns = { [K in keyof Item]-?: Item[K][] };

function cell<T>(column: T[], index: number): T {
  return column[column.length === 1 ? 0 : index];
}

// Construct the row directly, without expanding repeated values into an
// intermediate matrix. Keep the same property order as the ordinary RPC.
function rowAt(c: Columns, i: number): Item {
  return {
    id: cell(c.id, i), created_at: cell(c.created_at, i), updated_at: cell(c.updated_at, i),
    version_id: cell(c.version_id, i), parent_id: cell(c.parent_id, i), item_type: cell(c.item_type, i),
    position: cell(c.position, i), title: cell(c.title, i), description: cell(c.description, i),
    quantity: cell(c.quantity, i), unit_price_ht_cents: cell(c.unit_price_ht_cents, i),
    tax_rate_bp: cell(c.tax_rate_bp, i), k_fo: cell(c.k_fo, i), h_mo: cell(c.h_mo, i), k_mo: cell(c.k_mo, i),
    pu_ht_cents: cell(c.pu_ht_cents, i), labor_role_id: cell(c.labor_role_id, i),
    category_id: cell(c.category_id, i), line_total_ht_cents: cell(c.line_total_ht_cents, i),
    line_tax_cents: cell(c.line_tax_cents, i), line_total_ttc_cents: cell(c.line_total_ttc_cents, i),
    tenant_id: cell(c.tenant_id, i), supply_type_id: cell(c.supply_type_id, i),
    h_mo_majoration: cell(c.h_mo_majoration, i), h_mo_atelier: cell(c.h_mo_atelier, i),
    k_mo_atelier: cell(c.k_mo_atelier, i), labor_role_atelier_id: cell(c.labor_role_atelier_id, i),
    h_mo_chantier: cell(c.h_mo_chantier, i), k_mo_chantier: cell(c.k_mo_chantier, i),
    labor_role_chantier_id: cell(c.labor_role_chantier_id, i),
    selected_supplier_price_id: cell(c.selected_supplier_price_id, i), aid: cell(c.aid, i),
    source_provider: cell(c.source_provider, i), source_job_id: cell(c.source_job_id, i),
    source_file_name: cell(c.source_file_name, i), source_page: cell(c.source_page, i),
    source_metadata: cell(c.source_metadata, i), snapshot_pu_ht_cents: cell(c.snapshot_pu_ht_cents, i),
    snapshot_fo_ht_cents: cell(c.snapshot_fo_ht_cents, i), snapshot_mo_ht_cents: cell(c.snapshot_mo_ht_cents, i),
    snapshot_mo_atelier_ht_cents: cell(c.snapshot_mo_atelier_ht_cents, i),
    snapshot_mo_chantier_ht_cents: cell(c.snapshot_mo_chantier_ht_cents, i), line_nature: cell(c.line_nature, i),
    product_id: cell(c.product_id, i), unit_code: cell(c.unit_code, i), pricing_status: cell(c.pricing_status, i),
    h_mo_per_unit: cell(c.h_mo_per_unit, i), h_mo_atelier_per_unit: cell(c.h_mo_atelier_per_unit, i),
    h_mo_chantier_per_unit: cell(c.h_mo_chantier_per_unit, i),
    snapshot_gross_ht_cents: cell(c.snapshot_gross_ht_cents, i),
    snapshot_gross_fo_ht_cents: cell(c.snapshot_gross_fo_ht_cents, i), fo_provision: cell(c.fo_provision, i),
    fo_price_origin: cell(c.fo_price_origin, i), status_reason: cell(c.status_reason, i),
    was_not_priced: cell(c.was_not_priced, i), offer_choice: cell(c.offer_choice, i),
    k_fo_manual: cell(c.k_fo_manual, i), imposed_pu_ht_cents: cell(c.imposed_pu_ht_cents, i),
  };
}

function checkedColumns(value: unknown, length: number): Columns {
  if (!isRecord(value) || Object.keys(value).length !== keys.length) return incomplete();
  for (const key of keys) {
    const column = value[key];
    if (!Array.isArray(column) || (column.length !== length && column.length !== 1)) return incomplete();
    if (column.length !== length && (key === "id" || key === "title" || key === "position" || key === "source_metadata")) {
      return incomplete();
    }
    const cents = key.endsWith("_cents");
    const kind = fields[key];
    const nullable = kind.endsWith("?");
    const type = nullable ? kind.slice(0, -1) : kind;
    for (const entry of column) {
      // A repeated JSON object would share mutable metadata across rows.
      if (type === "json") {
        if (column.length !== length && entry !== null) return incomplete();
      } else if (!(nullable && entry === null) && (typeof entry !== type ||
          (type === "number" && !(cents ? Number.isSafeInteger(entry) : Number.isFinite(entry))))) return incomplete();
    }
  }
  return value as Columns;
}

/** The order of a full read: position, then id in byte order (never a locale collation). */
export function byPositionThenId(a: Pick<Item, "position" | "id">, b: Pick<Item, "position" | "id">) {
  return a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** One authorized statement, before applying exactly the same price, status and
 * offer-choice validation as a paged read. A null result requests that paged read. */
export async function readEstimateItemBlocks<T extends Pick<Item, "position" | "id">>(
  input: Scope,
  check: (item: Item) => T
): Promise<T[] | null> {
  const { data, error, count } = await input.supabase.rpc("read_estimate_version_item_blocks", {
    p_tenant_id: input.tenantId, p_version_id: input.versionId,
  }, { get: true, count: "exact" })
    .order("part", { ascending: true })
    .abortSignal(new AbortController().signal);
  // A database awaiting the additive migration still serves the original RPC.
  if (error?.code === "PGRST202") return null;
  if (error) throw mapSupabaseError(error, "Impossible de charger les lignes.");
  if (!Array.isArray(data) || count !== data.length) return incomplete();
  if (!data.length) return [];
  const total = data[0].total;
  if (!Number.isSafeInteger(total) || total < 1) return incomplete();
  if (count === 1 && data[0].part === -1 && data[0].n === 0 && data[0].columns === null) return null;
  if (total > 12000) return incomplete();

  const ids = new Set<string>();
  const items: T[] = [];
  const tenantId = input.tenantId.toLowerCase();
  const versionId = input.versionId.toLowerCase();
  for (const [part, block] of data.entries()) {
    if (part !== block.part || block.total !== total || !Number.isSafeInteger(block.n) ||
      block.n < 1 || block.n > 200 || items.length + block.n > total) return incomplete();
    const columns = checkedColumns(block.columns, block.n);
    for (let i = 0; i < block.n; i++) {
      const item = rowAt(columns, i);
      if (!UUID_PATTERN.test(item.id) || item.id !== item.id.toLowerCase() || ids.has(item.id) ||
        item.tenant_id !== tenantId || item.version_id !== versionId || !Number.isSafeInteger(item.position) ||
        (item.item_type !== "section" && item.item_type !== "line") ||
        (item.line_nature !== null && !ESTIMATE_LINE_NATURES.includes(item.line_nature)) ||
        !ESTIMATE_LINE_PRICING_STATUSES.includes(item.pricing_status)) return incomplete();
      ids.add(item.id);
      items.push(check(item));
    }
  }
  if (items.length !== total) return incomplete();
  return items.sort(byPositionThenId);
}
