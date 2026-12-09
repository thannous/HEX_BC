// Ways decodeGlyphIndexTexts could give a text characters the page does not print, each checked below:
// 1. the texts of a font coded by glyph index left unread (the scale of a title block, a printed surface, a label);
// 2. a font read with its own table, another kind of font, or a font whose glyph order is not known, rewritten;
// 3. a code outside what is known for the font decoded around, or half the texts of a font decoded;
// 4. a subset renumbered by its producer (its codes are not the font's glyph indices) decoded into plausible digits,
//    whatever its widths say;
// 5. a font whose ToUnicode maps only some characters: its readable letters rewritten;
// 6. codes that are not the glyphs drawn (a CIDToGIDMap, a CMap): each guard is checked alone below.
import { describe, expect, it } from "vitest";

import { decodeGlyphIndexTexts, readDrawnGlyphs, readGlyphContours, type GlyphIndexFont } from "@/lib/takeoff/vectors/glyph-index-text";
import {
  arial, buildCmapFile, buildTrueType, contoursFor, glyphOf, glyphs, ownGlyphs, PROOF, tableOffset,
} from "@/lib/takeoff/vectors/glyph-index-text.test-fixtures";

const read = (texts: string[], font: GlyphIndexFont) =>
  decodeGlyphIndexTexts(texts.map((text) => ({ str: glyphs(text), font: 0 })), [font]).map(({ str }) => str);

