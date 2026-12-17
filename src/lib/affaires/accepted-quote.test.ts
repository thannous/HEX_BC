import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import * as XLSX from "xlsx";
import { confirmationSchema, frozenQuoteLines, parseQuoteLine, quoteCents, quoteTotal, reviewQuoteScope } from "./accepted-quote";
import { groupQuoteNotes, hasBilledScopeNote } from "./accepted-quote-notes";
import { readPositionedQuotePages } from "./accepted-quote-pdf";
import { extractQuote } from "./accepted-quote-extraction";
import { readPrintedQuoteTotals } from "./accepted-quote-totals";
import { affaireIntakeClassificationAiResultSchema, affaireIntakeDocumentKindSchema } from "./intake";
import { comparisonAmounts } from "./plan-set-comparison";

const input = { title: "Tube", unit: "m", price: "10,01", quantity: "1,5", source: "Ligne 1" };
const line = parseQuoteLine(input)!;
const sale = { sha256: "a".repeat(64), updatedAt: "2026-12-11T12:00:00Z", confirmed: true, currency: "EUR", discountCents: 0, totalCents: 1502, lines: [line] };
const table = [
  ["N", "Désignation", "Unité", "Qté", "PU HT", "Total HT"],
  ["A01", "Tube", "m", "1,5", "10,01", "15,02"],
  ["A02", "Vanne", "u", "2", "30", "60"],
  ["", "Sous-total", "", "", "", "75,02"],
];

