import { describe, expect, it } from "vitest";

import {
  cleanPrintedText, groupTextItemsIntoLines, readLevelAltitudeLine, readLevelAltitudes, readLevelLabels, takeoffLevelLabelRank,
} from "@/lib/takeoff/level-altitudes";
import type { LevelTextItem as PdfTextItem } from "@/lib/takeoff/level-altitudes";

function item(str: string, x: number, y: number, options: Partial<PdfTextItem> = {}): PdfTextItem {
  return { str, eol: false, x, y, width: str.length * 5, height: 10, leftToRight: true, ...options };
}

describe("readLevelAltitudeLine", () => {
  it("reads the level, the nature, the datum and the altitude printed on one line", () => {
    expect(readLevelAltitudeLine("Niveau fini NGF R+1 : 34.35")).toEqual({
      level: "R+1", altitude_m: 34.35, altitude_nature: "fini", altitude_datum: "NGF", text: "Niveau fini NGF R+1 : 34.35",
    });
    expect(readLevelAltitudeLine("Niveau brut NGF SS1 : 28.40")).toMatchObject({ level: "SS1", altitude_m: 28.40, altitude_nature: "brut" });
  });

  it("recognises a local datum, NVP, as the datum", () => {
    expect(readLevelAltitudeLine("Niveau fini NVP R+3 : 12.75")).toMatchObject({ level: "R+3", altitude_m: 12.75, altitude_datum: "NVP" });
  });

  it("reads a decimal comma, a unit, a sign and keeps a half level as written", () => {
    expect(readLevelAltitudeLine("SS2-bis - NIVEAU FINI 24,85 m")).toEqual({
      level: "SS2-bis", altitude_m: 24.85, altitude_nature: "fini", altitude_datum: null, text: "SS2-bis - NIVEAU FINI 24,85 m",
    });
    expect(readLevelAltitudeLine("Niveau brut NGF R-2 : -3,40 m")).toMatchObject({ level: "R-2", altitude_m: -3.4, altitude_datum: "NGF" });
    expect(readLevelAltitudeLine("Niveau RDC NGF-IGN69 : +31.200")).toMatchObject({ level: "RDC", altitude_m: 31.2, altitude_nature: "unknown", altitude_datum: "NGF-IGN69" });
  });

  it("reads the roof as one token above every floor", () => {
    // « Toiture terrasse » names one level twice: still one level.
    expect(readLevelAltitudeLine("Niveau fini toiture terrasse : 72.30")).toMatchObject({ level: "TOITURE", altitude_m: 72.3 });
    expect(readLevelAltitudeLine("Niveau fini TOITURE : 72.30")).toMatchObject({ level: "TOITURE", altitude_m: 72.3 });
    expect(readLevelAltitudeLine("Niveau brut TT NGF : 72.10")).toMatchObject({ level: "TOITURE" });
    expect(takeoffLevelLabelRank("TOITURE")).toBeGreaterThan(takeoffLevelLabelRank("R+30") as number);
  });

  it("never takes an altitude from a bare number, a level alone or another level's line", () => {
    // No altitude on the line.
    expect(readLevelAltitudeLine("Niveau fini NGF R+1")).toBeNull();
    // A whole number is no printed altitude.
    expect(readLevelAltitudeLine("Niveau fini R+1 : 51")).toBeNull();
    // A number without any level.
    expect(readLevelAltitudeLine("Niveau fini NGF : 34.35")).toBeNull();
    // A level and a number but no word saying it is a level's altitude (a dimension, a note).
    expect(readLevelAltitudeLine("R+1 3.20")).toBeNull();
    // Two levels or two altitudes on one line: ambiguous, not read.
    expect(readLevelAltitudeLine("Niveau fini R+1 : 34.35 / R+2 : 37.50")).toBeNull();
    expect(readLevelAltitudeLine("Niveau fini R+1 : 34.35 ou 34.40")).toBeNull();
    // A date is no altitude.
    expect(readLevelAltitudeLine("Niveau R+1 indice B du 12.05.2026")).toBeNull();
  });

  it("says unknown nature when the line says both", () => {
    expect(readLevelAltitudeLine("Niveau fini / brut R+1 : 34.35")).toMatchObject({ altitude_nature: "unknown" });
  });
});

