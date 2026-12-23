// Network and material vocabulary of the takeoff (TI-659): generic trade codes and labels found in any French
// plumbing or HVAC estimate, never a client, project or quantity. The aliases are the spellings a devis or a plan
// may print. Adding a code is a reviewed code change.

export type KeyInfo = { label: string; aliases: readonly string[] };

export const NETWORK_CODES = [
  "EF", "EFA", "ECS", "RECS", "EU", "EV", "EUV", "EUG", "EUH", "EUR", "EP", "CS", "COND", "VP", "GAZ", "RIA", "SPK",
  "CHW", "CHW-S", "CHW-R", "HW", "HW-S", "HW-R", "GLY", "GLY-S", "GLY-R",
  "HRC", "HRC-S", "HRC-R", "CW", "CW-S", "CW-R",
  "AN", "AS", "AR", "AEX", "AREJ", "VMC", "EXD", "AND",
] as const;
export type NetworkCode = (typeof NETWORK_CODES)[number];

/**
 * The air-duct networks (lot 1 of the air ducts, docs/metier/regles-metre.md « Gaines d’air »): the vector reading
 * measures their ducts at the axis, as evidence only. No designation of a poste names them yet (their aliases are their
 * codes alone), and they are never matched to a poste nor sent to an estimate (lot 2).
 */
export const AIR_NETWORK_CODES = ["AN", "AS", "AR", "AEX", "AREJ", "VMC", "EXD", "AND"] as const satisfies readonly NetworkCode[];
export type AirNetworkCode = (typeof AIR_NETWORK_CODES)[number];
const AIR = new Set<string>(AIR_NETWORK_CODES);
export function isAirNetwork(network: string | null | undefined): network is AirNetworkCode {
  return network != null && AIR.has(network);
}
export type PipeNetworkCode = Exclude<NetworkCode, AirNetworkCode>;
/**
 * The networks of pipes, every code but the air ducts: the only ones the models are asked about and the only ones a
 * designation (a DPGF line, a poste, a vector line's text) is read as naming, so that adding the air codes changed
 * neither a prompt nor the reading of a designation.
 */
export const PIPE_NETWORK_CODES = NETWORK_CODES.filter((code): code is PipeNetworkCode => !isAirNetwork(code));

