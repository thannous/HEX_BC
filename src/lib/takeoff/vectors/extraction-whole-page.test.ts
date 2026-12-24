// Ways a page could be read in part, or refused although whole (issue #1675), each checked below on fictional PDFs:
// 1. a content stream or a form cut or altered in the file, whose strokes before the damage would pass for the page;
// 2. a whole content that ends with a flush marker instead of a last block, an undeclared layer or a path closed twice
//    taken for a damage;
// 3. a form, an image or a content stream the file does not hold passed over;
// 4. a file PDFium has to repair or decrypt first (a wrong cross-reference table, encryption) losing its layers' ids;
// 5. a text lost, moved, joined or cut otherwise because pdf.js reads the content without its drawing;
// 6. a stroke given another layer, visibility, opacity or clip by the form, the image, the group or the stroke before it;
// 7. a number, a word or a form PDFium passes over without a word, and the strokes that needed it with it;
// 8. a pen named otherwise than in the readings already stored: the answer a member gave for it would be dropped;
// 9. an operator with one number too many, that PDFium reads as another stroke, or a sheet counted as another one;
// 10. a small file that takes the memory of the server.
import { createHash } from "node:crypto";
import { constants, deflateSync } from "node:zlib";

import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { extractVectorPage, type VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";

const SPAWN = { timeout: 90_000, concurrent: true } as const;
type Part = string | { dict: string; data: Uint8Array };

/** A PDF of one 200 x 200 page: object 4 is its content, `extra` the objects from 5. */
function pdfOf(content: Part, extra: Part[] = [], { resources = "", catalog = "", trailer = "", page = "", kids = ["3 0 R"], contents = "4 0 R", seal = (_: number, data: Buffer) => data } = {}) {
  const chunks: Buffer[] = [Buffer.from("%PDF-1.7\n")], offsets: number[] = [];
  let length = chunks[0].length;
  const add = (chunk: Buffer) => { chunks.push(chunk); length += chunk.length; };
  const objects: Part[] = [`<< /Type /Catalog /Pages 2 0 R ${catalog} >>`, `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${contents} /Resources << ${resources} >> ${page} >>`,
    typeof content === "string" ? { dict: "", data: Buffer.from(content) } : content, ...extra];
  objects.forEach((object, index) => {
    offsets.push(length);
    add(Buffer.from(`${index + 1} 0 obj\n`));
    if (typeof object === "string") add(Buffer.from(object));
    else {
      const data = seal(index + 1, Buffer.from(object.data));
      add(Buffer.from(`<< ${object.dict} /Length ${data.length} >>\nstream\n`));
      add(data);
      add(Buffer.from("\nendstream"));
    }
    add(Buffer.from("\nendobj\n"));
  });
  const xref = length;
  add(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer} >>\nstartxref\n${xref}\n%%EOF\n`));
  return new Uint8Array(Buffer.concat(chunks));
}
const stream = (content: string, dict = ""): Part => ({ dict, data: Buffer.from(content) });
const flate = (data: Uint8Array, dict = ""): Part => ({ dict: `${dict} /Filter /FlateDecode`, data });
const lengths = ({ paths, points }: VectorPageExtraction) => paths.map(({ start, count }) => {
  let length = 0;
  for (let at = start + 1; at < start + count; at += 1) length += Math.hypot(points[2 * at] - points[2 * at - 2], points[2 * at + 1] - points[2 * at - 1]);
  return Math.round(length);
});
/** The same document with its table as a cross-reference stream, `alter` its data. `packed`: it says the object after the last is in the last. */
function withTableStream(pdf: Uint8Array, { alter = (data: Buffer) => data, packed = false } = {}) {
  const text = Buffer.from(pdf).toString("latin1"), at = text.lastIndexOf("xref\n0 ");
  const offsets = Array.from(text.slice(at).matchAll(/(\d{10}) 00000 n/g), ([, offset]) => Number(offset)), number = offsets.length + (packed ? 2 : 1);
  const rows = [[0, 0], ...offsets.map((offset) => [1, offset]), ...(packed ? [[2, offsets.length]] : []), [1, at]];
  const data = alter(deflateSync(Buffer.concat(rows.map(([type, value]) => Buffer.from([type, value >> 16, (value >> 8) & 255, value & 255, 0])))));
  return new Uint8Array(Buffer.concat([Buffer.from(pdf).subarray(0, at), Buffer.from(`${number} 0 obj\n<< /Type /XRef /W [1 3 1] /Size ${number + 1} /Root 1 0 R /Filter /FlateDecode /Length ${data.length} >>\nstream\n`),
    data, Buffer.from(`\nendstream\nendobj\nstartxref\n${at}\n%%EOF\n`)]));
}
const REFUSED = /^La page 1 ne peut pas être lue en entier : /;

const strokes = Array.from({ length: 4_000 }, (_, index) => `${index % 190} ${(index * 7) % 190} m ${(index * 3) % 190} ${(index * 11) % 197} l S`).join("\n");

describe("a page is read whole or refused", () => {
  it("refuses a content cut or altered anywhere, and says why", SPAWN, async () => {
    const whole = deflateSync(Buffer.from(strokes));
    expect((await extractVectorPage(pdfOf(flate(whole)), 1)).counts.strokePaths).toBe(4_000);
    const altered = (at: number, bytes: number[]) => { const copy = Buffer.from(whole); copy.set(bytes, at); return copy; };
    const at = (share: number) => Math.floor(whole.length * share);
    for (const data of [
      whole.subarray(0, at(0.3)), whole.subarray(0, at(0.95)), whole.subarray(0, whole.length - 6),
      altered(at(0.4), [whole[at(0.4)] ^ 0x10]), altered(at(0.98), [whole[at(0.98)] ^ 0x01]), altered(at(0.6), [0, 0, 0, 0, 0, 0, 0, 0]),
    ]) await expect(extractVectorPage(pdfOf(flate(data)), 1)).rejects.toMatchObject({ reason: "incomplete", message: expect.stringMatching(REFUSED) });
  });

  it("refuses a form cut in the file, and a form, an image or a content the file does not hold", SPAWN, async () => {
    const form = deflateSync(Buffer.from(strokes)), dict = "/Type /XObject /Subtype /Form /BBox [0 0 200 200]", resources = "/XObject << /Fm1 5 0 R >>";
    const page = "0 10 m 100 10 l S /Fm1 Do 0 20 m 100 20 l S";
    expect((await extractVectorPage(pdfOf(page, [flate(form, dict)], { resources }), 1)).paths).toHaveLength(4_002);
    for (const bytes of [
      pdfOf(page, [flate(form.subarray(0, form.length >> 1), dict)], { resources }),
      pdfOf(page, [], { resources }),
      pdfOf(page),
      new Uint8Array(Buffer.from(Buffer.from(pdfOf(page)).toString("latin1").replace("/Contents 4 0 R", "/Contents 9 0 R"), "latin1")),
    ]) await expect(extractVectorPage(bytes, 1)).rejects.toMatchObject({ reason: "incomplete", message: expect.stringMatching(REFUSED) });
  });

  it("refuses a number badly written, a word it does not know and a form badly described", SPAWN, async () => {
    const stroke = "0 10 m 100 10 l S", form = (dict: string) => pdfOf(`${stroke} /Fm1 Do`, [stream(stroke, dict)], { resources: "/XObject << /Fm1 5 0 R >>" });
    for (const bytes of [
      ...["0 10 m 1e2 10 l S", "0 --5 m 100 10 l S", "5-3 10 m 100 10 l S", "1.2.3 10 m 100 10 l S", `1 0 0 1 0 1e-05 cm ${stroke}`, `0 0 1e0 RG ${stroke}`,
        `0.5w ${stroke}`, `[1e1 3] 0 d ${stroke}`, `[3 a] 0 d ${stroke}`, `/OC << /Type /OCMD /P x >> BDC ${stroke} EMC`, `99999999999 w ${stroke}`, "0 10 m 100 10 lS", "0 10 m 100 10 l ) S", `1 0 0 1 5 cm ${stroke}`, `${stroke} 50 20 l 100 20 l S`, `/Gs1 gs ${stroke}`].map((content) => pdfOf(content)),
      form("/BBox [0 0 200 200]"), form("/Subtype /Form /BBox [0 0 200]"), form("/Subtype /Form /BBox [0 0 2e2 200]"),
      pdfOf({ dict: "/Filter /ASCIIHexDecode", data: Buffer.from(Buffer.from(`${stroke} ${stroke}`).toString("hex")) }),
    ]) await expect(extractVectorPage(bytes, 1)).rejects.toMatchObject({ reason: "incomplete", message: expect.stringMatching(REFUSED) });
    // An operator of the path with another number of operands: PDFium keeps the first ones, or passes over it.
    for (const content of ["0 10 m 7 100 10 l S", "10 10 20 20 re 7 100 50 l S", "0 10 m 9 10 40 60 40 80 10 c S", "0 10 m 9 10 40 60 40 re S", "0 10 m 100 10 l (x) 50 50 m 60 60 l S",
      "0 10 m /N 10 l S", `0 10 m ${"0".repeat(253)}100 10 l S`]) {
      await expect(extractVectorPage(pdfOf(content), 1), content).rejects.toMatchObject({ reason: "incomplete", message: expect.stringMatching(REFUSED) });
    }
    // What both engines read alike, a number only a text needs, and what BX … EX lets pass.
    const read = await extractVectorPage(pdfOf(`BT 10 1e2 Td ET BX 1 other EX +.0 - m 100. 00 l S`), 1);
    expect(lengths(read)).toEqual([100]);
  });

  it("goes past a comment inside an operand, and a text with accents right after an inline image", SPAWN, async () => {
    const image = "BI /W 2 /H 2 /BPC 8 /CS /G ID ", bytes = (content: string) => pdfOf({ dict: "", data: Buffer.from(content, "latin1") }, ["<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"], { resources: "/Font << /F1 5 0 R >>" });
    for (const content of ["BT /F1 9 Tf [(DN) % not the end ] ( << \n (100)] TJ ET", "[2 % not the end ]\r 1] 0 d", "/Span << /A % >>\n 1 >> BDC EMC", `${image}abcd EI BT (\xe9t\xe9) /F1 9 Tf ET`, `${image}a EI EI [(\xe9)] 0 d`,
      "BI /W 4 /H 1 /BPC 8 /CS /G /F /A85 ID EI !!!~> EI"]) {
      expect(lengths(await extractVectorPage(bytes(`${content} 0 10 m 100 10 l S`), 1)), content).toEqual([100]);
    }
  });

  it("finds the end of an inline image, and refuses one without its height", SPAWN, async () => {
    expect(lengths(await extractVectorPage(pdfOf("BI /W 2 /H 2 /BPC 8 /CS /CMYK ID abcdefghijklmnopEI 0 10 m 100 10 l S"), 1))).toEqual([100]);
    const image = "BI /W 2 /BPC 8 /CS /G ID abcd EI";
    await expect(extractVectorPage(pdfOf(`${image.replace("/W 2", "/W 2 /H 2")} ${image} 0 10 m 100 10 l S`), 1)).rejects.toMatchObject({ reason: "incomplete" });
  });

  it("refuses an image or objects that take a thousand times the size of the file", SPAWN, async () => {
    const swollen = (text: string) => deflateSync(Buffer.concat([Buffer.from(text), Buffer.alloc(130 * 1024 * 1024, " ")])), stroke = "0 10 m 100 10 l S";
    const image = Buffer.concat([Buffer.from(`${stroke} BI /W 1 /H 1 /BPC 8 /CS /G /F /Fl ID `), swollen(""), Buffer.from(` EI ${stroke}`)]);
    await expect(extractVectorPage(pdfOf({ dict: "", data: image }), 1)).rejects.toMatchObject({ reason: "incomplete" });
    // Object 6, a graphics state, is in object 5.
    const packed = pdfOf(`/Gs1 gs ${stroke}`, [flate(swollen("6 0 << /LW 3 >>"), "/Type /ObjStm /N 1 /First 4")], { resources: "/ExtGState << /Gs1 6 0 R >>" });
    await expect(extractVectorPage(withTableStream(packed, { packed: true }), 1)).rejects.toMatchObject({ reason: "too_large" });
  });

  it("reads a page whose file holds, elsewhere, a number badly written", SPAWN, async () => {
    const page = "0 10 m 100 10 l S";
    for (const options of [{ page: "/VP [<< /BBox [0 0 9 9] /Measure << /X [<< /C 1e-05 >>] >> >>]" }, { catalog: "/OpenAction [3 0 R /XYZ 0 0 1e-05]" }, { trailer: "/DocChecksum 1e5" }]) {
      expect(lengths(await extractVectorPage(pdfOf(page, [], options), 1)), JSON.stringify(options)).toEqual([100]);
    }
    await expect(extractVectorPage(pdfOf(page, [], { page: "/UserUnit 1e0" }), 1)).rejects.toMatchObject({ reason: "incomplete" });
  });

  it("refuses a drawing so far from its origin that 32 bits move it", SPAWN, async () => {
    // Metres of a national grid at 1:100: PDFium cuts the stroke half a metre from its clip.
    const drawn = (x: number, y: number) => pdfOf(`28.35 0 0 28.35 0 0 cm 1 0 0 1 ${-x} ${-y} cm ${x + 1} ${y + 1} 5 4 re W n ${x + 2} ${y + 1.5} m ${x + 2} ${y + 11.5} l S`);
    expect(lengths(await extractVectorPage(drawn(2_000, 5_000), 1))).toEqual([99]);
    await expect(extractVectorPage(drawn(652_344, 6_862_122), 1)).rejects.toMatchObject({ reason: "incomplete", message: expect.stringMatching(REFUSED) });
  });

  it("reads each sheet with its own pens and texts when the file lacks one, or names a group of them twice", SPAWN, async () => {
    const font = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", sheet = (content: number) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${content} 0 R /Resources << /Font << /F1 5 0 R >> >> >>`;
    const drawn = (pen: string, length: number, text: string) => stream(`${pen} RG 0 10 m ${length} 10 l S BT /F1 9 Tf 5 50 Td (${text}) Tj ET`);
    const objects = [font, sheet(7), drawn("1 0 0", 150, "EF DN 20"), sheet(9), drawn("0 0 1", 40, "EU DN 100"), "<< /Type /Pages /Parent 2 0 R /Kids [6 0 R] /Count 1 >>", "<< /Type /Pages /Parent 2 0 R /Kids 99 0 R /Count 1 >>"];
    const read = async (kids: string[], page: number) => {
      const extraction = await extractVectorPage(pdfOf("0 10 m 10 10 l S", objects, { kids }), page);
      return [lengths(extraction), extraction.groups.map(({ color }) => color), extraction.texts.map(({ str }) => str)];
    };
    const red = [[150], ["#ff0000"], ["EF DN 20"]], blue = [[40], ["#0000ff"], ["EU DN 100"]];
    const lacking = ["3 0 R", "99 0 R", "6 0 R", "8 0 R"];
    expect([await read(lacking, 3), await read(lacking, 4)]).toEqual([red, blue]);
    await expect(read(lacking, 2)).rejects.toMatchObject({ reason: "incomplete", message: "La page 2 ne peut pas être lue en entier : sa description est absente du fichier ou abîmée." });
    const twice = ["10 0 R", "10 0 R", "8 0 R"];
    expect([await read(twice, 2), await read(twice, 3)]).toEqual([red, blue]);
    // Past a group whose list is missing, or that holds itself, PDFium counts otherwise.
    for (const kids of [["3 0 R", "11 0 R", "6 0 R", "8 0 R"], ["3 0 R", "2 0 R", "6 0 R", "8 0 R"]]) {
      expect((await read(kids, 1))[0]).toEqual([10]);
      await expect(read(kids, 3)).rejects.toMatchObject({ reason: "incomplete" });
    }
  });

  it("reads a whole content that ends with a flush marker, or without its checksum", SPAWN, async () => {
    const flushed = deflateSync(Buffer.from(strokes), { finishFlush: constants.Z_SYNC_FLUSH });
    expect([...flushed.subarray(-4)]).toEqual([0, 0, 255, 255]);
    const whole = deflateSync(Buffer.from(strokes));
    for (const data of [flushed, whole.subarray(0, whole.length - 4)]) {
      expect((await extractVectorPage(pdfOf(flate(data)), 1)).paths).toHaveLength(4_000);
    }
  });

  it("reads what follows a layer that is not declared, and a path closed twice", SPAWN, async () => {
    const extraction = await extractVectorPage(pdfOf("0 10 m 100 10 l S /OC /Absent BDC 0 20 m 50 20 l S EMC 0 30 m 25 30 l S 10 50 m 20 50 l 20 60 l h h S 5 5 m 5 5 l S 5 5 m b*"), 1);
    expect(lengths(extraction)).toEqual([100, 50, 25, 34, 0, 0]);
    expect(extraction.groups).toEqual([{ layer: null, color: "#000000", width: 1, dash: null }]);
  });

  it("reads the encoded contents a plan can hold", SPAWN, async () => {
    const page = "0 10 m 100 10 l S", hex = Buffer.from(page).toString("hex");
    // The same content in ASCII85 (its own encoder: groups of four bytes, the last one short).
    const padded = Buffer.concat([Buffer.from(page), Buffer.alloc((4 - page.length % 4) % 4)]);
    let ascii85 = "";
    for (let at = 0; at < padded.length; at += 4) {
      let value = padded.readUInt32BE(at), group = "";
      for (let digit = 0; digit < 5; digit += 1) { group = String.fromCharCode(33 + value % 85) + group; value = Math.floor(value / 85); }
      ascii85 += group;
    }
    ascii85 = `${ascii85.slice(0, ascii85.length - (padded.length - page.length))}~>`;
    // LZW on nine bits: a clear before each run too short to widen the codes.
    const codes = [256, ...Buffer.from(page), 257];
    let bits = codes.map((code) => code.toString(2).padStart(9, "0")).join("");
    bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, "0");
    const lzw = Uint8Array.from({ length: bits.length / 8 }, (_, at) => Number.parseInt(bits.slice(8 * at, 8 * at + 8), 2));
    // PNG rows of ten bytes, each byte kept as its difference with the one above.
    const rows = Buffer.from(page.padEnd(Math.ceil(page.length / 10) * 10, " ")), predicted: number[] = [];
    for (let at = 0; at < rows.length; at += 1) { if (at % 10 === 0) predicted.push(2); predicted.push((rows[at] - (at < 10 ? 0 : rows[at - 10])) & 255); }
    for (const part of [
      { dict: "/Filter /ASCIIHexDecode", data: Buffer.from(`${hex}>`) },
      { dict: "/Filter [/ASCII85Decode]", data: Buffer.from(ascii85) },
      { dict: "/Filter /LZWDecode", data: lzw },
      { dict: "/Filter [/ASCIIHexDecode /FlateDecode] /DecodeParms [null << /Predictor 12 /Columns 10 >>]", data: Buffer.from(`${deflateSync(Buffer.from(predicted)).toString("hex")}>`) },
      { dict: "/Filter /RunLengthDecode", data: Buffer.from([page.length - 1, ...Buffer.from(page), 128]) },
    ]) expect(lengths(await extractVectorPage(pdfOf(part), 1)), part.dict).toEqual([100]);
    // « stream » followed by a blank before the end of its line.
    const blank = Buffer.from(pdfOf(flate(deflateSync(Buffer.from(page))))).toString("latin1").replace(">>\nstream\n", ">>stream \n");
    expect(lengths(await extractVectorPage(new Uint8Array(Buffer.from(blank, "latin1")), 1))).toEqual([100]);
    // Two layers, one hidden, in a content whose last filter is not Flate.
    const layered = "/OC /A BDC 0 10 m 100 10 l S EMC /OC /B BDC 0 20 m 50 20 l S EMC";
    const { paths, groups } = await extractVectorPage(pdfOf({ dict: "/Filter /RunLengthDecode", data: Buffer.from([layered.length - 1, ...Buffer.from(layered), 128]) },
      ["<< /Type /OCG /Name (EU) >>", "<< /Type /OCG /Name (EP) >>"],
      { catalog: "/OCProperties << /OCGs [5 0 R 6 0 R] /D << /OFF [6 0 R] >> >>", resources: "/Properties << /A 5 0 R /B 6 0 R >>" }), 1);
    expect(paths.map(({ group }) => groups[group].layer)).toEqual(["5R", "6R"]);
  });
});

