import { identify, type Decision } from "@/lib/affaires/dce-triage";
import { previewKind } from "@/lib/affaires/dce-preview";
import { searchText, type PresentedRow } from "./dce-presentation";

export type ReadingChoices = {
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
  ["Ma sélection complémentaire", "Ajout manuel"],
] as const;

function category(row: PresentedRow, plan?: string) {
  const name = searchText(row.name).replace(/[^a-z0-9]+/g, " ");
  if (/\b(additifs?|addend(?:a|um)|modificatifs?|avenants?|design changes)\b/.test(name)) return 1;
  if (/\b(cctp|c c t p|cahier des clauses techniques|(?:technical|particular) specifications?)\b/.test(name)) return 0;
  if (/\b(dpgf|d p g f|dqe|bpu|boq|decomposition du prix|bill of quantities)\b/.test(name)) return 2;
  if (/\b(matrice des interfaces|limites? de prestations?|interface matrix|responsibility matrix)\b/.test(name)) return 3;
  if (plan === "Plans d’ensemble") return 4;
  if (plan === "Schémas de principe") return 5;
  if (row.study?.kind === "excel" && row.study.tables.some(t => t.quantity && !t.ambiguous)) return 6;
  return 7;
}

type Candidate = { row: PresentedRow; kind: number; scope: string; eligible: boolean; focus: number };
// Give the whole-site drawing and the selected trade precedence over adjacent
// networks. Use the same trade dictionary as the intake, never a project code.
function focus(row: PresentedRow, scope: string) {
  if (/\b(site|ensemble|overall|general)\b/.test(searchText(row.name).replaceAll("_", " "))) return 0;
  return identify(row.name).found.some(trade => scope.includes(trade)) ? 1 : 2;
}
const byName = new Intl.Collator("fr", { numeric: true, sensitivity: "base" });
const formatOrder = (name: string) => previewKind(name) === "pdf" ? 0 : previewKind(name) ? 1 : 2;
// Suggest one reading format for matching exports. This is not a decision
// about duplicates or indices. Both originals remain in the retained list.
function readingTitle(row: PresentedRow, kind: number) {
  const stem = searchText(row.name.replace(/\.(pdf|dwg|docx?)$/i, ""));
  return kind === 0
    ? stem.replace(/-\d{5,7}-(?:p\d{2,3}-)?/g, "-")
    : stem.replace(/-p\d{2,3}-/g, "-");
}
const compare = (a: Candidate, b: Candidate) =>
  a.kind - b.kind || a.focus - b.focus || formatOrder(a.row.name) - formatOrder(b.row.name) ||
  byName.compare(a.row.title, b.row.title) || a.row.index - b.row.index;

// Take one of each family before filling the remaining places. A directory
// full of CCTPs must not displace the only schematic or price schedule.
export function principalPieces(rows: PresentedRow[], plans: Map<number, string>, lots: string[],
  decisions: Decision[], choices: ReadingChoices) {
  const selected = new Set(lots);
  const candidates: Candidate[] = [];
  for (const row of rows) {
    if (decisions[row.index] !== "keep" || row.copy !== undefined) continue;
    const scope = row.lots.find(lot => selected.has(lot));
    const group = scope ?? lots[0] ?? "";
    const kind = category(row, plans.get(row.index));
    const eligible = kind < 7 && !row.revision && !!(scope || !row.lots.length || row.common);
    if (choices.pinned.has(row.index) || eligible)
      candidates.push({ row, kind, scope: group, eligible, focus: focus(row, group) });
  }
  candidates.sort(compare);
  const families = new Map<string, number>();
  const seen = new Set<string>();
  const ranked: { candidate: Candidate; rank: number }[] = [];
  for (const candidate of candidates) {
    const { row, kind, scope } = candidate;
    if (!candidate.eligible) continue;
    const key = JSON.stringify([scope, kind, readingTitle(row, kind)]);
    if (seen.has(key)) continue;
    seen.add(key);
    const family = JSON.stringify([scope, kind]);
    const rank = families.get(family) ?? 0;
    families.set(family, rank + 1);
    ranked.push({ candidate, rank });
  }
  const automatic = new Set<number>();
  const counts = new Map<string, number>();
  for (const { candidate: { row, scope } } of ranked.sort((a, b) => a.rank - b.rank)) {
    const count = counts.get(scope) ?? 0;
    if (count === 10) continue;
    counts.set(scope, count + 1);
    automatic.add(row.index);
  }
  // Apply overrides after ranking. Dismissing a suggestion must actually
  // shorten the list, even if hundreds of other candidates are available.
  const reasons = new Map<number, string>();
  const items = candidates.flatMap(({ row, kind }) => {
    const pinned = choices.pinned.has(row.index);
    if (!pinned && (!automatic.has(row.index) || choices.dismissed.has(row.index))) return [];
    const [group, reason] = categories[kind];
    reasons.set(row.index, pinned && kind !== 7 ? "Ajout manuel · " + reason : reason);
    return [{ ...row, group }];
  });
  items.sort((a, b) => byName.compare(a.group, b.group));
  return { items, reasons };
}
