import type { Decision } from "@/lib/affaires/dce-triage";
import { previewKind } from "@/lib/affaires/dce-preview";
import { searchText, type PresentedRow } from "./dce-presentation";

// A reading itinerary, independent of triage decisions and of the source of quantities.
export const planHints = {
  "Plans d’ensemble": "Situer les bâtiments et les réseaux",
  "Schémas de principe": "Comprendre le fonctionnement des réseaux",
  "Repères du projet": "Replacer les lots dans leur contexte",
  "Plans par niveau ou zone": "Parcourir les parties du projet",
  "Détails et coupes": "Vérifier les points particuliers",
  "Plans à situer": "Échelle de lecture à préciser",
};
type Step = keyof typeof planHints;
const steps = Object.keys(planHints) as Step[];
const byName = new Intl.Collator("fr", { numeric: true, sensitivity: "base" });
const words = (value: string) =>
  searchText(value)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const detail = /\b(details?|coupes?|sections?|agrandissements?|zoom|enlarged|typical details?)\b/;
const sheet =
  /\b(?:sheet|feuille|planche)\s*\d+\b|\b(?:zone|secteur|sector|partie|part|tranche)\s*[a-z0-9]\d*\b|\b(?:partiel(?:le)?s?|partial plan)\b/;
const schematic =
  /\b(?:schemas?|schematics?|synoptiques?|sld|single line diagram|riser diagram|plans? de principe)\b/;
const overall =
  /\b(?:plans? (?:generaux|general|masse|de masse|de situation|d ensemble|de reperage)|vue d ensemble|general (?:arrangement|layout|plan)|overall (?:layout|plan)|site plan|key plan|master plan)\b/;
const location =
  /\b(?:plans? (?:de masse|masse|de situation|de reperage)|site plan|key plan|master plan|general arrangement|ga|architectur\w*|archi|mep equipment)\b/;
const drawing =
  /\b(?:plans?|layout|floorplan|implantation|dessins?|drawings?|pieces graphiques|traces?|reseaux?)\b/;
const written =
  /\b(?:cctp|dpgf|bpu|dqe|planning|specifications?|calculs?|calculations?|rapports?|reports?|fiches?|notices?|devis|bordereaux?|liste des plans|drawing list|data sheets?)\b/;
const level =
  /\b(?:niveau|level|etage|r|l)\s*\d+\b|\b(?:rdc|rez de chaussee|ground floor|first floor|sous sol)\b/;

export function readingStep(row: PresentedRow, inScope: boolean): Step | undefined {
  const format = previewKind(row.name);
  if (!row.file.size || (format !== "pdf" && format !== "dwg" && format !== "image")) return;
  const title = words(row.heading?.title ?? "");
  const specific = [detail, schematic, sheet, overall, written].some(pattern => pattern.test(title))
    || (level.test(title) && drawing.test(title));
  const name = specific ? title : words(row.name.replace(/\.[^.]+$/, ""));
  if (written.test(name)) return;
  const folder = words(row.folder);
  const context = name + " " + folder;
  const general = overall.test(name) || /\bga\b/.test(name);
  const shared = !row.number && (location.test(context) || !row.lots.length || row.common);
  if (!inScope && !shared) return;

  // Explicit parts and details win over a parent directory called "Plans généraux" or "SLD".
  // A folder alone is insufficient to turn a linked bitmap or a logo into a drawing.
  if (format === "image" && !drawing.test(name) && !overall.test(name) && !schematic.test(name)) return;
  if (!inScope && (row.lots.length || /\b(?:ga|archi|architecture|mep equipment)\b/.test(context))) {
    if (general && !detail.test(name) && !sheet.test(name)) return "Repères du projet";
    return;
  }
  if (specific) {
    if (detail.test(name)) return "Détails et coupes";
    if (schematic.test(name)) return "Schémas de principe";
    if (sheet.test(name)) return "Plans par niveau ou zone";
    if (general) return "Plans d’ensemble";
    if (level.test(name) && drawing.test(name)) return "Plans par niveau ou zone";
  }
  const views = row.study?.kind === "pdf" ? row.study.pages.map(p => p.view).filter(Boolean) : [];
  if (views.length && views.every(v => v === "detail" || v === "coupe")) return "Détails et coupes";
  if (views.length && views.every(v => v === "synoptique")) return "Schémas de principe";
  if (detail.test(name)) return "Détails et coupes";
  if (sheet.test(name)) return "Plans par niveau ou zone";
  if (schematic.test(name)) return "Schémas de principe";
  if (general) return "Plans d’ensemble";
  if (detail.test(folder)) return "Détails et coupes";
  if (schematic.test(folder)) return "Schémas de principe";
  if (overall.test(folder)) return "Plans d’ensemble";
  if (format !== "dwg" && !drawing.test(context) && !views.length) return;
  if (level.test(name) || sheet.test(folder)) return "Plans par niveau ou zone";
  return "Plans à situer";
}

export function planReadingOrder(rows: PresentedRow[], lots: string[], decisions: Decision[]) {
  const selected = new Set(lots);
  const groups = new Map(steps.map((key) => [key, [] as PresentedRow[]]));
  const seen = new Set<number>();
  for (const row of rows) {
    const decision = decisions[row.index];
    if (decision === "skip") continue;
    const step = readingStep(row, decision === "keep" || row.lots.some((lot) => selected.has(lot)));
    if (!step) continue;
    const original = row.copy ?? row.index;
    if (seen.has(original)) continue;
    seen.add(original);
    groups.get(step)!.push({ ...row, group: step, reason: step + " · " + row.reason });
  }
  // Keep different formats and revisions visible. Prefer the PDF only on equal titles.
  return [...groups.values()].flatMap((items) =>
    items.sort(
      (a, b) =>
        byName.compare(a.title, b.title) || Number(/\.pdf$/i.test(b.name)) - Number(/\.pdf$/i.test(a.name)),
    ),
  );
}