describe("reprise de devis", () => {
  it("propose la remise imprimée et le net HT explicite, avec leur source", () => {
    const totals = readPrintedQuoteTotals([
      [["Total général HT", "1 600,00 €"], ["Remise commerciale exceptionnelle", "−100,00 €"],
        ["Total général après remise HT", "1 500,00 €"]].map(cells => ({ cells })),
      [["Récapitulatif financier", "Bon pour accord"], ["Prix HT", "1 600,00 €"]].map(cells => ({ cells })),
    ]);
    expect(totals).toEqual({
      discount: { cents: 10000, source: "P. 1 · ligne 2" },
      sold: { cents: 150000, source: "P. 1 · ligne 3" },
    });
  });

  it.each([
    ["Total net", "150,00 €"], ["Montant après remise", "150,00 €"], ["Total HT", "150,00 €"],
    ["Total TTC", "180,00 €"], ["Total général HT", "150,00 CHF"], ["Total général HT avant remise", "150,00 €"],
  ])("laisse le montant vendu à saisir pour %s sans preuve exploitable", (label, amount) => {
    expect(readPrintedQuoteTotals([[{ cells: [label, amount] }]]).sold).toBeUndefined();
  });

  it("écarte une remise incompatible et deux nets HT différents", () => {
    const totals = [["Total général HT", "250,00 €"], ["Remise globale HT", "50,00 €"], ["Net HT", "180,00 €"]];
    expect(readPrintedQuoteTotals([totals.map(cells => ({ cells }))])).toEqual({});
    expect(readPrintedQuoteTotals([[...totals, ["Net HT", "190,00 €"]].map(cells => ({ cells }))]).sold).toBeUndefined();
    expect(readPrintedQuoteTotals([[...totals, ["Total général HT avant remise", "260,00 €"]].map(cells => ({ cells }))])).toEqual({});
    expect(readPrintedQuoteTotals([totals.slice(0, 1).concat([["Récapitulatif financier"], ["Prix HT", "180,00 €"]])
      .map(cells => ({ cells }))]).sold).toBeUndefined();
  });
  it("réserve la déclaration de vente à la personne qui classe le document", () => {
    expect(affaireIntakeDocumentKindSchema.parse("accepted_quote")).toBe("accepted_quote");
    expect(affaireIntakeClassificationAiResultSchema.shape.documentKind.safeParse("accepted_quote").success).toBe(false);
  });
  it("respecte le centime lors de la reprise et de la suppression d’un poste vendu", () => {
    expect(quoteCents("1 234,50")).toBe(123450);
    expect(quoteTotal([line])).toBe(1502);
    expect(confirmationSchema.safeParse(sale).success).toBe(true);
    expect(confirmationSchema.safeParse({ ...sale, discountCents: 100, totalCents: 1402 }).success).toBe(true);
    expect(confirmationSchema.safeParse({ ...sale, discountCents: -100, totalCents: 1602 }).success).toBe(false);
    const id = crypto.randomUUID();
    expect(comparisonAmounts({ kind: "existing", quantity: 0, id, decision: "retained",
      proof: { before: null, after: { fileId: crypto.randomUUID(), page: 1 }, anchors: null } },
    { ...line, id }).impact).toBe(-1502);
  });
  it("refuse les prix incertains, la saturation et les écarts même minimes", () => {
    for (const price of ["", "3,455", "1 2", "5E1", "-1", "99 999 999"]) expect(parseQuoteLine({ ...input, price })).toBeNull();
    expect(parseQuoteLine({ ...input, quantity: "0.0001" })).toBeNull();
    expect(quoteTotal([{ ...line, quantity: 999999999 }])).toBeNull();
    for (const patch of [{ confirmed: false }, { totalCents: 1501 }, { lines: [] }, { lines: [{ ...line, priceCents: 1001.1 }] },
      { lines: [{ ...line, priceCents: 0 }], totalCents: 0 }, { lines: [{ ...line, quantity: -1 }] }]) {
      expect(confirmationSchema.safeParse({ ...sale, ...patch }).success).toBe(false);
    }
  });
  it("relit le classeur avec son numéro de ligne, sans prendre les totaux ou le coût pour un PU", async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Offre"], ...table,
      ["Poste", "Unité", "Quantité", "Coût unitaire", "Total HT"], ["Pompe", "u", 1, 150, 200],
      ["Poste", "Unité", "Quantité", "PU T.T.C.", "Total"], ["Coude", "u", 2, 15, 30]]), "Lot 1");
    const result = await extractQuote(new File([XLSX.write(workbook, { type: "buffer", bookType: "xlsx" })], "vente.xlsx"));
    expect(result.rows).toHaveLength(4);
    expect(result.rows[3].price).toBe("");
    expect(result.rows[0]).toEqual({ ...input, source: "Lot 1 · ligne 3" });
    expect(result.rows[2]).toMatchObject({ title: "Pompe", price: "" });
  });
  it("lit les colonnes d’un PDF et conserve la page d’origine", async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    table.forEach((cells, row) => cells.forEach((value, i) => {
      if (value) page.drawText(value, { x: [35, 95, 305, 355, 410, 496][i], y: 740 - row * 22, size: 9 });
    }));
    const result = await extractQuote(new File([Uint8Array.from(await pdf.save())], "vente.pdf", { type: "application/pdf" }));
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toEqual({ ...input, source: "P. 1 · ligne 2" });
    expect(quoteTotal(result.rows.map(row => parseQuoteLine(row)!))).toBe(7502);
  });

  it("conserve PM, NC et HL sous la rubrique ou au poste et préserve les clauses explicites", async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    const rows = [
      ["Désignation", "Commentaire", "Qté", "U", "P.U.", "Prix total"],
      ["Plomberie"],
      ["Tube", "PM : passage", "2", "m", "10,00", "20,00"],
      ["avec supports"],
      ["Collecteur existant", "Raccordement client, non compris", "", "PM"],
      ["Lot ventilation fourni par le client"],
      ["Lot électricité à la charge du client"],
      ["Réseau existant à déposer"],
      ["Distribution horizontale uniquement"],
      ["Commande à distance", "", "", "N/C", "", "0,00"],
      ["Armoire", "", "", "HL"],
      ["Vanne avec raccords (HL)", "", "1", "u", "25,00", "25,00"],
      ["Module", "", "2", "PM", "100,00", "200,00"],
    ];
    rows.forEach((cells, i) => cells.forEach((value, j) => {
      if (value) page.drawText(value, { x: [20, 230, 375, 407, 446, 495][j], y: 760 - i * 25, size: 9 });
    }));
    const extracted = await extractQuote(new File([Uint8Array.from(await pdf.save())], "vente.pdf"));
    expect(extracted.rows.map(item => [item.title, item.price])).toEqual([
      ["Tube avec supports", "10,00"], ["Vanne avec raccords (HL)", ""], ["Module", ""],
    ]);
    expect(extracted.rows[2].unit).toBe("");
    expect(reviewQuoteScope(extracted.mentions, extracted.rows, []).pending.map(item => item.text)).toEqual([
      "Lot ventilation fourni par le client", "Lot électricité à la charge du client",
      "Réseau existant à déposer", "Distribution horizontale uniquement",
    ]);
    const grouped = groupQuoteNotes(extracted.notes, extracted.rows);
    expect(grouped.byPost.get(extracted.rows[0].source)).toMatchObject([{ code: "PM", text: "PM : passage" }]);
    expect([...grouped.bySection.values()]).toMatchObject([{ title: "Plomberie", notes: [
      { code: "PM", text: "Collecteur existant · Raccordement client, non compris", source: "P. 1 · ligne 5" },
      { code: "NC", text: "Commande à distance" }, { code: "HL", text: "Armoire" },
    ] }]);
    const priced = parseQuoteLine(extracted.rows[0])!;
    const stored = frozenQuoteLines.parse([{ ...priced, id: crypto.randomUUID(), scopeNotes: extracted.notes }]);
    expect(stored[0].scopeNotes).toHaveLength(6);
    expect(quoteTotal(stored)).toBe(2000);
    expect(hasBilledScopeNote(extracted.notes, [priced])).toBe(false);
    expect(hasBilledScopeNote(extracted.notes, [{ source: "P. 1 · lignes 5 à 6", unit: "u" }])).toBe(true);
    expect(hasBilledScopeNote(extracted.notes, [{ source: extracted.rows[2].source, unit: "PM" }])).toBe(true);
  });

  it.each([0,1,2,3,4,5,6,7])("préserve les mentions et rapproche le montant de la présentation %i", async mask => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    const print = (y: number, ...cells: string[]) => cells.forEach((value,i) => {
      if (value) page.drawText(value, { x: [20,230,315,355,410,496][i], y, size: y === 812 ? 12 : 9 });
    });
    if (mask & 1) print(812, "DEVIS FICTIF / ESSAI LOCAL - SANS ENGAGEMENT");
    print(780, "Désignation", "Commentaire", "Qté", "U", "P.U.", "Prix total");
    print(756, "Tube aller", "", "24", "m", "45,00", "1 080,00");
    print(744, "hors gaine");
    print(732, "avec raccords");
    print(698, "Tube retour", "", "24", "m", "50,00", "1 200,00");
    print(686, "en gaine");
    print(674, "avec isolation");
    if (mask & 2) print(649, "Raccord optionnel", "", "0", "u", "18,00", "0,00");
    if (mask & 4) print(578, "Total HT", "", "", "", "", "2 280,00");
    const { rows, mentions } = await extractQuote(new File([Uint8Array.from(await pdf.save())], "vente.pdf"));
    const lines = rows.filter(r => !r.unquantified).map(row => parseQuoteLine(row)!);
    expect(lines.map(l => l.title)).toEqual(["Tube aller hors gaine avec raccords", "Tube retour en gaine avec isolation"]);
    expect(quoteTotal(lines)).toBe(228000);
    const option = mentions.find(m => m.option);
    expect(!!option).toBe(!!(mask & 2));
    const choices = option ? [{ source: option.source, target: null, reason: "Option non vendue" }] : [];
    expect(reviewQuoteScope(mentions, lines, choices).pending).toEqual([]);
    if (option) expect(reviewQuoteScope(mentions, lines, []).pending).toEqual([option]);
    const short = lines.map(l => ({ ...l, title: l.title.split(" ").slice(0, 2).join(" ") }));
    expect(quoteTotal(short)).toBe(228000);
    expect(reviewQuoteScope(mentions, short, choices).pending.map(m => m.text))
      .toEqual(["hors gaine", "avec raccords", "en gaine", "avec isolation"]);
  });

  it.each(["", "–"])("requires a decision for an option with zero quantity and an empty total %s", async total => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    [...table.slice(0, 3), ["A03", "Raccord optionnel", "u", "0", "18,00", total]].forEach((row, i) =>
      row.forEach((value, j) => { if (value) page.drawText(value, { x: [35, 95, 305, 355, 410, 496][j], y: 740 - i * 22, size: 9 }); }));
    const result = await extractQuote(new File([Uint8Array.from(await pdf.save())], "vente.pdf"));
    expect(result.rows[2]).toMatchObject({ price: "", unquantified: true });
    expect(reviewQuoteScope(result.mentions, result.rows.slice(0, 2), []).pending)
      .toMatchObject([{ text: "Raccord optionnel", option: true }]);
  });

  it("preserves exclusions in a fallback table, after totals and on a continuation without prices", () => {
    const mentions: import("./accepted-quote").QuoteMention[] = [];
    readPositionedQuotePages([[{ cells: ["Désignation","U","Qté","P.U."], bounds: null },
      { cells: ["hors gaine"], bounds: null }, { cells: ["Conditions de vente : hors isolation"], bounds: null }],
      [{ cells: ["Exclus : raccords"], bounds: null }]], mentions);
    expect(mentions.map(m => m.text)).toEqual(["hors gaine", "Conditions de vente : hors isolation", "Exclus : raccords"]);
  });

  it("rejects a billed option also marked as excluded or assigned to another source", () => {
    const mention = { source:"P. 1 · ligne 2", text:"Option A", attachedTo:"P. 1 · ligne 2", option:true };
    const lines = [{source:mention.source,title:mention.text}, {source:"Saisie manuelle",title:mention.text}];
    for (const target of [null, 1]) expect(reviewQuoteScope([mention],lines,[{source:mention.source,target,reason:"Écarté"}]).pending).toEqual([mention]);
    expect(reviewQuoteScope([mention],lines,[]).pending).toEqual([]);
  });

  it("demande un motif pour retirer une option à quantité nulle même sans colonne de total", async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    [["N", "Désignation", "Unité", "Qté", "PU HT"], ["01", "Tube neuf", "m", "20", "12"],
      ["02", "Option isolation", "u", "0", "18"], ["03", "Vanne", "u", "2", "21"]].forEach((row, i) =>
      row.forEach((value, j) => page.drawText(value, { x: [24, 58, 300, 360, 430][j], y: 765 - i * 22, size: 9 })));
    const result = await extractQuote(new File([Uint8Array.from(await pdf.save())], "vente.pdf", { type: "application/pdf" }));
    const option = result.rows.find(row => row.title === "Option isolation");
    expect(option?.unquantified).toBe(true);
    expect(reviewQuoteScope(result.mentions, result.rows.filter(row => row !== option), []).pending)
      .toMatchObject([{ text: "Option isolation", attachedTo: option?.source, option: true }]);
  });

  it("retrouve les postes après une coupure et sur une page sans en-tête, avec des colonnes vides", async () => {
    const pdf = await PDFDocument.create();
    const write = (page: ReturnType<typeof pdf.addPage>, row: number, cells: string[]) => cells.forEach((value, i) => {
      if (value) page.drawText(value, { x: [20, 310, 421, 457, 482, 538][i], y: 765 - row * 22, size: 9 });
    });
    const page = pdf.addPage([595, 842]);
    write(page, 0, ["Désignation", "Commentaire", "Qté", "U", "P.U.", "Prix total"]);
    write(page, 3, ["Local nord"]);
    write(page, 4, ["Tube nord", "", "2", "ml", "45,00 €", "90,00 €"]);
    write(page, 6, ["Local sud"]);
    write(page, 7, ["Tube sud", "En attente", "3", "ml", "45,00 €", "135,00 €"]);
    const next = pdf.addPage([595, 842]);
    write(next, 0, ["Tube est", "", "4", "ml", "45,00 €", "180,00 €"]);
    write(next, 1, ["Remise en état du réseau", "", "2", "u", "50,00 €", "100,00 €"]);
    write(next, 2, ["Mise en route", "OFFERT", "1", "ens", "", "0,00 €"]);
    write(next, 3, ["Tube ouest", "", "", "ml", "45,00 €", "0,00 €"]);
    write(next, 4, ["Collier", "", "3", "u", "10,00 €", "9,00 €"]);
    write(next, 6, ["Total HT", "", "", "", "", "514,00 €"]);
    const conditions = pdf.addPage([595, 842]);
    write(conditions, 0, ["Conditions de règlement"]);
    write(conditions, 2, ["Acompte à la commande", "", "", "", "", "100,00 €"]);
    const result = await extractQuote(new File([Uint8Array.from(await pdf.save())], "vente.pdf", { type: "application/pdf" }));
    expect(result.rows.map(row => [row.title, row.quantity, row.unit, row.price])).toEqual([
      ["Tube nord", "2", "ml", "45,00"], ["Tube sud", "3", "ml", "45,00"],
      ["Tube est", "4", "ml", "45,00"], ["Remise en état du réseau", "2", "u", "50,00"],
      ["Mise en route", "1", "ens", "0"], ["Tube ouest", "", "ml", "45,00"],
      ["Collier", "3", "u", ""],
    ]);
    expect(result.rows[2].source).toMatch(/^P\. 2 /);
    expect(parseQuoteLine(result.rows[5])).toBeNull();
    expect(parseQuoteLine(result.rows[6])).toBeNull();
  });

  it.each(["au début", "à la fin"])("conserve un libellé sur plusieurs lignes lorsque le prix est imprimé %s du poste", async (pricePosition) => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    const write = (y: number, cells: string[]) => cells.forEach((value, i) => {
      if (value) page.drawText(value, { x: [24, 54, 300, 348, 409, 489][i], y, size: 9 });
    });
    write(790, ["N", "Désignation", "Unité", "Qté", "PU HT", "Total HT"]);
    for (const [y, id, first, middle, last, figures] of [
      [766, "B01", "Lavabo", "sur colonne", "y compris fixations", ["u", "3", "24,00", "72,00"]],
      [708, "B02", "Mitigeur", "thermostatique", "chromé", ["u", "2", "10,00", "20,00"]],
    ] as const) {
      if (pricePosition === "au début") {
        write(y, [id, first, ...figures]);
        write(y - 12, ["", middle]);
        write(y - 24, ["", last]);
      } else {
        write(y, [id, `${first} ${middle}`]);
        write(y - 12, ["", last]);
        write(y - 24, ["", "", ...figures]);
      }
    }
    const result = await extractQuote(new File([Uint8Array.from(await pdf.save())], "vente.pdf", { type: "application/pdf" }));
    expect(result.rows.map(row => row.title)).toEqual([
      "Lavabo sur colonne y compris fixations", "Mitigeur thermostatique chromé",
    ]);
    expect(quoteTotal(result.rows.map(row => parseQuoteLine(row)!))).toBe(9200);
  });
});
