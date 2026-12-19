import type { TakeoffPageType } from "@/lib/takeoff/page-triage";
import { foldWords } from "@/lib/text/fold";

export type LocalSheetSuggestion = {
  type: TakeoffPageType | null;
  trades: string[];
  specialties?: string[];
  uncertain: boolean;
  reviewReason?: string;
  basis: "title" | "text" | "filename" | "none";
};

// Only fixed labels leave this reader. A room label (WC, sanitaires) or a lone EU/EP is not a trade.
type Rule = [trade: string, pattern: RegExp, specialty?: string];
const TRADES: Rule[] = [
  ["Plomberie", /\b(?:plomberie|plb|(?:descentes?|evacuations?|ef) ef)\b/],
  ["Plomberie", /\b(?:eau chaude sanitaire|eau froide|aep|ecs|efs|recs|(?:eu|ev|ep|reseaux?) ef|ef (?:eu|ev|ep))\b/, "Alimentation en eau"],
  ["Plomberie", /\b(?:eaux (?:usees|vannes|pluviales)|(?:eu|ev|ep|ef|descentes?|reseaux?|evacuations?) (?:eu|ev|ep))\b/, "Évacuation des eaux"],
  ["CVC", /\bc ?v ?c\b/],
  ["CVC", /\b(?:chauffage|planchers? chauffants?)\b/, "Chauffage"],
  ["CVC", /\b(?:ventilation|aerauliques?|vmc|soufflage|cta|centrales? de traitement d air)\b/, "Ventilation"],
  ["CVC", /\b(?:climatisation|eau glacee|liaisons? frigorifiques?)\b/, "Climatisation"],
  ["Électricité", /\b(?:elec|electricite|electriques?|chemins? de cables?)\b/],
  ["Électricité", /\b(?:c ?f ?o|courants? forts?|(?:schemas?|plans?|synoptiques?) (?:du )?tgbt)\b/, "Courants forts"],
  ["Électricité", /\b(?:c ?f ?a|courants? faibles?|vdi|baies? de brassage)\b/, "Courants faibles"],
  ["Électricité", /\b(?:eclairage|baes|luminaires?)\b/, "Éclairage"],
  ["Sécurité incendie", /\b(?:plans?|schemas?|lots?|synoptiques?|reseaux?|implantation) (?:de |du )?(?:s ?s ?i|securite incendie)\b/],
  ["Sécurité incendie", /\b(?:detection incendie|alarme incendie|cmsi)\b/, "Détection et alarme"],
  ["Sécurité incendie", /\b(?:sprinklers?|sprinkleurs?|ria|robinets? d incendie armes?|colonnes? seches?)\b/, "Extinction"],
  ["Sécurité incendie", /\bdesenfumage\b/, "Désenfumage"],
  ["Architecture", /\b(?:archi|architecture|architectura(?:l|ux|le|les))\b/],
  ["VRD", /\b(?:vrd|voirie|assainissement|reseaux divers)\b/],
  ["Structure", /\b(?:structures?|coffrages?|ferraillages?|beton arme|charpentes?)\b/],
];

function specialties(matches: Rule[]) {
  const labels = [...new Set(matches.flatMap(([, , label]) => label ? [label] : []))];
  return labels.length ? { specialties: labels } : {};
}

const VIEWS: [TakeoffPageType, RegExp][] = [
  ["schema", /\b(?:schemas?|synoptiques?)\b/],
  ["coupe", /\bcoupes?\b(?! (?:feu|circuits?)\b)/],
  ["detail", /\bdetails?\b/],
  ["facade", /\bfacades?\b/],
  ["piece_ecrite", /\b(?:notices?|nomenclatures?|cctp|dpgf|notes? de calcul|listes? des plans)\b/],
];

