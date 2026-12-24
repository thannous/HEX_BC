import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { createFoPriceResolver } from "./fo-price-origin-server";

// TI-541. Isolated: the resolver is the TypeScript mirror of the SQL trigger. A site cost must be kept without
// any catalogue read, which only a client that refuses every read can prove. The SQL side is proven in
// supabase/tests/database/estimate-fo-provision.test.sql and the whole path in journey SC54101.
const noCatalogue = new Proxy({}, { get() { throw new Error("A site cost must not read the catalogue."); } }) as SupabaseClient<Database>;
const siteOrigin = { selection_id: "54100000-0000-4000-8000-000000000001", kind: "site",
  source_id: "54100000-0000-4000-8000-000000000001", transport_mode: "included",
  site: { supplier: "Négoce Fictif", offer_reference: "OF-2611-07", offer_date: "2026-11-03", document: null } } as const;
const product = "54100000-0000-4000-8000-000000000051";
const current = { unit_price_ht_cents: 1000, product_id: product, selected_supplier_price_id: null, supply_type_id: "tube",
  fo_price_origin: { selection_id: product, kind: "reference", source_id: product, transport_mode: null } };

describe("TI-541 site cost in the price resolver", () => {
  it("keeps a site cost typed on a catalogue line, without reading the catalogue or changing the supply type", async () => {
    const resolve = createFoPriceResolver(noCatalogue, "tenant");
    const next = { ...current, unit_price_ht_cents: 900, fo_price_origin: siteOrigin };
    expect(await resolve(next, current)).toEqual(next);
  });
  it("keeps a site cost on a created line (copy of a line or of a section)", async () => {
    const resolve = createFoPriceResolver(noCatalogue, "tenant");
    const created = { unit_price_ht_cents: 900, product_id: product, selected_supplier_price_id: null, fo_price_origin: siteOrigin };
    expect(await resolve(created)).toEqual(created);
  });
  it("refuses a site cost that keeps a catalogue offer selected", async () => {
    const resolve = createFoPriceResolver(noCatalogue, "tenant");
    await expect(resolve({ ...current, selected_supplier_price_id: "54100000-0000-4000-8000-000000000053", fo_price_origin: siteOrigin },
      { ...current, selected_supplier_price_id: "54100000-0000-4000-8000-000000000053" })).rejects.toMatchObject({ status: 400 });
  });
  it("drops the source when the cost is retyped by hand afterwards", async () => {
    const resolve = createFoPriceResolver(noCatalogue, "tenant");
    const saved = { ...current, unit_price_ht_cents: 900, fo_price_origin: siteOrigin };
    expect((await resolve({ ...saved, unit_price_ht_cents: 910 }, saved)).fo_price_origin).toBeNull();
    expect((await resolve({ ...saved, k_fo: 0.9 } as typeof saved, saved)).fo_price_origin).toEqual(siteOrigin);
  });
  it("keeps the source when the article of the line is detached", async () => {
    const resolve = createFoPriceResolver(noCatalogue, "tenant");
    const saved = { ...current, unit_price_ht_cents: 900, fo_price_origin: siteOrigin };
    expect(await resolve({ ...saved, product_id: null }, saved)).toEqual({ ...saved, product_id: null });
  });
  it("reads a site source edited under the same selection as a new site cost, like the SQL trigger", async () => {
    const resolve = createFoPriceResolver(noCatalogue, "tenant");
    const saved = { ...current, unit_price_ht_cents: 900, fo_price_origin: siteOrigin };
    const edited = { ...saved, unit_price_ht_cents: 880, fo_price_origin: { ...siteOrigin, transport_mode: "excluded" } };
    expect(await resolve(edited, saved)).toEqual(edited);
  });
});

