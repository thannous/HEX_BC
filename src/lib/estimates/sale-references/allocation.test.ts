import { describe, expect, it } from "vitest";
import { quantityAmountCents } from "@/lib/money";
import type { Item } from "../review/lines";
import { saleSubjects, type SaleSubject } from "../review/sales-history";
import { salePatches, saleTotal } from "./allocation";

function line(id: string, quantity: number, pu: number): Item {
  return { id, version_id: "v", parent_id: "kit", item_type: "line", pricing_status: "priced", line_nature: "supply_only",
    unit_code: "u", product_id: id, title: "Tube", quantity, pu_ht_cents: pu, unit_price_ht_cents: 100 } as Item;
}

function kit(quantity: number, lines: Item[]): SaleSubject {
  return { id: "kit", unit: "ml", quantity, kit: true, key: "k", lines };
}

describe("PU de référence d’une ligne de devis", () => {
  it("respecte l’arrondi monétaire sans toucher à la quantité ou aux coûts", () => {
    expect(saleTotal(1.005, 100)).toBe(101);
    expect(saleTotal(1.0001, 123)).toBeNull();
    expect(saleTotal(1e8, 3000)).toBeNull();
    const item = line("article", 8, 0);
    const result = salePatches({ ...kit(8, [item]), kit: false }, 1250, "date");
    expect(result?.[0].patch).toEqual({ imposed_pu_ht_cents: 1250 });
    expect(result?.[0].expectedVersion).toEqual({ id: "v", token: "date" });
    expect(item.unit_price_ht_cents).toBe(100);
  });
  it("ne modifie que les PU des composants et réconcilie les centimes avant l’écriture", () => {
    const subject = kit(3, [line("a", 3, 100), line("b", 1, 300)]);
    const entries = salePatches(subject, 201, "t")!;
    const total = entries.reduce((sum, entry, i) =>
      sum + quantityAmountCents(subject.lines[i].quantity!, entry.patch.imposed_pu_ht_cents!), 0);
    expect(total).toBe(603);
    expect(salePatches(subject, null, "t")?.map(e => e.patch)).toEqual([
      { imposed_pu_ht_cents: null }, { imposed_pu_ht_cents: null },
    ]);
  });
  it("refuse les ventilations impossibles ou sans pondération", () => {
    expect(salePatches(kit(1, [line("a", 2, 100)]), 101, "t")).toBeNull();
    expect(salePatches(kit(3, [line("a", 3, 0), line("b", 1, 1)]), 500, "t")).toBeNull();
  });
  it("inclut les pièces pour mémoire dans le périmètre, jamais dans la ventilation", () => {
    const root = { id: "kit", item_type: "section", title: "Réseau", parent_id: null, source_metadata: {
      kit_metier: true, assembly_id: "assembly", ouvrage_quantity: 2, ouvrage_unit: "u",
    } } as unknown as Item;
    const priced = line("a", 2, 100);
    const included: Item = { ...line("b", 2, 0), pricing_status: "included", product_id: null,
      source_metadata: { library_origin: { assembly_id: "assembly", assembly_item_id: "member" } } };
    const [subject] = saleSubjects([root, priced, included]);
    expect(subject.lines).toEqual([priced]);
    expect(subject.key).not.toEqual(saleSubjects([root, priced])[0].key);
    expect(saleSubjects([root, priced, { ...included, source_metadata: null }])).toHaveLength(0);
  });
});
