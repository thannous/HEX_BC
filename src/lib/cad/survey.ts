// What a métré takes from a client's plan or model: the objects by family, the
// runs by network and size, and what stands in the way of trusting them. A
// file is as good as its export: one gives every length, another a third of
// them, and nothing on the screen would tell the two apart. So each survey
// comes with its checks, in the words of the person who will use the numbers.

import { csvTextCell } from "@/lib/csv-security";

import { cadFamilies, type CadFamilyKind } from "./block-families";
import { cadNetworks } from "./drawing-networks";
import type { IfcModel } from "./ifc";
import { ifcClassLabel, ifcSectionLabel, keptIfcGroup, type IfcFilter } from "./ifc-quantities";
import type { CadDrawing } from "./model";
import { byName } from "./name-order";
import type { CadMeasureOptions } from "./quantities";

export type SurveyObject = { name: string; kind: CadFamilyKind; /** « Bouches d’air »; empty when the name says it all. */ nature: string; count: number };
export type SurveyRun = {
  network: string;
  /** « Canalisation », « Gaine flexible », or the type of the model. */
  nature: string;
  /** « Ø 16 mm », « 400 × 350 mm », « DN 25 »; empty when unknown. */
  size: string;
  /** Metres. */
  length: number;
  /** Some of it was measured on a shape. */
  approximate: boolean;
};
/** Said wherever the runs of a drawing are used: what their metres leave out. */
export const DRAWING_RUNS_HINT = "Sans raccords ni verticales. Une gaine est donnée par sa largeur vue en plan.";
/** « stop »: the numbers are wrong. « warn »: some are missing or doubtful. « note »: good to know. */
export type SurveyCheck = { level: "stop" | "warn" | "note"; text: string; /** Only the metres are at stake: a count stands. */ about?: "metres" };
export type CadSurvey = { objects: SurveyObject[]; runs: SurveyRun[]; checks: SurveyCheck[] };

const VERDICTS = { stop: "Ne reprenez pas ces quantités", warn: "À vérifier avant usage", note: "Fichier exploitable" } as const;

export function surveyVerdict(checks: readonly SurveyCheck[]): { level: SurveyCheck["level"]; title: string } {
  const level = checks.some((check) => check.level === "stop") ? "stop" : checks.some((check) => check.level === "warn") ? "warn" : "note";
  return { level, title: VERDICTS[level] };
}

const many = (count: number, one: string, more: string) => `${count.toLocaleString("fr-FR")} ${count > 1 ? more : one}`;
/** A share that is never said to be nothing, nor all, when it is not. */
const percent = (part: number, whole: number) => `${Math.min(part < whole ? 99 : 100, Math.max(1, Math.round((100 * part) / whole)))} %`;
const millimetres = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1, useGrouping: false }).format;

/** Beyond this a plan is not one of a building, or not in the unit it says. */
const WIDEST_PLAN = 5_000;
const NARROWEST_PLAN = 0.5;
/** Objects of a trade extension of AutoCAD, which only that extension draws. */
const TRADE_OBJECT = /PROXY|^AEC|^AECB|^MEP|^MAG/i;

export function drawingSurvey(drawing: CadDrawing, options: CadMeasureOptions = {}): CadSurvey {
  const metres = options.metresPerUnit === undefined ? drawing.units.metresPerUnit : options.metresPerUnit;
  const { families, unnamed } = cadFamilies(drawing, options), { runs, tooMany } = cadNetworks(drawing, options);
  const checks: SurveyCheck[] = [];
  const check = (level: SurveyCheck["level"], text: string, about?: SurveyCheck["about"]) => checks.push({ level, text, ...(about && { about }) });

  if (drawing.truncated) check("stop", "Plan lu en partie. Les quantités affichées sont un minimum.");
  const size = drawing.extents === null || metres === null ? null : Math.max(drawing.extents.x1 - drawing.extents.x0, drawing.extents.y1 - drawing.extents.y0) * metres;
  if (metres === null) check("warn", "Unité inconnue : choisissez-la pour lire les longueurs en mètres.", "metres");
  else if (size !== null && size > 0 && (size > WIDEST_PLAN || size < NARROWEST_PLAN)) {
    check("warn", `Le dessin mesure ${size >= 1 ? Math.round(size).toLocaleString("fr-FR") : size.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} m : vérifiez l’unité.`, "metres");
  }
  const trade = drawing.unsupported.filter(({ type }) => TRADE_OBJECT.test(type)).reduce((sum, { count }) => sum + count, 0);
  if (trade > 0) check("warn", `${many(trade, "objet métier illisible", "objets métier illisibles")} : demandez un export AutoCAD standard.`);
  const objects = families.filter((family) => family.kind !== "mark");
  if (unnamed > 0) check("warn", `${many(unnamed, "bloc sans nom n’est pas compté", "blocs sans nom ne sont pas comptés")}.`);
  if (objects.length === 0 && drawing.paths.count > 0) check("warn", "Aucun objet nommé : le plan a sans doute été éclaté.");
  const stacked = objects.reduce((sum, family) => sum + family.stacked, 0);
  if (stacked > 0) check("warn", `${many(stacked, "objet dessiné", "objets dessinés")} au même endroit qu’un autre.`);
  if (tooMany) check("warn", "Trop de traits sur les réseaux : masquez des calques pour lire les longueurs.", "metres");
  else if (metres !== null) {
    const length = runs.reduce((sum, run) => sum + run.length, 0), unsized = runs.reduce((sum, run) => sum + (run.size === null ? run.length : 0), 0);
    if (length === 0) check(objects.length === 0 ? "warn" : "note", "Aucun calque ne nomme un réseau.", "metres");
    else if (unsized > length / 5) check("warn", `Diamètre illisible sur ${percent(unsized, length)} des longueurs.`, "metres");
  }
  return {
    objects: objects.map(({ name, kind, count }) => ({ name, kind, nature: "", count })),
    runs: runs.map(({ kind, network, flexible, size, length }) => ({
      network, nature: `${kind === "duct" ? "Gaine" : "Canalisation"}${flexible ? " flexible" : ""}`,
      // A duct is seen from above: its width, whatever its section, unless it is a hose.
      size: size === null ? "" : `${kind === "tube" || flexible ? "Ø " : ""}${millimetres(size)} mm`, length, approximate: false,
    })),
    checks,
  };
}

