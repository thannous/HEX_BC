import { describe, expect, it } from "vitest";
import { comparisonTotals, evaluateOffer, materialList, productOf, type Book, type Part } from "./net-prices";
import { createBatch, manualNeed, sellerDocument, toDraftLine, workspaceSchema } from "./drafts";
import { offerSummary } from "./quote";

const id = crypto.randomUUID(),
  supplier = crypto.randomUUID(),
  today = "2026-12-07";
const book: Book = {
  admin: true,
  articles: [
    {
      id,
      reference: "INT-R20",
      designation: "Raccord",
      details: "DN20",
      price: 400,
      quantity: 1,
      transport: null,
      old: false,
      unit: "u",
      revision: "V1",
    },
  ],
  sellers: [{ id: supplier, name: "Atelier" }],
  links: [
    { product_id: id, supplier_id: supplier, supplier_sku: "A20", reference_needs_review: false, is_active: true },
  ],
};
function request() {
  const batch = createBatch(
    [
      {
        key: id,
        basis: "V1",
        title: "Raccord",
        details: "DN20",
        unit: "u",
        quantity: 20,
        measured: null,
        estimate: null,
        sources: ["INT-R20"],
        lines: [],
        indices: [],
      },
    ],
    ["Atelier"],
    today,
    "EUR",
    [],
  );
  const r = batch.recipients[0];
  r.supplierId = supplier;
  r.date = today;
  r.articles[0].price = "3,50";
  return batch;
}
const part = (assembly_id: string, quantity: number): Part => ({
  assembly_id,
  product_id: id,
  default_quantity: quantity,
  unit: "u",
  cost_type: "material",
  title: "Raccord",
});
const edge = (parent_assembly_id: string, child_assembly_id: string, quantity: number) => ({
  parent_assembly_id,
  child_assembly_id,
  quantity,
});
const root = (id: string) => ({ id, quantity: 2 });

describe("Articles et sous-ouvrages", () => {
  it("additionne le raccord partagé, y compris les occurrences réelles de deux parents, sans recompter le kit sélectionné", () => {
    const result = materialList(
      [root("A"), root("B"), root("C")],
      [part("A", 2), part("C", 1), { ...part("B", 5), cost_type: "labor" }],
      [edge("A", "C", 3), edge("B", "D", 2), edge("D", "C", 1.5)],
    );
    expect(result.included).toEqual(["C"]);
    expect(result.totals.size).toBe(1);
    expect(result.totals.get(id)?.toNumber()).toBe(16);
  });
  it("signale un composant non lié et refuse les cycles", () => {
    expect(materialList([root("A")], [{ ...part("A", 1), product_id: null }], []).issues.has("Raccord")).toBe(true);
    expect(() => materialList([root("A")], [], [edge("A", "B", 1), edge("B", "A", 1)])).toThrow("circulaire");
  });
});