describe("decodeGlyphIndexTexts", () => {
  it("gives back the characters of a scale, a surface and a label set in a font coded by glyph index", () => {
    const texts = [
      { str: glyphs("1/100ème"), font: 0, x: 12 },
      { str: glyphs("14.02 m²"), font: 0, x: 40 },
      { str: glyphs("Gaine spiralée Ø200"), font: 0, x: 80 },
      { str: "Hall sanit.", x: 90 },
    ];

    expect(decodeGlyphIndexTexts(texts, [arial(undefined, {}, "èé²GØ")])).toEqual([
      { str: "1/100ème", font: 0, x: 12 },
      { str: "14.02 m²", font: 0, x: 40 },
      { str: "Gaine spiralée Ø200", font: 0, x: 80 },
      { str: "Hall sanit.", x: 90 },
    ]);
  });

  it("names one font whatever the spelling of its PDF name, and none for a name in three parts", () => {
    for (const name of ["ArialMT", "ABCDEF+Arial-BoldMT", "Arial,Bold", "QWERTY+TimesNewRomanPS-BoldMT", "CourierNewPSMT", "Tahoma", "Verdana-BoldItalic"]) {
      expect(read(["DN 20 à 25°"], arial(name, {}, "DNà°")), name).toEqual(["DN 20 à 25°"]);
    }
    // « Bold » then « Italic » would name the bold face, whose glyphs past 171 are not the bold italic's.
    for (const name of ["TimesNewRomanPS-BoldMT,Italic", "CourierNew-Bold,Italic", "Arial-BoldMT-Narrow"]) {
      expect(read(["DN 20 à 25"], arial(name, {}, "DNà")), name).toEqual([glyphs("DN 20 à 25")]);
    }
  });

  it("reads a text without digits, and a monospaced font whose space is as wide as its digits", () => {
    expect(read(["Plafond démontable"], arial(undefined, {}, "Pfé"))).toEqual(["Plafond démontable"]);
    const widths: Record<string, number> = {};
    for (let glyph = 3; glyph <= 240; glyph += 1) widths[glyph] = 600;
    const courier = { name: "CourierNewPSMT", cidTrueType: true, widths, contours: contoursFor(PROOF), drawsCode: ownGlyphs(), codeAsText: true };
    expect(read(["Niveau 0 : 12 m"], courier)).toEqual(["Niveau 0 : 12 m"]);
  });

  it("keeps a space pdfjs gave for a glyph it reads as whitespace", () => {
    // Glyph 10 (the apostrophe) reaches the module as U+0020.
    expect(decodeGlyphIndexTexts([{ str: `${glyphs("d")} ${glyphs("un local 12")}`, font: 0 }], [arial()])[0]!.str).toBe("d un local 12");
  });

  it("leaves a font read with its own table, another kind of font and an unknown glyph order as they were read", () => {
    const readable = [{ str: "ECHELLE 1/50", font: 0 }];
    expect(decodeGlyphIndexTexts(readable, [arial(undefined, {}, "CH")])).toEqual(readable);
    const coded = [glyphs("1/100ème"), glyphs("Total : 365")];
    expect(read(["1/100ème", "Total : 365"], { ...arial(undefined, {}, "èé"), cidTrueType: false })).toEqual(coded);
    for (const name of ["ABCDEF+Georgia", "TrebuchetMS", "ArialUnicodeMS", "ArialRoundedMTBold", "Calibri", ""]) {
      expect(read(["1/100ème", "Total : 365"], arial(name, {}, "èé")), name).toEqual(coded);
    }
  });

  it("decodes none of a font's texts when one of its codes is outside what is known for the font", () => {
    for (const stray of ["\u0001", "\u0002", String.fromCharCode(155), String.fromCharCode(241), "Ł"]) {
      const texts = [{ str: glyphs("1/100"), font: 0 }, { str: glyphs("12 m") + stray, font: 0 }];
      const font = arial();
      // The file draws the stray glyph too: only its code refuses it.
      const contours = [...font.contours!];
      if (stray.charCodeAt(0) < contours.length) contours[stray.charCodeAt(0)] = 1;
      expect(decodeGlyphIndexTexts(texts, [{ ...font, contours }]), JSON.stringify(stray)).toEqual(texts);
    }
  });

  it("reads past glyph 171 only in the fonts that keep Arial's order to the end", () => {
    expect(read(["12.50 m²"], arial("ArialNarrow", {}, "²"))).toEqual(["12.50 m²"]);
    expect(read(["12.50 m… 3"], arial("ArialNarrow-Bold", {}, "…"))).toEqual(["12.50 m… 3"]);
    for (const name of ["ArialNarrow-Bold", "Arial-Black", "TimesNewRomanPS-ItalicMT", "CourierNewPS-BoldItalicMT"]) {
      expect(read(["12.50 m²"], arial(name, {}, "²À")), name).toEqual([glyphs("12.50 m²")]);
      expect(read(["12.50 À"], arial(name, {}, "²À")), name).toEqual([glyphs("12.50 À")]);
    }
  });

  it("refuses a font whose file does not prove its glyph order", () => {
    const coded = [glyphs("Lot 12 : 30 m")];
    const drawn = arial().contours!;
    const withGlyph = (glyph: number, count: number) => drawn.map((value, index) => (index === glyph ? count : value));
    // No file read; a file too short; a drawn glyph 1, 2 or 3 (a subset renumbered in order of first use).
    expect(read(["Lot 12 : 30 m"], { ...arial(), contours: null })).toEqual(coded);
    expect(read(["Lot 12 : 30 m"], { ...arial(), contours: [2, 0, 0] })).toEqual(coded);
    for (const glyph of [1, 2, 3]) expect(read(["Lot 12 : 30 m"], { ...arial(), contours: withGlyph(glyph, 1) }), String(glyph)).toEqual(coded);
    // A glyph drawn otherwise than the character of its place: « 8 » with one contour, « 1 » with two, « L » as a composite.
    expect(read(["Lot 12 : 30 m"], { ...arial(), contours: withGlyph(glyphOf("8"), 1) })).toEqual(coded);
    expect(read(["Lot 12 : 30 m"], { ...arial(), contours: withGlyph(glyphOf("1"), 2) })).toEqual(coded);
    expect(read(["Lot 12 : 30 m"], { ...arial(), contours: withGlyph(glyphOf("L"), -1) })).toEqual(coded);
    // Eleven drawn glyphs of known shape prove nothing, twelve do.
    expect(read(["10 L"], { ...arial(), contours: contoursFor("0123456789L") })).toEqual([glyphs("10 L")]);
    expect(read(["10 LT"], { ...arial(), contours: contoursFor("0123456789LT") })).toEqual(["10 LT"]);
    // Glyphs of one contour only, or of several only, however many.
    expect(read(["LT 12"], { ...arial(), contours: contoursFor("12357CEFGHIJKLMNSTUVWXYZt") })).toEqual([glyphs("LT 12")]);
    expect(read(["AD 04"], { ...arial(), contours: contoursFor("0469ADOPQRabde") })).toEqual([glyphs("AD 04")]);
    // A code that names a glyph the file leaves empty.
    expect(read(["Lot 12 : 30 m", "Zone 4"], arial())).toEqual([glyphs("Lot 12 : 30 m"), glyphs("Zone 4")]);
  });

  it("refuses a subset renumbered by its producer, even monospaced or without declared widths", () => {
    // « 1/50 m2 » coded 1, 2, 3… in order of first use: its glyphs are drawn from glyph 1 on.
    const renumbered = (first: number) => {
      const contours = Array.from({ length: 40 }, () => 0);
      contours[0] = 2;
      [..."1/50m2ABCDEFGHab"].forEach((char, index) => { contours[first + index] = "0ADab".includes(char) ? 2 : 1; });
      return contours;
    };
    const widths: Record<string, number> = {};
    for (let code = 1; code <= 40; code += 1) widths[code] = 600;
    for (const first of [1, 4]) {
      const texts = [{ str: Array.from({ length: 16 }, (_, index) => String.fromCharCode(first + index)).join(""), font: 0 }];
      const font = { name: "ABCDEF+CourierNewPSMT", cidTrueType: true, widths, contours: renumbered(first), drawsCode: ownGlyphs(), codeAsText: true };
      expect(decodeGlyphIndexTexts(texts, [font]),
        String(first)).toEqual(texts);
    }
  });

  it("leaves a font whose codes are not the glyphs drawn, or whose glyphs came with another character", () => {
    const coded = [glyphs("Lot 12 : 30 m")];
    // A CIDToGIDMap that sends « 1 » to another glyph; a code the operators never showed; a glyph mapped by a ToUnicode.
    expect(read(["Lot 12 : 30 m"], { ...arial(), drawsCode: { ...ownGlyphs(), [glyphOf("1")]: 50 } })).toEqual(coded);
    expect(read(["Lot 12 : 30 m"], { ...arial(), drawsCode: { ...ownGlyphs(), [glyphOf("1")]: -1 } })).toEqual(coded);
    const shown = ownGlyphs();
    delete shown[glyphOf("m")];
    expect(read(["Lot 12 : 30 m"], { ...arial(), drawsCode: shown })).toEqual(coded);
    expect(read(["Lot 12 : 30 m"], { ...arial(), codeAsText: false })).toEqual(coded);
    // The space: unknown in the cmap (pdfjs leaves an empty glyph out of it) it is read, moved to another glyph it is not.
    expect(read(["Lot 12 : 30 m"], { ...arial(), drawsCode: { ...ownGlyphs(), 3: -1 } })).toEqual(["Lot 12 : 30 m"]);
    expect(read(["Lot 12 : 30 m"], { ...arial(), drawsCode: { ...ownGlyphs(), 3: glyphOf("1") } })).toEqual(coded);
  });

  it("leaves readable text alone even when its characters, taken as glyphs, would pass every other guard", () => {
    const every = contoursFor(PROOF + Array.from({ length: 94 }, (_, index) => String.fromCharCode(33 + index)).join(""));
    for (let glyph = 98; glyph <= 240; glyph += 1) every[glyph] = 1;
    const font = { ...arial(), contours: every };
    expect(decodeGlyphIndexTexts([{ str: "Lot 12", font: 0 }], [font])).toEqual([{ str: "Lot 12", font: 0 }]);
    // The same font with one control character is decoded: only the control characters held it back.
    expect(decodeGlyphIndexTexts([{ str: "Lot 12", font: 0 }, { str: glyphs("1"), font: 0 }], [font])[0]!.str).not.toBe("Lot 12");
  });

  it("refuses digits declared without width", () => {
    expect(read(["12"], arial(undefined, { 20: 0, 21: 0 }))).toEqual([glyphs("12")]);
    expect(read(["12"], arial())).toEqual(["12"]);
  });

  it("leaves a font whose ToUnicode maps only its letters: a readable letter names a glyph its file does not draw", () => {
    // « Surface » arrives as characters (codes 83 to 117 as glyphs would be « p », « ’ »…), « 12.50 » as glyph indices.
    const texts = [{ str: `Surface ${glyphs("12.50")} m`, font: 0 }];
    expect(decodeGlyphIndexTexts(texts, [{ ...arial(), contours: contoursFor("Surface 12.50 m 3467 89 ELMNT bdilnopt") }])).toEqual(texts);
  });

  it("refuses a font whose declared widths contradict digits, a space and letters at these codes", () => {
    const coded = [glyphs("Lot 12 : 30 m")];
    // Two digits of different widths; a width missing; a space or an « i » wider than a digit; an « m » narrower; no width.
    expect(read(["Lot 12 : 30 m"], arial(undefined, { 20: 500 }))).toEqual(coded);
    const missing = arial();
    delete missing.widths[21];
    expect(read(["Lot 12 : 30 m"], missing)).toEqual(coded);
    expect(read(["Lot 12 : 30 m"], arial(undefined, { 3: 600 }))).toEqual(coded);
    expect(read(["Lot 12 : 30 mi"], arial(undefined, { 76: 600 }))).toEqual([glyphs("Lot 12 : 30 mi")]);
    expect(read(["Lot 12 : 30 m"], arial(undefined, { 80: 400 }))).toEqual(coded);
    expect(read(["Lot 12 : 30 m"], arial(undefined, { 19: 0, 20: 0, 21: 0, 22: 0 }))).toEqual(coded);
  });

  it("decides each font of the page on its own", () => {
    const texts = [
      { str: glyphs("Echelle 1/50"), font: 0 },
      { str: glyphs("Surface 12 m"), font: 1 },
      { str: glyphs("Total 365"), font: 2 },
    ];
    const out = decodeGlyphIndexTexts(texts, [arial(undefined, {}, "h"), arial("ABCDEF+Georgia", {}, "Sf"), arial("Tahoma-Bold")]);
    expect(out.map(({ str }) => str)).toEqual(["Echelle 1/50", glyphs("Surface 12 m"), "Total 365"]);
  });
});

