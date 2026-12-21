import type { Decision } from "@/lib/affaires/dce-triage";
import { drawingTitle, pageSource } from "@/lib/affaires/document-study";
import { tableKind, tablePosition, workbookCoverage } from "@/lib/affaires/workbook-analysis";
import type { BriefDocumentRole } from "@/lib/takeoff/brief-document-roles";
import { drawingLabels } from "@/lib/takeoff/drawing-view";
import type { PresentedRow } from "./dce-presentation";

// Suggestions only. The preparation retains ownership of confirmed roles,
// selected pages, revisions, checked zones, calibrations and quantities.
export type ReadingAdvice = {
  role: Exclude<BriefDocumentRole, "reference" | "zone">;
  label: string;
  detail: string;
  sources: string[];
};
export const roleName = {
  measure: "À mesurer",
  cross_check: "À recouper",
  consult: "À consulter",
  review: "À préciser",
};

function advise(row: PresentedRow, decision: Decision, group: string | undefined): ReadingAdvice | undefined {
  const { study } = row;
  if (decision === "skip") return;
  const duplicate = row.copy !== undefined;
  const locked = duplicate || row.revision || decision === "reference";
  const suggest = (role: ReadingAdvice["role"], label: string, detail: string, sources: string[]) => ({
    role: locked ? ("consult" as const) : role,
    label,
    sources,
    detail: duplicate
      ? "Même contenu que la pièce " + (row.copy! + 1) + ". Ne pas recompter."
      : row.revision
        ? "Indices à comparer avant toute mesure."
        : decision === "reference"
          ? "Pour information uniquement, hors métré et chiffrage."
          : detail,
  });
  if (study?.kind === "unavailable") {
    const message =
      study.reason === "size"
        ? "Limite de lecture Excel de 16 Mio dépassée"
        : study.reason === "pdf"
          ? "Texte du PDF inaccessible"
          : "Classeur protégé, illisible ou hors limites";
    return suggest("consult", message, "Consulter l’original.", []);
  }
  if (study?.kind === "excel") {
    const tabs = row.selectedSheets;
    const tables = tabs.length ? study.tables.filter(t => tabs.some(tab => tab.sheet === t.sheet)) : study.tables;
    const label = tabs.length ? row.reason : tables.length ? tableKind(tables[0]) + " · " + tables[0].name : workbookCoverage(study);
    return suggest(
      tables.some((t) => t.ambiguous) ? "review" : tables.length ? "cross_check" : "consult",
      label,
      tables.some((t) => t.ambiguous)
        ? "Quelle colonne de quantités fait foi ? Aucune quantité ajoutée."
        : tables.length
          ? "Comparer aux relevés sur plan, sans addition automatique."
          : tabs.length ? "Vérifier les postes et les options du cadre de prix." : "Aucun tableau reconnu dans les valeurs lues.",
      [
        workbookCoverage(study),
        ...study.lots.map((l) => "Lot " + l.number + " · " + l.source),
        ...study.tables.map((t) => tableKind(t) + " · " + tablePosition(t)),
      ],
    );
  }
  if (!group && !(duplicate && study?.kind === "pdf")) return;
  const pages = study?.kind === "pdf" ? study.pages : [];
  const title = drawingTitle(row.name);
  const views = new Set(pages.flatMap((p) => (p.view ? [p.view] : [])));
  if (title) views.add(title);
  const kind = views.size > 1 ? "mixte" : [...views][0];
  const scales = new Set(pages.flatMap((p) => p.scales));
  const sources = pages.map(pageSource);
  const incomplete =
    study?.kind !== "pdf" ||
    study.total !== pages.length ||
    !pages.length ||
    pages.some((p) => p.truncated || p.empty);
  if (title) sources.unshift("Nom du fichier · " + drawingLabels[title]);
  if (study?.kind === "pdf" && incomplete)
    sources.push("Lecture partielle · " + pages.length + " / " + (study.total ?? "?") + " pages");
  const label =
    (kind ? drawingLabels[kind] : (group ?? "Plan")) +
    (scales.size > 1
      ? " · plusieurs échelles"
      : scales.size
        ? " · 1/" + [...scales][0]
        : " · échelle non relevée");
  if (group === "Repères du projet") return suggest("consult", label, "Situer le projet.", sources);
  if (
    kind === "synoptique" ||
    kind === "detail" ||
    kind === "coupe" ||
    group === "Détails et coupes" ||
    group === "Schémas de principe"
  )
    return suggest("cross_check", label, "Vérifier les cotes et les liaisons sans recompter.", sources);
  if (kind === "mixte" || scales.size > 1 || (scales.size && pages.some((p) => p.unscaled)))
    return suggest("review", label, "Délimiter les vues et vérifier leur échelle avant le métré.", sources);
  if (
    kind !== "implantation" ||
    incomplete ||
    !scales.size ||
    pages.some((p) => p.unscaled || !p.scales.length || p.view !== "implantation") ||
    decision !== "keep" ||
    row.lots.length !== 1
  )
    return suggest(
      "consult",
      label,
      "Aucune mesure proposée sans plan retenu et échelle identifiable.",
      sources,
    );
  return suggest("measure", label, "Contrôler l’échelle et les zones dans Métrés avant de mesurer.", sources);
}

function coverage(row: PresentedRow) {
  const name = row.name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[-_+.]/g, " ");
  const level =
    name.match(/\b(?:level|niveau|etage|l)\s*(r?\d+)\b/)?.[1] ??
    (/\b(?:rdc|ground floor|rez de chaussee)\b/.test(name) ? "0" : undefined);
  const partial =
    /\b(?:zone|secteur|partie|sheet|feuille|planche|part|sector|partiel|partial)\s*(?:\w+)?\b/.test(name);
  return { level: level?.replace(/^0+(?=\d)/, ""), partial, lot: row.lots[0] };
}

export function adviseReading(rows: PresentedRow[], plans: PresentedRow[], decisions: Decision[]) {
  const group = new Map(plans.map((p) => [p.index, p.group]));
  const results = rows.map((row) => {
    const advice = advise(row, decisions[row.index], group.get(row.index));
    return advice ? { ...row, advice } : row;
  });
  // Only an eligible sheet can displace an overview. Unknown levels may
  // overlap any level of the same lot. Never add either source automatically.
  const zones = new Map<string, Set<string | undefined>>();
  for (const row of results) {
    if (row.advice?.role !== "measure") continue;
    const { level, partial, lot } = coverage(row);
    if (!partial) continue;
    const levels = zones.get(lot) ?? new Set();
    levels.add(level);
    zones.set(lot, levels);
  }
  return results.map((row) => {
    if (row.advice?.role !== "measure") return row;
    const { level, partial, lot } = coverage(row);
    const levels = zones.get(lot);
    if (!levels || partial || (level && !levels.has(level) && !levels.has(undefined))) return row;
    return {
      ...row,
      advice: {
        ...row.advice,
        role: "cross_check" as const,
        detail: "Des feuilles de zone peuvent couvrir cette vue. Ne pas additionner les deux niveaux.",
      },
    };
  });
}
