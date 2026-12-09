import type { PosteQualifiers } from "./poste-list";
import { parsePipeLabel, subNetworkOfLabel } from "./vectors/vocabulary";

type ArticleText = { label: string; unit: string };

function nominalDiameters(label: string) {
  return [...label.matchAll(/\bDN\s*(\d{1,4}(?:[.,]\d+)?)(?![\p{L}\d]|[.,]\d)/giu)];
}

const LIST_SEPARATOR = /^\s*(?:[,;+&](?:\s*(?:et|ou))?|et|ou)\s*$/iu;
const LENGTH_WORD = /(?<!\p{L})(?:[eé]vacuations?|tubes?|tuyaux?|conduites?|canalisations?|r[eé]seaux?|chutes?|descentes?)(?!\p{L})/iu;
const EQUIPMENT_WORD = /\b(?:vannes?|robinets?|clapets?|coudes?|tés?|siphons?|raccords?|manchons?|réductions?|culottes?|bouchons?)\b/iu;

/** Split only an explicit list of sizes sharing the same designation. A range or a transition keeps its source label. */
export function proposeFoundArticles(label: string): ArticleText[] {
  const diameters = nominalDiameters(label);
  const unit = diameters.length > 0 && LENGTH_WORD.test(label) && !EQUIPMENT_WORD.test(label) ? "m" : "";
  const first = diameters[0];
  const last = diameters.at(-1);
  if (!first || !last || diameters.length < 2 || diameters.slice(1).some((diameter, index) => {
    const previous = diameters[index];
    return !LIST_SEPARATOR.test(label.slice(previous.index + previous[0].length, diameter.index));
  })) return [{ label, unit }];

  const sizes = [...new Set(diameters.map((match) => match[1].replace(".", ",")))];
  if (sizes.length < 2) return [{ label, unit }];
  const before = label.slice(0, first.index).trimEnd();
  const after = label.slice(last.index + last[0].length).trimStart();
  const parenthesized = before.endsWith("(") && after.startsWith(")");
  const prefix = (parenthesized ? before.slice(0, -1) : before).replace(/[\s,;:–—-]+$/u, "");
  const suffix = (parenthesized ? after.slice(1) : after).trim();
  return sizes.map((size) => ({ label: [prefix && `${prefix} –`, `DN ${size}`, suffix].filter(Boolean).join(" "), unit }));
}

/** Read qualifiers from the edited designation so a changed diameter never submits its old suggestion. */
export function foundArticleQualifiers(label: string): PosteQualifiers | undefined {
  const diameters = nominalDiameters(label);
  if (diameters.length !== 1) return undefined;
  const [diameter] = diameters;
  if (/^\s*(?:[–—/x×-]|à|et|ou)\s*\d/iu.test(label.slice(diameter.index + diameter[0].length))) return undefined;
  const { network, materialLabel } = parsePipeLabel(label);
  const material = /\bPVC[\s-]+Me\b/iu.test(label) ? "PVC Me" : materialLabel;
  // The sub-network the label prints (« EF-Nord »), as printed, else the network's code: the poste then measures only it.
  const subNetwork = subNetworkOfLabel(label, network);
  return {
    ...(network ? { network: subNetwork ?? network } : {}),
    ...(material ? { material } : {}),
    diameter: `DN ${diameter[1].replace(",", ".")}`,
  };
}

/** What a find's designation or evidence names beside the work itself: a poste of its own, priced apart. */
export type FoundCompanionKind = {
  key: string;
  /** The chip that adds it by hand: « Calorifuge ». */
  chip: string;
  /** The nouns that name it (regex source): read only where they qualify the base (« avec … », « + … », « sous … »). */
  noun: string;
  /** Other phrasings that qualify the base on their own (regex source): « calorifugé », « +c20 ». */
  attached?: string;
  unit: string;
  /** Its unit when the base is an appliance or a fitting (a valve's insulation is counted, not measured along). */
  equipmentUnit?: string;
  /** Its designation, from the base poste's: « Calorifuge – Collecteur EP en fonte DN 150 ». */
  designation: (base: string) => string;
};

