import { consultationDn, consultationMaterial } from "@/lib/estimates/price-proposal-consultation";
import { normalizeDimensionText } from "@/lib/estimates/price-reuse-matching";
import { sameTakeoffDpgfUnit } from "@/lib/takeoff/dpgf-unit";
import { NETWORK_CODES } from "@/lib/takeoff/trade-keys";
import { foldWords } from "@/lib/text/fold";
import type { Card } from "./contract";
import type { ReviewCoverage } from "./before-send-summary";
import { grossDifference } from "./before-send-prices";
import { figure, type Item, type Line, type Money } from "./lines";

type Access = Pick<Card, "exigence" | "plan" | "poste" | "page" | "lecture" | "piece" | "copie" | "registre">;
export type Demand = {
  kind: "CCTP" | "Additif" | "DPGF" | "Métré"; title: string; source: string; access: Access;
  targets?: string[]; quantity?: number | null; unit?: string | null;
  importedRow?: { source: string; revision?: string | null; row: string };
  treatment?: "priced" | "included" | "excluded" | "other_lot" | "provisional" | "variant" | "for_memory" | "not_applicable";
  outdated?: boolean; uncertain?: boolean; detail?: string;
};
export function dossierReview() {
  const coverage: ReviewCoverage = { excluded: [], unread: [] };
  return { coverage, evidence: new Map<Card, Demand>(), demands: [] as Demand[], pieces: [] as string[], notes: [] as string[],
    checks: [] as string[], cards: [] as Card[], revisions: [] as unknown[] };
}
export type Dossier = ReturnType<typeof dossierReview>;

const separatePrice = /\b(?:non|pas|jamais) (?:compris|inclus)(?:e|es)?\b/;
function disposition(text: string): Demand["treatment"] {
  const words = foldWords(text).replace(/\b(non|pas|jamais) exclu(es|e|s)?\b/g, "");
  if (/\b(hors lot|exclu(e|es|s)?|exclusions?|a la charge (du|de l) (autre lot|client)|ne pas (prevoir|fournir|installer))\b/.test(words)) return "excluded";
  if (separatePrice.test(words)) {
    // « non compris dans le prix du poste » can still be due in a separate line of the same lot.
    return /\b(?:non|pas|jamais) (?:compris|inclus)(?:e|es)? (?:dans |au |a )?(?:le |l |ce |notre |la )?(?:present |presente )?(?:lot|perimetre|offre)\b/.test(words)
      ? "excluded" : undefined;
  }
  if (/\b(variante|option|pse|prestation supplementaire eventuelle)\b/.test(words.replace(/\b(sans|aucune|pas de) (variante|option)s?\b/g, ""))) return "variant";
  if (/\b(compris(e|es)?|inclus(e|es)?) (au|dans|avec) (le |la |un |une |autre |l )*(poste|prix|article|rubrique)\b/.test(words)) return "included";
}

/** Screen the text layer and dated transcriptions only. A sentence is a lead, never a coverage decision. */
export function documentDemands(kind: "CCTP" | "Additif", name: string, access: Access, text: string) {
  const demands: Demand[] = [];
  for (const sentence of text.split(/[\n;]+|(?<=[.!?])\s+/)) {
    const title = sentence.trim().replace(/^\s*(?:article\s+)?[\d.]+\s*[-–—:]?\s*/i, "");
    if (title.length < 6) continue;
    const treatment = disposition(title);
    const words = foldWords(title);
    if (!treatment && !separatePrice.test(words) && !/\b(devra|devront|doit|doivent|comprend|comprendra|exigee?|obligatoire|a prevoir|prevoir|fournir|fourniture et pose|installation de|ajouter|remplacer|supprimer|modifier|a la charge du titulaire|present lot|par le lot)\b/.test(words)) continue;
    if (words.split(" ").length < 2) continue;
    demands.push({ kind, title: title.slice(0, 360), access, treatment,
      source: name + (access.page ? " · p. " + access.page : ""),
      uncertain: (!treatment && separatePrice.test(words)) || /\b(remplacer|supprimer|modifier|par le lot)\b/.test(words) });
  }
  return demands;
}