it("names a pen by the width, the dash and the colour the content writes, as stored readings do", SPAWN, async () => {
  const spaces = "/Lab [/Lab << /WhitePoint [0.9505 1 1.089] /Range [-128 127 -128 127] >>] /Ink [/Separation /Encre /DeviceCMYK << /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [0 1 0.5 0] /N 1 >>]";
  // Each pen with its colour, its width on the page and its dash, as version 8 of the extraction read them.
  const pens: Array<[string, string, number, string | null]> = [
    ["0.3 G", "#4c4c4c", 1, null], ["0 0.7 0.3 RG", "#00b24c", 1, null], ["/DeviceRGB CS 0.7 0 0.3 SC", "#b2004c", 1, null],
    ["1 0 0 0 K", "#00b9f2", 1, null], ["0 0 0 1 K", "#2c2e35", 1, null], ["/Lab CS 50 40 20 SC", "#b5504f", 1, null], ["/Ink CS 1 SCN", "#ff2e58", 1, null],
    // A colour space left at its first colour: black, or a whole ink.
    ["1 0 0 RG /DeviceGray CS", "#000000", 1, null], ["0 0 1 RG /DeviceGray CS", "#000000", 1, null], ["1 0 0 RG /DeviceCMYK CS", "#2c2e35", 1, null],
    ["1 0 0 RG /Lab CS", "#000000", 1, null], ["1 0 0 RG /Ink CS", "#ff2e58", 1, null],
    ["0.174999997 w", "#000000", 0.17, null], ["-2 w", "#000000", 2, null], ["/Gs1 gs", "#000000", 3, "0.14,2@1"], ["[0.145 3] 0.5 d", "#000000", 1, "0.14,3@0.5"],
    ["0.06 0 0 0.06 3 4 cm 0.75 0 0 0.75 1 1 cm 3 w", "#000000", 0.14, null],
    // The last stroke is a form's, whose matrix pdf.js reads in 32 bits: 0.17, not 0.18.
    ["/Fm1 Do", "#000000", 0.17, null],
  ];
  const content = pens.map(([pen], index) => (pen.endsWith("Do") ? pen : `q ${pen} 0 ${index} m 1 ${index} l S Q`)).join("\n");
  const form = stream("0.5 w 0 0 m 1 0 l S", "/Subtype /Form /BBox [0 0 200 200] /Matrix [0.35 0 0 0.35 0 100]");
  const { paths, groups } = await extractVectorPage(pdfOf(content, ["<< /Type /ExtGState /LW -3 /D [[0.144999 2] 1] >>", form],
    { resources: `/ColorSpace << ${spaces} >> /ExtGState << /Gs1 5 0 R >> /XObject << /Fm1 6 0 R >>` }), 1);
  expect(paths.map(({ group }, index) => [pens[index][0], groups[group].color, groups[group].width, groups[group].dash])).toEqual(pens);
  // Two colours of a form in the colour space of where it is drawn.
  const inheriting = await extractVectorPage(pdfOf("/DeviceRGB CS /Fm1 Do", [stream("1 0 0 SC 0 0 m 1 0 l S 0 0 1 SC 0 1 m 1 1 l S", "/Subtype /Form /BBox [0 0 200 200]")],
    { resources: "/XObject << /Fm1 5 0 R >>" }), 1);
  expect(inheriting.paths.map(({ group }) => inheriting.groups[group].color)).toEqual(["#ff0000", "#0000ff"]);
  // The same form under three colour spaces, straight and through another form: each has its own colour.
  const block = (content: string) => stream(content, "/Subtype /Form /BBox [0 0 200 200]");
  const spread = await extractVectorPage(pdfOf("/Fm1 Do /Ink CS /Fm1 Do /Fm2 Do 0 0 0 1 K /Fm2 Do /Ink CS /Fm1 Do", [block("0.5 0 0 1 SC 0 0 m 1 0 l S"), block("/Fm1 Do")],
    { resources: `/ColorSpace << ${spaces} >> /XObject << /Fm1 5 0 R /Fm2 6 0 R >>` }), 1);
  expect(spread.paths.map(({ group }) => spread.groups[group].color)).toEqual(["#808080", "#ff98a1", "#ff98a1", "#06192e", "#ff98a1"]);
});

