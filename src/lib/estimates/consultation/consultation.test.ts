import { describe, expect, it } from "vitest";
import {
  fixturePoste, fixtureAnswer, fixtureItemTable, fixtureReading, FIXTURE_MEMBER, FIXTURE_ITEM_PROJECT, fixtureItemId,
} from "@/lib/takeoff/item-table.test-fixtures";
import { resizeOuvrage } from "../ouvrage-quantity";
import { changesSince, createBatch, decision, manualNeed, matchesSupplySelection, previewMessage, quantityOf, toDraftLine, workspaceSchema } from "./drafts";
import { retainedMeasure } from "./measurements";
import { collectSupplies, consultationNeeds, needReviews, type Item } from "./needs";
import { priceReview, purchaseCost, type PriceBook, type Tariff } from "./prices";

const book: PriceBook = { tariffs: new Map(), references: new Map(), currency: "EUR", today: "2026-12-13", staleDays: 90 };
const title = "Tube cuivre DN 20";
const line = (extra: Partial<Item> = {}) => ({ id: "tube", item_type: "line", title, quantity: 100, unit_code: "ml",
  unit_price_ht_cents: 1385, pu_ht_cents: 2200, pricing_status: "priced", line_nature: "supply_only",
  parent_id: null, source_metadata: {}, ...extra } as Item);
const valve = line({ id: "valve", title: "Vanne", quantity: 2, unit_code: "u", unit_price_ht_cents: 0, parent_id: "kit" });
const kit = line({ id: "kit", title: "Collecteur", item_type: "section", source_metadata: { kit_metier: true } });

function plans(second = 50, index = "A", current = true, pages = [1, 2]) {
  const proofs = new Map();
  const readings = [30, second].map((qty, i) => {
    const answer = fixtureAnswer("measured", qty, { quantity: { quantity: qty, unit: "m" } });
    answer.observations[0].unit = "m";
    answer.observations[0].row = { quantity: qty, unit: "m", isVerified: true, isExcluded: false };
    const plan = i ? "plan-r1" : "plan-rdc";
    proofs.set(answer.answerId, { name: plan, index: i ? index : "A", current, generation: i ? index : "A", pages });
    return fixtureReading(1, plan, answer, { kind: "accepted", actorId: FIXTURE_MEMBER, revision: 1, at: "2026-12-01T09:00:00Z" });
  });
  const row = fixtureItemTable({ items: [fixturePoste(1, title, { expectedUnit: "m", sectionPath: [] })], readings }).page.lines[0];
  return retainedMeasure(row, { plans: proofs, projectId: FIXTURE_ITEM_PROJECT, versionId: fixtureItemId(3), listRevision: "liste" })!;
}
const needs = (items: Item[], measures: ReturnType<typeof plans>[] = [], whole: string[] = []) =>
  consultationNeeds(collectSupplies(items, measures, book), whole, book);

