import { describe, expect, it } from "vitest";
import { selectedFoPriceOrigin } from "../fo-price-origin";
import { evaluateOffer, type Book } from "./net-prices";
import { consultationCosts, costPatches, costProof, costTotals } from "./costs";
import { createBatch, sellerDocument, toDraftLine, workspaceSchema } from "./drafts";
import { collectSupplies, consultationNeeds, type Item } from "./needs";
import type { PriceBook } from "./prices";
import { offerSummary, quoteLines, suggestQuoteLine } from "./quote";

const today = "2026-10-21";
const product = crypto.randomUUID(), tariff = crypto.randomUUID();
const book: PriceBook = { today, currency: "EUR", staleDays: 90, references: new Map(),
  tariffs: new Map([[tariff, { unit: "u", unit_price_cents: 2800, supplier: "Atelier A", product,
    currency: "EUR", date: today, valid_from: today, valid_to: "2027-01-01", is_active: true }]]) };

function line(id: string, parent_id: string | null, quantity: number, props: Partial<Item> = {}) {
  return { id, version_id: "draft", parent_id, quantity, title: "Vanne DN 20", item_type: "line",
    pricing_status: "priced", line_nature: "supply_only", unit_code: "u", unit_price_ht_cents: 2800, product_id: product,
    selected_supplier_price_id: tariff, fo_price_origin: selectedFoPriceOrigin({ product_id: product, supplier_price_id: tariff }),
    ...props } as Item;
}
function kit(id: string, quantity: number) {
  return line(id, null, 1, { title: id, item_type: "section", source_metadata: { kit_metier: true, ouvrage_quantity: quantity } });
}
function scenario() {
  const items = [kit("Départ", 6), kit("Départ filtré", 4), line("v1", "Départ", 12), line("v2", "Départ filtré", 8),
    line("filter", "Départ filtré", 4, { title: "Filtre", selected_supplier_price_id: null, fo_price_origin: null,
      unit_price_ht_cents: 3600 })];
  const needs = consultationNeeds(collectSupplies(items, [], book), [], book);
  // The supplier returns the valves first, independently of the alphabetical needs list.
  const ordered = [...needs].sort((a, b) => b.lines.length - a.lines.length);
  const batch = createBatch(ordered.map(n => toDraftLine(n, String(n.estimate))!), ["Atelier A", "Atelier B"], today, "EUR", needs);
  const seller = batch.recipients[0];
  seller.date = today;
  seller.reference = "DEV-8";
  seller.articles[0].price = "24";
  seller.articles[1].price = "33,50";
  return { items, needs, batch, seller };
}