/** The companion postes a find may carry. Adding one is one entry here. */
export const FOUND_COMPANIONS: readonly FoundCompanionKind[] = [
  { key: "calorifuge", chip: "Calorifuge", unit: "m", equipmentUnit: "u", designation: (base) => `Calorifuge – ${base}`,
    noun: "calorifuges?|calorifugeage|calo|isolation\\s+thermique",
    attached: "(?<![\\p{L}\\d-])calorifug(?:é|ée|és|ées|ee|ees)|\\+\\s*c\\s*\\d{2}" },
  { key: "tracage", chip: "Traçage électrique", unit: "m", designation: (base) => `Traçage électrique – ${base}`,
    noun: "tra[cç]ages?(?:\\s+[eé]lectriques?)?|cordons?\\s+chauffants?|rubans?\\s+chauffants?" },
  { key: "fourreau", chip: "Fourreau", unit: "m", designation: (base) => `Fourreau – ${base}`, noun: "fourreaux?" },
  { key: "encoffrement", chip: "Encoffrement coupe-feu", unit: "m", designation: (base) => `Encoffrement coupe-feu – ${base}`,
    noun: "encoffrements?(?:\\s+(?:coupe[-\\s]?feu|CF))?|coffrages?\\s+coupe[-\\s]?feu" },
  { key: "supportage", chip: "Supportage", unit: "ens", designation: (base) => `Supportage – ${base}`,
    // A « collier de prise en charge » is a tapping fitting, never a support.
    noun: "supportages?|supports?|colliers?(?!\\s+de\\s+prise\\s+en\\s+charge)|suspentes?" },
];

// A hyphen joins a word (« Bâti-support »): it is no boundary.
const EDGE_BEFORE = "(?<![\\p{L}\\d-])";
const EDGE_AFTER = "(?![\\p{L}\\d-])";
const TIE = `(?:\\+|${EDGE_BEFORE}(?:avec|et|y\\s+compris|yc|sous))\\s*(?:(?:son|sa|ses|le|la|les|un|une|du|des)\\s+)?`;
/** The phrasings that attach a companion to the base: « + calo », « avec traçage », « sous fourreau », « calorifugé ». */
const phrasing = (kind: FoundCompanionKind) =>
  new RegExp(`(?:${TIE}(?:${kind.noun})${kind.attached ? `|${kind.attached}` : ""})${EDGE_AFTER}`, "giu");
/** The companion's noun standing alone: the find is about it (« Fourniture et pose de calorifuge sur réseaux ECS »). */
const bareNoun = (kind: FoundCompanionKind) => new RegExp(`${EDGE_BEFORE}(?:${kind.noun})${EDGE_AFTER}`, "iu");
/** « non calorifugé », « sans fourreau »: what is said absent is no companion. */
const NEGATED = /(?<![\p{L}\d-])(?:non|sans)[\s-]*$/iu;
const negated = (text: string, kind: FoundCompanionKind) =>
  [...text.matchAll(phrasing(kind))].some((match) => NEGATED.test(text.slice(0, match.index)))
  || new RegExp(`${EDGE_BEFORE}(?:non|sans)[\\s-]+(?:${kind.noun})${EDGE_AFTER}`, "iu").test(text);
/** An appliance or a fitting, counted by the unit: its companions never make it a run measured in metres. */
const EQUIPMENT = new RegExp(`${EDGE_BEFORE}(?:vannes?|robinets?|clapets?|coudes?|tés?|siphons?|raccords?|manchons?|réductions?|culottes?|`
  + "bouchons?|ballons?|bouteilles?|r[eé]servoirs?|cuves?|pompes?|circulateurs?|[eé]changeurs?|vases?|filtres?|compteurs?|"
  + `d[eé]tendeurs?|r[eé]ducteurs?|s[eé]parateurs?|disconnecteurs?|purgeurs?|chauffe-eau|pr[eé]parateurs?)${EDGE_AFTER}`, "iu");

/** A companion's unit beside this base: its own, or the one it takes on an appliance or a fitting. The proposal and a
 *  companion added by hand choose it the same way. */
