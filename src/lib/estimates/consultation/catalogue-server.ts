import "server-only";

import Decimal from "decimal.js";
import { getAuthenticatedTenantContext, type AuthenticatedTenantContext as Context } from "@/lib/auth/tenant-context";
import { canAddToCatalogue } from "@/lib/catalogue/access";
import { isPriceStale } from "@/lib/catalogue/stale-prices";
import { getStalePriceDaysForTenant } from "@/lib/feature-flags";
import { readAllRowsInChunks as read } from "@/lib/supabase/read-all";
import { hasArticleReferencePrice } from "../assembly-article-link";
import { areSupplierUnitsCompatible } from "../supplier-offer-units";
import { assemblyKfo } from "../assembly-kfo";
import { loadSupplyTypeFoProvisions } from "../fo-provision";
import { computeAssemblyMetrics } from "../assembly-metrics";
import type { Article, Edge, Tariff } from "./net-prices";

export async function account(scope: string) {
  const c = await getAuthenticatedTenantContext();
  if (scope !== c.tenantId + "/" + c.userId || !canAddToCatalogue(c.tenantRole)) throw new Error("Compte à vérifier.");
  return c;
}

export function rows<T>(r: { data: T[] | null; error: unknown }) {
  if (r.error || !r.data) throw new Error("Lecture du catalogue incomplète.");
  return r.data;
}

export const fields =
  "id, reference, designation, unit, reference_price_validation_id, reference_transport_mode, reference_quantity, unit_price_cents, reference_price_source_date, material, dimensions, standard, updated_at";
export function active({ supabase, tenantId }: Context) {
  return supabase
    .from("products")
    .select(fields, { count: "exact" })
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .eq("catalogue_status", "validated");
}
export async function products(c: Context, list: string[]): Promise<Article[]> {
  const { supabase, tenantId } = c;
  const found = rows(await read(list, (ids) => active(c).in("id", ids)));
  const dates = rows(
    await read(
      found.flatMap((p) => p.reference_price_validation_id ?? []),
      (ids) =>
        supabase
          .from("product_reference_price_validations")
          .select("id,validated_at", { count: "exact" })
          .eq("tenant_id", tenantId)
          .in("id", ids),
    ),
  );
  const byId = new Map(dates.map((d) => [d.id, d.validated_at]));
  const days = await getStalePriceDaysForTenant(tenantId, { supabase });
  return found.map((p) => {
    const at = byId.get(p.reference_price_validation_id ?? "") ?? p.reference_price_source_date;
    return {
      id: p.id,
      reference: p.reference,
      designation: p.designation,
      unit: p.unit,
      revision: p.updated_at,
      details: [p.material, p.dimensions, p.standard].filter(Boolean).join(" · "),
      transport: p.reference_transport_mode,
      quantity: p.reference_quantity || 1,
      price: hasArticleReferencePrice(p) ? p.unit_price_cents : null,
      old: !at || isPriceStale({ updatedAt: at }, days),
    };
  });
}

export async function tree({ supabase, tenantId }: Context, start: string[], up: boolean) {
  const edges: Edge[] = [];
  const all = new Set(start);
  for (let level = [...all]; level.length;) {
    const next = rows(
      await read(level, (ids) =>
        supabase
          .from("estimate_assembly_members")
          .select("id, parent_assembly_id, child_assembly_id, quantity", { count: "exact" })
          .eq("tenant_id", tenantId)
          .in(up ? "child_assembly_id" : "parent_assembly_id", ids),
      ),
    );
    edges.push(...next);
    level = [...new Set(next.map((e) => (up ? e.parent_assembly_id : e.child_assembly_id)))].filter(
      (id) => !all.has(id),
    );
    level.forEach((id) => all.add(id));
  }
  return { edges, all: [...all] };
}