describe("Consultation depuis les quantités retenues", () => {
  it("propose 30 + 50 m au lieu de 100, avec les deux plans, et sépare DN et unités", () => {
    const rows = needs([line(), line({ id: "dn", title: "Tube cuivre DN 25" }), line({ id: "u", unit_code: "u" })], [plans()]);
    expect(rows).toHaveLength(3);
    const tube = rows.find(row => row.measured)!;
    expect(tube).toMatchObject({ measured: 80, estimate: 100, proposed: 80 });
    expect(tube.measured! - tube.estimate!).toBe(-20);
    expect(tube.measures[0].plans.map(p => [p.quantity, p.unit, p.index])).toEqual([[30, "m", "A"], [50, "m", "A"]]);
    expect(tube.measures[0].plans[0].href).toContain("plan=plan-rdc");
    expect(tube.lines[0].cost.cents).toBe(1385);
  });
  it("écarte la pose, la main-d’œuvre et les postes hors périmètre, y compris si un prix existe", () => {
    expect(needs([line({ line_nature: "pose_only" }), line({ line_nature: "labor_only" }),
      line({ pricing_status: "out_of_scope" })], [plans()])).toEqual([]);
  });
  it("ne prévalide pas une modification de pages, un indice retiré ou une anomalie de ventilation", () => {
    for (const m of [plans(50, "B", false), plans(50, "A", true, [2])]) {
      const [need] = needs([line()], [m]);
      expect(need.proposed).toBeNull();
      expect(decision(need, {}).selected).toBe(false);
    }
    const meta = (id: string) => ({ takeoff_item_send: { item_id: id } });
    const first = line({ source_metadata: meta(fixtureItemId(1)) });
    for (const items of [[{ ...first, title: "Tube cuivre DN32" }], [{ ...first, unit_code: "u" }],
      [first, line({ id: "second", source_metadata: meta(fixtureItemId(2)) })]]) {
      const [row] = needs(items, [plans()]);
      expect(row.proposed).toBeNull();
      expect(row.issue).toBeTruthy();
    }
  });
  it("10 kits de 2 vannes donnent 20, le kit complet remplace uniquement son propre détail", () => {
    const sized = resizeOuvrage([kit, valve], "kit", 10, true);
    const [detail] = needs(sized);
    expect(detail).toMatchObject({ kind: "Composant", proposed: 20, state: "missing" });
    expect(detail.lines[0].coefficient).toBe(2);
    const rows = needs([...sized, { ...valve, parent_id: null, id: "separate", quantity: 3 }], [], ["kit"]);
    expect(rows).toHaveLength(2);
    expect(rows.find(n => n.kind === "Kit")).toMatchObject({ state: "missing", proposed: 10, details: "2 u de Vanne par kit" });
    expect(rows.find(n => n.kind === "Article")?.proposed).toBe(3);
    expect(needs(sized, [{ ...plans(), title: "Vanne", unit: "u" }])).toMatchObject([{ proposed: null }]);
  });
  it("conserve le coefficient exact du kit quand la quantité appliquée est arrondie", () => {
    const sized = resizeOuvrage([kit, { ...valve, quantity: 0.333 }], "kit", 0.5, true);
    expect(needs(sized)[0].proposed).toBe(0.167);
    expect(needs(sized, [], ["kit"])[0].details).toBe("0,333 u de Vanne par kit");
  });
  it("alerte au changement d’indice même à quantité égale, garde l’ajustement initial et montre le delta", () => {
    const [tube] = needs([line()], [plans()]);
    const batch = createBatch([toDraftLine(tube, "85")!], ["Négoce A"], "2027-01-05", "EUR", [tube]);
    const old = structuredClone(batch);
    expect(changesSince(batch, [tube])).toEqual([]);
    expect(changesSince(batch, needs([line()], [plans(50, "B")]))[0]).toContain("plan-r1 · indice A → plan-r1 · indice B");
    expect(changesSince(batch, needs([line()], [...tube.measures, { ...plans(), id: "autre", title: "Coude" }])))
      .toEqual(["Nouveau poste · Coude · 80 m"]);
    expect(changesSince(batch, needs([line()], [plans(56, "B")]))[0]).toContain("80 ml → 86 ml (+6 ml)");
    expect(batch).toEqual(old);
    batch.lines[0].lines = ["another"];
    expect(changesSince(batch, [tube])).toHaveLength(1);
  });
});

