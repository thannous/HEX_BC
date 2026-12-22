"use server";

import { createHash } from "node:crypto";
import { z } from "zod";
import { MAX_CENTS } from "@/lib/money";
import { ouvrageMetadata } from "@/lib/estimates/ouvrage-quantity";
import { checkCurrent, pastSales, saleRequest, saleTarget } from "@/lib/estimates/sale-references/server";
import { newestFirst, type ReferenceList, type SaleRecord } from "@/lib/estimates/sale-references/contract";

const record = saleRequest.extend({
  project: z.string().trim().min(1).max(120),
  source: z.string().trim().min(1).max(160),
  status: z.enum(["internal", "sent", "accepted"]),
  date: z.iso.date().min(10).refine(value => value >= "1900-01-01" && value <= new Date(Date.now() + 86400000).toISOString().slice(0, 10)),
  visibility: z.enum(["personal", "company"]),
  cents: z.int().positive().max(MAX_CENTS),
  quantity: z.number().positive().lt(1e9).refine(value => Number(value.toFixed(3)) === value),
  note: z.string().trim().min(1).max(400),
  confirmed: z.boolean(),
});

async function catalogueTarget(input: z.infer<typeof saleRequest>) {
  const context = await saleTarget(input);
  if (!context?.target) return null;
  const { target, items, version, member, currency } = context;
  const root = items.find(item => item.id === target.id);
  if (!root) return null;
  const identity = z.uuid().safeParse(target.kit ? ouvrageMetadata(root).assembly_id : root.product_id);
  if (!identity.success) return null;
  const filter = {
    tenant_id: member.tenantId, currency, subject_kind: target.kit ? "assembly" : "product", subject_id: identity.data,
  };
  const scope = createHash("sha256").update(JSON.stringify([version.contractor_role, target.key])).digest("hex");
  return { context, filter, scope, target };
}

export async function readSaleReferences(raw: unknown): Promise<ReferenceList | null> {
  const input = saleRequest.safeParse(raw);
  if (!input.success) return null;
  try {
    const result = await catalogueTarget(input.data);
    if (!result) return null;
    const { context, filter, scope, target } = result;
    const { data, error } = await context.member.supabase.from("estimate_sale_references")
      .select("id, project_label, source_label, scope_note, sale_date, sale_status, quantity, unit, pu_ht_cents, visibility, scope_confirmed, scope_hash")
      .match(filter).order("sale_date", { ascending: false }).order("created_at", { ascending: false }).order("id").limit(500);
    const rows: SaleRecord[] = (data ?? []).map(row => ({
      id: row.id, project: row.project_label, source: row.source_label, date: row.sale_date, note: row.scope_note,
      status: row.sale_status === "accepted" || row.sale_status === "sent" ? row.sale_status : "internal",
      quantity: row.quantity, unit: row.unit, cents: row.pu_ht_cents,
      visibility: row.visibility === "company" ? "company" : "personal",
      comparable: row.scope_confirmed && row.scope_hash === scope && row.unit === target.unit,
    }));
    // Keep a usable manual history if a source quote is unavailable, and vice versa.
    const history = await pastSales(context, target, ["accepted", "sent"]).catch(() => null);
    await checkCurrent(context);
    for (const sale of history?.references ?? []) {
      rows.push({
        id: sale.version, project: sale.project, date: sale.date, quantity: sale.quantity, cents: sale.cents,
        unit: target.unit, status: sale.status, comparable: true, visibility: "snapshot",
        source: `Devis V${sale.number} · ${sale.occurrences} poste(s)`,
        note: "Même composition enregistrée. Vérifiez les conditions de pose du devis source.",
        link: `/dashboard/estimates/${sale.version}/edit?focusItemId=${encodeURIComponent(sale.lineId)}`,
      });
    }
    return { rows: newestFirst(rows), partial: !!error || data?.length === 500 || !history || history.partial,
      canRecord: !error, subjectKey: target.key, quantity: target.quantity, currency: context.currency };
  } catch {
    return null;
  }
}

export async function recordSaleReference(raw: unknown): Promise<boolean> {
  const input = record.safeParse(raw);
  if (!input.success) return false;
  try {
    const result = await catalogueTarget(input.data);
    if (!result) return false;
    const { context, filter, scope, target } = result;
    const draft = input.data;
    await checkCurrent(context);
    const { error } = await context.member.supabase.from("estimate_sale_references").insert({
      ...filter, unit: target.unit, scope_hash: scope, scope_confirmed: draft.confirmed, scope_note: draft.note,
      project_label: draft.project, source_label: draft.source, sale_date: draft.date, sale_status: draft.status,
      pu_ht_cents: draft.cents, quantity: draft.quantity, visibility: draft.visibility,
    });
    return !error;
  } catch {
    return false;
  }
}
