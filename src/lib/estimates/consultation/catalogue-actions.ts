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
  const [book, storedRows] = await Promise.all([
    readBook(c, list),
    read(list, (ids) =>
      c.supabase
        .from("supplier_pricebook")
        .select(
          "id,updated_at,product_id,supplier_id,unit,min_quantity,unit_price_cents,valid_from,valid_to,is_active,notes,transport_mode,estimate_unit_code,estimate_units_per_purchase_unit,purchase_rounding",
          { count: "exact" },
        )
        .eq("tenant_id", c.tenantId)
        .eq("currency", "EUR")
        .in("valid_from", [...new Set(offers.map((t) => t.date))])
        .in("product_id", ids),
    ),
  ]);
  const stored = rows(storedRows);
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
  // The catalogue keeps one tariff per supplier, article, start date and minimum
  // (supplier_pricebook_unique_window_idx), active or not. A second offer for the
  // same key therefore changes that tariff. Its previous version stays in the history.
  // What the offer leaves open (transport, end date) stays as the tariff has it.
  const plan = offers.map((t) => {
    const { price, conversion } = tariffPurchase(t)!;
    const row = stored.find(
      (r) =>
        r.product_id === t.product &&
        r.supplier_id === t.supplier &&
        r.valid_from === t.date &&
        Number(r.min_quantity) === price.min_quantity,
    );
    const validity = resolvePriceValidity(t.date, t.until);
    const kept = {
      transport: t.transport ? null : (row?.transport_mode ?? null),
      until: t.until || !row || row.valid_to === validity.valid_to ? null : row.valid_to,
    };
    const terms = {
      unit: price.unit,
      unit_price_cents: price.unit_price_cents,
      valid_to: kept.until ?? validity.valid_to,
      notes: tariffNotes(t),
      is_active: true,
      transport_mode: t.transport ?? kept.transport,
      ...(conversion ?? {
        estimate_unit_code: null,
        estimate_units_per_purchase_unit: null,
        purchase_rounding: null,
      }),
    };
    const named = book.links.some(
      (l) => l.product_id === t.product && l.supplier_id === t.supplier && l.supplier_sku,
    );
    const same = named && !!row && Object.entries(terms).every(([k, v]) => row[k as keyof typeof terms] === v);
    const reference = book.articles.find((a) => a.id === t.product)?.transport;
    if (
      (validate && reference && reference !== terms.transport_mode) ||
      // A new price is never saved on a tariff that has already ended.
      (terms.valid_to < today && (validate || !same))
    )
      throw new Error("Article, validité ou correspondance à vérifier.");
    return { t, price, conversion, row, same, kept, terms: named ? terms : { ...terms, supplier_sku: t.sku } };
  });
  const impact = validate
    ? await project(
        c,
        plan.map(({ t, terms }) => ({ ...t, transport: terms.transport_mode })),
        book.articles,
      )
    : [];
  const replaced = plan.flatMap(({ t, row, same, terms }) =>
    row && !same
      ? [
          {
            product: t.product,
            supplier: t.supplier,
            version: row.updated_at,
            cents: row.unit_price_cents,
            unit: row.unit,
            active: row.is_active,
            // The conditions that the offer changes, as they were.
            transport: row.transport_mode === terms.transport_mode ? null : row.transport_mode,
            until: row.valid_to === terms.valid_to ? null : row.valid_to,
          },
        ]
      : [],
  );
  // The costs and the reference follow the conditions kept: they are part of what the user confirms.
  const kept = plan.flatMap(({ t, kept }) =>
    kept.transport || kept.until ? [{ product: t.product, supplier: t.supplier, ...kept }] : [],
  );
  return { c, plan, preview: { impact, replaced, kept } };
}

/** The offers of a batch are written one by one: a colleague may edit a tariff before its turn comes. */
async function assertVersion(c: Awaited<ReturnType<typeof account>>, row: { id: string; updated_at: string }) {
  const { data } = await c.supabase
    .from("supplier_pricebook")
    .select("updated_at")
    .eq("tenant_id", c.tenantId)
    .eq("id", row.id)
    .maybeSingle();
  if (data?.updated_at !== row.updated_at) throw new Error("Tarif modifié entre-temps.");
}

function tariffNotes(t: Tariff) {
  return [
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
}

export async function previewTariffs(scope: string, input: Tariff[], validate: boolean) {
  return (await inspect(scope, input, validate)).preview;
}

export async function recordTariffs(scope: string, input: Tariff[], validate: boolean, preview: string) {
  let archived = 0,
    applied = 0,
    product: string | undefined;
  try {
    const inspected = await inspect(scope, input, validate);
    // The version of each tariff to replace is part of it: one created or edited since is never replaced silently.
    if (JSON.stringify(inspected.preview) !== preview) throw new Error("Les coûts ont changé.");
    for (const { t, price, conversion, row, same, terms } of inspected.plan) {
      product = t.product;
      let item: { id: string; updated_at?: string };
      if (row) {
        if (!same) await assertVersion(inspected.c, row);
        item = same ? row : (await updateSupplierOffer({ action: "update-offer", id: row.id, item: terms })).item;
      } else {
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
            notes: terms.notes,
          },
        });
        item = (await createSupplierPrice(request.item)).item;
        if (needsConditions) {
          const activated = await updateSupplierOffer({
            action: "update-offer",
            id: item.id,
            item: { ...conversion, is_active: true, transport_mode: t.transport ?? null },
          });
          item = activated.item;
        }
      }
      if (!same) archived++;
      if (!validate) continue;
      const query = { product_id: t.product, quantity: t.quantity, transport_mode: terms.transport_mode ?? undefined };
      const { proposal: p } = await getReferencePriceProposal(query);
      if (
        !p.offers.some(
          (o) =>
            o.id === item.id &&
            o.unit_price_cents === price.unit_price_cents &&
            o.supplier_id === t.supplier &&
            o.transport_mode === terms.transport_mode &&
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
              : // An explicit choice may keep a quote older than the supplier's latest tariff.
                !o.exclusion || o.exclusion === "older_supplier_offer"),
        ) ||
        p.product_updated_at !== t.revision
      )
        throw new Error("Prix à vérifier.");
      await actOnReferencePrice({
        ...query,
        action: "validate",
        fingerprint: p.fingerprint,
        manual_price_cents: t.net,
        justification: terms.notes + " · " + t.sku + " · tarif " + item.id,
      });
      applied++;
    }
    return { archived, applied, ok: true };
  } catch {
    return { archived, applied, ok: false, product };
  }
}