// Mirror refresh_estimate_assembly_rollup, including untouched items, sibling
// kits, hourly rates and rounding per line and child.
export async function project(c: Context, offers: Tariff[]) {
  const { supabase, tenantId } = c;
  const net = new Map(offers.map((t) => [t.product, t.net]));
  if (net.size !== offers.length) throw new Error("Une seule référence par article.");
  const modes = rows(
    await read([...net.keys()], (ids) =>
      supabase
        .from("products")
        .select("id,reference_transport_mode", { count: "exact" })
        .eq("tenant_id", tenantId)
        .in("id", ids),
    ),
  );
  const changedModes = new Set(
    modes
      .filter((p) => p.reference_transport_mode !== (offers.find((t) => t.product === p.id)?.transport ?? null))
      .map((p) => p.id),
  );
  const affected = rows(
    await read([...net.keys()], (ids) =>
      supabase
        .from("estimate_assembly_items")
        .select("id, assembly_id, product_id, unit_cost_ht_cents,source_metadata", { count: "exact" })
        .eq("tenant_id", tenantId)
        .in("product_id", ids),
    ),
  ).filter(
    (p) =>
      p.unit_cost_ht_cents !== net.get(p.product_id!) ||
      (changedModes.has(p.product_id!) &&
        typeof p.source_metadata === "object" &&
        p.source_metadata &&
        !Array.isArray(p.source_metadata) &&
        p.source_metadata.k_fo_manual === false),
  );
  const direct = new Set(affected.map((p) => p.assembly_id));
  const { all } = await tree(c, [...direct], true);
  const recalculate = new Set(all);
  const edges = rows(
    await read(all, (ids) =>
      supabase
        .from("estimate_assembly_members")
        .select("id, parent_assembly_id, child_assembly_id, quantity", { count: "exact" })
        .eq("tenant_id", tenantId)
        .in("parent_assembly_id", ids),
    ),
  );
  const parts = rows(
    await read(all, (ids) =>
      supabase
        .from("estimate_assembly_items")
        .select(
          "id, assembly_id, product_id, unit, default_quantity, unit_cost_ht_cents, cost_type, h_mo, k_fo, k_mo, labor_role_id, source_metadata, supply_type_id",
          { count: "exact" },
        )
        .eq("tenant_id", tenantId)
        .in("assembly_id", ids),
    ),
  );
  const { provisions, error } = await loadSupplyTypeFoProvisions(
    supabase,
    tenantId,
    parts.map((p) => p.supply_type_id),
  );
  if (error) throw new Error("Coefficients indisponibles.");
  const assemblyIds = [...new Set([...all, ...edges.map((e) => e.child_assembly_id)])];
  const assemblies = rows(
    await read(assemblyIds, (ids) =>
      supabase
        .from("estimate_assemblies")
        .select("id,name,ds_cents", { count: "exact" })
        .eq("tenant_id", tenantId)
        .in("id", ids),
    ),
  );
  const roles = rows(
    await read(
      parts.flatMap((l) => (l.h_mo && l.labor_role_id ? [l.labor_role_id] : [])),
      (ids) =>
        supabase
          .from("labor_roles")
          .select("id,hourly_rate_cents", { count: "exact" })
          .eq("tenant_id", tenantId)
          .in("id", ids),
    ),
  );
  const rates = new Map(roles.map((r) => [r.id, r.hourly_rate_cents]));
  const current = new Map(assemblies.map((a) => [a.id, a.ds_cents]));
  const byParent = Map.groupBy(edges, (e) => e.parent_assembly_id);
  const byKit = Map.groupBy(parts, (p) => p.assembly_id);
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  function after(id: string): number {
    if (memo.has(id)) return memo.get(id)!;
    if (visiting.has(id) || !current.has(id)) throw new Error("Ouvrage inaccessible.");
    if (!recalculate.has(id)) return current.get(id)!;
    visiting.add(id);
    const lines = byKit.get(id) ?? [];
    for (const p of lines) {
      if (p.h_mo && p.labor_role_id && !rates.has(p.labor_role_id)) throw new Error("Taux horaire inaccessible.");
      if (
        p.product_id &&
        net.has(p.product_id) &&
        (!p.unit || !areSupplierUnitsCompatible(p.unit, offers.find((t) => t.product === p.product_id)?.unit))
      )
        throw new Error("Unité de l’ouvrage à vérifier.");
    }
    const updated = lines.map((line) => {
      const { source_metadata, ...item } = line;
      const p = { ...item, h_mo: line.h_mo ?? 0 };
      const offer = offers.find((t) => t.product === p.product_id);
      if (!offer || !affected.some((item) => item.id === p.id)) return p;
      const factor =
        p.cost_type === "labor"
          ? p.k_fo
          : assemblyKfo(p.k_fo, source_metadata, p.supply_type_id, offer.transport, provisions).kFo;
      return { ...p, unit_cost_ht_cents: offer.net, k_fo: factor };
    });
    let result = computeAssemblyMetrics(updated, rates).directCostCents;
    for (const e of byParent.get(id) ?? []) {
      const ext = (cents: number) => new Decimal(e.quantity).mul(cents).round().toNumber();
      result += ext(after(e.child_assembly_id));
    }
    if (!Number.isSafeInteger(result) || result < 0 || result > 2147483647) throw new Error("Montant à vérifier.");
    memo.set(id, result);
    visiting.delete(id);
    return result;
  }
  return assemblies
    .filter((a) => recalculate.has(a.id))
    .map((a) => ({ id: a.id, name: a.name, before: a.ds_cents, after: after(a.id), direct: direct.has(a.id) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