describe("Tarifs personnalisés", () => {
  it("accepte le net seul, retrouve le SKU, garde les codes et prix hors du message public", () => {
    const b = request(),
      r = b.recipients[0];
    r.articles[0].retained = true;
    const saved = workspaceSchema.parse({ batches: [b], whole: [], manual: [], choices: {} }).batches[0];
    expect(evaluateOffer(saved, 0, 0, book, today).tariff).toMatchObject({
      product: id,
      supplier,
      sku: "A20",
      net: 350,
    });
    expect(saved.recipients[0].articles[0].retained).toBe(true);
    const doc = sellerDocument(b, r);
    expect(doc?.parts.join(" ")).toContain("Raccord");
    expect(JSON.stringify(doc)).not.toMatch(/INT-R20|3,50|A20/);
  });
  it("n'autorise pas une correspondance inactive, un homonyme ou une référence interne modifiée", () => {
    const b = request();
    expect(
      evaluateOffer(b, 0, 0, { ...book, links: [{ ...book.links[0], is_active: false }] }, today).tariff,
    ).toBeNull();
    expect(
      evaluateOffer(b, 0, 0, { ...book, sellers: [{ id: crypto.randomUUID(), name: "Atelier" }] }, today).tariff,
    ).toBeNull();
    b.lines[0].basis = "ancienne révision";
    expect(evaluateOffer(b, 0, 0, book, today).tariff).toBeNull();
  });
  it("écarte lots incomplets, prix chantier, offres périmées et dates hors plafond", () => {
    const b = request(),
      r = b.recipients[0],
      a = r.articles[0];
    const evaluate = () => evaluateOffer(b, 0, 0, book, today);
    a.pack = 6;
    expect(evaluate().issue).toMatch(/Lot/);
    expect(offerSummary(b, r).total).toBeNull();
    a.pack = 5;
    expect(evaluate().tariff?.pack).toBe(5);
    a.reusable = false;
    expect(evaluate().tariff).toBeNull();
    a.reusable = true;
    r.validUntil = "2026-12-01";
    expect(evaluate().tariff).toBeNull();
    r.validUntil = "2027-07-08";
    expect(evaluate().tariff).toBeNull();
  });
  it("réserve au responsable l’enregistrement des conditions de transport", () => {
    const b = request();
    b.recipients[0].transport = "included";
    expect(evaluateOffer(b, 0, 0, { ...book, admin: false }, today)).toMatchObject({
      tariff: null,
      reason: "Transport à enregistrer par un responsable",
    });
    expect(evaluateOffer(b, 0, 0, book, today).tariff?.transport).toBe("included");
  });
  it("écarte du catalogue un lot dont le total est une fraction de centime", () => {
    const b = request();
    const a = b.recipients[0].articles[0];
    a.pack = 0.5;
    a.price = "3,51";
    expect(evaluateOffer(b, 0, 0, book, today)).toMatchObject({
      tariff: null,
      reason: "Unité ou prix du lot à vérifier",
    });
    a.price = "3,50";
    expect(evaluateOffer(b, 0, 0, book, today).tariff).toMatchObject({ lot: true, pack: 0.5, net: 350 });
  });
  it("autorise les longueurs fractionnaires sans conditionnement imposé", () => {
    const b = request();
    b.lines[0].quantity = 1.5;
    expect(evaluateOffer(b, 0, 0, book, today).tariff?.net).toBe(350);
  });
  it("sépare les prix nouveaux des économies et arrondit par ligne", () => {
    expect(
      comparisonTotals([
        { old: 501, net: 455, quantity: 1.5 },
        { old: null, net: 250, quantity: 2 },
      ]),
    ).toEqual({ total: 1183, delta: -69, comparable: 1 });
  });
});

it("rapproche un besoin manuel sans créer de ligne de devis ni divulguer la référence", () => {
  const entry = { key: "manuel", title: "Coude", lot: "Tube", unit: "u", quantity: 3 };
  const need = manualNeed({ ...entry, catalogue: { id, reference: "PRIVE-7" } });
  const line = toDraftLine(need, "3")!;
  expect(productOf(line, [need])).toBe(id);
  expect(line.lines).toEqual([]);
  expect(productOf(line, [manualNeed(entry)])).toBeUndefined();
  expect(productOf({ ...line, unit: "m" }, [need])).toBeUndefined();
  expect(productOf(line, [manualNeed({ ...entry, catalogue: { id: crypto.randomUUID(), reference: "PRIVE-7" } })])).toBeUndefined();
  const batch = createBatch([line], ["Atelier"], "2027-01-05", "EUR", [need]);
  const doc = sellerDocument(batch, batch.recipients[0]);
  expect(doc).not.toBeNull();
  expect(JSON.stringify(doc)).not.toContain("PRIVE-7");
  expect(JSON.stringify(doc)).not.toContain(id);
  expect(evaluateOffer(batch, 0, 0, book, today, [need]).tariff).toBeNull();
});