export const NETWORKS: Record<NetworkCode, KeyInfo> = {
  EF: { label: "Eau froide", aliases: ["EF", "eau froide"] },
  EFA: { label: "Eau froide adoucie", aliases: ["EFA", "eau adoucie"] },
  ECS: { label: "Eau chaude sanitaire", aliases: ["ECS", "eau chaude sanitaire"] },
  // « BECS » is left to the ballon organ: plumbing legends print it for « ballon ECS ».
  RECS: { label: "Retour (bouclage) d'eau chaude sanitaire", aliases: ["RECS", "ECS-R", "bouclage ECS"] },
  EU: { label: "Eaux usées", aliases: ["EU", "eaux usees"] },
  EV: { label: "Eaux vannes", aliases: ["EV", "eaux vannes"] },
  EUV: { label: "Eaux usées et eaux vannes confondues", aliases: ["EU/EV", "EU-EV", "EUEV", "EV/EU"] },
  EUG: { label: "Eaux usées grasses", aliases: ["EUG", "eaux grasses"] },
  EUH: { label: "Eaux usées hydrocarbures", aliases: ["EUH", "eaux usees hydrocarbures", "eaux hydrocarburees"] },
  // What a lifting pump sends up, priced apart from a gravity drain: pressure pipe, often steel. A letter more says which
  // waste (« EUR-G » grease, « EURH » hydrocarbons): a sub-network (vocabulary.ts networkOfHead).
  EUR: { label: "Eaux usées relevées (refoulement)", aliases: ["EUR", "EUR-G", "EURG", "EURH", "eaux usees relevees", "refoulement eaux usees"] },
  EP: { label: "Eaux pluviales", aliases: ["EP", "eaux pluviales"] },
  CS: { label: "Colonne sèche", aliases: ["CS", "colonne seche", "colonnes seches"] },
  COND: { label: "Condensats", aliases: ["COND", "condensats"] },
  VP: { label: "Ventilation primaire", aliases: ["VP", "ventilation primaire"] },
  GAZ: { label: "Gaz", aliases: ["GAZ", "gaz"] },
  RIA: { label: "Robinets d'incendie armés", aliases: ["RIA", "incendie"] },
  SPK: { label: "Sprinkler", aliases: ["SPK", "sprinkler"] },
  CHW: { label: "Eau glacée, départ et retour confondus", aliases: ["CHW", "EG", "eau glacee"] },
  "CHW-S": { label: "Eau glacée départ", aliases: ["CHW-S", "CHWS", "EG-D", "EG-A", "EGA", "EGD"] },
  "CHW-R": { label: "Eau glacée retour", aliases: ["CHW-R", "CHWR", "EG-R", "EGR"] },
  HW: { label: "Eau chaude de chauffage, départ et retour confondus", aliases: ["HW", "EC", "eau chaude chauffage"] },
  "HW-S": { label: "Eau chaude de chauffage départ", aliases: ["HW-S", "HWS", "EC-D", "EC-A", "ECA", "ECD"] },
  "HW-R": { label: "Eau chaude de chauffage retour", aliases: ["HW-R", "HWR", "EC-R", "ECR"] },
  GLY: { label: "Eau glycolée, départ et retour confondus", aliases: ["GLY", "eau glycolee"] },
  "GLY-S": { label: "Eau glycolée départ", aliases: ["GLY-S", "GLYS", "GLY-D"] },
  "GLY-R": { label: "Eau glycolée retour", aliases: ["GLY-R", "GLYR"] },
  HRC: { label: "Récupération de chaleur, départ et retour confondus", aliases: ["HRC", "recuperation"] },
  "HRC-S": { label: "Récupération de chaleur départ", aliases: ["HRC-S", "HRCS"] },
  "HRC-R": { label: "Récupération de chaleur retour", aliases: ["HRC-R", "HRCR"] },
  CW: { label: "Eau de condensation (tour, dry), départ et retour confondus", aliases: ["CW", "eau de condensation"] },
  "CW-S": { label: "Eau de condensation départ", aliases: ["CW-S", "CWS"] },
  "CW-R": { label: "Eau de condensation retour", aliases: ["CW-R", "CWR"] },
  AN: { label: "Air neuf", aliases: ["AN"] },
  AS: { label: "Air soufflé", aliases: ["AS"] },
  AR: { label: "Air repris", aliases: ["AR"] },
  AEX: { label: "Air extrait", aliases: ["AEX"] },
  AREJ: { label: "Air rejeté", aliases: ["AREJ"] },
  VMC: { label: "Ventilation mécanique contrôlée", aliases: ["VMC"] },
  EXD: { label: "Extraction de désenfumage", aliases: ["EXD"] },
  AND: { label: "Amenée d'air de désenfumage", aliases: ["AND"] },
};
// « EUR » is also the currency of a price: after an amount or a word of price (« 120 EUR HT », « 12,50 (EUR) », « Prix
// unitaire (EUR) »), or before « / », « HT » or « TTC » (« EUR/ml »). A diameter is no amount (« DN 50 EUR »), nor
// « montant » a word of price: a riser has the same name.
const PRICE_BEFORE = String.raw`(?:(?<!(?:DN|PN|[Øø⌀∅])\s*\d*)\d|\d[.,]\d{2}\s*\(|€\s*\(?|(?<!\p{L})(?:[Pp]rix|PRIX|P\.?U\.?|[Cc]o[ûu]t|CO[ÛU]T|[Tt]arif|TARIF)(?!\p{L})[^\d:;,]{0,16}|(?<!\p{L})(?:[Ee]n|EN)\s)\s*`;
const PRICE_AFTER = String.raw`\s*(?:/|(?:HT|TTC)(?!\p{L}))`;
const PRICE = new RegExp(`(?<=${PRICE_BEFORE})(?:EUR|[Ee]ur)(?![\\p{L}\\p{N}-])|(?<![\\p{L}\\p{N}])EUR(?=${PRICE_AFTER})`, "gu");
/** A text without the « EUR » of its prices, each letter in its place. */
export const withoutCurrency = (text: string) => (/eur/iu.test(text) ? text.replace(PRICE, "   ") : text);

