import { describe, expect, it } from "vitest";

import {
  isKitArticleLine,
  kitLineSourcePatch,
  localDay,
  parseEstimateLinePriceSources,
  selectedTariffExpiredSince,
  kitLineKey,
  kitPriceChoices,
  kitPriceOptionsHaveTariffs,
  kitPriceSuppliers,
  parseKitPriceOptions,
  resolveKitLineSource,
  type KitPriceOptions,
} from "./kit-price-sources";

const id = (suffix: string) => `c8a00000-0000-4000-8000-${suffix.padStart(12, "0")}`;
const tariff = (suffix: string, supplier: string, name: string, price: number) => ({
  supplier_price_id: id(suffix), supplier_id: id(supplier), supplier_name: name, supplier_reference: null, unit: "ml",
  line_price_cents: price, valid_from: "2026-12-01", valid_to: "2027-03-01", validity_end: "2027-03-01",
  validity_state: "current" as const,
});

const options: KitPriceOptions = parseKitPriceOptions({
  day: "2026-12-09",
  currency: "EUR",
  kits: [
    {
      assembly_id: id("401"), name: "Kit tube",
      lines: [
        { assembly_item_id: id("501"), assembly_id: id("401"), title: "Tube", unit: "ml", product_id: id("121"),
          product_reference: "KP-1", product_designation: "Tube", reference_price_cents: 1000,
          tariffs: [tariff("301", "111", "Acier", 900), tariff("305", "111", "Acier", 901), tariff("302", "112", "Bois", 950)] },
        { assembly_item_id: id("502"), assembly_id: id("401"), title: "Collier", unit: "u", product_id: id("122"),
          product_reference: "KP-2", product_designation: "Collier", reference_price_cents: 300,
          tariffs: [tariff("310", "111", "Acier", 250)] },
      ],
    },
    {
      assembly_id: id("403"), name: "Kit collier",
      lines: [
        { assembly_item_id: id("506"), assembly_id: id("403"), title: "Collier seul", unit: "u", product_id: id("122"),
          product_reference: "KP-2", product_designation: "Collier", reference_price_cents: 300, tariffs: [] },
      ],
    },
  ],
});
const [tubeKit, collierKit] = options.kits;
const [tube, collier] = tubeKit.lines;

describe("kit price sources", () => {
  it("refuses a malformed answer", () => {
    expect(() => parseKitPriceOptions({ day: "2026-12-09", currency: "EUR", kits: [{ assembly_id: "x" }] })).toThrow();
  });

  it("starts every line on the reference price", () => {
    expect(resolveKitLineSource(tube, null, undefined)).toEqual({ kind: "reference", priceCents: 1000 });
    expect(kitPriceChoices(tubeKit, null, {})).toEqual([]);
  });

  it("lists the suppliers with a valid tariff, with the number of lines they price", () => {
    expect(kitPriceSuppliers(options)).toEqual([
      { supplierId: id("111"), name: "Acier", lineCount: 2 },
      { supplierId: id("112"), name: "Bois", lineCount: 1 },
    ]);
    expect(kitPriceOptionsHaveTariffs(options)).toBe(true);
    expect(kitPriceOptionsHaveTariffs({ ...options, kits: [collierKit] })).toBe(false);
  });

  it("applies the global supplier to every line it has a tariff for, its cheapest one", () => {
    expect(kitPriceChoices(tubeKit, id("111"), {})).toEqual([
      { assembly_item_id: id("501"), supplier_price_id: id("301") },
      { assembly_item_id: id("502"), supplier_price_id: id("310") },
    ]);
    // Bois has no tariff for the collar: it keeps the reference price.
    expect(kitPriceChoices(tubeKit, id("112"), {})).toEqual([{ assembly_item_id: id("501"), supplier_price_id: id("302") }]);
    expect(resolveKitLineSource(collier, id("112"), undefined)).toEqual({ kind: "reference", priceCents: 300 });
    expect(kitPriceChoices(collierKit, id("111"), {})).toEqual([]);
  });

  it("lets one line take another valid tariff or go back to the reference price", () => {
    const overrides = { [kitLineKey(tubeKit.assembly_id, tube)]: id("302"), [kitLineKey(tubeKit.assembly_id, collier)]: "reference" };
    expect(kitPriceChoices(tubeKit, id("111"), overrides)).toEqual([{ assembly_item_id: id("501"), supplier_price_id: id("302") }]);
    expect(resolveKitLineSource(tube, id("111"), id("302"))).toMatchObject({ kind: "supplier", priceCents: 950 });
  });

  it("never sends a tariff the line was not offered", () => {
    expect(resolveKitLineSource(collier, null, id("301"))).toEqual({ kind: "reference", priceCents: 300 });
  });
});

