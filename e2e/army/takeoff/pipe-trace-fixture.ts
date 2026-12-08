import type { NativeUi } from "./native-ui";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { VectorItemRecord, VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { VECTOR_PLAN } from "./vector-plan-fixture";

export const PIPE_SHEET = { name: "P-201-indice-B.pdf", page: 2, revision: "B" };
const [width, height] = VECTOR_PLAN.pageSize;
const pointsPerMetre = 1000 / VECTOR_PLAN.denominator * 72 / 25.4;

/** In metres from the top left. The two outlets deliberately measure different lengths. */
export const PIPE = { start: [2, 4], tee: [6, 4], north: [6, 2], southEast: [8.4, 5.8] } as const;

async function buildPipeSheet() {
  const pdf = await PDFDocument.create();
  const date = new Date("2026-01-01T00:00:00Z");
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= 9; number++) {
    const page = pdf.addPage([width, height]);
    if (number !== PIPE_SHEET.page) continue;
    const blue = rgb(0, 0, 1);
    const point = ([x, y]: readonly [number, number]) => ({ x: x * pointsPerMetre, y: height - y * pointsPerMetre });
    const text = (value: string, x: number, y: number, size = 8) =>
      page.drawText(value, { x, y, size, font });
    const stroke = (a: readonly [number, number], b: readonly [number, number]) =>
      page.drawLine({ start: point(a), end: point(b), thickness: 0.6, color: blue });
    text("LEGENDE", 38, height - 33);
    text("EF", 40, height - 60);
    page.drawLine({ start: { x: 62, y: height - 57 }, end: { x: 100, y: height - 57 }, thickness: 0.6, color: blue });
    stroke(PIPE.start, PIPE.tee);
    stroke(PIPE.tee, PIPE.north);
    stroke(PIPE.tee, PIPE.southEast);
    text("EF - PER DN 16 + calo", point(PIPE.start).x + 25, point(PIPE.start).y + 3, 6);
    text("Echelle 1/50", 950, 80, 10);
    text("Format A3", 950, 62, 10);
    text("P-201 - Indice B", 950, 44, 10);
    // An independent, ticked 4 m dimension controls the scale.
    const from = 150, to = from + 4 * pointsPerMetre, y = 110;
    page.drawLine({ start: { x: from, y }, end: { x: to, y }, thickness: 0.35 });
    for (const x of [from, to]) page.drawLine({ start: { x: x - 3, y: y - 3 }, end: { x: x + 3, y: y + 3 }, thickness: 0.35 });
    text("4,00", (from + to - font.widthOfTextAtSize("4,00", 8)) / 2, y + 2);
  }
  return Buffer.from(await pdf.save());
}

/** Seed the normal worker output obtained from the PDF that the user opens, including its duplicate insulation geometry. */
export async function pipeFixture(source?: Buffer) {
  const pdf = source ?? await buildPipeSheet();
  const result = spawnSync(process.execPath, ["--conditions=react-server", "--import", "tsx", "--input-type=module", "--eval", `
    import { readFileSync } from "node:fs";
    import { extractVectorPage } from "./src/lib/takeoff/vectors/extraction.ts";
    import { readVectorPage } from "./src/lib/takeoff/vectors/pipeline.ts";
    import { locationFromFileName, vectorPageRecord, vectorItemRecords } from "./src/lib/takeoff/vectors/persistence.ts";
    const source = readVectorPage(await extractVectorPage(readFileSync(0), Number(process.argv[1])));
    const location = locationFromFileName(process.argv[2]);
    console.log("ARMY_PIPE " + JSON.stringify({ reading: vectorPageRecord(source, location), items: vectorItemRecords(source, location) }));
  `, "--", String(PIPE_SHEET.page), PIPE_SHEET.name], { input: pdf, encoding: "utf8", timeout: 20_000,
    env: { PATH: process.env.PATH, NODE_ENV: "test" } });
  const output = result.stdout?.split("\n").find(line => line.startsWith("ARMY_PIPE "));
  if (!output || result.status !== 0) throw new Error(`Lecture de la conduite fictive impossible (${result.status}) : ${result.stderr}`);
  const { reading, items } = JSON.parse(output.slice("ARMY_PIPE ".length)) as { reading: VectorPageRecord; items: VectorItemRecord[] };
  const pageId = randomUUID();
  return { pdf, pageId, vectors: items.map(record => ({ pageId, page: PIPE_SHEET.page, vectorId: randomUUID(), reading, record })) };
}
/** Keep the detail on the retained page in the nine-page dossier prepared by the journey. */
export async function zonedPipeFixture() {
  const original = await PDFDocument.load(await readFile("docs/test-fixtures/takeoff-fictional-plans/raw/d-plan-75.pdf"));
  const doc = await PDFDocument.create();
  const [detail] = await doc.copyPages(original, [0]);
  const { width, height } = detail.getSize();
  for (let page = 1; page <= 9; page++) doc.addPage(page === PIPE_SHEET.page ? detail : [width, height]);
  return pipeFixture(Buffer.from(await doc.save()));
}

export const map = 'svg[aria-label="Géométrie mesurée"]';
export const selected = map + " [data-pipe-trace-segment]";

export async function clickTrunk({ browser }: NativeUi) {
  // The post chosen may be brought into view in one short motion: the trunk's middle is read once the sheet stands still.
  const centre = await browser.evaluate(async selector => {
    const lines = [...document.querySelectorAll<SVGLineElement>(selector + " g[data-network] line")];
    const trunk = lines.find(line => Math.abs(line.y1.baseVal.value - line.y2.baseVal.value) < 0.1);
    if (!trunk) throw new Error("Tronc horizontal absent du dessin.");
    trunk.scrollIntoView({ block: "nearest", inline: "nearest" });
    const middle = () => {
      const matrix = trunk.getScreenCTM();
      if (!matrix) throw new Error("Le plan n’est pas à l’écran.");
      const point = trunk.getPointAtLength(trunk.getTotalLength() / 2).matrixTransform(matrix);
      return { x: point.x, y: point.y };
    };
    const moving = () => document.getAnimations().some(motion => motion.playState === "running"
      && motion.effect?.getComputedTiming().iterations !== Infinity);
    let still = 0;
    let last = middle();
    while (still < 10) {
      await new Promise(requestAnimationFrame);
      const now = middle();
      still = !moving() && Math.abs(now.x - last.x) < 0.5 && Math.abs(now.y - last.y) < 0.5 ? still + 1 : 0;
      last = now;
    }
    return last;
  }, map);
  await browser.mouse.move(centre.x, centre.y);
  await browser.mouse.down();
  await browser.mouse.up();
}

/** Independent known geometry: read the actual highlighted line lengths in page coordinates. */
export async function highlightedMetres({ browser }: NativeUi) {
  return browser.evaluate(({ selector, sheetPt, denominator }) => {
    const highlight = [...document.querySelectorAll<SVGGeometryElement>(selector)];
    const svg = highlight[0]?.ownerSVGElement;
    if (!svg || !svg.width.baseVal.value) return null;
    const points = highlight.reduce((sum, line) => sum + line.getTotalLength(), 0) * sheetPt / svg.width.baseVal.value;
    return Math.round(points * denominator * 25.4 / 72) / 1000;
  }, { selector: selected, sheetPt: VECTOR_PLAN.pageSize[0], denominator: VECTOR_PLAN.denominator });
}