const stop = new Set(("aux avec cette cet compris comprend comprendra dans devra devront doivent doit des est et exige " +
  "fourni fourniture fournir installation installer les lot obligatoire par pose pour prevoir prix prestation sera seront suivant " +
  "titulaire tous toutes une ajout ajouter article hors exclus exclu exclusion non variante option inclus " +
  "entreprise charge prevu necessaire comprise incluses incluse present").split(" "));

const networks = new Set<string>([...NETWORK_CODES, "EC"]);
const codePattern = new RegExp("\\b(?:" + [...networks].sort((a, b) => b.length - a.length).join("|") + ")\\b", "g");
/** Keep the trade words apart from DN and materials, so « acier DN 25 » alone cannot join a support to a pipe. */
function identity(title: string) {
  const clean = normalizeDimensionText(title);
  const other = clean.replace(/\b(?:dn|pn)\s*-?\s*\d+(?:\.\d+)?/g, " ");
  const tokens = foldWords(other).replace(/\ba prevoir\b/g, "prevoir").split(" ");
  // Keep the order of short qualifiers such as type A/B, M/F and the ends of a fitting.
  const qualifiers = tokens.filter(w => /^[a-z]{1,2}$/.test(w) && !/^(?:au|du|de|en|et|la|le|un)$/.test(w)).join(" ");
  const network = other.toUpperCase().replace(/[–—]/g, "-").match(codePattern)?.join(" / ") ?? "";
  const words = tokens
    .filter(w => (w.length >= 3 || networks.has(w.toUpperCase())) && /[a-z]/.test(w) && !stop.has(w) && !consultationMaterial(w))
    .map(w => w.length > 4 ? w.replace(/s$/, "") : w);
  const pn = [...clean.matchAll(/\bpn\s*-?\s*(\d+(?:\.\d+)?)/g)].map(m => "PN " + m[1]).join(" / ");
  const sizes = other.match(/\d+(?:\.\d+)?(?:\s*(?:mm|cm|m|ml|l|kw|bar|kg|w|v|m2|m3)\b)?/g)?.join(" · ") ?? "";
  return { key: foldWords(clean), words: [...new Set(words)], dn: consultationDn(title), material: consultationMaterial(title), pn, sizes, network, qualifiers };
}
type Identity = ReturnType<typeof identity>;
function sameWork(expected: Identity, actual: Identity) {
  return (expected.key && expected.key === actual.key) || (expected.words.length > 0 && expected.words.length === actual.words.length &&
    expected.words.every(w => actual.words.includes(w)));
}

const sameSpecs = (a: Identity, b: Identity) =>
  a.dn === b.dn && a.material === b.material && a.pn === b.pn && a.sizes === b.sizes && a.network === b.network && a.qualifiers === b.qualifiers;

function indexLines(lines: Line[]) {
  const index = new Map<string, Line[]>(), byId = new Map<string, Line>(), identities = new Map<string, Identity>();
  for (const line of lines) {
    const id = identity(line.name);
    byId.set(line.id, line);
    identities.set(line.id, id);
    for (const token of id.words.length ? id.words : [id.key]) {
      const bucket = index.get(token) ?? [];
      bucket.push(line);
      index.set(token, bucket);
    }
  }
  return (d: Demand) => {
    if (d.targets?.length) return [...new Set(d.targets)].flatMap(id => byId.get(id) ?? []);
    const wanted = identity(d.title);
    const words = wanted.words.length ? wanted.words : [wanted.key];
    const rarest = words.reduce((a, b) => (index.get(a)?.length ?? 0) <= (index.get(b)?.length ?? 0) ? a : b);
    const candidates = (index.get(rarest) ?? []).filter(l => sameWork(wanted, identities.get(l.id)!));
    const exact = candidates.filter(l => identities.get(l.id)!.key === wanted.key);
    if (exact.length) return exact;
    const technical = candidates.filter(l => {
      const match = identities.get(l.id)!;
      return sameSpecs(wanted, match);
    });
    return technical.length ? technical : candidates;
  };
}

const exceptions = { excluded: "Exclusion", other_lot: "Autre lot", included: "Compris dans un autre poste",
  variant: "Variante", for_memory: "Pour mémoire", not_applicable: "Sans objet" };