describe("readLevelAltitudeLine: signs, units and the words of other measures", () => {
  it("reads the canonical shapes, with a point or a comma", () => {
    expect(readLevelAltitudeLine("Niveau fini NGF R+1 : 12.34")).toMatchObject({ level: "R+1", altitude_m: 12.34, altitude_nature: "fini", altitude_datum: "NGF" });
    expect(readLevelAltitudeLine("Niveau brut NGF SS2 : -5.60")).toMatchObject({ level: "SS2", altitude_m: -5.6, altitude_nature: "brut" });
    expect(readLevelAltitudeLine("Niveau brut NGF SS2 : -5,60")).toMatchObject({ altitude_m: -5.6 });
    expect(readLevelAltitudeLine("Niveau fini NGF R+1 : 12,34")).toMatchObject({ altitude_m: 12.34 });
  });

  it("takes a sign only when it is glued to the digits", () => {
    expect(readLevelAltitudeLine("RDC - NIVEAU FINI 31.20")).toMatchObject({ level: "RDC", altitude_m: 31.2 });
    expect(readLevelAltitudeLine("Niveau fini NGF RDC - 31.20")).toMatchObject({ altitude_m: 31.2 });
    expect(readLevelAltitudeLine("Niveau fini NGF RDC – 31.20")).toMatchObject({ altitude_m: 31.2 });
    // A hyphen right after the level is a separator, not a sign.
    expect(readLevelAltitudeLine("Niveau fini NGF RDC-31.20")).toMatchObject({ altitude_m: 31.2 });
    expect(readLevelAltitudeLine("Niveau brut NGF SS1 : -2.80")).toMatchObject({ altitude_m: -2.8 });
    expect(readLevelAltitudeLine("Niveau brut NGF SS1 : −2.80")).toMatchObject({ altitude_m: -2.8 });
    expect(readLevelAltitudeLine("Niveau fini NGF RDC : +0.00")).toMatchObject({ altitude_m: 0 });
  });

  it("does not read a surface, a volume, a length in mm, cm or ml, nor a percentage", () => {
    for (const unit of ["m²", "m2", "m³", "m3", "ml", "mm", "cm", "%"]) {
      expect(readLevelAltitudeLine(`Niveau fini NGF R+1 : 12.50 ${unit}`)).toBeNull();
      expect(readLevelAltitudeLine(`Niveau fini NGF R+1 : 12.50${unit}`)).toBeNull();
    }
    expect(readLevelAltitudeLine("Niveau fini NGF R+1 : 12.50 m")).toMatchObject({ altitude_m: 12.5 });
  });

  it("does not read a line that speaks of another measure", () => {
    for (const line of [
      "Surface niveau fini R+1 : 412.50", "SDP fini R+1 : 412.50", "SHON fini R+1 : 412.50", "SHAB fini R+1 : 412.50",
      "HSP fini R+1 : 2.50", "Hauteur niveau fini R+1 : 2.70", "Ép. dalle brut R+1 : 0.25", "Épaisseur brut R+1 : 0.25",
      "Ind. C niveau fini R+1 : 12.50", "Indice C niveau fini R+1 : 12.50", "Éch. 1/50 niveau fini R+1 : 12.50", "Échelle niveau fini R+1 : 12.50",
    ]) expect(readLevelAltitudeLine(line), line).toBeNull();
  });

  it("needs fini, brut, a datum, « altitude » or « cote »: « niveau » alone does not say it is an altitude", () => {
    expect(readLevelAltitudeLine("Niveau R+2 12.50")).toBeNull();
    expect(readLevelAltitudeLine("Niv R+2 : 12.50")).toBeNull();
    expect(readLevelAltitudeLine("Niveau NGF R+2 : 12.50")).toMatchObject({ altitude_m: 12.5, altitude_datum: "NGF", altitude_nature: "unknown" });
    expect(readLevelAltitudeLine("Altitude R+2 : 12.50")).toMatchObject({ altitude_m: 12.5 });
    expect(readLevelAltitudeLine("Cote R+2 : 12.50")).toMatchObject({ altitude_m: 12.5 });
  });

  it("leaves unread the level tags, title-block headers and words seen on drawings", () => {
    for (const line of [
      "R+1 NIV FINI",
      "R+1 NIV BRUT12 340",
      "SS2-bis - NIVEAU FINI",
      "Caniveau R+1 0,25",
      "Affaire Phase Emetteur Lot Niveau Localisation Type",
      "Affaire Phase Emetteur Lot Niveau Localisation Type EXE 12.50 R+1",
    ]) expect(readLevelAltitudeLine(line), line).toBeNull();
  });

  it("replaces control characters by a space before reading", () => {
    expect(readLevelAltitudeLine("Niveau fini\u0000NGF\tR+1 :\u0007 12.34")).toEqual({
      level: "R+1", altitude_m: 12.34, altitude_nature: "fini", altitude_datum: "NGF", text: "Niveau fini NGF R+1 : 12.34",
    });
    expect(cleanPrintedText("Plan\u0001 R+1\u0085.pdf ")).toBe("Plan R+1 .pdf");
  });
});

