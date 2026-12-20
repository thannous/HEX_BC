import { identify, type Decision } from "@/lib/affaires/dce-triage";
import { previewKind } from "@/lib/affaires/dce-preview";
import { searchText, type PresentedRow } from "./dce-presentation";

export type ReadingChoices = {
  favorites: Set<number>;
  pinned: Set<number>;
  dismissed: Set<number>;
  read: Set<number>;
};

const categories = [
  ["Cadrer le chiffrage", "Prescriptions techniques · Délimiter les prestations du lot"],
  ["Cadrer le chiffrage", "Additif · Vérifier les modifications demandées"],
  ["Cadrer le chiffrage", "Cadre de prix · Repérer les postes et les options"],
  ["Cadrer le chiffrage", "Interfaces · Vérifier les limites de prestations"],
  ["Comprendre les réseaux", "Plan d’ensemble · Situer le projet et les réseaux"],
  ["Comprendre les réseaux", "Synoptique · Comprendre le fonctionnement"],
  ["Cadrer le chiffrage", "Quantitatif · Recouper les besoins avec les plans"],
  ["Comprendre les réseaux", "Plan de réseau par niveau · Repérer les tracés à chiffrer"],
  ["Ma sélection complémentaire", "Ajout manuel"],
] as const;

function family(title: string) {
  const name = searchText(title).replace(/[^a-z0-9]+/g, " ");
  if (/\b(additifs?|addend(?:a|um)|modificatifs?|avenants?|design changes)\b/.test(name)) return 1;
  if (/\b(cctp|c c t p|cahier des clauses techniques|(?:technical|particular) specifications?)\b/.test(name)) return 0;
  if (/\b(dpgf|d p g f|dqe|d q e|bpu|b p u|boq|decomposition du prix|bordereau des prix unitaires|detail quantitatif estimatif|bill of quantities)\b/.test(name)) return 2;
  if (/\b(matrice des interfaces|limites? de prestations?|interface matrix|responsibility matrix)\b/.test(name)) return 3;
}

function category(row: PresentedRow, plan?: string) {
  const title = row.heading?.title ?? "";
  const fromTitle = family(title);
  if (fromTitle !== undefined) return fromTitle;
  if (plan === "Détails et coupes") return 8;
  const fromFilename = family(row.name);
  if (fromFilename !== undefined && !/\b(plan|schema|synoptique|layout|schematic|details?|fiches?|notices?)\b/.test(searchText(title)))
    return fromFilename;
  if (plan === "Plans d’ensemble") return 4;
  if (plan === "Schémas de principe") return 5;
  if (row.study?.kind === "excel" && row.study.tables.some(t => t.quantity && !t.ambiguous)) return 6;
  const name = searchText(title + " " + row.name).replace(/[^a-z0-9]+/g, " ");
  // A numbered part of a floor is for detailed takeoff. Only a complete
  // network layout can give the reader the overview of that level.
  const partial = /\b(?:sheet|feuille|planche|zone|secteur|sector|partie|part|tranche)\s*[a-z0-9]+\b|\b(?:partiel\w*|partial|enlarged|zoom)\b/;
  const network = /\b(reseaux?|distribution|alimentation|evacuation|drainage|plomberie|ventilation|chauffage|plumbing|water services|hvac|pipework|piping|ductwork)\b/;
  if (plan === "Plans par niveau ou zone" && !partial.test(name) && network.test(name)) return 7;
  return 8;
}

type Candidate = { row: PresentedRow; kind: number; focus: number };
// Give the whole-site drawing and the selected trade precedence over adjacent
// networks. Use the same trade dictionary as the intake, never a project code.
function focus(row: PresentedRow, scope: string) {
  if (/\b(site|ensemble|overall|general)\b/.test(searchText(row.heading?.title ?? row.name).replaceAll("_", " "))) return 0;
  return identify(row.heading?.title ?? row.name).found.some(trade => scope.includes(trade)) ? 1 : 2;
}
const byName = new Intl.Collator("fr", { numeric: true, sensitivity: "base" });
const formatOrder = (name: string) => previewKind(name) === "pdf" ? 0 : previewKind(name) ? 1 : 2;
const compare = (a: Candidate, b: Candidate) =>
  a.kind - b.kind || a.focus - b.focus || formatOrder(a.row.name) - formatOrder(b.row.name) ||
  byName.compare(a.row.title, b.row.title) || a.row.index - b.row.index;

// Importance follows the document, not its position in the deposit. Only
// explicit user choices can add or remove a suggestion independently of its type.
export function principalPieces(rows: PresentedRow[], plans: Map<number, string>, lots: string[],
  decisions: Decision[], choices: ReadingChoices, confirmed: number[] = []) {
  const selected = new Set(lots);
  const validated = new Set(confirmed);
  const candidates: Candidate[] = [];
  for (const row of rows) {
    if (decisions[row.index] !== "keep" || row.copy !== undefined) continue;
    const scope = row.lots.find(lot => selected.has(lot));
    const kind = category(row, plans.get(row.index));
    if (!choices.pinned.has(row.index)) {
      if (kind === 8 || choices.dismissed.has(row.index)) continue;
      if (!validated.has(row.index) &&
        (row.revision || row.heading?.conflict || (!scope && row.lots.length && !row.common))) continue;
    }
    candidates.push({ row, kind, focus: focus(row, scope ?? lots[0] ?? "") });
  }
  candidates.sort(compare);
  // A shared name does not prove equivalence across formats or deposits.
  // Only the verified copies filtered above are duplicates.
  const reasons = new Map<number, string>();
  const items = candidates.map(({ row, kind }) => {
    const pinned = choices.pinned.has(row.index);
    const [group, reason] = categories[kind];
    reasons.set(row.index, pinned && kind !== 8 ? "Ajout manuel · " + reason : reason);
    return { ...row, group };
  });
  items.sort((a, b) => byName.compare(a.group, b.group));
  return { items, reasons };
}
