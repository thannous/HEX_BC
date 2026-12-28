"use server";

import { z } from "zod";
import Decimal from "decimal.js";
import { getStalePriceDaysForTenant } from "@/lib/feature-flags";
import { isPriceStale } from "@/lib/catalogue/stale-prices";
import { areSupplierUnitsCompatible } from "../supplier-offer-units";
import { ilikeLiteral, orIlike } from "@/lib/supabase/ilike";
import { readAllRows, readAllRowsInChunks as read } from "@/lib/supabase/read-all";
import { createSupplierPrice, updateSupplierOffer } from "@/lib/catalogue/server";
import { createSupplierPriceSchema } from "@/lib/catalogue/schemas";
import { getReferencePriceProposal, actOnReferencePrice } from "@/lib/catalogue/reference-price-server";
import { resolvePriceValidity } from "@/lib/catalogue/price-validity";
import { account, active, products, project, rows, tree } from "./catalogue-server";
import { materialList, tariffSchema, type Book, type Root, type Tariff } from "./net-prices";

export async function searchSupplies(scope: string, query: string, assemblies: boolean, filter = "all", offset = 0) {
  const c = await account(scope);
  const pattern = "%" + ilikeLiteral(z.string().trim().max(120).parse(query)) + "%";
  const start = z.int().nonnegative().max(1e6).parse(offset);
  if (assemblies) {
    const list = rows(
      await c.supabase
        .from("estimate_assemblies")
        .select("id, name, reference_code")
        .eq("tenant_id", c.tenantId)
        .or(orIlike(["name", "reference_code"], pattern))
        .order("name")
        .order("id")
        .range(start, start + 39),
    );
    return list.map((a) => ({ id: a.id, name: a.name, code: a.reference_code, unit: "ouvrage" }));
  }
  let q = active(c).or(orIlike(["designation", "reference", "material", "dimensions"], pattern));
  if (filter === "old") {
    // Filter before paging, including validated zero prices. The product update
    // timestamp also changes on unrelated edits and cannot date a purchase.
    const days = await getStalePriceDaysForTenant(c.tenantId, { supabase: c.supabase });
    const result = [];
    let skipped = 0;
    for (let i = 0; result.length < 40; i += 500) {
      const page = rows(
        await c.supabase
          .from("products")
          .select(
            "id, designation, reference, unit, reference_price_source_date, validation:product_reference_price_validations!products_reference_price_validation_fkey(validated_at)",
          )
          .eq("tenant_id", c.tenantId)
          .eq("is_active", true)
          .eq("catalogue_status", "validated")
          .or(orIlike(["designation", "reference", "material", "dimensions"], pattern))
          .or("unit_price_cents.neq.0,reference_price_validation_id.not.is.null")
          .order("designation")
          .order("id")
          .range(i, i + 499),
      );
      for (const p of page) {
        const date = p.validation?.validated_at ?? p.reference_price_source_date;
        if (date && !isPriceStale({ updatedAt: date }, days)) continue;
        if (skipped++ < start) continue;
        result.push({ id: p.id, name: p.designation, code: p.reference, unit: p.unit });
        if (result.length === 40) break;
      }
      if (page.length < 500) break;
    }
    return result;
  }
  if (filter === "missing") q = q.eq("unit_price_cents", 0).is("reference_price_validation_id", null);
  return rows(
    await q
      .order("designation")
      .order("id")
      .range(start, start + 39),
  ).map((p) => ({ id: p.id, name: p.designation, code: p.reference, unit: p.unit }));
}

export async function loadBook(scope: string, ids: string[]): Promise<Book> {
  const c = await account(scope);
  const { supabase, tenantId } = c;
  const list = z.array(z.uuid()).max(5000).parse(ids);
  const [articles, sellers, links] = await Promise.all([
    products(c, list),
    readAllRows(() =>
      supabase.from("suppliers").select("id,name", { count: "exact" }).eq("tenant_id", tenantId).eq("is_active", true),
    ),
    read(list, (chunk) =>
      supabase
        .from("supplier_catalog_items")
        .select("id,product_id,supplier_id,supplier_sku,reference_needs_review,is_active", { count: "exact" })
        .eq("tenant_id", tenantId)
        .in("product_id", chunk),
    ),
  ]);
  return {
    articles,
    sellers: rows(sellers).sort((a, b) => a.name.localeCompare(b.name, "fr")),
    links: rows(links),
    admin: c.isTenantAdmin,
  };
}

export async function expandSupplies(scope: string, selection: Root[]) {
  const roots = z
    .array(z.object({ id: z.uuid(), quantity: z.number().positive().lt(1e9) }))
    .max(500)
    .parse(selection);
  const c = await account(scope);
  const { all, edges } = await tree(
    c,
    roots.map((r) => r.id),
    false,
  );
  const parts = rows(
    await read(all, (ids) =>
      c.supabase
        .from("estimate_assembly_items")
        .select("id,assembly_id,product_id,unit,title,default_quantity,cost_type", { count: "exact" })
        .eq("tenant_id", c.tenantId)
        .in("assembly_id", ids),
    ),
  );
  const { totals, issues, units, included } = materialList(roots, parts, edges);
  const loaded = await products(c, [...totals.keys()]);
  const found = new Map(loaded.map((a) => [a.id, a]));
  const articles = [...totals].flatMap(([id, qty]) => {
    const a = found.get(id);
    if (
      !a ||
      !a.unit ||
      [...(units.get(id) ?? [])].some((u) => !areSupplierUnitsCompatible(u, a.unit)) ||
      qty.dp() > 3 ||
      qty.gte(1e9)
    ) {
      issues.add(a?.designation ?? parts.find((p) => p.product_id === id)?.title ?? "Article indisponible");
      return [];
    }
    return [{ ...a, quantity: qty.toNumber() }];
  });
  return { articles, issues: [...issues], included };
}

