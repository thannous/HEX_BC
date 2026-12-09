import { describe, expect, it } from "vitest";

import { ModelCsvError, readModelCsv, readModelNumber, splitDelimited } from "./model-csv";

// Fictional exports of a model, in the two layouts a design office gives.
const NETWORK_HEADINGS = "niveau;perimetre;categorie_ou_reseau;diametre_ou_epaisseur_mm;nombre;longueur_etage_m";
const TRANCHE_HEADINGS = "niveau;tranche;categorie;reseau;diametre_mm;nombre;longueur_etage_m";

describe("readModelCsv", () => {
  it("reads the network layout with its UTF-8 mark, semicolons and decimal points", () => {
    const csv = readModelCsv(`\uFEFF${NETWORK_HEADINGS}\r\nSS4;oui;Tube EUH;100;55;69.3\r\nR+1;non;Tube EF;20;12;8\r\n`);

    expect(csv.layout).toBe("network");
    expect(csv.rows).toEqual([
      { line: 2, level: "SS4", tranche: null, label: "Tube EUH", category: null, network: null, diameter: 100, count: 55,
        length: 69.3, inScope: true },
      { line: 3, level: "R+1", tranche: null, label: "Tube EF", category: null, network: null, diameter: 20, count: 12, length: 8,
        inScope: false },
    ]);
    expect(csv.issues).toEqual([]);
  });

  it("reads the tranche layout, its category and network apart", () => {
    const csv = readModelCsv(`${TRANCHE_HEADINGS}\nSS4;T1;Tube;EUH;100;55;69.3\n`);

    expect(csv.layout).toBe("tranche");
    expect(csv.rows[0]).toMatchObject({ level: "SS4", tranche: "T1", label: "Tube EUH", category: "Tube", network: "EUH",
      diameter: 100, count: 55, length: 69.3, inScope: null });
  });

  it("skips blank lines and keeps each row's line in the file", () => {
    const csv = readModelCsv(`${NETWORK_HEADINGS}\n\nSS4;oui;Tube EUH;100;55;69.3\n;;;;;\n\nRDC;oui;Tube EU;125;3;4.25\n\n`);

    expect(csv.rows.map(({ line, level }) => [line, level])).toEqual([[3, "SS4"], [6, "RDC"]]);
    expect(csv.skipped).toBe(0);
  });

  it("reads a decimal comma and a quoted cell holding the delimiter", () => {
    const csv = readModelCsv(`${NETWORK_HEADINGS}\nSS4;oui;"Tube; EUH";100;55;"69,3"\n`);

    expect(csv.rows[0]).toMatchObject({ label: "Tube; EUH", length: 69.3 });
  });

  it("names the lines it cannot read and keeps the others", () => {
    const csv = readModelCsv(`${NETWORK_HEADINGS}\nSS4;oui;Tube EUH;100;cinq;69.3\n;oui;Tube EU;100;1;2\nSS4;peut-être;Tube EU;100;1;2\n`
      + "SS3;oui;Tube EU;100;;\nSS3;oui;Tube EU;100;2;1.5\n");

    expect(csv.rows).toHaveLength(1);
    expect(csv.issues).toEqual([
      { line: 2, message: "Valeur illisible : nombre." },
      { line: 3, message: "Niveau absent." },
      { line: 4, message: "Valeur illisible : périmètre." },
      { line: 5, message: "Ni nombre ni longueur." },
    ]);
    expect(csv.skipped).toBe(4);
  });

  it("refuses a file that is not a model export", () => {
    expect(() => readModelCsv("")).toThrow(ModelCsvError);
    expect(() => readModelCsv("\uFEFF\r\n")).toThrow("Le fichier est vide.");
    expect(() => readModelCsv("designation;quantite\nTube;3\n")).toThrow(/Colonnes introuvables : niveau/);
    expect(() => readModelCsv(`${NETWORK_HEADINGS}\n\n`)).toThrow("Aucune ligne de quantités lisible dans le fichier.");
  });
});

describe("readModelNumber", () => {
  it("reads a point or a comma, spaces between thousands, and nothing else", () => {
    expect(readModelNumber("69.3")).toBe(69.3);
    expect(readModelNumber("69,3")).toBe(69.3);
    expect(readModelNumber("1 234.5")).toBe(1234.5);
    expect(readModelNumber(" ")).toBeNull();
    expect(readModelNumber("1.234,5")).toBe("invalid");
    expect(readModelNumber("-3")).toBe("invalid");
    expect(readModelNumber("12 m")).toBe("invalid");
  });
});

describe("splitDelimited", () => {
  it("keeps a doubled quote and a line break inside a quoted cell", () => {
    expect(splitDelimited("a;\"b \"\"c\"\"\nd\";e\r\nf;g", ";")).toEqual([["a", "b \"c\"\nd", "e"], ["f", "g"]]);
  });
});