describe("a file PDFium has to write again first", () => {
  const catalog = "/OCProperties << /OCGs [6 0 R 7 0 R] /D << /OFF [7 0 R] >> >>";
  const resources = "/Properties << /A 6 0 R /B 7 0 R >>";
  const layers = [stream(""), "<< /Type /OCG /Name (EU) >>", "<< /Type /OCG /Name (EP) >>"];
  const page = "/OC /A BDC 0 10 m 100 10 l S EMC /OC /B BDC 0 20 m 50 20 l S EMC";
  const expected = { layers: [{ id: "6R", name: "EU", visible: true }, { id: "7R", name: "EP", visible: false }], lengths: [100, 50], of: ["6R", "7R"] };
  const read = async (bytes: Uint8Array) => {
    const extraction = await extractVectorPage(bytes, 1);
    return { layers: extraction.layers, lengths: lengths(extraction), of: extraction.paths.map(({ group }) => extraction.groups[group].layer) };
  };

  it("keeps the layers of a file whose cross-reference table is wrong or absent", SPAWN, async () => {
    const bytes = Buffer.from(pdfOf(page, layers, { resources, catalog }));
    expect(await read(new Uint8Array(bytes))).toEqual(expected);
    const text = bytes.toString("latin1");
    for (const broken of [text.replace(/startxref\n\d+/, "startxref\n12"), text.replace(/(\d{10}) 00000 n/g, (_, offset) => `${String(Number(offset) + 3).padStart(10, "0")} 00000 n`), `junk\n${text}`]) {
      expect(await read(new Uint8Array(Buffer.from(broken, "latin1")))).toEqual(expected);
    }
    // The same table as a stream: whole, cut, then with another checksum.
    for (const alter of [(data: Buffer) => data, (data: Buffer) => data.subarray(0, data.length >> 1), (data: Buffer) => Buffer.from(data.map((byte, at) => (at === data.length - 1 ? byte ^ 1 : byte)))]) {
      expect(await read(withTableStream(bytes, { alter })), alter.toString()).toEqual(expected);
    }
  });

  it("finds the objects a hybrid file hides from the readers that know no cross-reference stream", SPAWN, async () => {
    const object = "<< /ExtGState << /Gs1 << /LW 3 >> >> /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>";
    const plain = Buffer.from(pdfOf("/Gs1 gs 0 10 m 100 10 l S BT /F1 9 Tf 10 50 Td (DN 100) Tj ET", [stream(`6 0 ${object}`, "/Type /ObjStm /N 1 /First 4")])).toString("latin1").replace("/Resources <<  >>", "/Resources 6 0 R ");
    const table = plain.replace("xref\n0 6\n", "xref\n0 7\n").replace("trailer\n<< /Size 6", "0000000000 65535 f \ntrailer\n<< /Size 8");
    // The table calls object 6 free; the section after it, empty, names the stream that places it.
    const row = Buffer.from([2, 0, 5, 0]).toString("latin1"), section = `7 0 obj\n<< /Type /XRef /W [1 2 1] /Index [6 1] /Size 8 /Length 4 >>\nstream\n${row}\nendstream\nendobj\n`;
    const hybrid = `${table}${section}xref\n0 0\ntrailer\n<< /Size 8 /Root 1 0 R /Prev ${table.lastIndexOf("xref\n0 7")} /XRefStm ${table.length} >>\nstartxref\n${table.length + section.length}\n%%EOF\n`;
    const extraction = await extractVectorPage(new Uint8Array(Buffer.from(hybrid, "latin1")), 1);
    expect(extraction.groups.map(({ width }) => width)).toEqual([3]);
    expect(extraction.texts.map(({ str }) => str)).toEqual(["DN 100"]);
  });

  it("reads a file encrypted without a password, and names a password that is asked for", SPAWN, async () => {
    const rc4 = (key: Buffer, data: Buffer) => {
      const state = Array.from({ length: 256 }, (_, index) => index), out = Buffer.alloc(data.length);
      for (let i = 0, j = 0; i < 256; i += 1) { j = (j + state[i] + key[i % key.length]) & 255; [state[i], state[j]] = [state[j], state[i]]; }
      for (let at = 0, i = 0, j = 0; at < data.length; at += 1) {
        i = (i + 1) & 255; j = (j + state[i]) & 255; [state[i], state[j]] = [state[j], state[i]];
        out[at] = data[at] ^ state[(state[i] + state[j]) & 255];
      }
      return out;
    };
    const md5 = (...parts: Buffer[]) => createHash("md5").update(Buffer.concat(parts)).digest();
    const PAD = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex"), id = Buffer.from("0123456789abcdef"), P = -4;
    const encrypted = (password: string) => {
      const padded = Buffer.concat([Buffer.from(password), PAD]).subarray(0, 32), owner = rc4(md5(padded).subarray(0, 5), padded), rights = Buffer.alloc(4);
      rights.writeInt32LE(P);
      const key = md5(padded, owner, rights, id).subarray(0, 5);
      const seal = (number: number, data: Buffer) => rc4(md5(key, Buffer.from([number, 0, 0, 0, 0])).subarray(0, 10), data);
      const named = (number: number, name: string) => `<< /Type /OCG /Name <${seal(number, Buffer.from(name)).toString("hex")}> >>`;
      return pdfOf(page, [stream(""), named(6, "EU"), named(7, "EP")], { resources, catalog, seal,
        trailer: `/ID [<${id.toString("hex")}> <${id.toString("hex")}>] /Encrypt << /Filter /Standard /V 1 /R 2 /P ${P} /O <${owner.toString("hex")}> /U <${rc4(key, PAD).toString("hex")}> >>` });
    };
    expect(await read(encrypted(""))).toEqual(expected);
    await expect(extractVectorPage(encrypted("secret"), 1)).rejects.toMatchObject({ reason: "failed", message: expect.stringContaining("mot de passe") });
  });
});

