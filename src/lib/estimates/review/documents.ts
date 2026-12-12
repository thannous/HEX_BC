import { formatCurrency, parseCurrencyToCents, type SupportedEstimateCurrency } from "@/lib/money";
import { foldText, foldWords } from "@/lib/text/fold";
import type { Analysis, Card, ReviewQuery } from "./contract";
import { matches, type Line, type Money } from "./lines";

export type Prescription = { id: string; prescription: string; expectedService: string; treatment: string; validity: string };
type ExpectedLine = { number?: string; id: string; label: string; quantity: number | null; pu: number | null; gross: number | null };
export type OfferFacts = { rows?: ExpectedLine[]; totalCents: number; currency: SupportedEstimateCurrency; date: string; version: number; client: string | null; clauses: string; labels: string[] };
export type Extract = { name: string; pages: string[]; limited: boolean; rows?: { number?: string; label: string; quantity?: number; pu?: number; gross?: number; position: string }[] };

const stop = new Set("avec pour dans soit sans entre tous toutes pris nous notre charge compris sous sera hors suivant tout donc".split(" "));
function keywords(text: string) {
  return new Set(foldWords(text).split(" ").filter(word => word.length >= 3 && !stop.has(word) && !/^\d+$/.test(word)));
}
function related(text: string, words: Set<string>) {
  return !words.isDisjointFrom(keywords(text));
}
function dimensions(text: string) {
  return Array.from(foldText(text).matchAll(/\b(dn)\s*(\d+)\b|\b(\d+(?:[.,]\d+)?)\s*(mm|cm|litres?|l|kw|bar)\b/g),
    match => ({ unit: match[1] || match[4].replace(/^litres?$/, "l"), value: Number((match[2] || match[3]).replace(",", ".")) }));
}
function differing(required: ReturnType<typeof dimensions>, provided: ReturnType<typeof dimensions>) {
  return required.some(req => provided.some(p => p.unit === req.unit) && !provided.some(p => p.unit === req.unit && p.value === req.value));
}

export function documentReview(lines: Line[], clauses: string, requirements: Prescription[], query: ReviewQuery, money: Money): Analysis {
  const notes: string[] = [], cards: Card[] = [];
  const decision = query.theme === "decision" ? query.decision : undefined;
  const parts = clauses.split(/[\n;]+/).map(s => s.trim()).filter(Boolean);
  if (query.theme === "decision") {
    if (!decision) return { cards, notes: ["Décrivez la décision à propager."] };
    const words = keywords(query.recherche || decision);
    for (const l of lines.filter(l => l.id === query.ligne || related([l.section, l.name].join(" "), words))) {
      cards.push({ niveau: "controle", ligne: l.id, titre: l.name,
        constat: `Avant · ${l.qty ?? "?"} ${l.unit} · ${l.hours ?? "—"} h · ${l.net == null ? "sans montant" : money(l.net)} HT net. Revoir fourniture, pose et statut.`,
        proposition: decision + " · Vérifier les quantités, la fourniture et les heures de " + l.name + "." });
    }
    for (const clause of parts.filter(p => related(p, words))) cards.push({
      titre: "Précision à réviser", niveau: "alerte", constat: clause, proposition: decision,
    });
    for (const r of requirements.filter(r => related(r.prescription + " " + r.expectedService, words))) cards.push({
      titre: "Exigence à réexaminer", niveau: "controle", constat: r.prescription, exigence: r.id, proposition: decision,
    });
    if (!cards.length) cards.push({ titre: "Prestation à localiser", niveau: "controle", constat: "Aucune correspondance directe. Vérifiez s’il faut créer une ligne ou compléter les précisions.", proposition: decision });
    notes.push("Pistes par mots communs. Vérifiez chaque incidence, puis modifiez les lignes retenues et régénérez le PDF et la DPGF.");
  } else {
    notes.push("Rapprochements indicatifs sur les exigences enregistrées et les lignes du devis, DPGF importée comprise. Les plans et les pièces non transcrites restent à confronter dans l’assistant.");
    const selected = requirements.map(r => ({ r, source: r.expectedService + " " + r.prescription }))
      .filter(({ source }) => matches(source, query.recherche));
    if (!selected.length) return { cards, notes };
    const exclusions = parts.map(text => ({ text, words: keywords(text) }));
    const indexed = lines.map(line => ({ line, words: keywords(line.name), sizes: dimensions(line.name) }));
    for (const { r, source } of selected) {
      const words = keywords(source);
      const required = dimensions(source);
      const exclusion = exclusions.find(p => !words.isDisjointFrom(p.words))?.text;
      const candidates = indexed.filter(l => !words.isDisjointFrom(l.words));
      const conflict = candidates.find(l => differing(required, l.sizes))?.line;
      const out = candidates.find(({ line }) => line.status === "out_of_scope" || line.status === "not_priced")?.line;
      const target = conflict ?? out;
      const issues = [conflict && "Dimension différente à vérifier", out && "Ligne hors lot ou non chiffrée · " + out.name,
        exclusion && "Précision à confronter · " + exclusion.slice(0, 160),
        !candidates.length && "Aucune désignation rapprochée", r.validity !== "current" && "Exigence à revoir",
        r.treatment === "excluded" && "Exigence exclue"].filter(Boolean);
      cards.push({ titre: r.expectedService, exigence: r.id, ligne: target?.id, niveau: issues.length ? "controle" : "info",
        constat: [issues.join(" · "), r.prescription.slice(0, 310), conflict?.name, "Vérifiez les citations et les plans."].filter(Boolean).join("\n") });
    }
  }
  return { cards: cards.sort((a,b) => Number(a.niveau === "info") - Number(b.niveau === "info")), notes };
}

