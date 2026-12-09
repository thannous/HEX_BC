import { describe, expect, it } from "vitest";

import {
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