const SEGMENT = /Segment$/, FITTING = /Fitting$/;

export function ifcSurvey(model: IfcModel, filter: IfcFilter): CadSurvey {
  const objects = new Map<string, SurveyObject>(), runs = new Map<string, SurveyRun>();
  const seen = { elements: 0, outside: 0, segments: 0, measured: 0, approximate: 0, sized: 0, connected: 0, repeated: 0 };
  for (const row of model.rows) {
    if (!keptIfcGroup(filter, row) || filter.shown[row.cls] === false) continue;
    const cls = model.classes[row.cls] ?? "", nature = ifcClassLabel(cls), network = model.networks?.items[row.network ?? -1];
    seen.elements += row.count;
    seen.repeated += row.repeated ?? 0;
    if (row.storey < 0) seen.outside += row.count;
    if (!SEGMENT.test(cls)) {
      const key = `${cls}|${row.type}`, known = objects.get(key);
      if (known) known.count += row.count;
      else objects.set(key, { name: row.type || nature, nature: row.type ? nature : "", kind: FITTING.test(cls) ? "fitting" : "object", count: row.count });
      continue;
    }
    seen.segments += row.count;
    seen.measured += row.lengths;
    seen.approximate += row.approximate;
    if (row.section) seen.sized += row.count;
    if (network?.kind === "system") seen.connected += row.count;
    if (row.lengths === 0) continue;
    const size = ifcSectionLabel(row.section, row.nominal), name = network?.name ?? "Sans réseau", type = row.type || nature;
    const key = JSON.stringify([row.network, type, size]), known = runs.get(key);
    if (known) { known.length += row.length; known.approximate ||= row.approximate > 0; }
    else runs.set(key, { network: name, nature: type, size, length: row.length, approximate: row.approximate > 0 });
  }

  const checks: SurveyCheck[] = [];
  const check = (level: SurveyCheck["level"], text: string, about?: SurveyCheck["about"]) => checks.push({ level, text, ...(about && { about }) });
  const { segments } = seen, missing = (part: number) => segments - part;
  if (model.truncated.elements) check("stop", "Maquette lue en partie. Les quantités affichées sont un minimum.");
  if (missing(seen.measured) > segments / 50) check("warn", `Longueur absente sur ${percent(missing(seen.measured), segments)} des tuyaux et gaines.`, "metres");
  if (missing(seen.sized) > segments / 10) check("warn", `Diamètre absent sur ${percent(missing(seen.sized), segments)} des tuyaux et gaines.`, "metres");
  if (missing(seen.connected) > segments / 10) check("warn", `Réseau absent sur ${percent(missing(seen.connected), segments)} des tuyaux et gaines.`, "metres");
  if (seen.repeated > 0) check("warn", `${many(seen.repeated, "élément superposé", "éléments superposés")} à un autre identique.`);
  if (seen.approximate > segments / 10) check("note", `Longueur mesurée sur la forme pour ${percent(seen.approximate, segments)} des tuyaux et gaines (≈).`, "metres");
  if (seen.outside > seen.elements / 10) check("note", `${percent(seen.outside, seen.elements)} des éléments ne sont rattachés à aucun niveau.`);
  if (segments === 0) check("note", "Aucun tuyau ni gaine.", "metres");
  return {
    objects: [...objects.values()].sort((a, b) => b.count - a.count || byName(a.name, b.name)),
    runs: [...runs.values()].sort((a, b) => byName(a.network, b.network) || byName(a.nature, b.nature) || byName(a.size, b.size)),
    checks,
  };
}

// The import into a poste adds millionths: rounded sooner, the total drifts.
const metresOf = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 6, useGrouping: false }).format;

/** The survey as a CSV file: Excel opens it, and the BIM survey of a poste reads it. */
export function surveyCsv({ objects, runs }: Pick<CadSurvey, "objects" | "runs">): string {
  const lines = ["Désignation;Nature;Réseau;Taille;Quantité;Unité;Mesure"];
  for (const run of runs) if (run.length >= 0.005) lines.push([csvTextCell(run.nature), "", csvTextCell(run.network), csvTextCell(run.size), metresOf(run.length), "m", run.approximate ? "≈ sur la forme" : ""].join(";"));
  for (const object of objects) lines.push([csvTextCell(object.name), csvTextCell(object.nature), "", "", object.count, "u", ""].join(";"));
  return `﻿${lines.join("\r\n")}\r\n`;
}