describe("Reprise dans les composants du devis", () => {
  it("sépare le prix chantier de la référence et bloque les lots incompatibles aussi dans Kits et prix", () => {
    const {batch,needs,seller}=scenario();
    const id=crypto.randomUUID();
    seller.supplierId=id;
    const link:Book={admin:true,sellers:[{name:seller.supplier,id}],links:[],
      articles:[{id:product,reference:"V20",designation:"Vanne",unit:"u",price:null,revision:"1",transport:null,old:true,details:"",quantity:1}]};
    const offer=()=>evaluateOffer(batch,0,0,link,today,needs);
    const a=seller.articles[0];
    a.quoteRef="VEN20";
    expect(offer()).toMatchObject({tariff:null,reason:"Chantier seul",issue:""});
    a.reusable=true;
    expect(offer().tariff?.net).toBe(2400);
    a.pack=7;
    expect(offer().tariff).toBeNull();
    expect(consultationCosts(batch,0,needs,today).rows.map(r=>r.target.id)).toEqual(["filter"]);
  });
  it("répartit vingt vannes sur dix départs, sans multiplier les quantités ni imposer le nouveau filtre", () => {
    const { batch, needs, items } = scenario();
    const { rows, errors } = consultationCosts(batch, 0, needs, today);
    expect(errors).toEqual([]);
    expect(batch.lines.map(l => l.quantity)).toEqual([20, 4]);
    expect(rows.map(row => row.target.coefficient)).toEqual([2, 2, 1]);
    const selected = new Set(rows.filter(row => !row.protected).map(row => row.target.id));
    expect([...selected]).toEqual(["v1", "v2"]);
    expect(costTotals(rows, selected)).toEqual({ before: 70400, after: 62400, delta: -8000 });
    const patches = costPatches(rows, selected, items, "draft", batch, 0, true)!;
    expect(patches.map(p => p.itemId)).toEqual(["v1", "v2"]);
    expect(patches[0].patch).toEqual({ unit_price_ht_cents: 2400, selected_supplier_price_id: null,
      fo_price_origin: expect.objectContaining({ kind: "site", transport_mode: "included",
        site: { document: null, supplier: "Atelier A", offer_reference: "DEV-8", offer_date: today } }) });
    selected.add("filter");
    expect(costTotals(rows, selected).after).toBe(61400);
    expect(costPatches(rows, selected, items, "other", batch, 0, null)).toBeNull();
    items[3].quantity = 99;
    expect(costPatches(rows, selected, items, "draft", batch, 0, null)).toBeNull();
  });
  it("protège un prix retouché qui a gardé un lien catalogue, et refuse les réponses expirées ou non comparables", () => {
    const { batch, needs, items, seller } = scenario();
    items[2].fo_price_origin = null;
    items[2].unit_price_ht_cents = 3100;
    const updated = consultationNeeds(collectSupplies(items, [], book), [], book);
    expect(consultationCosts(batch, 0, updated, today).rows[0].protected).toBe(true);
    seller.validUntil = "2026-10-20";
    expect(consultationCosts(batch, 0, needs, today).rows).toEqual([]);
    seller.validUntil = today;
    seller.articles[1].excluded = true;
    seller.articles[0].unitOnly = true;
    expect(consultationCosts(batch, 0, needs, today).rows).toEqual([]);
    seller.articles[0].unitOnly = false;
    batch.lines[0].quantity++;
    expect(consultationCosts(batch, 0, needs, today).rows).toEqual([]);
    batch.lines[0].quantity--;
    batch.lines.push(batch.lines[0]);
    seller.articles.push(seller.articles[0]);
    expect(consultationCosts(batch, 0, needs, today).rows).toEqual([]);
  });
  it("conserve les bonnes sources après reprise et ne confond pas le repère interne avec une pièce justificative", () => {
    const { batch, seller, needs, items } = scenario();
    expect(costProof(batch, 0, 0)).toBe("");
    Object.assign(seller.articles[0], { proof: "Prix.pdf · p. 5 · L12", quoteRef: "V-2", articleName: "Vanne\nDN20" });
    const { rows } = consultationCosts(batch, 0, needs, today);
    expect(rows[0].proof).toBe("A001 · Prix.pdf · p. 5 · L12 · V-2 · Vanne DN20");
    const [patch] = costPatches(rows, new Set(["v1"]), items, "draft", batch, 0, null)!;
    Object.assign(items[2], patch.patch);
    const again = () => consultationCosts(batch, 0, consultationNeeds(collectSupplies(items, [], book), [], book), today);
    expect(again().rows[0].identical).toBe(true);
    seller.transport = "included";
    expect(again().rows[0].identical).toBe(false);
    expect(costPatches(again().rows, new Set(["v1"]), items, "draft", batch, 0, true)?.[0].patch.fo_price_origin)
      .toMatchObject({ transport_mode: "included" });
    seller.transport = undefined;
    seller.reference = "DEV-9";
    expect(again().rows[0].identical).toBe(false);
    expect(again().rows[0].protected).toBe(true);
  });
});

