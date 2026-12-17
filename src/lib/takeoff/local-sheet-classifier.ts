import type { TakeoffPageType } from "@/lib/takeoff/page-triage";
import { foldWords } from "@/lib/text/fold";

export type LocalSheetSuggestion = {
  type: TakeoffPageType | null;
  trades: string[];
  uncertain: boolean;
  basis: "title" | "text" | "filename" | "none";
};

// Match complete words. A room label (WC, sanitaires) or a lone EU/EP is not a trade.
const TRADES: [string, RegExp][] = [
  ["Plomberie", /\b(?:plomberie|plb|eau chaude sanitaire|eau froide|eaux (?:usees|vannes|pluviales)|aep|ecs|efs|recs|(?:eu|ev|ep|ef|descentes?|reseaux?|evacuations?) (?:eu|ev|ep|ef))\b/],
  ["CVC", /\b(?:c ?v ?c|chauffage|ventilation|climatisation|aeraulique|vmc|eau glacee|soufflage|cta)\b/],
  ["Électricité", /\b(?:elec|electricite|electriques?|cfo|cfa|courants? (?:forts?|faibles?)|eclairage|chemins? de cables?)\b/],
  ["Architecture", /\b(?:archi|architecture|architectura(?:l|ux|le|les))\b/],
  ["VRD", /\b(?:vrd|voirie|assainissement|reseaux divers)\b/],
  ["Structure", /\b(?:structures?|coffrages?|ferraillages?|beton arme|charpentes?)\b/],
];

const VIEWS: [TakeoffPageType, RegExp][] = [
  ["schema", /\b(?:schemas?|synoptiques?)\b/],
  ["coupe", /\bcoupes?\b(?! (?:feu|circuits?)\b)/],
  ["detail", /\bdetails?\b/],
  ["facade", /\bfacades?\b/],
  ["piece_ecrite", /\b(?:notices?|nomenclatures?|cctp|dpgf|notes? de calcul|listes? des plans)\b/],
];

function read(raw: string) {
  // A consultant credit in a title block describes the team, not the view.
  const words = raw.replace(/\b(?:bet|bureau d etudes?) (?:facades?|structures?|vrd|cvc|electricite|plomberie|fluides)\b/g, " ");
  const trades = TRADES.filter(([, pattern]) => pattern.test(words)).map(([label]) => label);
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
  return { type, trades, mixed, found: type !== null || trades.length > 0 };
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
      basis: file?.found ? "filename" : "none",
      uncertain: true,
    };
  }

  const type = title.type ?? body.type;
  // A mention in the legend of a network (or a consultant's trade on a façade)
  // is weaker than an explicit lot in the title. Conflicts still require review.
  const signals = [...new Set([...title.trades, ...body.trades])];
  const view = title.type === "masse" || title.type === "toiture" || title.type === "facade";
  const trades = view || (title.type === "reseau" && title.trades.length) ? title.trades : signals;
  const uncertain = !words || !type || trades.length !== 1 || signals.length !== 1 || !!input.incomplete
    || (input.titleBlock?.length ?? 0) > TITLE_LIMIT || (input.text?.length ?? 0) > TEXT_LIMIT
    || title.mixed || body.mixed || (body.type !== null && body.type !== type)
    || (file !== null && (file.mixed || (file.type !== null && file.type !== type)
      || file.trades.some((trade) => !trades.includes(trade))));
  return { type, trades, basis: title.found ? "title" : "text", uncertain };
}