function discrepancy(d: Demand, line: Line, item: Item, money: Money) {
  const issues: string[] = [];
  const expected = identity(d.title), actual = identity(line.name);
  let impactHtCentimes: number | undefined;
  if (!sameWork(expected, actual)) issues.push("Libellé à rapprocher du poste lié");
  if (expected.network !== actual.network) issues.push("Réseau " + (expected.network || "à préciser") + " → " + (actual.network || "à préciser"));
  else if (expected.qualifiers !== actual.qualifiers) issues.push("Type ou repère à confirmer");
  if (expected.material && actual.material !== expected.material) issues.push("Matière " + expected.material + " → " + (actual.material ?? "à préciser"));
  if (expected.dn && actual.dn !== expected.dn) issues.push("Diamètre " + expected.dn + " → " + (actual.dn ?? "à préciser"));
  if (expected.pn && expected.pn !== actual.pn) issues.push("Pression " + expected.pn + " → " + (actual.pn || "à préciser"));
  if (expected.sizes && expected.sizes !== actual.sizes) issues.push("Caractéristiques " + expected.sizes + " → " + (actual.sizes || "à préciser"));
  const text = foldWords(d.title);
  if (/\b(fourniture|fournir)\b/.test(text) && ["labor_only", "pose_only"].includes(item.line_nature ?? "")) issues.push("Fourniture à retrouver");
  if (/\b(pose|installer|installation)\b/.test(text) && item.line_nature === "supply_only") issues.push("Pose à retrouver");
  if (d.unit && !sameTakeoffDpgfUnit(d.unit, line.unit)) {
    issues.push("Unité ou quantité " + (d.quantity ?? "?") + " " + d.unit + " → " + (line.qty ?? "?") + " " + (line.unit || "sans unité"));
  } else if (d.quantity != null) {
    if (!d.unit) issues.push("Quantité de " + figure(d.quantity) + " sans unité de référence");
    else if (line.qty == null || Math.round(d.quantity * 1000) !== Math.round(line.qty * 1000)) {
      if (!issues.length && expected.key === actual.key && sameSpecs(expected, actual) && !d.uncertain && d.treatment !== "provisional" && line.pu && line.qty != null)
        impactHtCentimes = grossDifference(d.quantity - line.qty, line.pu);
      issues.push("Quantité " + figure(d.quantity) + " " + d.unit + " → " + (line.qty == null ? "absente" : figure(line.qty) + " " + line.unit) +
        (impactHtCentimes != null ? " au PU HT de " + money(line.pu!) + " avant remise" : ""));
    }
  }
  if (item.pricing_status === "not_priced") issues.push("Ligne non chiffrée");
  return { issues, impactHtCentimes };
}

