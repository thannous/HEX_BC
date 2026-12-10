import { PageSizes, type PDFPage } from "pdf-lib";
import { blue, exportPdf, grey, type PdfWriter } from "./export-pdf-text";
import { type ExportRun, type ExportTitle, type VerticalExport } from "./export-model";

type Levels = VerticalExport["levels"];
type Column = VerticalExport["verticals"][number];
const lowerY = 126,
  upperY = 730;

/** Each level keeps its physical elevation only when all elevations share a datum and rise in stack order. */
export function sectionLevels(levels: Levels) {
  const altitudes = levels.every(
    (l, i) =>
      l.altitude_m !== null &&
      l.altitude_datum === levels[0].altitude_datum &&
      (!i || l.altitude_m > levels[i - 1].altitude_m!),
  );
  const values = levels.map((l) => (altitudes ? l.altitude_m! : l.rank));
  const low = values[0],
    span = values[values.length - 1] - low;
  return {
    altitudes,
    levels: levels.map((l, i) => ({ ...l, y: lowerY + (span ? (values[i] - low) / span : 0.5) * (upperY - lowerY) })),
  };
}

type SectionLevel = ReturnType<typeof sectionLevels>["levels"][number];
/** Trace only the visible part of this run. Ticks represent slabs, never the portion below the upper slab. */
export function sectionRun(run: ExportRun, levels: SectionLevel[]) {
  const at = new Map(levels.map((l) => [l.id, l.y]));
  const crossed = run.crossed.filter((l) => at.has(l.id));
  if (crossed.length < 2) return null;
  const start = at.get(crossed[0].id)!,
    high = at.get(crossed.at(-1)!.id)!;
  const underSlab = !run.crossesTop && crossed.at(-1)!.id === run.crossed.at(-1)?.id;
  const top = underSlab ? high - Math.min(12, (high - at.get(crossed.at(-2)!.id)!) / 3) : high;
  const ticks = crossed
    .filter((l) => l.id !== run.crossed[0].id && (!underSlab || l.id !== crossed.at(-1)!.id))
    .map((l) => at.get(l.id)!);
  const offsets = run.offsets.flatMap((o) => {
    const lowRank = run.crossed.find((l) => l.id === o.lower)!.rank,
      highRank = run.crossed.find((l) => l.id === o.upper)!.rank;
    // Place the offset in the interval immediately below its upper witness, including on a multi-page section.
    const upper = levels.findIndex((l) => l.rank === highRank);
    if (upper <= 0 || levels[upper - 1].rank < lowRank) return [];
    return [(levels[upper - 1].y + levels[upper].y) / 2];
  });
  return { start, top, underSlab, ticks, offsets };
}

function drawColumn(writer: PdfWriter, page: PDFPage, column: Column, levels: SectionLevel[], x: number) {
  writer.text(page, column.name, x - 14, 764, 13, 98);
  const line = (x1: number, y1: number, x2: number, y2: number, thickness = 2) =>
    page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, color: blue, thickness });
  for (const run of column.runs) {
    const path = sectionRun(run, levels);
    if (!path) continue;
    let dx = 0,
      y = path.start;
    const steps = path.offsets;
    for (const offset of steps) {
      line(x + dx, y, x + dx, offset);
      const next = dx ? 0 : 13;
      line(x + dx, offset, x + next, offset);
      dx = next;
      y = offset;
    }
    line(x + dx, y, x + dx, path.top);
    for (const tick of path.ticks) {
      const centre = x + (steps.filter((s) => s < tick).length % 2) * 13;
      line(centre - 5, tick, centre + 5, tick);
    }
    if (path.underSlab) line(x + dx - 4, path.top, x + dx + 4, path.top, 1);
    writer.text(page, run.diameter || "DN non précisé", x + 20, (path.start + path.top) / 2, 9, 77);
  }
}

export async function makeSectionPdf(model: VerticalExport, title: ExportTitle) {
  const writer = await exportPdf(title, "Synoptique des colonnes");
  const groups = new Map<string, Column[]>();
  for (const v of model.verticals) {
    const group = groups.get(v.group) ?? [];
    group.push(v);
    groups.set(v.group, group);
  }
  if (!groups.size) groups.set("Aucune verticale", []);
  const all = sectionLevels(model.levels);
  for (const [group, columns] of groups) {
    for (let i = 0; i < Math.max(1, columns.length); i += 9) {
      // Adjacent bands share one level: a run or an offset crossing the page break is drawn through that level.
      for (let j = 0; j === 0 || j < model.levels.length - 1; j += 19) {
        const band = model.levels.slice(j, j + 20);
        const bandLayout = all.altitudes
          ? sectionLevels(band)
          : sectionLevels(band.map((l) => ({ ...l, altitude_m: null })));
        const page = writer.doc.addPage([PageSizes.A3[1], PageSizes.A3[0]]);
        writer.text(page, "Synoptique des colonnes — " + group, 35, 802, 21, 1120);
        for (const level of bandLayout.levels) {
          page.drawLine({ start: { x: 174, y: level.y }, end: { x: 1156, y: level.y }, thickness: 0.7, color: grey });
        }
        // Keep close altitude labels distinct, with a leader to the exact slab elevation.
        let prior = lowerY - 15;
        bandLayout.levels.forEach((level, index) => {
          const labelY = Math.min(upperY - (band.length - 1 - index) * 14, Math.max(level.y, prior + 14));
          prior = labelY;
          const altitude = all.altitudes ? " · " + level.altitude_m!.toLocaleString("fr-FR") + " m" : "";
          writer.text(page, level.level + altitude, 35, labelY - 3, 10, 124);
          page.drawLine({ start: { x: 161, y: labelY }, end: { x: 174, y: level.y }, color: grey, thickness: 0.5 });
        });
        columns
          .slice(i, i + 9)
          .forEach((column, k) => drawColumn(writer, page, column, bandLayout.levels, 203 + 107 * k));
        writer.text(
          page,
          all.altitudes ? "Niveaux à leur altitude." : "Espacement par rang : altitudes manquantes ou non comparables.",
          35,
          88,
        );
        writer.text(
          page,
          "Trait transversal : dalle traversée. Arrêt sous le niveau : dalle haute non traversée.",
          35,
          71,
        );
        writer.text(
          page,
          model.denominator
            ? "Décrochement : écart observé supérieur à 0,50 m. Décalage dessiné hors échelle."
            : "Échelle du cadre inconnue : dévoiements indéterminés.",
          35,
          54,
        );
        writer.text(page, writer.caption, 35, 26, 12, 1115);
      }
    }
  }
  return writer.doc.save();
}
