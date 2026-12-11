import { z } from "zod";

import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { pointInClosedOutline, polylineInRegion } from "@/lib/takeoff/shared-bands/geometry";

import { MODEL_CSV_MAX_ROWS, ModelCsvError, readModelNumber, splitDelimited, type ModelRow } from "./model-csv";

export const REGISTERED_AXES_HEADINGS = "id_segment;plan_sha256;page;niveau;reseau;diametre_mm;longueur_m;x0;y0;x1;y1";
const headings = REGISTERED_AXES_HEADINGS.split(";");
const coordinate = z.number().min(0).max(1);
const axisSchema = z.tuple([
  z.string().min(1).max(200), z.string().regex(/^[a-f0-9]{64}$/), z.number().int().positive(),
  z.string().min(1).max(200), z.string().min(1).max(200), z.number().positive(), z.number().min(0),
  coordinate, coordinate, coordinate, coordinate,
]);

export type RegisteredModelAxis = z.infer<typeof axisSchema>;
export type RegisteredModelSheet = { hash: string; pages: number[]; count: number | null };

/** A local, already registered export. Return null only for a file using the legacy layouts. */
export function readRegisteredAxes(input: string): RegisteredModelAxis[] | null {
  const text = input.trim().replace(/^\uFEFF/, "");
  if (!/^"?(?:id_segment)"?\s*;/i.test(text)) return null;
  const lines = splitDelimited(text, ";");
  const names = lines[0]?.map((cell) => cell.trim().toLowerCase()) ?? [];
  if (headings.some((name) => names.filter((entry) => entry === name).length !== 1)) {
    throw new ModelCsvError(`Colonnes attendues pour les axes recalés : ${REGISTERED_AXES_HEADINGS}.`);
  }
  if (lines.length > MODEL_CSV_MAX_ROWS + 1) throw new ModelCsvError("Le fichier d’axes dépasse 50 000 lignes.");
  const columns = headings.map((name) => names.indexOf(name));
  const ids = new Set<string>();
  const axes: RegisteredModelAxis[] = [];
  for (const [index, line] of lines.slice(1).entries()) {
    if (line.every((value) => !value.trim())) continue;
    const cells = columns.map((column) => line[column]?.trim() ?? "");
    const row = axisSchema.safeParse(cells.map((cell, at) => at === 2 || at >= 5 ? readModelNumber(cell) : cell));
    if (!row.success) throw new ModelCsvError(`Segment invalide à la ligne ${index + 2}. Vérifiez les coordonnées, le diamètre et la longueur.`);
    if (ids.has(row.data[0])) throw new ModelCsvError(`Identifiant de segment en double à la ligne ${index + 2}.`);
    ids.add(row.data[0]);
    axes.push(row.data);
  }
  if (!axes.length) throw new ModelCsvError("Aucun axe à lire dans le fichier.");
  return axes;
}

export function registeredAxisLengths(axes: readonly RegisteredModelAxis[], areas: readonly TakeoffPlanArea[], sheets?: readonly RegisteredModelSheet[]) {
  const sheetsByHash = new Map(sheets?.map((sheet) => [sheet.hash, sheet]));
  const byPage = new Map<string, { documentId: string; include: TakeoffPlanArea["outline"][]; exclude: TakeoffPlanArea["outline"][] }>();
  for (const area of areas) {
    const key = `${area.source_sha256}:${area.page}`;
    const sheet = byPage.get(key) ?? { documentId: area.document_id, include: [], exclude: [] };
    // Two retained plan identities with the same bytes cannot be distinguished by this CSV.
    if (sheet.documentId !== area.document_id) throw new ModelCsvError("Deux plans portent la même empreinte. Le recalage est ambigu.");
    sheet[area.mode].push(area.outline);
    byPage.set(key, sheet);
  }
  const seen = new Set<string>();
  const rows = axes.map(([, hash, page, level, network, diameter, length, x0, y0, x1, y1], index): ModelRow & { gross: number } => {
    const registered = sheetsByHash.get(hash);
    if (sheets && (!registered || (registered.pages.length ? !registered.pages.includes(page) : registered.count === null || page > registered.count))) {
      throw new ModelCsvError("Un axe se rapporte à une page ou à une version absente du cadrage confirmé.");
    }
    const key = `${hash}:${page}`;
    seen.add(key);
    const sheet = byPage.get(key);
    let kept = length;
    if (sheet) {
      const start = { x: x0, y: y0 };
      // Each row is a straight segment: its retained fraction is independent of the PDF aspect ratio.
      const { inside, total } = polylineInRegion([start, { x: x1, y: y1 }], sheet.include, sheet.exclude, { width: 1, height: 1 });
      const pointKept = (!sheet.include.length || sheet.include.some((outline) => pointInClosedOutline(start, outline)))
        && !sheet.exclude.some((outline) => pointInClosedOutline(start, outline));
      kept *= total > 0 ? Math.min(1, inside / total) : Number(pointKept);
    }
    return { line: index + 2, level, network, diameter, length: kept, gross: length,
      label: `Tube ${network}`, category: "Tube", count: null, tranche: null, inScope: null };
  });
  if ([...byPage.keys()].some((key) => !seen.has(key))) {
    throw new ModelCsvError("Le fichier ne couvre pas toutes les pages délimitées du PDF confirmé. Vérifiez leur empreinte et leur numéro.");
  }
  return rows;
}