export function checkOffer(facts: OfferFacts, doc: Extract): Card[] {
  const cards: Card[] = [];
  const warn = (titre: string, constat: string) => cards.push({ niveau: "alerte", titre, constat });
  const text = doc.pages.join("\n");
  const words = foldWords(text);
  if (doc.limited || !words) warn("Lecture partielle", "Page sans texte, formule non calculée ou limite atteinte. Relisez le document original.");
  const compact = foldText(text).replace(/[ \u00a0\u202f]/g, "");
  const totals = Array.from(compact.matchAll(/(?:^|\n)(?:totalh\.?t\.?(?:net)?|neth\.?t\.?)(?:[—–-]totalpartiel:\d+postes?apreciser)?[:·]?\n?(-?(?:[$£€]|usd|gbp|eur)?[\d,]+[.,]\d{2})(?!\d)((?:[$£€]|usd|gbp|eur)?)/g), match => match[1] + match[2]);
  const dpgf = /\.xlsx$/i.test(doc.name);
  const last = totals.at(-1);
  const expected = formatCurrency(facts.totalCents, facts.currency);
  const markers: Record<string, SupportedEstimateCurrency> = { "$":"USD", "£":"GBP", "€":"EUR", usd:"USD", gbp:"GBP", eur:"EUR" };
  const symbols = last?.match(/[$£€]|usd|gbp|eur/g) ?? [];
  const printed = facts.currency === "EUR" ? last?.replace(".", ",") : last;
  if (symbols.some(symbol => markers[symbol] !== facts.currency)) warn("Devise du total différente", `Attendu ${facts.currency} · lu ${last}.`);
  else if (!last || parseCurrencyToCents(last.replace(/[$£€]|usd|gbp|eur/g, ""), facts.currency) !== facts.totalCents) {
    warn("Total HT à contrôler", `Attendu ${expected} · dernier total identifié ${printed ?? "indéterminé"}.`);
  } else cards.push({ titre: "Dernier total HT identifié", constat: expected + " · vérifiez la devise et le périmètre.", niveau: "info" });
  if (!dpgf && facts.client && !words.includes(foldWords(facts.client))) warn("Client non retrouvé", facts.client);
  if (!dpgf && facts.date && !words.includes(foldWords(facts.date)) && !words.includes(foldWords(facts.date.split("-").reverse().join("/")))) warn("Date à rapprocher", facts.date);
  if (!dpgf && !words.split(" ").includes("v" + facts.version)) warn("Version à rapprocher", "V" + facts.version);
  doc.pages.forEach((p,i) => {
    if (/\b(debourse|marge|prix d achat|prix de revient|k fo|cout interne|coefficient de vente)\b/.test(foldWords(p))) warn("Donnée interne possible", `Page ou feuille ${i+1}.`);
  });
  if (dpgf && facts.rows?.length) {
    const actual = Map.groupBy(doc.rows ?? [], r => foldWords(r.label));
    let unchecked = 0;
    for (const line of facts.rows) {
      const group = actual.get(foldWords(line.label));
      if (!group?.length) { unchecked++; continue; }
      const same = group.findIndex(r => (!line.number || line.number === r.number) && r.quantity === (line.quantity ?? undefined) && r.pu === (line.pu ?? undefined) && r.gross === line.gross);
      const [row] = group.splice(Math.max(0, same), 1);
      if (same < 0) cards.push({ titre: "N° de poste, quantité ou montant différent · " + line.label, niveau: "alerte", ligne: line.id,
        constat: row.position + (line.number ? ` · n° attendu ${line.number}, lu ${row.number || "—"}` : "") + " · quantité, PU HT et montant avant remise attendus · " +
          [line.quantity ?? "—", line.pu == null ? "—" : (line.pu/100).toFixed(2), line.gross == null ? "—" : (line.gross/100).toFixed(2)].join(" / ") +
          ". Lus · " + [row.quantity ?? "—", row.pu == null ? "—" : (row.pu/100).toFixed(2), row.gross == null ? "—" : (row.gross/100).toFixed(2)].join(" / ") });
    }
    if (unchecked) warn("Détail non rapproché", unchecked + " ligne(s) sans correspondance exacte dans les colonnes du DPGF client.");
  }
  const cursor = new Map<string, number>();
  const absent = facts.labels.filter(label => {
    const key = foldWords(label);
    const index = words.indexOf(key, cursor.get(key) ?? 0);
    if (index < 0 || !key) return true;
    cursor.set(key, index + key.length);
    return false;
  });
  if (absent.length) warn("Libellés à rapprocher", `${absent.length} non retrouvé(s) · ${absent.slice(0, 6).join(", ")}`);
  for (const clause of facts.clauses.split("\n").filter(c => c.trim())) {
    if (!words.includes(foldWords(clause))) warn("Précision absente ou différente", clause.slice(0, 250));
  }
  return cards;
}
