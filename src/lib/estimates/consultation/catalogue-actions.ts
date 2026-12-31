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
import { account, products, project, rows, tree } from "./catalogue-server";
import { materialList, tariffPurchase, tariffSchema, type Book, type Root, type Tariff } from "./net-prices";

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
    return list.map((a) => ({ id: a.id, name: a.name, code: a.reference_code }));
  }
  const page = async (from: number, to: number) => {
    let q = c.supabase
      .from("products")
      .select(
        "id, designation, reference, reference_price_source_date, validation:product_reference_price_validations!products_reference_price_validation_fkey(validated_at)",
      )
      .eq("tenant_id", c.tenantId)
      .eq("is_active", true)
      .eq("catalogue_status", "validated")
      .or(orIlike(["designation", "reference", "material", "dimensions"], pattern));
    // A validated zero is a price.
    if (filter === "old") q = q.or("unit_price_cents.neq.0,reference_price_validation_id.not.is.null");
    if (filter === "missing") q = q.eq("unit_price_cents", 0).is("reference_price_validation_id", null);
    return rows(await q.order("designation").order("id").range(from, to));
  };
  const found = (p: { id: string; designation: string; reference: string | null }) => ({
    id: p.id,
    name: p.designation,
    code: p.reference,
  });
  if (filter !== "old") return (await page(start, start + 39)).map(found);
  // Filter before paging. The product update timestamp also changes on
  // unrelated edits and cannot date a purchase.
  const days = await getStalePriceDaysForTenant(c.tenantId, { supabase: c.supabase });
  const result = [];
  let skipped = 0;
  for (let i = 0; result.length < 40; i += 500) {
    const batch = await page(i, i + 499);
    for (const p of batch) {
      const date = p.validation?.validated_at ?? p.reference_price_source_date;
      if (date && !isPriceStale({ updatedAt: date }, days)) continue;
      if (skipped++ < start) continue;
      result.push(found(p));
      if (result.length === 40) break;
    }
    if (batch.length < 500) break;
  }
  return result;
}

export async function loadBook(scope: string, ids: string[]) {
  return readBook(await account(scope), ids);
}

// Not exported: a "use server" export would be callable without the account check.
async function readBook(c: Awaited<ReturnType<typeof account>>, ids: string[]): Promise<Book> {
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
  if (!c.isTenantAdmin && offers.some((t) => t.transport))
    throw new Error("Seul un responsable peut enregistrer les conditions de transport.");
  const list = [...new Set(offers.map((t) => t.product))];
  const book = await readBook(c, list);
  const today = new Date().toISOString().slice(0, 10);
  const references = new Map<string, string>();
  for (const t of offers) {
    const p = book.articles.find((a) => a.id === t.product);
    const l = book.links.find((a) => a.product_id === t.product && a.supplier_id === t.supplier);
    const key = t.product + "/" + t.supplier;
    const sku = l?.supplier_sku || references.get(key) || t.sku;
    const dates = resolvePriceValidity(t.date, t.until);
    if (
      !p ||
      p.revision !== t.revision ||
      p.unit !== t.unit ||
      !book.sellers.some((s) => s.id === t.supplier) ||
      l?.is_active === false ||
      l?.reference_needs_review ||
      (validate && p.transport && p.transport !== t.transport) ||
      sku.toLowerCase() !== t.sku.toLowerCase() ||
      !tariffPurchase(t) ||
      new Decimal(t.quantity).dp() > 3 ||
      new Decimal(t.pack).dp() > 3 ||
      t.quantity < t.pack ||
      (t.lot && !new Decimal(t.quantity).mod(t.pack).isZero()) ||
      dates.valid_from > today ||
      dates.valid_to < today
    )
      throw new Error("Article, validité ou correspondance à vérifier.");
    // create_supplier_catalog_price keeps the existing spelling on every price.
    t.sku = sku;
    references.set(key, sku);
  }
  const impact = validate ? await project(c, offers, book.articles) : [];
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
      const purchase = tariffPurchase(t);
      if (!purchase) throw new Error("Conditionnement non représentable.");
      const { price, conversion } = purchase;
      const needsConditions = Boolean(conversion || t.transport);
      const request = createSupplierPriceSchema.parse({
        action: "create",
        item: {
          product_id: t.product,
          supplier_id: t.supplier,
          supplier_sku: t.sku,
          ...price,
          // Creation cannot set conversion or freight. Only activate a complete offer.
          is_active: !needsConditions,
          currency: "EUR",
          valid_from: t.date,
          valid_to: t.until,
          notes,
        },
      });
      // Reusing the same archived response must not create another price on validation.
      const validity = resolvePriceValidity(t.date, t.until);
      const lookup = c.supabase
        .from("supplier_pricebook")
        .select("id,updated_at,transport_mode")
        .match({
          tenant_id: c.tenantId,
          product_id: t.product,
          supplier_id: t.supplier,
          supplier_sku: t.sku,
          ...price,
          currency: "EUR",
          is_active: true,
          ...validity,
          notes,
        });
      const saved = await (conversion ? lookup.match(conversion) : lookup.is("estimate_unit_code", null))
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (saved.error) throw new Error("Historique indisponible.");
      let item = saved.data ?? (await createSupplierPrice(request.item)).item;

      // Only the just-created offer may be completed here. Reusing an archive
      // must never silently change conditions edited since the consultation.
      if (saved.data && (saved.data.transport_mode ?? null) !== (t.transport ?? null))
        throw new Error("Transport modifié sur le tarif archivé.");
      if (needsConditions && !saved.data) {
        const activated = await updateSupplierOffer({
          action: "update-offer",
          id: item.id,
          item: { ...conversion, is_active: true, transport_mode: t.transport ?? null },
        });
        item = activated.item;
      }
      if (!saved.data) archived++;
      if (!validate) continue;
      const query = { product_id: t.product, quantity: t.quantity, transport_mode: t.transport };
      const { proposal: p } = await getReferencePriceProposal(query);
      if (
        !p.offers.some(
          (o) =>
            o.id === item.id &&
            o.unit_price_cents === price.unit_price_cents &&
            o.supplier_id === t.supplier &&
            o.transport_mode === (t.transport ?? null) &&
            // The automatic average excludes purchase units. Only validate the
            // selected net manually for the exact converted lot and revision.
            (conversion
              ? o.updated_at === item.updated_at &&
                o.unit === price.unit &&
                o.supplier_sku === t.sku &&
                o.min_quantity === 1 &&
                o.currency === "EUR" &&
                p.transport_mode === o.transport_mode &&
                o.exclusion === (t.quantity < 1 ? "quantity" : "unit")
              : !o.exclusion),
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