/**
 * How a designation is searched for an alias, `body` being its spelling as an expression: a word of its own, in capitals up
 * to two letters (« EP » is not « ép ») and for « EUR », never the currency of a price.
 */
export function aliasPattern(alias: string, body: string) {
  const word = `(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`;
  if (alias === "EUR") return new RegExp(`(?<!${PRICE_BEFORE})${word}(?!${PRICE_AFTER})`, "gu");
  return new RegExp(word, alias.replace(/[^A-Za-z]/g, "").length <= 2 ? "gu" : "giu");
}

/** NETWORKS without the air ducts (PIPE_NETWORK_CODES). */
export const PIPE_NETWORKS = Object.fromEntries(PIPE_NETWORK_CODES.map((code) => [code, NETWORKS[code]])) as Record<PipeNetworkCode, KeyInfo>;

export const MATERIAL_CODES = [
  "cuivre", "inox", "inox-304l", "inox-316l", "multicouche", "per", "pvc", "pvc-pression",
  "pehd", "pp", "fonte", "acier", "acier-noir", "acier-galvanise", "calorifuge", "cordon-chauffant",
] as const;
export type MaterialCode = (typeof MATERIAL_CODES)[number];

export const MATERIALS: Record<MaterialCode, KeyInfo> = {
  cuivre: { label: "Cuivre", aliases: ["cuivre", "Cu"] },
  inox: { label: "Acier inoxydable, nuance non précisée", aliases: ["inox", "acier inoxydable"] },
  "inox-304l": { label: "Inox 304L (1.4307)", aliases: ["inox 304L", "304L", "1.4307"] },
  "inox-316l": { label: "Inox 316L (1.4404)", aliases: ["inox 316L", "316L", "1.4404"] },
  multicouche: { label: "Multicouche (PE-X/Al/PE-X)", aliases: ["multicouche", "PER-Al", "PEX-AL-PEX"] },
  per: { label: "Polyéthylène réticulé (PER, PE-X)", aliases: ["PER", "PEX", "PE-X"] },
  pvc: { label: "PVC évacuation", aliases: ["PVC", "PVC evacuation"] },
  "pvc-pression": { label: "PVC pression", aliases: ["PVC pression", "PVC PN"] },
  pehd: { label: "Polyéthylène haute densité", aliases: ["PEHD", "PE", "PE100"] },
  pp: { label: "Polypropylène", aliases: ["PP", "PPR", "PP-R"] },
  fonte: { label: "Fonte d'évacuation (SMU)", aliases: ["fonte", "fonte SMU", "SMU"] },
  acier: { label: "Acier, finition non précisée", aliases: ["acier"] },
  "acier-noir": { label: "Acier noir", aliases: ["acier noir", "tube noir"] },
  "acier-galvanise": { label: "Acier galvanisé", aliases: ["acier galvanise", "galva"] },
  calorifuge: { label: "Calorifuge (longueur isolée le long d'un réseau)", aliases: ["calorifuge", "calo", "isolation"] },
  "cordon-chauffant": {
    label: "Cordon chauffant (longueur tracée le long d'un réseau)",
    aliases: ["cordon chauffant", "ruban chauffant", "tracage electrique"],
  },
};