export function companionUnit(kind: FoundCompanionKind, base: string) {
  return EQUIPMENT.test(base) ? kind.equipmentUnit ?? kind.unit : kind.unit;
}

/** What the evidence quotes from the plan (« … »): its own sentence around it says nothing of the find. */
const planQuotes = (evidence: string) => [...evidence.matchAll(/«([^»]+)»/gu)].map((match) => match[1]);

/** The designation without the phrasings of a companion, and without the commas or ties they leave dangling. */
function withoutPhrasings(label: string, kind: FoundCompanionKind) {
  return label.replace(phrasing(kind), " ")
    .replace(/\s*,(?:\s*,)+/gu, ",").replace(/\s+,/gu, ",")
    .replace(/\s{2,}/gu, " ")
    .replace(/(?:[\s,;:+&–—-]|(?<![\p{L}\d-])(?:et|avec|y\s+compris|yc|sous|de|des|du)(?![\p{L}\d-]))+$/iu, "")
    .replace(/^[\s,;:+&–—-]+/u, "")
    .trim();
}

export type FoundPoste = ArticleText & { companion?: string };
export type FoundProposal = {
  postes: FoundPoste[];
  /** Diameters the designation lists one by one (one poste each), empty when it names one or none. */
  diameters: string[];
  /** The companions proposed, with the words that named them and where (the plan's quoted words first). */
  companions: { key: string; mention: string; seenIn: "designation" | "evidence" }[];
};

/**
 * The postes a find may become: its base poste(s), one per listed diameter, without the companion phrasings, then for
 * EACH base the companions attached to it (an insulation is priced by diameter). A companion counts only where it
 * qualifies the base: in the designation (« calorifugé », « + calo », « avec traçage », « sous fourreau »…) or in the
 * plan's words the evidence quotes, never in the evidence's own sentence. A find about the companion itself stays one
 * poste. A companion read only in the evidence leaves the base's unit as it was.
 */
export function proposeFoundPostes({ designation, evidence }: { designation: string; evidence: string }): FoundProposal {
  const companions: (FoundProposal["companions"][number] & { named: boolean })[] = [];
  const quotes = planQuotes(evidence);
  let base = designation.trim();
  for (const kind of FOUND_COMPANIONS) {
    // Said absent in the designation or in the plan's words: no companion, and the designation stays whole.
    if (negated(base, kind) || quotes.some((quote) => negated(quote, kind))) continue;
    const named = base.match(phrasing(kind))?.[0];
    const stripped = named ? withoutPhrasings(base, kind) : base;
    // Its noun left once the phrasings are gone: the designation is about the companion, not about a run carrying it.
    if (!stripped || bareNoun(kind).test(stripped)) continue;
    const quoted = quotes.map((quote) => quote.match(phrasing(kind))?.[0]).find(Boolean);
    if (!named && !quoted) continue;
    base = stripped;
    companions.push({ key: kind.key, named: Boolean(named), mention: (quoted ?? named!).trim().replace(/^(?:avec|et|y\s+compris|yc)\s+/iu, ""), seenIn: quoted ? "evidence" : "designation" });
  }
  const bases = proposeFoundArticles(base);
  const diameters = bases.length > 1 ? bases.map((article) => nominalDiameters(article.label)[0]?.[0] ?? article.label) : [];
  const found = companions.map(({ key, mention, seenIn }) => ({ key, mention, seenIn }));
  if (!companions.length) return { postes: bases, diameters, companions: found };
  const kinds = companions.map(({ key }) => FOUND_COMPANIONS.find((kind) => kind.key === key)!);
  // A run the designation says insulated, traced or sleeved is measured along its length.
  const lengthNamed = companions.some(({ key, named }) => named && FOUND_COMPANIONS.find((kind) => kind.key === key)?.unit === "m");
  const equipment = EQUIPMENT.test(base);
  return {
    diameters,
    companions: found,
    postes: bases.flatMap((article) => [{ ...article, unit: article.unit || (lengthNamed && !equipment ? "m" : "") },
      ...kinds.map((kind) => ({ label: kind.designation(article.label), unit: companionUnit(kind, article.label),
        companion: kind.key }))]),
  };
}