describe("Prix d’achat et communication", () => {
  const tariff: Tariff = { date: "2026-12-01", unit: "ml", unit_price_cents: 1385, currency: "EUR", valid_from: "2026-12-01",
    valid_to: "2027-05-01", supplier: "Négoce A", product: "A", is_active: true, min_quantity: 70 };
  const review = (patch: Partial<Tariff>, quantity = 80) => priceReview(purchaseCost(
    line({ selected_supplier_price_id: "selected", product_id: "A" }),
    { ...book, tariffs: new Map([["selected", { ...tariff, ...patch }]]) }), quantity, "ml", book);
  it("traite minimum, conditionnement, date plafonnée, offre retirée et montant indexé", () => {
    expect(review({}).state).toBe("current");
    expect(review({ valid_from: "2026-05-31" }).state).toBe("expired");
    expect(review({ is_active: false }).state).toBe("check");
    expect(review({ unit: "barre" }).state).toBe("check");
    expect(review({ unit: "barre", estimate_unit_code: "ml", estimate_units_per_purchase_unit: 4, min_quantity: 20,
      adjusted: 5540 }).state).toBe("current");
    expect(review({}, 30).reasons).toContain("Minimum 70 ml");
    expect(review({ currency: "GBP" }).state).toBe("check");
  });
  it("distingue un prix manquant d’un prix expiré, gratuit ou inclus", () => {
    const noPrice = priceReview(null, 80, "ml", book);
    expect(matchesSupplySelection("missing", noPrice.state)).toBe(true);
    const expired = review({ valid_from: "2026-05-31" });
    expect(matchesSupplySelection("missing", expired.state)).toBe(false);
    expect(matchesSupplySelection("review", expired.state)).toBe(true);
    expect(matchesSupplySelection("review", review({}).state)).toBe(false);
    expect(matchesSupplySelection("all", review({}).state)).toBe(true);
    for (const zero_price_kind of ["free", "included"] as const) {
      const cost = purchaseCost(line({ unit_price_ht_cents: 0, selected_supplier_price_id: "selected", product_id: "A" }),
        { ...book, tariffs: new Map([["selected", { ...tariff, unit_price_cents: 0, zero_price_kind }]]) });
      expect(matchesSupplySelection("missing", priceReview(cost, 80, "ml", book).state)).toBe(false);
    }
  });
  it("deux lignes de 50 ne satisfont pas le minimum de 70 de chaque fournisseur", () => {
    const rows = ["A", "B"].map(id => line({ id, product_id: "A", quantity: 50, selected_supplier_price_id: id }));
    const groups = collectSupplies(rows, [], { ...book, tariffs: new Map([["A", tariff], ["B", { ...tariff, supplier: "Négoce B" }]]) });
    const [need] = consultationNeeds(groups, [], book);
    expect(need).toMatchObject({ proposed: 100, state: "check" });
    for (const review of needReviews(need, 100, book).reviews) expect(review.reasons).toContain("Minimum 70 ml");
  });
  it("affiche l’écart de volume d’une référence de 800 m", () => {
    const id = fixtureItemId(2);
    const cost = purchaseCost(line({ product_id: id, fo_price_origin: {
      selection_id: fixtureItemId(3), kind: "reference", source_id: id, transport_mode: null,
    } }), { ...book, references: new Map([[id, { unit: "m", cents: 1385, quantity: 800, date: "2026-11-28", currency: "EUR" }]]) });
    expect(priceReview(cost, 80, "ml", book).reasons.join(" ")).toContain("800 m");
    expect(priceReview(cost, 800, "ml", book).state).toBe("current");
  });
  it("isole les deux demandes sans coûts, références ni offres concurrentes et conserve le hors catalogue", () => {
    const [tube] = needs([line({ description: "Note privée 13,85 €" })], [plans()]);
    const manual = manualNeed({ key: "manual", title: "Raccord spécial", unit: "u", quantity: 3, lot: "" });
    const batch = createBatch([toDraftLine(tube, "82,5")!, toDraftLine(manual, "3")!],
      ["Fournisseur A", "Fournisseur B"], "2027-01-02", "EUR", [tube, manual]);
    batch.recipients[0].reference = "Interne 345";
    batch.recipients[0].articles[0].price = "50,99";
    batch.recipients[0].articles[0].details = "PN16";
    const next = createBatch(batch.lines, ["Fournisseur B", "Fournisseur A"], "2027-01-03", "USD", [tube, manual], batch);
    expect(next.recipients[0].articles[0].details).toBe("");
    expect(next.recipients[1].articles[0]).toMatchObject({ details: "PN16", price: "" });
    expect(batch.currency).toBe("EUR");
    expect(next.currency).toBe("USD");
    const [a, b] = batch.recipients.map(r => previewMessage(batch, r));
    expect(a).toContain("PN16");
    expect(b).not.toContain("PN16");
    for (const text of [a, b]) {
      expect(text).toContain("82,5 ml");
      expect(text).toContain("Raccord spécial");
      expect(text).toContain("02/01/2027");
      expect(text).not.toMatch(/Interne|50,99|Fournisseur|1385|13,85|marge|privée|€|plan-rdc/);
    }
    for (const unsafe of ["Marge 25 %", "Tube · offre Concurrent 12,50 HT", "P.U. 25 HT", "prix 8 €",
      "Tube cuivre DN 20 – PA 13,85 / PV 22,40", "P.V. 25", "coûts 123", "Marges 22", "tarifs 50", "Fournisseur B 12,50"]) {
      batch.recipients[0].articles[0].title = unsafe;
      expect(previewMessage(batch, batch.recipients[0])).toBeNull();
    }
    expect(workspaceSchema.safeParse({ whole: [], choices: {}, manual: [], batches: [batch] }).success).toBe(true);
    for (const bad of ["0", "-2", "1,0001", "1.000", ""]) expect(quantityOf(bad)).toBeNull();
  });
});