describe("readDrawnGlyphs", () => {
  it("names the glyph each code draws through the font's cmap, and -1 when the cmap does not say or contradicts itself", () => {
    const file = buildCmapFile({ 0xe014: 20, 0xe015: 50 });
    expect(readDrawnGlyphs(file, { 20: 0xe014, 21: 0xe015, 22: -1, 23: 0xe999 })).toEqual({ 20: 20, 21: 50, 22: -1, 23: -1 });
    expect(readDrawnGlyphs(buildCmapFile({ 0xe014: 20 }, { 0xe014: 20 }), { 20: 0xe014 })).toEqual({ 20: 20 });
    expect(readDrawnGlyphs(buildCmapFile({ 0xe014: 20 }, { 0xe014: 21 }), { 20: 0xe014 })).toEqual({ 20: -1 });
    expect(readDrawnGlyphs(buildTrueType([1, 0, 0, 0]), { 20: 0xe014 })).toEqual({ 20: -1 });
    expect(readDrawnGlyphs(new TextEncoder().encode("not a font, only text, long enough to hold a table directory"), { 20: 0xe014 })).toEqual({ 20: -1 });
  });
});

describe("readGlyphContours", () => {
  it("reads the contours of each glyph of a TrueType file, and null from bytes that are not one", () => {
    const contours = contoursFor("ECHELLE 1/100ème 8B%", 120).map((count, glyph) => (glyph === 0 ? 1 : count));
    expect(readGlyphContours(buildTrueType(contours))).toEqual(contours);
    expect(readGlyphContours(buildTrueType(contours, { shortLoca: true }))).toEqual(contours);
    // A composite glyph counts -1, whatever negative number its header holds.
    expect(readGlyphContours(buildTrueType([1, 0, -1, -5, 2]))).toEqual([1, 0, -1, -1, 2]);
    // Offsets that go backwards.
    const backwards = buildTrueType(contours);
    new DataView(backwards.buffer).setUint32(tableOffset(backwards, "loca") + 4 * 20, 0);
    expect(readGlyphContours(backwards)).toBeNull();
    expect(readGlyphContours(new Uint8Array(0))).toBeNull();
    expect(readGlyphContours(new TextEncoder().encode("not a font, only text, long enough to hold a table directory"))).toBeNull();
    expect(readGlyphContours(buildTrueType(contours).subarray(0, 200))).toBeNull();
  });
});