describe("texts read without the drawing around them", () => {
  it("gives the texts pdf.js reads on the whole page", SPAWN, async () => {
    const font = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>", bold = font.replace("Helvetica", "Helvetica-Bold");
    const form = (content: string, own: string) => stream(content, `/Type /XObject /Subtype /Form /BBox [0 0 200 200] /Matrix [1 0 0 1 20 5] ${own}`);
    const content = [
      "BT /F1 9 Tf 10 180 Td (DN 100) Tj ET 0 0 m 10 10 l S BT /F1 9 Tf 45 180 Td (PVC) Tj ET",
      // The same line cut by a mark, by an image and by a form without text, then not cut by a stroke.
      "BT 10 160 Td (EU) Tj ET /Span << /MCID 0 >> BDC EMC BT 21.6 160 Td (EP) Tj ET q 5 0 0 5 60 160 cm /Im1 Do Q BT 33 160 Td (EV) Tj ET /Fm2 Do BT 45 160 Td (AB) Tj ET",
      // State set inside and outside q, a font set by a graphics state, spacings, a leading, quotes.
      "q 0.5 0 0 0.5 0 0 cm 3 Tc BT /F2 12 Tf 20 280 Td (TU\\(YAU\\)) Tj ET q 0 0 5 5 re f Q Q BT 10 120 Td (apres) Tj ET",
      "q /Gs1 gs BT 10 100 Td 14 TL (ligne 1) Tj T* (ligne 2) Tj (ligne 3) ' 2 1 (ligne 4) \" [(cou) -300 (pe) 20 (e)] TJ ET Q",
      "q BI /W 2 /H 2 /BPC 8 /CS /G ID a(EI EI Q /Fm1 Do 1 0 0 1 90 20 cm /Fm1 Do 0 1 -1 0 60 30 cm BT /F1 8 Tf 7 Ts <4142> Tj ET",
    ].join("\n");
    const bytes = pdfOf(content, [font, bold, form("0 0 m 50 0 l S q BT /F9 7 Tf 1 0 0 1 3 4 Tm (dans un bloc) Tj ET Q /Fm3 Do", "/Resources << /Font << /F1 5 0 R /F9 6 0 R >> /XObject << /Fm3 11 0 R >> >>"),
      form("0 0 m 50 0 l S", ""), "<< /Type /ExtGState /Font [6 0 R 11] >>", stream("\0", "/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray"),
      form("5 5 m 9 9 l S BT /F1 6 Tf 0 20 Td (sans ressources) Tj ET", "")],
    { resources: "/Font << /F1 5 0 R /F2 6 0 R >> /XObject << /Fm1 7 0 R /Fm2 8 0 R /Fm3 11 0 R /Im1 10 0 R >> /ExtGState << /Gs1 9 0 R >>" });
    const { texts, counts } = await extractVectorPage(bytes, 1);
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs"), task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0, stopAtErrors: true });
    const whole = await (await (await task.promise).getPage(1)).getTextContent();
    await task.destroy();
    const round = (value: number) => Math.round(value * 100) / 100;
    expect(texts.map(({ str, x, y, width }) => ({ str, x, y, width }))).toEqual(whole.items.flatMap((item) => ("str" in item && item.str.trim()
      ? [{ str: item.str, x: round(item.transform[4]), y: round(200 - item.transform[5]), width: round(item.width) }] : [])));
    expect(texts.map(({ str }) => str)).toEqual(expect.arrayContaining(["DN 100 PVC", "EU", "EP", "dans un bloc", "sans ressources"]));
    // Fm1 is drawn twice, with Fm3 inside.
    expect(counts.strokePaths).toBe(1 + 1 + 2 * 2);
  });

  it("gives a text the colour it is filled with, without cutting it otherwise", SPAWN, async () => {
    const font = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", at = (y: number, text: string, x = 10) => `BT /F1 9 Tf ${x} ${y} Td (${text}) Tj ET`;
    const content = [
      at(190, "aucune"), "1 0 0 rg 0 0 1 RG", at(170, "rouge"), "q 0 g", at(150, "noir"), "Q", at(130, "rouge encore"),
      // The colour a form is drawn under is that of its text; its own ends with it.
      "/Fm1 Do 0 1 0 0 k", at(90, "encre"), "/Pattern cs /P1 scn", at(70, "motif"),
      // A name in the colour of its pipe, its size in black: one text, as without the colours.
      "0 0 1 rg", at(50, "EF"), "0 g", at(50, "DN 20", 24), "0 0 1 rg", at(30, "EC"), "0 0 1 rg", at(30, "DN 25", 24),
    ].join("\n");
    const bytes = pdfOf(content, [font, stream(`${at(110, "du bloc")} 0 1 0 rg ${at(110, "vert", 60)}`,
      "/Type /XObject /Subtype /Form /BBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >>"),
      stream("0 0 5 5 re f", "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9 /Resources << >>")],
    { resources: "/Font << /F1 5 0 R >> /XObject << /Fm1 6 0 R >> /Pattern << /P1 7 0 R >>" });
    const { texts } = await extractVectorPage(bytes, 1);
    expect(texts.map(({ str, color }) => [str, color])).toEqual([["aucune", undefined], ["rouge", "#ff0000"], ["noir", "#000000"], ["rouge encore", "#ff0000"],
      ["du bloc", "#ff0000"], ["vert", "#00ff00"], ["encre", expect.stringMatching(/^#[0-9a-f]{6}$/)], ["motif", undefined], ["EF DN 20", "#0000ff"], ["EC DN 25", "#0000ff"]]);
  });

  it("gives no colour to the text of a form without resources that sets its own, rather than the one it is drawn under", SPAWN, async () => {
    const font = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", at = (y: number, text: string) => `BT /F1 9 Tf 10 ${y} Td (${text}) Tj ET`, form = "/Type /XObject /Subtype /Form /BBox [0 0 200 200]";
    const bytes = pdfOf(["1 0 0 rg", at(170, "rouge"), "/Fm1 Do", at(130, "rouge encore"), "/Fm2 Do"].join("\n"),
      [font, stream(`0 0 1 rg ${at(150, "bleu")}`, form), stream(at(110, "du bloc"), form)], { resources: "/Font << /F1 5 0 R >> /XObject << /Fm1 6 0 R /Fm2 7 0 R >>" });
    expect((await extractVectorPage(bytes, 1)).texts.map(({ str, color }) => [str, color])).toEqual([["rouge", "#ff0000"], ["bleu", undefined], ["rouge encore", "#ff0000"], ["du bloc", "#ff0000"]]);
  });

  it("reads the texts of a page that names a content stream more than once", SPAWN, async () => {
    const font = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", label = (text: string, y: number) => `BT /F1 9 Tf 10 ${y} Td (${text}) Tj ET 0 ${y} m 100 ${y} l S`;
    const own = { resources: "/Font << /F1 5 0 R >>" };
    // The same « q » and « Q » around two parts of the sheet, then a sheet made of one part drawn twice.
    const shared = pdfOf("q", [font, stream(label("DN 100", 100)), stream("Q"), stream(label("DN 50", 50))], { ...own, contents: "[4 0 R 6 0 R 7 0 R 4 0 R 8 0 R 7 0 R]" });
    for (const [bytes, texts] of [[shared, ["DN 100", "DN 50"]], [pdfOf(label("DN 32", 80), [font], { ...own, contents: "[4 0 R 4 0 R]" }), ["DN 32", "DN 32"]]] as const) {
      const extraction = await extractVectorPage(bytes, 1);
      expect(extraction.texts.map(({ str }) => str)).toEqual(texts);
      expect(lengths(extraction)).toEqual([100, 100]);
    }
  });

  it("reads the texts of each page of a document in turn", SPAWN, async () => {
    const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
    for (const name of ["RDC", "R+1"]) {
      const page = doc.addPage([200, 200]);
      page.drawText(name, { x: 20, y: 50, size: 10, font });
      page.drawLine({ start: { x: 10, y: 10 }, end: { x: 60, y: 10 } });
    }
    const bytes = await doc.save();
    for (const [page, name] of [[2, "R+1"], [1, "RDC"]] as const) {
      const extraction = await extractVectorPage(bytes, page);
      expect(extraction.texts.map(({ str }) => str)).toEqual([name]);
      expect(lengths(extraction)).toEqual([50]);
    }
  });
});

it("takes a mask of one pixel for a filled rectangle, not for a scan, inline or not", SPAWN, async () => {
  const page = "q 200 0 0 200 0 0 cm ", stroke = " Q 0 10 m 100 10 l S", mask = "/Subtype /Image /Width 1 /Height 1 /BitsPerComponent 1 /ImageMask true";
  const [inline, longNames, named, grey] = await Promise.all([
    pdfOf({ dict: "", data: Buffer.from(`${page}BI /W 1 /H 1 /IM true ID \0 EI${stroke}`, "latin1") }),
    pdfOf({ dict: "", data: Buffer.from(`${page}BI /Width 1 /Height 1 /ImageMask true ID \0 EI${stroke}`, "latin1") }),
    pdfOf(`${page}/Im1 Do${stroke}`, [stream("\0", mask)], { resources: "/XObject << /Im1 5 0 R >>" }),
    pdfOf({ dict: "", data: Buffer.from(`${page}BI /W 1 /H 1 /BPC 8 /CS /G ID \x80 EI${stroke}`, "latin1") }),
  ].map((bytes) => extractVectorPage(bytes, 1)));
  expect([inline, longNames, named, grey].map(({ counts }) => [counts.images, counts.imageCoverage])).toEqual([[0, 0], [0, 0], [0, 0], [1, 1]]);
});

it("cuts a stroke at its clip after one the clip holds whole, and one that ends on the clip nowhere", SPAWN, async () => {
  // PDFium drops the clip of an object it holds whole; it keeps a clip in 32-bit numbers.
  const extraction = await extractVectorPage(pdfOf("q 20.1 20.1 100.2 100.2 re W n 30 30 m 60 30 l S 30 40 m 180 40 l S 20.1 50 m 120.3 50 l S 40 60 m 70 60 l S Q 30 70 m 180 70 l S"), 1);
  expect(lengths(extraction)).toEqual([30, 90, 100, 30, 150]);
  expect(extraction.paths.map(({ clipped }) => clipped)).toEqual([undefined, 2, undefined, undefined, undefined]);
});

it("gives a stroke the layer, the visibility and the opacity of the forms around it", SPAWN, async () => {
  const catalog = "/OCProperties << /OCGs [6 0 R 7 0 R] /D << /OFF [7 0 R] >> >>";
  const form = (content: string, own: string) => stream(content, `/Type /XObject /Subtype /Form /BBox [0 0 200 200] ${own}`);
  const nested = "/Resources << /XObject << /In 9 0 R >> /Properties << /B 7 0 R >> >>";
  const bytes = pdfOf("/Out Do q 2 0 0 2 0 0 cm 3 w 1 0 0 RG /Out Do Q q /Clear gs /Out Do /Group Do Q", [
    "<< /Type /ExtGState /CA 0 /ca 0.5 >>", "<< /Type /OCG /Name (EU) >>", "<< /Type /OCG /Name (EP) >>",
    form("0 10 m 10 10 l S /In Do /OC /B BDC /In Do 0 40 m 40 40 l S EMC", `/OC 6 0 R ${nested}`), form("0 20 m 20 20 l S", ""),
    form("0 90 m 90 90 l S", "/Group << /S /Transparency >>")],
  { catalog, resources: "/XObject << /Out 8 0 R /Group 10 0 R >> /ExtGState << /Clear 5 0 R >>" });
  const { paths, groups, ...extraction } = await extractVectorPage(bytes, 1);
  const drawn = lengths({ paths, groups, ...extraction }).map((length, index) => [length, groups[paths[index].group].layer, groups[paths[index].group].color, groups[paths[index].group].width]);
  expect(drawn).toEqual([
    [10, "6R", "#000000", 1], [20, "6R", "#000000", 1], [20, "7R", "#000000", 1], [40, "7R", "#000000", 1],
    [20, "6R", "#ff0000", 6], [40, "6R", "#ff0000", 6], [40, "7R", "#ff0000", 6], [80, "7R", "#ff0000", 6],
    [90, null, "#000000", 1],
  ]);
});