describe("readLevelLabels and their rank", () => {
  it("orders half levels between their level and the next one", () => {
    expect(readLevelLabels("SS1-bis").map((label) => label.level)).toEqual(["SS1-bis"]);
    const ranks = ["SS2", "SS1", "SS1-bis", "RDC", "R+1", "R+1-bis", "R+2", "TOITURE"].map(takeoffLevelLabelRank);
    expect([...ranks].sort((a, b) => (a as number) - (b as number))).toEqual(ranks);
    expect(takeoffLevelLabelRank("Mezzanine")).toBeNull();
  });
});

describe("groupTextItemsIntoLines", () => {
  it("joins the items of one printed line and keeps distant columns apart", () => {
    const lines = groupTextItemsIntoLines([
      item("Niveau fini NGF", 100, 500),
      item("R+1 :", 180, 500.5),
      item("34.35", 210, 500),
      item("Cartouche", 600, 500),
      item("Indice B", 100, 520),
    ]);
    expect(lines).toContain("Niveau fini NGF R+1 : 34.35");
    expect(lines).toContain("Cartouche");
    expect(lines).toContain("Indice B");
  });

  it("reads two adjacent items of a rotated text as one line", () => {
    const rotated = { width: 0, height: 0, leftToRight: false } as const;
    const lines = groupTextItemsIntoLines([item("Niveau fini NGF R+7 :", 20, 300, rotated), item("52.95", 20, 200, rotated)]);
    expect(lines).toContain("Niveau fini NGF R+7 : 52.95");
  });

  it("does not join a rotated label to a rotated number printed far from it", () => {
    const rotated = { width: 0, height: 0, leftToRight: false } as const;
    const items = [item("Niveau fini R+1 :", 30, 100, rotated), item("12.50", 750, 500, rotated)];
    expect(groupTextItemsIntoLines(items)).not.toContain("Niveau fini R+1 : 12.50");
    expect(readLevelAltitudes(items)).toEqual([]);
  });

  it("does not join two rotated items across another item printed between them", () => {
    const rotated = { width: 0, height: 0, leftToRight: false } as const;
    const items = [item("Niveau fini NGF R+2 :", 20, 300, rotated), item("Cartouche", 400, 600), item("37.50", 20, 200, rotated)];
    expect(groupTextItemsIntoLines(items)).not.toContain("Niveau fini NGF R+2 : 37.50");
    expect(readLevelAltitudes(items)).toEqual([]);
  });
});

describe("readLevelAltitudes", () => {
  it("reads each level once per page, the sheet's own level and a second one", () => {
    const items = [
      item("Niveau brut NGF SS1 : 28.40", 100, 500),
      item("SS2-bis - NIVEAU FINI 24,85 m", 100, 540),
      item("Niveau brut NGF SS1 : 28.40", 100, 900),
      item("Cote 3.20", 100, 700),
    ];
    expect(readLevelAltitudes(items)).toEqual([
      expect.objectContaining({ level: "SS1", altitude_m: 28.40 }),
      expect.objectContaining({ level: "SS2-bis", altitude_m: 24.85 }),
    ]);
  });
});