describe("Réponses privées et messages fournisseurs", () => {
  it("prépare un mail sans exposer les prix, les autres fournisseurs ou la source interne", async () => {
    const { batch, seller } = scenario();
    Object.assign(seller, { address: "devis@example.test", subject: "Demande de prix - Lot 1",
      greeting: "Bonjour Camille,", closing: "Merci par avance.", signature: "Service étude" });
    seller.articles[0].proof = "Fichier privé.xlsx";
    const doc = sellerDocument(batch, seller)!;
    expect(doc.parts.join("\n")).not.toMatch(/DEV-8|Atelier B|Fichier privé|33,50|Départ filtré/);
    expect(doc.parts[0]).toBe("Bonjour Camille,");
    expect(doc.parts).toContain("Merci par avance.");
    const { draftFile } = await import("@/components/estimates/consultation/mail");
    expect(await draftFile(doc).text()).toContain("X-Unsent: 1\r\nTo: devis@example.test\r\n");
    expect(sellerDocument(batch, { ...seller, address: "a@example.test\r\nCc: b@example.test" })).toBeNull();
    expect(sellerDocument(batch, { ...seller, subject: "Commande Atelier B" })).toBeNull();
    expect(sellerDocument(batch, { ...seller, closing: "Marge 20%" })).toBeNull();
    const revised = createBatch(batch.lines, ["Atelier A"], today, "EUR", [], batch);
    expect(revised.recipients[0]).toMatchObject({ address: seller.address, reference: "", date: "", subject: seller.subject });
    expect(revised.recipients[0].articles[0]).not.toHaveProperty("proof");
    expect(workspaceSchema.parse({ manual: [], whole: [], choices: {}, batches: [batch, revised] }).batches[0].recipients[0].articles[0].proof).toBe("Fichier privé.xlsx");
  });
  it("applique les deux modèles aux seules lignes publiques sans confondre quantités et prix à l'unité", () => {
    const { batch, seller } = scenario();
    const template = { message: "Bonjour {fournisseur}[ pour {affaire}]\n{lignes}\n{livraison}\nMerci !",
      line: "- {quantité} {désignation}[ — réf. {référence}]" };
    Object.assign(seller, { internalNote: "Note privée", project: "Résidence", signature: "Signature enregistrée" });
    Object.assign(seller.articles[0], { title: "Coude DN 20", ref: "REF-20", details: "" });
    Object.assign(seller.articles[1], { title: "Coude DN 20", ref: "", details: "", unitOnly: true });
    const original = sellerDocument(batch, seller)!;
    const doc = sellerDocument(batch, seller, template)!;
    expect(doc.rows).toEqual(original.rows);
    expect(doc.parts).toEqual(["Bonjour Atelier A pour Résidence", "- 20 u Coude DN20 — réf. REF-20",
      "- PU/u Coude DN20", "Merci !", "", "Signature enregistrée"]);
    expect(sellerDocument(batch, seller)).toEqual(original);
    expect(sellerDocument(batch, { ...seller, requested: true }, template)).toEqual(original);
    expect(sellerDocument(batch, seller, { ...template, message: "Atelier B {lignes}" })).toBeNull();
    seller.articles[0].excluded = true;
    expect(sellerDocument(batch, seller, template)?.parts).toEqual(["Bonjour Atelier A pour Résidence", "- PU/u Coude DN20", "Merci !", "", "Signature enregistrée"]);
  });
  it("présente 89 articles sans repères de rapprochement et conserve la signature une seule fois", async () => {
    const { batch, seller } = scenario();
    const intro = "Pour ce chantier, peux-tu m'indiquer les prix pour cela stp ?";
    const template = { message: intro + "\n{lignes}\nMerci !", line: "{quantité} {désignation}[ - {référence}]" };
    Object.assign(seller, { intro, signature: "Merci !\nBureau étude" });
    batch.lines = Array.from({ length: 89 }, (_, i) => ({ ...batch.lines[0], marker: "A" + (i + 1) }));
    seller.articles = batch.lines.map((_, i) => ({ ...seller.articles[0], title: "Coude DN20",
      family: i < 50 ? "Chauffage" : "Eau froide", ref: "REF-" + (i + 1), proof: "Interne.pdf" }));
    const { messageHtml } = await import("@/components/estimates/consultation/mail");
    for (const format of ["mail", template] as const) {
      const doc = sellerDocument(batch, seller, format)!;
      const html = messageHtml(doc);
      expect(doc.rows).toHaveLength(89);
      expect(doc.rows[88].marker).toBe("A89");
      expect(html.match(/ - REF-/g)).toHaveLength(89);
      expect(html).toContain(" - REF-89");
      expect(html).toContain("<strong>Eau froide</strong>");
      expect(html).toContain("Merci !<br>Bureau étude");
      expect(html.match(/Merci !/g)).toHaveLength(1);
      expect(html).not.toMatch(/\[A\d+\]|Atelier B|DEV-8|Interne\.pdf/);
    }
    for (const note of ["les prix : 30", "indiquer les prix internes", "marge 10", "Atelier B"]) {
      expect(sellerDocument(batch, seller, { ...template, message: note + "\n{lignes}" })).toBeNull();
    }
  });
  it("signale une quantité masquée par un champ optionnel pour les seuls articles demandés", () => {
    const { batch, seller } = scenario();
    const template = { message: "{lignes}", line: "- [{Quantite} x {référence}] {désignation}" };
    seller.articles[0].ref = "R-20";
    seller.articles[1].ref = "";
    expect(sellerDocument(batch, seller, template)?.omittedQuantity).toBe(true);
    seller.articles[1].ref = "F-20";
    expect(sellerDocument(batch, seller, template)?.omittedQuantity).toBe(false);
    seller.articles[1].ref = "";
    seller.articles[1].excluded = true;
    expect(sellerDocument(batch, seller, template)?.omittedQuantity).toBe(false);
    expect(sellerDocument(batch, seller, { ...template, line: "{désignation}" })?.omittedQuantity).toBe(true);
    expect(sellerDocument(batch, seller, { ...template, line: "[{quantité} {conditionnement}] {désignation}" })?.omittedQuantity).toBe(true);
  });
  it("rapproche par repère sans prendre le montant total ou un prix TTC pour le PU net HT", () => {
    const { batch } = scenario();
    const recipient = batch.recipients[1];
    const { lines } = quoteLines(["Entête", "\n[A001] Vanne PU HT 24,00 €\nTotal TTC 500"], true);
    expect(lines[1].position).toBe("p. 2 · L2");
    expect(suggestQuoteLine(lines[1].text, batch, recipient)).toEqual({ target: 0, price: "24,00" });
    expect(suggestQuoteLine(lines[2].text, batch, recipient)).toEqual({ target: -1, price: "" });
    expect(suggestQuoteLine("[A001] [A002] 50 CHF", batch, recipient)).toEqual({ target: -1, price: "" });
    expect(suggestQuoteLine("[A001] PU HT 1 000", batch, recipient).price).toBe("");
    recipient.articles[0].price = "5";
    expect(suggestQuoteLine(lines[1].text, batch, recipient).target).toBe(-1);
    expect(offerSummary(batch, recipient)).toEqual({ answered: 1, requested: 2, total: null });
    expect(offerSummary(batch, batch.recipients[0]).total).toBe(61400);
  });
});