async function inspect(scope: string, input: Tariff[], validate: boolean) {
  const c = await account(scope);
  const offers = z.array(tariffSchema).min(1).max(500).parse(input);
  if (validate && !c.isTenantAdmin) throw new Error("Validation réservée aux responsables.");
  const list = [...new Set(offers.map((t) => t.product))];
  const book = await loadBook(scope, list);
  const today = new Date().toISOString().slice(0, 10);
  for (const t of offers) {
    const p = book.articles.find((a) => a.id === t.product);
    const l = book.links.find((a) => a.product_id === t.product && a.supplier_id === t.supplier);
    const dates = resolvePriceValidity(t.date, t.until);
    if (
      !p ||
      p.revision !== t.revision ||
      p.unit !== t.unit ||
      !book.sellers.some((s) => s.id === t.supplier) ||
      l?.is_active === false ||
      l?.reference_needs_review ||
      (validate && p.transport && p.transport !== t.transport) ||
      (l?.supplier_sku && l.supplier_sku.toLowerCase() !== t.sku.toLowerCase()) ||
      new Decimal(t.quantity).dp() > 3 ||
      new Decimal(t.pack).dp() > 3 ||
      t.quantity < t.pack ||
      (t.lot && !new Decimal(t.quantity).mod(t.pack).isZero()) ||
      dates.valid_from > today ||
      dates.valid_to < today
    )
      throw new Error("Article, validité ou correspondance à vérifier.");
  }
  const impact = validate ? await project(c, offers) : [];
  return { offers, impact, c };
}
export async function previewTariffs(scope: string, input: Tariff[], validate: boolean) {
  return (await inspect(scope, input, validate)).impact;
}

export async function recordTariffs(scope: string, input: Tariff[], validate: boolean, preview: string) {
  let archived = 0,
    applied = 0;
  try {
    const { offers, impact, c } = await inspect(scope, input, validate);
    if (JSON.stringify(impact) !== preview) throw new Error("Les coûts ont changé.");
    for (const t of offers) {
      const notes = [
        "Consultation fournisseurs",
        t.document,
        t.label,
        "Qté " + t.quantity + " " + t.unit,
        (t.lot ? "Lot de " : "Minimum ") + t.pack + " " + t.unit,
        t.transport === "included" ? "Transport inclus" : t.transport === "excluded" ? "Hors transport" : "",
        t.gross && "Public HT " + t.gross,
        t.discount && "Remise " + t.discount + " %",
      ]
        .filter(Boolean)
        .join(" · ");
      const request = createSupplierPriceSchema.parse({
        action: "create",
        item: {
          product_id: t.product,
          supplier_id: t.supplier,
          supplier_sku: t.sku,
          unit: t.unit,
          min_quantity: t.pack,
          unit_price_cents: t.net,
          currency: "EUR",
          valid_from: t.date,
          valid_to: t.until,
          notes,
        },
      });
      // Reusing the same archived response must not create another price on validation.
      const validity = resolvePriceValidity(t.date, t.until);
      const saved = await c.supabase
        .from("supplier_pricebook")
        .select("id,updated_at,transport_mode")
        .match({
          tenant_id: c.tenantId,
          product_id: t.product,
          supplier_id: t.supplier,
          supplier_sku: t.sku,
          unit: t.unit,
          currency: "EUR",
          min_quantity: t.pack,
          unit_price_cents: t.net,
          is_active: true,
          ...validity,
          notes,
        })
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (saved.error) throw new Error("Historique indisponible.");
      const item = saved.data ?? (await createSupplierPrice(request.item)).item;
      if (!saved.data) archived++;
      // Only the just-created offer may be completed here. Reusing an archive
      // must never silently change conditions edited since the consultation.
      if (saved.data && (saved.data.transport_mode ?? null) !== (t.transport ?? null))
        throw new Error("Transport modifié sur le tarif archivé.");
      if (t.transport && !saved.data && !c.isTenantAdmin) {
        await updateSupplierOffer({ action: "update-offer", id: item.id, item: { transport_mode: t.transport } });
      } else if (t.transport && !saved.data) {
        if (!item.updated_at) throw new Error("Offre non datée.");
        await actOnReferencePrice({
          action: "set-transport",
          offer_id: item.id,
          product_id: t.product,
          expected_updated_at: item.updated_at,
          transport_mode: t.transport,
        });
      }
      if (!validate) continue;
      const query = { product_id: t.product, quantity: t.quantity, transport_mode: t.transport };
      const { proposal: p } = await getReferencePriceProposal(query);
      if (
        !p.offers.some(
          (o) =>
            o.id === item.id &&
            o.unit_price_cents === t.net &&
            o.supplier_id === t.supplier &&
            !o.exclusion &&
            o.transport_mode === (t.transport ?? null),
        ) ||
        p.product_updated_at !== t.revision
      )
        throw new Error("Prix à vérifier.");
      await actOnReferencePrice({
        ...query,
        action: "validate",
        fingerprint: p.fingerprint,
        manual_price_cents: t.net,
        justification: notes + " · " + t.sku + " · tarif " + item.id,
      });
      applied++;
    }
    return { archived, applied, ok: true };
  } catch {
    return { archived, applied, ok: false };
  }
}