it("distingue tube extérieur, calibre et compatibilité, avec un repère commun au tableau et aux deux messages", async () => {
  const { sellerDocument } = await import("./drafts");
  const { workbook, readReply } = await import("@/components/estimates/consultation/workbook");
  const XLSX = await import("xlsx");
  const fixture = [
    manualNeed({ key: "a", title: "Compteur DN 40", unit: "u", quantity: 4, lot: "" }),
    manualNeed({ key: "b", title: "Compteur pour tube PVC Ø extérieur 63 mm", unit: "u", quantity: 1, lot: "" }),
  ];
  const batch = createBatch(fixture.map(n => toDraftLine(n, String(n.proposed))!), ["Fictif", "Autre"], "2027-01-02", "EUR", fixture);
  const a = batch.recipients[0];
  Object.assign(a.articles[0], { details: "DN40 compatible eau osmosée", family: "Comptage", ref: "REF45", price: "99,50" });
  a.articles[1].unitOnly = true;
  const beforeNote = sellerDocument(batch, a);
  a.quoteFiles = [{ hash: "a".repeat(64), format: "pdf", name: "Prix-interne.pdf" }];
  a.internalNote = "Relance privée\nAutre propose 50 €";
  const saved = workspaceSchema.parse({ whole: [], choices: {}, manual: [], batches: [batch] });
  expect(saved.batches[0].recipients[0].internalNote).toBe(a.internalNote);
  expect(saved.batches[0].recipients[0].quoteFiles).toEqual(a.quoteFiles);
  const doc = sellerDocument(batch, a)!;
  expect(doc).toEqual(beforeNote);
  const message = doc.parts.join("\n");
  expect(message).toContain("4 u × Compteur DN40 compatible eau osmosée × REF45 [A001]");
  expect(message).not.toMatch(/DN63|DN40 DN40|99,50/);
  expect(previewMessage(batch, batch.recipients[1])).toContain("[A001]");
  const { draftFile, messageHtml } = await import("@/components/estimates/consultation/mail");
  expect(messageHtml(doc)).toContain("<strong>Comptage</strong>");
  const mail = await draftFile(doc).text();
  expect(mail).toContain("X-Unsent: 1");
  expect(mail).not.toMatch(/^To:|^Cc:|^Bcc:/mi);
  await expect(workbook({ ...doc, token: undefined })).rejects.toThrow("nouvelle version");
  const blob = await workbook(doc);
  const book = XLSX.read(await blob.arrayBuffer());
  const sheet = XLSX.utils.sheet_to_json(book.Sheets.Articles, { header: 1 });
  expect(sheet[1]).toEqual(["A001", "Comptage", 4, "u", "Compteur DN40 compatible eau osmosée", "REF45", "", ""]);
  expect(book.Sheets.Articles.C3).toBeUndefined();
  book.Sheets.Articles.G2 = { t: "n", v: 42.55 };
  const returned = () => XLSX.write(book, { type: "array", bookType: "xlsx" });
  expect((await readReply(doc, returned())).get("A001")?.price).toBe("42,55");
  await expect(readReply(sellerDocument(batch, batch.recipients[1])!, returned())).rejects.toThrow("fournisseur");
  book.Sheets.Articles.G2.z = "0%";
  await expect(readReply(doc, returned())).rejects.toThrow("Type du prix");
  book.Sheets.Articles.G2.z = "dd/mm/yyyy";
  await expect(readReply(doc, returned())).rejects.toThrow("Type du prix");
  book.Sheets.Articles.G2.z = "General";
  book.Sheets.Articles.G1.v = "Délai";
  await expect(readReply(doc, returned())).rejects.toThrow("colonnes");
  book.Sheets.Articles.G1.v = "Prix unitaire HT";
  book.Sheets.Articles.E2.v = "Autre compteur";
  await expect(readReply(doc, returned())).rejects.toThrow("modifié");
  const next = createBatch([...batch.lines].reverse(), ["Fictif"], a.deadline, "EUR", fixture, batch);
  expect(next.recipients[0].internalNote).toBe(a.internalNote);
  expect(next.recipients[0].quoteFiles).toBeUndefined();
  expect(createBatch(batch.lines, ["Fictif"], a.deadline, "EUR", fixture, undefined, [batch]).recipients[0].internalNote).toBeUndefined();
  expect(next.lines[1].marker).toBe("A001");
  expect(next.recipients[0].articles[1]).toMatchObject({ price: "", ref: "REF45" });
  for (const intro of ["prix interne 18", "prix 18", "Autre 13", "marge 10 %"]) {
    expect(sellerDocument(batch, { ...a, intro })).toBeNull();
  }
});

it("marque la DPGF sans métré puis propose le métré validé", () => {
  const dpgf = line({ source_provider: "dpgf" });
  const [before] = needs([dpgf], []);
  expect(toDraftLine(before, "100")?.provisional).toBe(true);
  const [after] = needs([dpgf], [plans()]);
  expect(toDraftLine(after, "80")).toMatchObject({ quantity: 80, provisional: false });
});
