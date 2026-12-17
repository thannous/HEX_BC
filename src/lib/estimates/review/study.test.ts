import { describe, expect, it, vi } from "vitest";
import { siteFoPriceOrigin } from "../fo-price-origin";
import type { PriceBook, Tariff } from "../consultation/prices";
import { crossCheck, dossierReview } from "./before-send-documents";
import { mappedDemands } from "./before-send-takeoff";
import type { Card } from "./contract";
import type { Item, Line } from "./lines";
import { reviewPurchase, studyCounts, studyCoverage, studyRows, toObtain } from "./study";

const item = (patch: Partial<Item> = {}): Item => ({
  id: "a", title: "Filtre", product_id: "p", item_type: "line", quantity: 3, unit_code: "u", parent_id: null,
  line_nature: "supply_and_labor", pricing_status: "priced", unit_price_ht_cents: null,
  h_mo_per_unit: 1, pu_ht_cents: 2600, ...patch,
} as Item);
const offer: Tariff = { unit_price_cents: 200, unit: "u", supplier: "Négoce fictif", product: "p", is_active: true,
  currency: "EUR", valid_from: "2026-12-01", valid_to: "2027-03-01", date: "2026-12-01" };
const book: PriceBook = { tariffs: new Map([["ok", offer], ["expired", { ...offer, valid_to: "2026-12-06" }],
  ["free", { ...offer, unit_price_cents: 0, zero_price_kind: "free" }]]),
  references: new Map(), currency: "EUR", today: "2026-12-17", staleDays: 120 };
const supply = (item: Item) => reviewPurchase(item, book)?.state;
const build = (items: Item[], cards: Card[] = [], related = new Map<Card, string[]>()) =>
  studyRows(items, items.map(i => ({ id: i.id, name: i.title, qty: i.quantity, unit: "u", supply: i.unit_price_ht_cents,
    pu: i.pu_ht_cents, gross: 7800, priced: true, hours: "3", cadence: 1, parent: i.parent_id } as unknown as Line)),
  book, new Set(), cards, related, JSON.stringify);
describe("Revue d’étude par poste", () => {
  it("détecte le coût absent malgré la pose et le prix imposé, distingue inclus, gratuit et pose seule", () => {
    expect(supply(item({ imposed_pu_ht_cents: 4500 }))).toBe("missing");
    expect(supply(item({ line_nature: "labor_only" }))).toBe("missing");
    expect(supply(item({ line_nature: "pose_only" }))).toBeUndefined();
    expect(supply(item({ pricing_status: "included" }))).toBeUndefined();
    expect(supply(item({ unit_price_ht_cents: 0 }))).toBe("missing");
    expect(supply(item({ unit_price_ht_cents: 0, selected_supplier_price_id: "free" }))).toBe("documented");
    expect(supply(item({ unit_price_ht_cents: 200, selected_supplier_price_id: "expired" }))).toBe("replace");
    expect(supply(item({ unit_price_ht_cents: 200 }))).toBe("check");
    expect(supply(item({ unit_price_ht_cents: 210, selected_supplier_price_id: "ok" }))).toBe("check");
  });
  it("conserve la preuve de l’offre chantier et sa réserve de validité", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
      const result = reviewPurchase(item({ unit_price_ht_cents: 200, quantity: null, fo_price_origin:
        siteFoPriceOrigin({ supplier: "Fictif", offerDate: "2026-12-01", document: "Bordereau A", transportIncluded: true }) }), book);
      expect(result?.state).toBe("documented");
      expect(result?.reasons).toContain("Validité inconnue");
      expect(result?.reasons).toContain("Quantité à préciser");
    } finally { vi.useRealTimers(); }
  });
  it("compte 126 postes fictifs, dont 101 fournitures, avant toute pagination et une seule alerte commune", () => {
    const card: Card = { titre: "Écart de PU", niveau: "controle", constat: "Contrôle", ligne: "0" };
    const items = Array.from({ length: 126 }, (_, i) => item({ id: String(i), quantity: i < 3 ? null : 3,
      unit_price_ht_cents: i < 30 ? null : 200,
      selected_supplier_price_id: i >= 30 && i < 53 ? "expired" : i >= 92 && i < 101 ? "ok" : null,
      line_nature: i >= 101 ? "pose_only" : "supply_and_labor" }));
    const { rows } = build(items, [card], new Map([[card, items.map(i => i.id)]]));
    expect(studyCounts(rows)).toEqual({ purchases: 101, missing: 30, replace: 23, check: 39,
      documented: 9, quantities: 3, labor: 0, controls: 1 });
    expect(rows.filter(toObtain)).toHaveLength(53);
    expect(rows[125].controls).toEqual([0]);
    expect(rows[0].quantity).toBeNull();
  });
  it("ne cumule que les bruts couverts et laisse le montant inconnu sans ligne exploitable", () => {
    const { rows } = build([item(), item({ id: "pose", line_nature: "pose_only" }),
      item({ id: "coût sans preuve", unit_price_ht_cents: 200 }),
      item({ id: "offre", selected_supplier_price_id: "ok", unit_price_ht_cents: 200 })]);
    expect(studyCoverage(rows)).toEqual({ covered: 2, total: 4, cents: 15600 });
    expect(studyCoverage([rows[0], { ...rows[1], provisional: true }, { ...rows[3], active: false }]))
      .toEqual({ covered: 0, total: 2, cents: null });
    expect(studyCoverage([{ ...rows[3], quantity: null }, { ...rows[3], laborIssue: "Taux absent" }]).cents).toBeNull();
  });
  it("invalide la décision liée à une ligne DPGF sans poste ni pièce quand sa preuve change", () => {
    function keys(id: string, quantity: number, unit = "u", revision = "A") {
      const dossier = dossierReview();
      mappedDemands(dossier, [{ id: "r", payload: { row_index: 2, mapped_row: { designation: "Vanne", unit, quantity } } }],
        { id, filename: "DPGF.xlsx", updated_at: revision }, [], []);
      crossCheck(dossier, [], [], "", String);
      expect(dossier.cards).toHaveLength(1);
      const card: Card = { titre: "Poste indépendant", niveau: "controle", constat: "Quantité à vérifier" };
      return studyRows([], [], book, new Set(), [...dossier.cards, card], new Map(), JSON.stringify,
        undefined, dossier.evidence).cards;
    }
    const original = keys("premier", 2);
    for (const updated of [keys("suivant", 2), keys("premier", 20), keys("premier", 2, "ml"), keys("premier", 2, "u", "B")]) {
      expect(updated[0]).not.toBe(original[0]);
      expect(updated[1]).toBe(original[1]);
    }
  });
  it("conserve les cadrages quand seul le prix change et les renouvelle si la provenance du métré change", () => {
    const a = build([item()]).rows[0];
    const b = build([item({ unit_price_ht_cents: 1000 })]).rows[0];
    expect(a.technicalKey).toBe(b.technicalKey);
    expect(a.fingerprint).not.toBe(b.fingerprint);
    expect(a.technicalKey).not.toBe(build([item({ source_page: 2 })]).rows[0].technicalKey);
  });
});