describe("kit line price sources in the estimate (lot C)", () => {
  const sources = parseEstimateLinePriceSources({
    item_id: id("701"), version_id: id("601"), day: "2026-12-09", currency: "EUR", unit: "ml",
    product_id: id("121"), product_reference: "KP-1", product_designation: "Tube", reference_price_cents: 1000,
    current: { supplier_price_id: id("303"), supplier_name: "Acier", supplier_reference: null,
      valid_from: "2026-07-01", valid_to: "2026-12-05", validity_end: "2026-12-05", validity_state: "expired" },
    tariffs: [{ ...tariff("301", "111", "Acier", 900), transport_mode: "included" }],
  });

  it("reads the server's sources, the expired current tariff included", () => {
    expect(sources.current?.validity_state).toBe("expired");
    expect(sources.tariffs.map((entry) => entry.supplier_price_id)).toEqual([id("301")]);
    expect(() => parseEstimateLinePriceSources({ ...sources, tariffs: [{ ...sources.tariffs[0], validity_state: "expired" }] }))
      .toThrow();
  });

  it("patches an engine 1 line with the price and the tariff only", () => {
    expect(kitLineSourcePatch(sources, id("301"), false)).toEqual({ unit_price_ht_cents: 900, selected_supplier_price_id: id("301") });
    expect(kitLineSourcePatch(sources, "reference", false)).toEqual({ unit_price_ht_cents: 1000, selected_supplier_price_id: null });
  });

  it("records the price origin on an engine 3 line", () => {
    expect(kitLineSourcePatch(sources, id("301"), true)).toMatchObject({
      unit_price_ht_cents: 900, selected_supplier_price_id: id("301"),
      fo_price_origin: { kind: "supplier", source_id: id("301"), transport_mode: "included" },
    });
    expect(kitLineSourcePatch(sources, "reference", true)).toMatchObject({
      unit_price_ht_cents: 1000, selected_supplier_price_id: null,
      fo_price_origin: { kind: "reference", source_id: id("121") },
    });
  });

  it("gives an engine 3 line the family of its article with the price, when it has one", () => {
    const declared = { ...sources, article_supply_type_id: id("401") };
    for (const key of [id("301"), "reference"] as const) {
      expect(kitLineSourcePatch(declared, key, true)).toMatchObject({ supply_type_id: id("401") });
      expect(kitLineSourcePatch(sources, key, true)).not.toHaveProperty("supply_type_id");
      expect(kitLineSourcePatch(declared, key, false)).not.toHaveProperty("supply_type_id");
    }
  });

  it("never patches a tariff that is not offered today", () => {
    expect(kitLineSourcePatch(sources, id("303"), false)).toBeNull();
  });

  it("says since when a held tariff has expired, by the one validity rule", () => {
    expect(selectedTariffExpiredSince({ valid_from: "2026-07-01", valid_to: "2026-12-05" }, "2026-12-09")).toBe("2026-12-06");
    expect(selectedTariffExpiredSince({ valid_from: "2026-07-01", valid_to: "2026-12-09" }, "2026-12-09")).toBeNull();
    // Six months after valid_from, even when valid_to is later.
    expect(selectedTariffExpiredSince({ valid_from: "2026-05-01", valid_to: "2026-12-31" }, "2026-12-09")).toBe("2026-11-02");
    expect(selectedTariffExpiredSince({ valid_from: "2026-12-10", valid_to: "2027-01-31" }, "2026-12-09")).toBeNull();
    expect(selectedTariffExpiredSince(null, "2026-12-09")).toBeNull();
    expect(selectedTariffExpiredSince({ valid_from: null, valid_to: "2026-12-05" }, "2026-12-09")).toBeNull();
  });

  it("only offers a source change on article lines inserted from a kit", () => {
    expect(isKitArticleLine({ item_type: "line", source_provider: "assembly_library", product_id: id("121") })).toBe(true);
    expect(isKitArticleLine({ item_type: "line", source_provider: "assembly_library", product_id: null })).toBe(false);
    expect(isKitArticleLine({ item_type: "line", source_provider: "manual", product_id: id("121") })).toBe(false);
    expect(isKitArticleLine({ item_type: "section", source_provider: "assembly_library", product_id: id("121") })).toBe(false);
  });

  it("reads today on the user's calendar", () => {
    expect(localDay(new Date(2026, 11, 9, 23, 30))).toBe("2026-12-09");
  });
});