/** A linked line wins over a title. No sums across unrelated rows, variants or changed units. */
export function crossCheck(dossier: Dossier, items: Item[], lines: Line[], clauses: string, money: Money,
  unpriced?: Map<string, Card>) {
  const { demands, cards, checks, notes } = dossier;
  const byId = new Map(items.map(item => [item.id, item]));
  const candidates = indexLines(lines);
  const supported = new Set<string>();
  const qualifications = clauses.split(/[\n;]+/).filter(disposition).map(text => ({ text, id: identity(text) }));
  let matched = 0;
  const matches = demands.map(demand => {
    const group = candidates(demand);
    if (!demand.treatment || !(demand.treatment in exceptions)) return { demand, group };
    const wanted = identity(demand.title);
    return { demand, group: group.filter(line => {
      const actual = identity(line.name);
      return sameWork(wanted, actual) && sameSpecs(wanted, actual);
    }) };
  });
  const assigned = new Map<string, number>();
  for (const { demand, group } of matches) {
    if (group.length !== 1 || (demand.treatment && demand.treatment in exceptions)) continue;
    const key = demand.kind + group[0].id;
    assigned.set(key, (assigned.get(key) ?? 0) + 1);
  }
  for (const { demand, group } of matches) {
    const line = group[0];
    const label = demand.kind + " · " + demand.source;
    const base = { ...demand.access, ligne: line?.id, lignes: group.slice(0, 24).map(l => l.id) };
    const flag = (niveau: Card["niveau"], title: string, detail: string, impactHtCentimes?: number) => {
      const card = { ...base, titre: title + " · " + demand.title, niveau, impactHtCentimes,
        constat: [label, detail, demand.detail].filter(Boolean).join(" · ") };
      cards.push(card);
      // Keep the provenance on the server, even when the readable summary omits the quantity.
      dossier.evidence.set(card, demand);
    };
    if (demand.outdated) {
      flag("controle", "Décision à actualiser", "La référence ou la décision a changé. Vérifiez la couverture.");
      continue;
    }
    const wanted = identity(demand.title);
    const treatment = demand.treatment;
    if (treatment && treatment in exceptions) {
      const title = exceptions[treatment as keyof typeof exceptions];
      const conflict = (treatment === "excluded" || treatment === "other_lot") && group.some(l => l.priced);
      flag(conflict || demand.uncertain ? "controle" : "info", title, conflict ? "Une ligne chiffrée semble couvrir la prestation écartée."
        : demand.uncertain ? "Confirmez la portée de cette décision." : "À distinguer du périmètre de base.");
      for (const l of group) supported.add(l.id);
      continue;
    }
    const match = qualifications.find(q => sameWork(wanted, q.id) && sameSpecs(wanted, q.id));
    if (!line) {
      if (match) flag("controle", "Précision à confirmer", "Aucun poste relié. Le devis précise « " + match.text.slice(0, 190) + " ».");
      else if (demand.uncertain || treatment === "provisional") flag("controle", "Périmètre à confirmer", "Vérifiez la portée et la version de cette demande.");
      else flag("alerte", "Poste à retrouver", "Aucune ligne correspondante repérée. Vérifiez un éventuel regroupement ou un oubli.");
      continue;
    }
    if (match && group.some(l => l.priced)) flag("controle", "Précision à confronter au prix", "Le devis précise « " + match.text.slice(0, 190) + " ».");
    if (group.length > 1 || new Set(demand.targets).size > group.length) {
      flag("controle", "Répartition à confirmer", group.length + " lignes possibles. Contrôlez les quantités par zone et les variantes.");
      continue;
    }
    if ((assigned.get(demand.kind + line.id) ?? 0) > 1) {
      flag("controle", "Répartition à confirmer", "Plusieurs demandes de la même source renvoient à cette seule ligne. Vérifiez le périmètre et le cumul.");
      continue;
    }
    supported.add(line.id);
    if (line.status === "included") {
      flag("info", "Prestation comprise", "Le poste figure comme inclus au devis. Vérifiez son rattachement.");
      continue;
    }
    if (["not_applicable", "for_memory", "out_of_scope"].includes(line.status ?? "")) {
      flag("alerte", "Prestation écartée au devis", "Le poste « " + line.name + " » n’entre pas dans le montant.");
      continue;
    }
    const { issues, impactHtCentimes } = discrepancy(demand, line, byId.get(line.id)!, money);
    if (issues.length) flag("controle", "Écart à examiner", issues.join(". ") + " · devis « " + line.name + " ».", impactHtCentimes);
    else if (demand.uncertain || treatment === "provisional") flag("controle", "Portée à confirmer", "Rapprochement provisoire avec « " + line.name + " ».");
    else matched++;
  }
  if (!demands.length) {
    notes.push("Aucune prescription ou quantité exploitable. Impossible de rapprocher les postes et les pièces dans les deux sens.");
    return;
  }
  const missing = lines.filter(l => l.priced && !supported.has(l.id) && !(l.kit && l.kitId && supported.has(l.kitId)));
  for (const line of missing) {
    const item = byId.get(line.id)!;
    const source = [item.source_file_name, item.source_page ? "repère " + item.source_page : ""].filter(Boolean).join(" · ");
    const constat = "Aucune pièce rapprochée sans ambiguïté. " +
      (source ? "Origine déclarée · " + source : "Vérifiez la rubrique et le périmètre de l’offre.");
    // Keep the generic proof reminder with its missing price. Specific contractual conflicts stay independent.
    const price = unpriced?.get(line.id);
    if (price) price.proposition = "Justificatif à retrouver. " + constat;
    else cards.push({ titre: "Justificatif à retrouver · " + line.name, ligne: line.id, niveau: "controle", constat });
  }
  checks.push(demands.length + " demandes examinées, dont " + matched + " rapprochées sans écart repéré. " +
    missing.length + " ligne(s) chiffrée(s) à justifier. Un rapprochement par libellé reste à confirmer.");
}