// Isolated: this answer must equal the trigger's, or the writer refuses the amounts of the line. The same cases run in SQL in
// supabase/tests/database/estimate-line-supply-family.test.sql, and journey US-4.4 follows the family to the supply cost.
describe("family of a line when an article or an offer is chosen", () => {
  const families = [["declared", "Famille déclarée"], ["text", "Famille texte"], ["line", "Famille ligne"]]
    .map(([id, name]) => ({ id, code: `sf-${id}`, name }));
  const articles = [
    { id: "both", supply_type_id: "declared", product_type: "Famille textes" },
    { id: "text", supply_type_id: null, product_type: " famille Textes " },
    { id: "none", supply_type_id: null, product_type: "Pièce sans famille" },
    { id: "blank", supply_type_id: null, product_type: null },
  ].map((article) => ({ ...article, reference_transport_mode: "excluded" }));
  const offers = articles.map(({ id }) => ({ id: `offer-${id}`, product_id: id, transport_mode: "included" }));
  const tables: Record<string, { id: string }[]> = { supply_types: families, products: articles, supplier_pricebook: offers, estimate_items: [] };
  const catalogue = { from: (table: string) => {
    let rows = tables[table];
    const query = {
      select: () => query, eq: () => query, order: () => query, range: () => query,
      in: (column: string, ids: string[]) => {
        if (column === "id") rows = rows.filter(({ id }) => ids.includes(id));
        return query;
      },
      then: (done: (answer: unknown) => unknown) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(done),
    };
    return query;
  } } as unknown as SupabaseClient<Database>;
  const line = (family: string | null) => ({ unit_price_ht_cents: 1000, product_id: null as string | null,
    selected_supplier_price_id: null as string | null, supply_type_id: family, fo_price_origin: null as unknown });
  const pick = (article: string, by: string) => by === "offer"
    ? { product_id: article, selected_supplier_price_id: `offer-${article}` } : { product_id: article };

  it.each(["article", "offer"].flatMap((by) => [
    ["both", "line", "declared", by], ["text", "line", "text", by], ["none", "line", "line", by], ["blank", "line", "line", by],
    ["both", null, "declared", by], ["text", null, "text", by], ["none", null, null, by],
  ] as const))("gives article « %s » on a line of family %s the family %s, by %s", async (article, before, family, by) => {
    const resolve = createFoPriceResolver(catalogue, "tenant");
    const chosen = await resolve({ ...line(before), ...pick(article, by) }, line(before));
    expect(chosen).toMatchObject({ supply_type_id: family, fo_price_origin: { transport_mode: by === "offer" ? "included" : "excluded" } });
  });

  it.each([["both", "declared"], ["text", "text"], ["none", null]])("creates a line on article « %s » with the family %s", async (article, family) => {
    const resolve = createFoPriceResolver(catalogue, "tenant");
    const created = { unit_price_ht_cents: 1000, supply_type_id: null as string | null, ...pick(article, "offer") };
    expect((await resolve(created)).supply_type_id).toBe(family);
    expect((await resolve({ ...created, supply_type_id: "line" })).supply_type_id).toBe("line");
  });

  it("keeps a family changed by the same write, and does not bring back one it removes", async () => {
    const resolve = createFoPriceResolver(catalogue, "tenant");
    await resolve.preload([{ ...line(null), ...pick("both", "offer") }, { ...line(null), ...pick("none", "offer") }]);
    expect((await resolve({ ...line("text"), ...pick("both", "offer") }, line("line"))).supply_type_id).toBe("text");
    expect((await resolve({ ...line(null), ...pick("none", "offer") }, line("line"))).supply_type_id).toBeNull();
    expect((await resolve({ ...line(null), ...pick("both", "offer") }, line("line"))).supply_type_id).toBe("declared");
  });

  const uuid = (n: number) => `5a600000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const stated = (source: number, kind = "supplier") => ({ fo_price_origin: { selection_id: uuid(90), kind, source_id: uuid(source), transport_mode: "included" } });

  it("keeps the family written with the complete origin of its offer, none included", async () => {
    tables.products.push({ id: uuid(21), supply_type_id: "declared", product_type: null, reference_transport_mode: "included" } as never);
    tables.supplier_pricebook.push({ id: uuid(41), product_id: uuid(21), transport_mode: "included" } as never);
    const resolve = createFoPriceResolver(catalogue, "tenant");
    const chosen = { product_id: uuid(21), selected_supplier_price_id: uuid(41) };
    await resolve.preload([{ ...line(null), ...chosen }]);
    for (const family of ["line", null]) {
      expect((await resolve({ ...line(family), ...chosen, ...stated(41) }, line(family))).supply_type_id).toBe(family);
      expect((await resolve({ ...line(family), ...chosen, ...stated(41) })).supply_type_id).toBe(family);
    }
    // Another source, or an origin the write does not change, states nothing.
    expect((await resolve({ ...line("line"), ...chosen, ...stated(42) }, line("line"))).supply_type_id).toBe("declared");
    expect((await resolve({ ...line("line"), ...chosen, ...stated(41) }, { ...line("line"), ...stated(41) })).supply_type_id).toBe("declared");
  });

  it("derives nothing for an update that states a null origin", async () => {
    const resolve = createFoPriceResolver(catalogue, "tenant");
    const back = { ...line("line"), ...pick("both", "article") };
    expect(await resolve(back, line("line"), true)).toEqual(back);
    expect(await resolve(back, line("line"))).toMatchObject({ supply_type_id: "declared", fo_price_origin: { kind: "reference" } });
  });
});
