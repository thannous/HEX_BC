import { describe, expect, it } from "vitest";

import { buildClipboardPreviewRows, parseTsvMatrix, suggestClipboardColumnMapping } from "@/lib/estimates/clipboard";
import {
  consultationCsv, consultationDn, consultationMaterial, consultationTsv, groupConsultationArticles, type ConsultationSourceLine,
} from "@/lib/estimates/price-proposal-consultation";

const source = (id: string, patch: Partial<ConsultationSourceLine> = {}): ConsultationSourceLine => ({
  id, title: "Vanne d'arrêt laiton DN 20", unit_code: "u", quantity: 2, section_path: ["Lot plomberie", "Chaufferie"], ...patch,
});

describe("groupConsultationArticles", () => {
  it("dedupes one article across sections and wordings, and sums quantities exactly", () => {
    const articles = groupConsultationArticles([
      source("a", { quantity: 0.1 }),
      source("b", { title: "  vanne d’arrêt LAITON dn20 ", quantity: 0.2, section_path: ["Lot plomberie", "Sanitaires"] }),
      source("c", { unit_code: "Pce", quantity: 1 }),
    ]);
    expect(articles).toHaveLength(1);
    expect(articles[0]).toMatchObject({ dn: "DN 20", material: "Laiton", unit: "u", quantity: 1.3, lineIds: ["a", "b", "c"],
      sections: ["Lot plomberie › Chaufferie", "Lot plomberie › Sanitaires"] });
  });

  it("keeps apart another unit, another DN and another material", () => {
    const articles = groupConsultationArticles([
      source("a"), source("b", { unit_code: "ml" }), source("c", { title: "Vanne d'arrêt laiton DN 25" }),
      source("d", { title: "Vanne d'arrêt inox DN 20" }),
    ]);
    expect(articles.map((article) => [article.dn, article.material, article.unit])).toEqual([
      ["DN 20", "Inox", "u"], ["DN 20", "Laiton", "u"], ["DN 20", "Laiton", "ml"], ["DN 25", "Laiton", "u"],
    ]);
  });

  it("leaves the quantity empty when one line has none", () => {
    expect(groupConsultationArticles([source("a"), source("b", { quantity: null })])[0]?.quantity).toBeNull();
  });
});

describe("article characteristics", () => {
  it("reads DN and material from the designation", () => {
    expect(consultationDn("Té égal PER DN16")).toBe("DN 16");
    expect(consultationDn("Réduction DN 32 x DN 25")).toBe("DN 32 / DN 25");
    expect(consultationDn("Siphon de sol")).toBeNull();
    expect(consultationMaterial("Tube multicouche Ø16")).toBe("Multicouche");
    expect(consultationMaterial("Tube PER nu")).toBe("PER");
    expect(consultationMaterial("Raccord acier galvanisé")).toBe("Acier galvanisé");
    expect(consultationMaterial("Siphon de sol")).toBeNull();
  });
});

describe("exports", () => {
  it("writes a French spreadsheet CSV, quoting separators and neutralising formulas", () => {
    const csv = consultationCsv(groupConsultationArticles([
      source("a", { title: "Collier; double", quantity: 1.5 }), source("b", { title: "=SOMME(A1)", unit_code: null, quantity: 3 }),
    ]));
    const lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toBe("Désignation;DN;Matériau;Unité;Quantité;Lignes;Sections");
    expect(lines).toContain("\"Collier; double\";;;u;1,5;1;Lot plomberie › Chaufferie");
    expect(lines).toContain("'=SOMME(A1);;;;3;1;Lot plomberie › Chaufferie");
  });

  it("copies as tab-separated text without line breaks inside cells", () => {
    const text = consultationTsv(groupConsultationArticles([source("a", { title: "Clapet\tanti-retour\nDN 15" })]));
    expect(text.split("\n")).toHaveLength(2);
    expect(text.split("\n")[1]?.split("\t")[0]).toBe("Clapet anti-retour DN 15");
  });

  it("keeps a designation as text and a negative quantity as a number, in the file and in the copy", () => {
    const articles = groupConsultationArticles([
      source("a", { title: "- Vanne", quantity: -2.5, section_path: ["\u200b-Lot"] }), source("b", { title: "\"Té\" DN 20", quantity: -1 }),
    ]);
    const lines = consultationCsv(articles).trimEnd().split("\r\n");
    expect(lines).toContain("'- Vanne;;;u;-2,5;1;'\u200b-Lot");
    expect(lines).toContain("\"\"\"Té\"\" DN 20\";DN 20;;u;-1;1;Lot plomberie › Chaufferie");
    const copied = consultationTsv(articles).split("\n");
    expect(copied).toContain("'- Vanne\t\t\tu\t-2,5\t1\t'\u200b-Lot");
    expect(copied).toContain("\"\"\"Té\"\" DN 20\"\tDN 20\t\tu\t-1\t1\tLot plomberie › Chaufferie");
  });

  it("is read back with its own designations when the copy is pasted into an estimate", () => {
    const titles = ["- Vanne", "\"Té\" DN 20", "Coude"];
    const matrix = parseTsvMatrix(consultationTsv(groupConsultationArticles(titles.map((title, index) => source(String(index), { title })))));
    const { rows } = buildClipboardPreviewRows(matrix, suggestClipboardColumnMapping(matrix.headers));
    expect(rows.map(({ values }) => values.designation).sort()).toEqual([...titles].sort());
  });
});