function read(raw: string) {
  // A consultant credit in a title block describes the team, not the view.
  const words = raw.replace(/\b(?:bet|bureau d etudes?) (?:facades?|structures?|vrd|c ?v ?c|electricite|plomberie|fluides|s ?s ?i|securite incendie)\b/g, " ");
  const matches = TRADES.filter(([, pattern]) => pattern.test(words));
  const trades = [...new Set(matches.map(([label]) => label))];
  const views = VIEWS.filter(([, pattern]) => pattern.test(words));
  const plan = /\b(?:plans?|implantation)\b/.test(words);
  const roof = /\btoitures?\b/.test(words);
  const site = /\b(?:plans? de masse|implantation)\b/.test(words);
  const network = /\b(?:reseaux?|tuyauteries?|canalisations?|gaines?)\b/.test(words)
    || ((plan || roof) && trades.some((trade) => trade !== "Architecture" && trade !== "Structure"));

  // An explicit drawing title outweighs a reference to a section or detail elsewhere.
  const networkTitle = /\bplans? (?:de |des )?(?:reseaux?|hydrauliques?|aerauliques?)\b/.test(words);
  const levelPlan = /\bplans? (?:de )?niveaux?\b/.test(words);
  // A network drawn on a roof or site plan remains a network for takeoff.
  let type: TakeoffPageType | null = networkTitle ? "reseau" : views[0]?.[0] ?? null;
  if (!type) {
    if (network) type = "reseau";
    else if (roof) type = "toiture";
    else if (site) type = "masse";
    else if (levelPlan || (plan && trades.includes("Architecture"))) type = "architecture";
  }
  const mixed = (levelPlan && !networkTitle) || views.length > 1 || (views.length > 0 && plan) || (roof && site)
    || /\b(?:mixtes?|synthese|vues multiples|tce|multi lots)\b/.test(words);
  return { type, trades, matches, mixed, found: type !== null || trades.length > 0 };
}

const TITLE_LIMIT = 2_000;
const TEXT_LIMIT = 12_000;

/** Local hints for browsing only. Never decides which sheets to keep or exclude. */
export function classifyLocalSheet(input: {
  fileName: string;
  pageCount: number;
  titleBlock?: string | null;
  text?: string | null;
  incomplete?: boolean;
}): LocalSheetSuggestion {
  const title = read(foldWords(input.titleBlock?.slice(0, TITLE_LIMIT) ?? ""));
  const words = foldWords(input.text?.slice(0, TEXT_LIMIT) ?? "");
  const body = read(words);
  // A bundle's name never describes an individual page reliably.
  const file = input.pageCount === 1 ? read(foldWords(input.fileName.slice(0, 512))) : null;
  if (!title.found && !body.found) {
    return {
      type: file?.type ?? null,
      trades: file?.trades ?? [],
      ...specialties(file?.matches ?? []),
      basis: file?.found ? "filename" : "none",
      uncertain: true,
    };
  }

  const type = title.type ?? body.type;
  // A mention in the legend of a network (or a consultant's trade on a façade)
  // is weaker than an explicit lot in the title. Conflicts still require review.
  const signals = [...new Set([...title.trades, ...body.trades])];
  const view = title.type === "masse" || title.type === "toiture" || title.type === "facade";
  const explicit = view || (title.type === "reseau" && title.trades.length > 0);
  const trades = explicit ? title.trades : signals;
  // Body evidence may refine a generic trade in the title, never replace an explicit specialty.
  const details = body.matches.filter(([trade, , specialty]) => specialty && trades.includes(trade)
    && !title.matches.some(([name, , label]) => name === trade && label));
  const selected = [...title.matches, ...details];
  const conflictingDetail = (reference: Rule[], matches: Rule[]) => matches.some(([trade, , label]) => label
    && reference.some(([name, , specialty]) => trade === name && specialty)
    && !reference.some(([, , specialty]) => specialty === label));
  const partial = input.incomplete || (input.titleBlock?.length ?? 0) > TITLE_LIMIT || (input.text?.length ?? 0) > TEXT_LIMIT;
  const conflict = conflictingDetail(title.matches, body.matches) || (body.type !== null && body.type !== type)
    || (file !== null && (file.mixed || conflictingDetail(selected, file.matches)
      || (file.type !== null && file.type !== type) || file.trades.some((trade) => !trades.includes(trade))));
  const reviewReason = conflict ? "Indices contradictoires" : signals.length > trades.length ? "Autres lots dans le texte"
    : signals.length > 1 ? "Plusieurs lots repérés"
    : partial ? "Lecture partielle" : title.mixed || body.mixed ? "Vue ambiguë" : undefined;
  const uncertain = !words || !type || trades.length !== 1 || !!reviewReason;
  return { type, trades, basis: title.found ? "title" : "text", uncertain,
    ...specialties(selected), ...(reviewReason && { reviewReason }) };
}
