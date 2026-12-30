import { aliasPattern, MATERIALS, PIPE_NETWORKS, withoutCurrency, type AirNetworkCode, type KeyInfo, type MaterialCode, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { stripAccents } from "@/lib/text/fold";
import { pipeStatus, SAYS_NOTHING, saysStatus, withoutAnyStatus, withoutStatus } from "@/lib/takeoff/vectors/pipe-status";

// Classes and generic keywords of the vector reading (TI-662 step 3). Only
// trade codes found in any French plumbing or HVAC drawing are written here,
// never a company prefix nor a real layer name: a document-specific mapping
// belongs to the private dataset (truth/groups/<id>.json), never to Git.
// - A layer name is cut on « _ », spaces, « - » and « / »; each segment is
//   compared, accents and case removed, with the tokens below. A code inside a
//   longer segment never matches (EV is not in « EVIER »).
// - A network with supply and return (CHW, HW, GLY, HRC, CW) takes « -S » or
//   « -R » from a direction segment (S, A, D, ALLER, DEPART, SUPPLY; R, RETOUR,
//   RETURN). EU with EV is EUV. Two other networks: no class (« à revoir »).
// - A text or dimension layer is « texte » or « cotation » even when it names a
//   network (its strokes are leaders and frames, never pipes); then networks;
//   then walls and partitions; then the background (« fond »).
// - A sub-network is never a list here: it is the plan's own text, the head of
//   a pipe label as printed (networkOfHead, subNetworkOfLabel).

export const OTHER_CLASSES = ["mur", "cloison", "fond", "cotation", "texte", "autre"] as const;
export type OtherClass = (typeof OTHER_CLASSES)[number];
export type VectorClass = NetworkCode | OtherClass;

const NETWORK_TOKENS: Record<string, NetworkCode> = {
  EF: "EF", EFS: "EF", EFSG: "EF", EFAR: "EF", EFF: "EF", AEP: "EF", EFA: "EFA",
  ECS: "ECS", RECS: "RECS", EU: "EU", EV: "EV", EUV: "EUV", EUEV: "EUV", EUG: "EUG", EUH: "EUH", EUR: "EUR", EURG: "EUR", EURH: "EUR",
  EP: "EP", EPR: "EP", EPL: "EP", CS: "CS", COND: "COND", VP: "VP", GAZ: "GAZ", RIA: "RIA", SPK: "SPK",
  CHW: "CHW", EG: "CHW", EGVC: "CHW", CHWS: "CHW-S", CHWR: "CHW-R", EGA: "CHW-S", EGD: "CHW-S", EGR: "CHW-R",
  HW: "HW", EC: "HW", ECVC: "HW", HWS: "HW-S", HWR: "HW-R", ECA: "HW-S", ECD: "HW-S", ECR: "HW-R",
  CHF: "HW", CHAUF: "HW", CHAUFF: "HW",
  GLY: "GLY", GLYS: "GLY-S", GLYR: "GLY-R", HRC: "HRC", HRCS: "HRC-S", HRCR: "HRC-R", CW: "CW", CWS: "CW-S", CWR: "CW-R",
};

/** Codes naming a part of their network, whose own letters are its sub-network: « EURH », as « EUR-G » (networkOfHead). */
const PART_CODES = new Set(["EURG", "EURH"]);

/**
 * Codes that name another network at another design office: « REC » is the return of the hot water, or recovered or recycled
 * water. A label alone never names their network: its fluid is the code itself until the page bears it out (page-codes.ts).
 */
export const PAGE_CODES: Readonly<Record<string, NetworkCode>> = { REC: "RECS" };

const DIRECTED: Partial<Record<NetworkCode, { supply: NetworkCode; return: NetworkCode }>> = {
  CHW: { supply: "CHW-S", return: "CHW-R" }, HW: { supply: "HW-S", return: "HW-R" }, GLY: { supply: "GLY-S", return: "GLY-R" },
  HRC: { supply: "HRC-S", return: "HRC-R" }, CW: { supply: "CW-S", return: "CW-R" },
};
const SUPPLY = new Set(["S", "A", "D", "ALLER", "DEPART", "SUPPLY"]);
const RETURN = new Set(["R", "RETOUR", "RETURN"]);

const OTHER_TOKENS: Record<string, OtherClass> = {
  TEXTE: "texte", TEXTES: "texte", TEXT: "texte", TEXTS: "texte", TEXTOS: "texte",
  COTE: "cotation", COTES: "cotation", COTATION: "cotation", COTATIONS: "cotation", DIM: "cotation", DIMENSION: "cotation", DIMENSIONS: "cotation",
  MUR: "mur", MURS: "mur", WALL: "mur", WALLS: "mur", CLOISON: "cloison", CLOISONS: "cloison", PARTITION: "cloison", PARTITIONS: "cloison",
  XREF: "fond", FOND: "fond",
};
const OTHER_PRIORITY: OtherClass[] = ["texte", "cotation", "mur", "cloison", "fond"];

export function normalizeToken(segment: string) {
  return segment.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
}

/** Whether a token (any case, accents ignored) is a network code of the vocabulary (« eu », « EUG », « ECS »). */
export function isNetworkToken(token: string) {
  return Object.hasOwn(NETWORK_TOKENS, normalizeToken(token));
}

/** Segments of a layer name (TI-662: « _ », spaces, « - », « / »). */
export function layerSegments(name: string) {
  // A level (R+1, R-1, RDC, SS2) is no segment: its « R » would read as a return.
  // Nor is the « à » of « à neuf », which would read as a supply.
  return name.replace(/(?:^|(?<=[_\s/]))(?:R[+-]\d{1,2}|RDC|SS\d{1,2})(?=$|[_\s/-])|(?<=[_\s/-])[AÀ](?= +NEU(?:F|VE)S?(?:$|[_\s/-]))/gi, " ")
    .split(/[_\s\-/]+/).map(normalizeToken).filter((segment) => segment.length > 0);
}

/** The network named by a list of segments, with its direction, or null (none or two networks). */
export function networkOfSegments(segments: readonly string[]): NetworkCode | null {
  const found = new Set<NetworkCode>();
  for (const segment of segments) {
    const code = NETWORK_TOKENS[segment];
    if (code) found.add(code);
  }
  if (found.has("EU") && found.has("EV")) {
    found.delete("EU");
    found.delete("EV");
    found.add("EUV");
  }
  if (found.size !== 1) return null;
  const [network] = found;
  const directed = DIRECTED[network];
  if (!directed) return network;
  const supply = segments.some((segment) => SUPPLY.has(segment));
  const back = segments.some((segment) => RETURN.has(segment));
  return supply === back ? network : supply ? directed.supply : directed.return;
}

/** The class a layer name gives by keyword, or null (« à revoir »). */
export function classOfLayerName(name: string): VectorClass | null {
  const segments = layerSegments(name);
  const others = new Set(segments.map((segment) => OTHER_TOKENS[segment]).filter((value): value is OtherClass => value !== undefined));
  if (others.has("texte")) return "texte";
  if (others.has("cotation")) return "cotation";
  // « CHF » and « CHAUF » are read as the word « chauffage »: on the layer of the radiators or of a wall they name no pipe.
  const noPipe = others.size > 0 || drawsNoPipe(nameWords(segments.join(" ")).join(" "));
  // Beside another network or an air duct they are the trade (« CHAUF_COND », « CHAUF_VMC »), as « PLB » is.
  const network = networkOfSegments(segments.filter((segment) => !HEATING_CODES.has(segment)));
  if (network) return network;
  if (others.size === 0) {
    const air = airNetworkOfLayerSegments(segments);
    const named = air === "unsure" ? null : air ?? (noPipe ? null : networkOfSegments(segments)) ?? networkOfLayerWords(name);
    if (named) return named;
  }
  return OTHER_PRIORITY.find((candidate) => others.has(candidate)) ?? null;
}

// Air ducts (lot 1, docs/metier/regles-metre.md « Gaines d’air »): read on a layer, a legend or a label only where no
// pipe network is (NETWORK_TOKENS are never extended), so that every pipe reading stays as it was. « ARJ » and « AX »
// are spellings of AREJ and AEX.
const AIR_NETWORK_TOKENS: Readonly<Record<string, AirNetworkCode>> = {
  AN: "AN", AS: "AS", AR: "AR", ARJ: "AREJ", AREJ: "AREJ", AEX: "AEX", AX: "AEX", VMC: "VMC", EXD: "EXD", AND: "AND",
};
// On a layer, the codes of three letters or more name an air duct on their own (« VMC », « M_AEX »); the shorter ones
// (« AS », « AN », « AR », « AX ») and the words of a duct's use only beside a word of the air trade (« CVC_GAINE_AS »,
// « GAINES_SOUFFLAGE »): « AS » or « REPRISE » alone may mean anything. « CVC » is the trade of the heating too: beside a
// word of pipes it says nothing of air (« CVC_CHAUFFAGE_REPRISE » is a heating pipe reworked).
const AIR_LAYER_CODES = new Set(["AREJ", "ARJ", "AEX", "VMC", "EXD"]);
const AIR_LAYER_WORDS: Readonly<Record<string, AirNetworkCode>> = {
  SOUFFLAGE: "AS", SOUFFLE: "AS", REPRISE: "AR", REPRIS: "AR", EXTRACTION: "AEX", EXTRAIT: "AEX", REJET: "AREJ", REJETE: "AREJ",
};
/** Those a plumber says of a pipe as well: what is reworked, where a drain goes, a part of a plan. */
const AIR_OR_PIPE_WORDS = new Set(["REPRISE", "REPRIS", "REJET", "REJETE", "EXTRAIT"]);
const AIR_ONLY_WORDS = new Set(["GAINE", "GAINES", "AIR", "AERAULIQUE", "AERAULIQUES", "VENT", "VENTIL", "VENTILATION"]);
const AIR_TRADE_WORDS = new Set([...AIR_ONLY_WORDS, "CVC"]);
/** What only sounds like air: compressed air has pipes, and a shaft holds them (the « ventilation primaire » is a network, FULL_NAMES). */
const NO_AIR = /\bAIR COMPRIME\b|\bGAINES? (?:TECH\w*|PALIERES?|MONTANTES?|DE SERVICE)\b/g;
/** The trades whose layers hold pipes and no air; and what is a pipe, or only runs in one, besides the networks: steel, a « collecteur » or a « départ » may be a duct's. */
const PLUMBING_TOKENS = new Set(["PLB", "PLO", "CVP", "VRD", "PLOMBERIE"]);
const PIPED = /\b(?:EAUX?|TUYAU\w*|TUBES?|CANALISATIONS?|HYDRAULIQUES?|FRIGO\w*|AIR COMPRIME|CUIVRE|MULTICOUCHE|RADIATEURS?|PLANCHERS? CHAUFFANTS?)\b/;

/** What a layer's words say of pipes beside a word of air: « fluid » when they name one, « trade » when they only name the plumber's. */
function pipesNamed(segments: readonly string[]): "fluid" | "trade" | null {
  const words = segments.join(" ");
  if (PIPED.test(words) || isHeatingLayer(segments) || networksNamedAnywhere(words).length > 0) return "fluid";
  return segments.some((segment) => PLUMBING_TOKENS.has(segment)) ? "trade" : null;
}

/**
 * The air network a layer's segments name (AIR_LAYER_CODES, or a code or word beside AIR_TRADE_WORDS), or null (none, two, or
 * words said of its pipes). « Neuf » is fresh air after « air », or alone beside a duct; elsewhere it is new work (« CVC_NEUF »,
 * « CVC_SOUFFLAGE_NEUF »). « unsure »: the heating beside a word of air that no duct bears out (« CVC_CHAUFFAGE_SOUFFLAGE »)
 * names neither, nor does another network beside a duct's code (« CONDENSATS VMC »).
 */
function airNetworkOfLayerSegments(segments: readonly string[]): AirNetworkCode | "unsure" | null {
  const words = segments.join(" "), pipes = pipesNamed(segments), named = networksNamedInFull(words);
  const air = words.replace(FULL_NAMES, " ").replace(NO_AIR, " ").split(" ").some((word) => AIR_ONLY_WORDS.has(word));
  const said = (word: string) => air || (segments.includes("CVC") && pipes !== "fluid" && !(pipes === "trade" && AIR_OR_PIPE_WORDS.has(word)));
  const found = new Set<AirNetworkCode>(/\bAIR NEUF\b/.test(words) ? ["AN"] : []);
  for (const segment of segments) {
    if (AIR_LAYER_CODES.has(segment) || (AIR_NETWORK_TOKENS[segment] && said(segment))) found.add(AIR_NETWORK_TOKENS[segment]);
    else if (AIR_LAYER_WORDS[segment] && said(segment)) found.add(AIR_LAYER_WORDS[segment]);
  }
  if (found.size > 0) return named.some((network) => network !== "HW") ? "unsure" : found.size === 1 ? [...found][0] : null;
  if (air && pipes === null && segments.includes("NEUF")) return "AN";
  const heated = isHeatingLayer(segments) || networksNamedAnywhere(words).includes("HW"), both = segments.includes("CVC");
  return heated && segments.some((segment) => (AIR_LAYER_WORDS[segment] && !AIR_OR_PIPE_WORDS.has(segment)) || (both && (AIR_LAYER_WORDS[segment] || AIR_NETWORK_TOKENS[segment]))) ? "unsure" : null;
}

/** Whether the words of air on a layer (its own name) may be said of its pipes: it is a duct's for nobody but a member. */
export function airMayBePipes(own: string) {
  const pipes = pipesNamed(layerSegments(own));
  return pipes === "fluid" || (pipes === "trade" && !/\b(?:SOUFFL\w*|EXTRACTION|VMC|AIR(?! COMPR))\b/.test(own));
}

// Joinery and openings (doors, windows): no class of their own (the persisted
// classes are a closed list), but their strokes close the rooms that walls
// leave open at a doorway or a window (surfaces.ts, fill.ts).
const OPENING_TOKENS = new Set(["MENUISERIE", "MENUISERIES", "PORTE", "PORTES", "DOOR", "DOORS", "FENETRE", "FENETRES", "WINDOW", "WINDOWS"]);

/** Whether a layer name names joinery or openings (« FICTIF_MENUISERIES », « Portes »): a barrier of the room fill, never a class. */
export function isOpeningLayerName(name: string) {
  return layerSegments(name).some((segment) => OPENING_TOKENS.has(segment));
}

// Layers that never hold a pipe (TI-704, Decisions candidates only: they keep no class, « à revoir »): a frame or
// title block, and the architecture's furniture, tiling and joinery (isOpeningLayerName).
const FRAME_LAYER_TOKENS = new Set(["CARTOUCHE", "CARTOUCHES", "CADRE", "CADRES", "FRAME", "FRAMES", "TITLEBLOCK", "BORDER", "BORDERS"]);
const ARCHITECTURE_LAYER_TOKENS = new Set(["MOBILIER", "FURNITURE", "CALEPINAGE", "ARCHI", "ARCHITECTURE"]);

/** Whether a layer name names a frame or title block (« FICTIF_CARTOUCHE ») or the architecture's furniture or joinery. */
export function nonNetworkLayerKind(name: string): "frame" | "architecture" | null {
  const segments = layerSegments(name);
  if (segments.some((segment) => FRAME_LAYER_TOKENS.has(segment))) return "frame";
  if (segments.some((segment) => ARCHITECTURE_LAYER_TOKENS.has(segment)) || isOpeningLayerName(name)) return "architecture";
  return null;
}

/** What else names a layer without any pipe, on its own: title, openings, furniture, walls, structure and its spans, dimensions, electricity, air ducts. */
const NO_PIPE_LAYER_TOKENS = new Set(["TITRE", "TITRES", "TITLE", "TTLB", "LOGO", "LOGOS", "FOLIO", "FOLIOS",
  "VITRAGE", "VITRAGES", "HUISSERIE", "HUISSERIES", "GLAZ", "GLAZING", "MEUBLE", "MEUBLES", "AGENCEMENT", "FURN", "VOILE", "VOILES", "DOUBLAGE", "DOUBLAGES",
  "PORTEE", "PORTEES", "SPAN", "SPANS", "POTEAU", "POTEAUX", "POUTRE", "POUTRES", "COLS", "BEAM", "BEAMS", "ESCALIER", "ESCALIERS", "STAIR", "STAIRS", "STRS", "HRAL",
  "TRAME", "TRAMES", "GRID", "GRIDS", "DIMS",
  "ELEC", "ELECTRICITE", "ELECTRIQUE", "ELECTRIQUES", "ELECTRICAL", "CFO", "CFA", "LUMINAIRE", "LUMINAIRES", "ECLAIRAGE", "LIGHTING", "LITE", "SSI", "VDI",
  "GAINE", "GAINES", "DUCT", "DUCTS", "SOUFFLAGE", "DESENFUMAGE", "DIFFUSEUR", "DIFFUSEURS"]);
/** An air unit's box; a word beside it may be the water circuit that feeds it (« CIRCUIT CTA »). */
const AIR_UNIT_TOKENS = new Set(["CTA", "UTA", "AHU", "CAISSON", "CAISSONS"]);
/** The trades that hold pipes and other works alike: they say nothing of the layer. */
const TRADE_TOKENS = new Set(["CVC", "CVP", "PLB", "PLO", "VRD", "HVAC", "CLI", "CLIM", "CLIMATISATION"]);
/** Those whose « reprise » or « rejet » is of air; it may be a pipe's in PLUMBING_TOKENS. */
const AIR_SIDE_TOKENS = new Set(["CLI", "CLIM", "CLIMATISATION", "HVAC"]);
/** What speaks of a pipe beside a wall, a post or a duct, in French or in English, and is no word of PIPE_WORDS; and the shafts, where pipes run too. */
const MAY_HOLD_PIPE = /\b(?:DEPARTS?|CHAUFFANTE?S?|INCENDIE|SPRINKL\w*|EVACS?|VIDANGES?|SURVERSES?|TROP PLEIN|ARROSAGE|NOURRICES?|FOURREAUX?|MONTEES?|GAINES? (?:TECH\w*|PALIERES?|MONTANTES?|DE SERVICE)|PIPEWORK|PIPING|HEATING|WATER|DRAIN\w*|WASTE|RISERS?|STACKS?|SVP)\b/;

/**
 * Whether a layer's own name (ownLayer) is enough to say that no pipe is drawn on it, as French and English offices write
 * it: a pen of such a layer is not worth asking a paid reader about (sheet-look). A word that can speak of a pipe or of a
 * shaft keeps the layer asked, and « neuf » says nothing: it is said of a pipe to lay as of fresh air. It classes nothing:
 * the member is asked as before.
 */
export function layerHoldsNoPipe(name: string): boolean {
  const own = ownLayer(name), words = layerSegments(own), named = classOfLayerName(own);
  const mayHoldPipe = (word: string) => !TRADE_TOKENS.has(word) && AIR_NETWORK_TOKENS[word] === undefined && !NO_PIPE_LAYER_TOKENS.has(word) && ofPipe(word);
  if (MAY_HOLD_PIPE.test(own) || pipesNamed(words) === "fluid" || words.some(mayHoldPipe) || (named !== null && Object.hasOwn(PIPE_NETWORKS, named))) return false;
  // A plumber's « gaine » is a shaft or a sleeve as often as a duct.
  if (words.some((word) => PLUMBING_TOKENS.has(word)) && words.some((word) => /^(?:GAINE|DUCT)S?$/.test(word))) return false;
  const air = words.some((word) => AIR_TRADE_WORDS.has(word) || AIR_SIDE_TOKENS.has(word)) && !airMayBePipes(own);
  return nonNetworkLayerKind(own) !== null || (named !== null && named !== "fond") || words.some((word) => NO_PIPE_LAYER_TOKENS.has(word) || (air && AIR_LAYER_WORDS[word] !== undefined))
    || (words.some((word) => AIR_UNIT_TOKENS.has(word)) && words.every((word) => AIR_UNIT_TOKENS.has(word) || TRADE_TOKENS.has(word) || AIR_TRADE_WORDS.has(word) || /^\d+$/.test(word)));
}

// Air-duct codes of a French ventilation legend (TI-704): fresh, supply, return, rejected and extract air, smoke
// extraction and its make-up air, mechanical ventilation (AIR_NETWORK_TOKENS). None is a network code (NETWORK_TOKENS),
// and none a plumbing code: « EA » (softened water), « AE » or « AT » are left out, as the English forms are.

/**
 * The air-duct code a legend entry names (« AN », « AEX »), or null: the code alone, written in capitals, so that a
 * word of a sentence (« an », « as ») never reads as one.
 */
export function airDuctOfLegendCode(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed !== trimmed.toUpperCase()) return null;
  const compact = normalizeToken(trimmed).replace(/\s+/g, "");
  return AIR_NETWORK_TOKENS[compact] !== undefined && NETWORK_TOKENS[compact] === undefined ? compact : null;
}

/** The air network a legend entry's code alone names (airDuctOfLegendCode: « AS », « ARJ » is AREJ), or null. */
export function airNetworkOfLegendCode(text: string): AirNetworkCode | null {
  const code = airDuctOfLegendCode(text);
  return code === null ? null : AIR_NETWORK_TOKENS[code];
}

// Air ducts a legend row names in full, the whole row once its link words go, with « gaine » or « réseau » before it
// or not (« Gaine de soufflage », « Air extrait »). « Désenfumage » alone (its extraction or its make-up air) is left out.
const AIR_NAMES: Readonly<Record<string, AirNetworkCode>> = {
  "AIR NEUF": "AN", "AIR SOUFFLE": "AS", SOUFFLAGE: "AS", "AIR REPRIS": "AR", REPRISE: "AR", "AIR EXTRAIT": "AEX", "AIR VICIE": "AEX",
  EXTRACTION: "AEX", "AIR REJETE": "AREJ", REJET: "AREJ", "VENTILATION MECANIQUE CONTROLEE": "VMC",
};

/** The air network a legend row names in full (AIR_NAMES), or null. */
function airNetworkOfName(text: string): AirNetworkCode | null {
  const words = nameWords(text);
  const name = (["GAINE", "GAINES", "RESEAU"].includes(words[0]) ? words.slice(1) : words).join(" ");
  return AIR_NAMES[name] ?? null;
}

/**
 * The network a legend entry names: its code alone (« EU/EV », « EG VC »), spaces removed, with its direction
 * (« CHW-S », « EG-R »). Every part is a code or a direction: « EU - PVC » is a pipe label, not a legend code.
 */
export function networkOfLegendCode(text: string): NetworkCode | null {
  const compact = normalizeToken(text).replace(/\s+/g, "");
  if (!/^[A-Z]{2,5}(?:[/-][A-Z]{1,6})?$/.test(compact)) return null;
  const segments = compact.split(/[/-]/);
  if (!segments.every((segment) => NETWORK_TOKENS[segment] !== undefined || SUPPLY.has(segment) || RETURN.has(segment))) return null;
  return networkOfSegments(segments);
}

// Networks a legend row names in full (TI-755), in words without accents, apostrophes and the link words « d' »,
// « de », « des », « l' », « les ». Only names that mean one network on any French plumbing or HVAC plan: « eau
// chaude » alone (domestic or heating), « eau de condensation » (condenser water or condensate drain) and « récupération
// de chaleur » (water or air) are left out. EU with EV is EUV; a directed network takes its direction from « aller »,
// « départ » or « retour », before or after its name.
const NETWORK_NAMES: ReadonlyArray<[words: readonly string[], network: NetworkCode]> = ([
  ["EAU FROIDE", "EF"], ["EAU FROIDE SANITAIRE", "EF"], ["EAU POTABLE", "EF"], ["ADDUCTION EAU POTABLE", "EF"],
  ["EAU FROIDE ADOUCIE", "EFA"], ["EAU FROIDE SANITAIRE ADOUCIE", "EFA"], ["EAU ADOUCIE", "EFA"],
  ["EAU CHAUDE SANITAIRE", "ECS"],
  ["BOUCLAGE EAU CHAUDE SANITAIRE", "RECS"], ["BOUCLAGE EAU CHAUDE", "RECS"], ["BOUCLAGE ECS", "RECS"],
  ["RETOUR EAU CHAUDE SANITAIRE", "RECS"], ["RETOUR ECS", "RECS"],
  ["RECYCLAGE EAU CHAUDE SANITAIRE", "RECS"], ["RECYCLAGE ECS", "RECS"], ["RECIRCULATION EAU CHAUDE SANITAIRE", "RECS"], ["RECIRCULATION ECS", "RECS"],
  ["EAUX USEES", "EU"], ["EAU USEE", "EU"], ["EAUX VANNES", "EV"], ["EAU VANNE", "EV"],
  ["EAUX USEES GRASSES", "EUG"], ["EAUX GRASSES", "EUG"], ["EAUX PLUVIALES", "EP"], ["EAU PLUVIALE", "EP"], ["EAU PLUIE", "EP"], ["EAUX PLUIE", "EP"], ["EAUX PLUIES", "EP"],
  ["EAUX USEES RELEVEES", "EUR"], ["EAU USEE RELEVEE", "EUR"], ["EAUX USEES REFOULEES", "EUR"], ["REFOULEMENT EAUX USEES", "EUR"],
  ["EAUX USEES HYDROCARBURES", "EUH"], ["EAUX USEES HYDROCARBUREES", "EUH"], ["EAUX HYDROCARBUREES", "EUH"],
  ["COLONNE SECHE", "CS"], ["COLONNES SECHES", "CS"], ["CONDENSATS", "COND"],
  ["VENTILATION PRIMAIRE", "VP"], ["VENTILATIONS PRIMAIRES", "VP"], ["GAZ", "GAZ"], ["GAZ NATUREL", "GAZ"],
  ["ROBINET INCENDIE ARME", "RIA"], ["ROBINETS INCENDIE ARMES", "RIA"], ["SPRINKLER", "SPK"], ["SPRINKLERS", "SPK"],
  ["EAU GLACEE", "CHW"], ["EAU CHAUDE CHAUFFAGE", "HW"], ["CHAUFFAGE", "HW"], ["EAU GLYCOLEE", "GLY"],
] as const).map(([name, network]): [string[], NetworkCode] => [name.split(" "), network]).sort((left, right) => right[0].length - left[0].length);
const FULL_NAMES = new RegExp(`\\b(?:${NETWORK_NAMES.map(([words]) => words.join(" ")).join("|")})\\b`, "g");
const NAME_LINK_WORDS = new Set(["D", "DE", "DES", "L", "LES"]);
/** What carries the fluid, or its trade: « Réseau de gaz » names the gas, « Plomberie - Évacuation EU » the waste water. */
const NAME_CARRIERS = new Set(["RESEAU", "RESEAUX", "CANALISATION", "CANALISATIONS", "TUYAUTERIE", "TUYAUTERIES", "PLOMBERIE",
  "EVACUATION", "EVACUATIONS", "ALIMENTATION", "ALIMENTATIONS", "CHEMINEMENT", "CHEMINEMENTS", "DISTRIBUTION", "DISTRIBUTIONS", "COLLECTEUR", "COLLECTEURS"]);
/** Where a legend says its pipe runs, after its network: « en faux plafond », « sous dallage », « encastrée ». */
const NAME_PLACE = / (?:(?:EN|SOUS|DANS) (?:FAUX PLAFOND|PLAFOND|PLINTHE|DALLAGE|DALLE|GAINE|SOL|VIDE SANITAIRE|APPARENT)|APPARENTE?S?|ENCASTREE?S?|ENTERREE?S?)$/;
const NAME_SUPPLY = new Set(["ALLER", "DEPART"]);
const NAME_RETURN = new Set(["RETOUR"]);

/** The words of a text as names are compared: capitals, without accents, apostrophes nor link words. */
function nameWords(text: string) {
  return normalizeToken(withoutCurrency(text)).replace(/['’‘ʼ`´]/g, " ").split(/[^A-Z0-9]+/).filter((word) => word.length > 0 && !NAME_LINK_WORDS.has(word));
}

/** EU with EV is EUV, as for segments; a directed network refines its family; any other pair of networks is two networks. */
function combinedNetwork(networks: ReadonlySet<NetworkCode>): NetworkCode | "two" {
  const unique = [...networks];
  if (unique.length === 1) return unique[0];
  if (unique.every((network) => network === "EU" || network === "EV" || network === "EUV")) return "EUV";
  if (unique.length === 2) {
    for (const [family, directed] of Object.entries(DIRECTED)) {
      if (!directed || !networks.has(family as NetworkCode)) continue;
      const other = unique.find((network) => network !== family);
      if (other === directed.supply || other === directed.return) return other;
    }
  }
  return "two";
}

/**
 * The network a description names in full (« Eau froide », « Retour eau glacée », « Eaux usées et eaux vannes »):
 * every word belongs to a name, a direction or « et », longest name first. Null when a word is left over (« Eau froide
 * existante »), « two » when it names two networks (« Eau froide et eau chaude sanitaire »). A legend may print the
 * trade before the network and where the pipe runs after it (« Plomberie - Eau froide en faux plafond »), and
 * « Bouclage » alone after its trade.
 * Without `whole`, reading stops at the first word left over: the caller reads the rest (networkOfLabelName).
 */
function networkOfName(text: string, whole = true): NetworkCode | "two" | null {
  const words = whole ? nameWords(text).join(" ").replace(NAME_PLACE, "").split(" ") : nameWords(text);
  const found = new Set<NetworkCode>();
  let supply = false, back = false;
  const start = whole ? words.findIndex((word) => !NAME_CARRIERS.has(word)) : 0;
  const carried = start > 0;
  if (carried && words.slice(start).join(" ") === "BOUCLAGE") return "RECS";
  for (let index = Math.max(start, 0); index < words.length;) {
    const name = NETWORK_NAMES.find(([parts]) => parts.every((part, offset) => words[index + offset] === part));
    if (name) {
      found.add(name[1]);
      index += name[0].length;
      continue;
    }
    if (NAME_SUPPLY.has(words[index])) supply = true;
    else if (NAME_RETURN.has(words[index])) back = true;
    else if (carried && NETWORK_TOKENS[words[index]]) found.add(NETWORK_TOKENS[words[index]]);
    else if (words[index] !== "ET" && !(carried && words[index] === "SANITAIRE")) {
      if (whole) return null;
      break;
    }
    index += 1;
  }
  if (found.size === 0) return null;
  const network = combinedNetwork(found);
  if (network === "two" || (!supply && !back)) return network;
  const directed = DIRECTED[network];
  if (!directed) return null;
  return supply === back ? network : supply ? directed.supply : directed.return;
}

const HEATING_CODES = new Set(["CHF", "CHAUF", "CHAUFF"]);
/** Heating beside its trade on a layer (« CVC_CH_DEPART »): « CH » elsewhere is a room (« chambre ») or a drop (« chute »). */
const HEATING_LAYER_CODES = new Set(["CH", ...HEATING_CODES]);
const HEATING_TRADES = new Set(["CVC", "CVCD", "CVP"]);
const isHeatingLayer = (segments: readonly string[]) => segments.some((segment) => HEATING_TRADES.has(segment)) && segments.some((segment) => HEATING_LAYER_CODES.has(segment));
// A work that is no pipe, whose own size a pipe's label prints (« fourreau Ø 63 »), or whose strokes a layer holds:
const OTHER_WORK = String.raw`\b(?:FOURREAU|GAINE|CAROTTAGE|PERCEMENT|RESERVATION|TREMIE|TRAVERSEE|REGARD|CHAMBRE|TAMPON|SIPHON|AVALOIR|CANIVEAU|GRILLE|CUVE|FOSSE|BALLON|POMPE|COMPTEUR|CLAPET|ROBINET|DISCONNECTEUR|MANCHON|COUDE|REDUCTION|BRIDE)[SX]?\b`;
/**
 * What a layer of a network's apparatus, works or marks is named after besides OTHER_WORK: its strokes may be no pipe, or
 * the pipes that serve it (« LAVABOS EAU FROIDE »). The layer names no network: the reader is asked.
 */
const LAYER_APPARATUS = new RegExp(String.raw`${OTHER_WORK}|\b(?:EQUIP\w*|APPAREIL\w*|MATERIEL\w*|RADIATEURS?|PANNEAUX?|RAYONNANTS?|CONVECTEURS?|EMETTEURS?|PLANCHERS?`
  + String.raw`|VANNES?|ROBINETTERIES?|CHAUDIERES?|CHAUFFERIE|SOUS ?STATIONS?|NOURRICES?|LOCA(?:L|UX)|LAVABOS?|EVIERS?|WC|MOBILIERS?|CARNEAUX?|ISOLANTS?|ISOLATIONS?|CALORIFUGE(?:S|AGES?)?`
  + String.raw`|SYMB\w*|LEGENDES?|HACHURES?|ANNO\w*|ETIQ\w*|FLECHES?|TXTS?|REPERES?|LEADERS?|RAPPELS?|CARTOUCHES?|CADRES?|AXES?|COUPES?|DETAILS?|PLANS?|PORTES?|FENETRES?)\b`);

/** Whether the words of a layer say that it draws no pipe to lay: apparatus, works or marks, or pipes there already. */
const drawsNoPipe = (words: string) => LAYER_APPARATUS.test(words.replace(FULL_NAMES, " ")) || saysStatus(words);

/** The network a layer names in words (« PLB_EAU FROIDE étage »), or null: two networks, apparatus or a pipe not to lay. */
function networkOfLayerWords(name: string): NetworkCode | null {
  const segments = layerSegments(name);
  const heating = isHeatingLayer(segments);
  const words = nameWords(segments.join(" ")).join(" ");
  const found = new Set(networksNamedInFull(words));
  if (heating) found.add("HW");
  if (found.size === 0 || drawsNoPipe(words)) return null;
  const network = combinedNetwork(found);
  // Another fluid named short (« Eaux usées et pluviales »), or another pipe of the same one, is asked for too.
  const rest = words.replace(FULL_NAMES, " ");
  if (network === "two" || (heating ? HEATING_LAYER_FLUID : LAYER_FLUID).test(rest)) return null;
  const directed = DIRECTED[network], supply = /\b(?:ALLER|DEPART)\b/.test(words), back = /\bRETOUR\b/.test(words);
  if (!directed && back) return null;
  return !directed || supply === back ? network : supply ? directed.supply : directed.return;
}

// What the words of a pipe's label say beside its network's name, once every full name is out of them. A fluid named
// short (« Eaux usées et pluviales », « Eau froide - chaude »: « eau chaude » alone is domestic or heating) or an air duct:
const OTHER_FLUID = /\b(?:EAUX?|FROIDE|CHAUDE|MITIGEE|ADOUCIE|USEES?|VANNES?|GRASSES|PLUVIALES?|HYDROCARBURE\w*|GLACEE|GLYCOLEE|BOUCL\w+|RECYCL\w+|RECIRCULATION|INCENDIE|VENTILATION|SOUFFLAGE|REPRISE|EXTRACTION|DESENFUMAGE)\b/;
/** On a layer, the pumped or greasy part of a drain too. Heating has its own loops. */
const LAYER_FLUID = new RegExp(String.raw`${OTHER_FLUID.source}|\b(?:REFOUL\w*|RELEV\w*|GRAISSES?)\b`);
const HEATING_LAYER_FLUID = new RegExp(LAYER_FLUID.source.replace(String.raw`BOUCL\w+|`, ""));
/** What says beside the pipe only that nobody lays it (pipe-status.ts has the words said anywhere): too short or too wide for the name of a layer (« ex. », « NC », « par autre lot »). */
const NOT_TO_LAY_BESIDE = /\b(?:EX|NC|NON COMPRIS\w*|DEJA POSEE?S?|A REPRENDRE|AUTRES? LOTS?|LOT VRD)\b/;
/** Whether the label of a pipe says it is there already, goes away or is another's work. */
export function saysNotToLay(label: string) {
  const words = normalizeToken(label);
  return saysStatus(words) || NOT_TO_LAY_BESIDE.test(words);
}
/** Words that can only speak of a pipe, in the singular, besides the codes, the full names (FULL_NAMES), the materials and what carries the fluid. */
const PIPE_WORDS = new Set(["RES", "PLB", "PLO", "CVC", "CVP", "VRD", "PIPE", "TUBE", "TUYAU", "TUYAUX", "CONDUITE", "COLONNE", "CHUTE", "DESCENTE", "GRAVITAIRE", "PRESSION", "PRINCIPAL", "PRINCIPALE", "PRINCIPAUX",
  "SOUFFLAGE", "EXTRACTION", "ALIM", "ALLER", "RETOUR", "BOUCLAGE", "EAU", "EAUX", "FROIDE", "CHAUDE", "POTABLE", "ADOUCIE", "USEE", "PLUVIALE", "GLACEE", "ENTERRE", "ENTERREE", "ENCASTRE", "ENCASTREE",
  "APPARENT", "APPARENTE"]);
const ofPipe = (word: string) => NETWORK_TOKENS[word] !== undefined || AIR_NETWORK_TOKENS[word] !== undefined || MATERIAL_WORD.test(word) || NAME_CARRIERS.has(word) || PIPE_WORDS.has(word) || PIPE_WORDS.has(word.replace(/S$/, ""));
/** « H.L. », « H.S. ». */
const DOTTED = /\bH[. ]([LS])\b/gi;
/** « Alimentation EF du réseau existant »: the network that supplies the pipe is no name of it. */
const SUPPLIED_BY = /\b(ALIM(?:ENTATIONS?)?\b.*) RES(?:EAUX?)?\b/;
/** « Sanitaire » names the fluid only after its name: « les sanitaires » are a room. */
const SANITARY = /\b(EFS?|ECS|FROIDE|CHAUDE|PLOMBERIE) SANITAIRE\b/g;
/**
 * A code its own text spells out is no status: « DEP : descente EP », « Descente EP (DEP) », « dép./ret. », « Ex. : EF PVC ». After
 * the word without brackets it may still be one (« descente EP DEP »: « déposée »).
 */
const SPELLED_OUT = /\bD[EÉ]P\b(?=\W*(?:ET )?(?:DESCENTES?|D[EÉ]PARTS?|RET(?:OUR)?)\b)|\(D[EÉ]P\.?\)(?<=\b(?:DESCENTE|D[EÉ]PART)S?\b.*)|\bEX\.? ?:/gi;
const pipeWords = (text: string) => nameWords(text.replace(SPELLED_OUT, " ").replace(/\bR ?[+-] ?\d+\b/gi, " niveau ").replace(DOTTED, "H$1")).join(" ").replace(NAME_PLACE, "")
  .replace(SANITARY, "$1").replace(FULL_NAMES, "EAU").replace(SUPPLIED_BY, "$1 SOURCE");
/**
 * What a legend row, or the name of a layer, says of its network (pipe-status.ts pipeStatus). Where the pipe runs, said last,
 * says nothing against it (« EU existant sous dallage »); a level is a place (« R+1 existant »), and so is what supplies it.
 */
export const statusOfText = (text: string) => pipeStatus(pipeWords(text), ofPipe);

/** A layer's own name, in words: its last segment, past the drawing it is referenced from. */
export const ownLayer = (name: string) => normalizeToken(name.split(/[|]|\$\d+\$/).at(-1) ?? name).replace(/[_\-./]+/g, " ").replace(/\s+/g, " ").trim();

/** The two ways of a loop, in short, and the networks that run in one. */
export const LEAVES = /\bDEP\b/, COMES_BACK = /\bRET(?:OUR)?\b/;
const isLoop = (network: VectorClass) => network === "ECS" || Object.hasOwn(DIRECTED, network);
/** What joins a pipe to another: said of one that is there as of one to lay (« branchement existant »). */
const CONNECTION = /^(?:BRANCHEMENT|LIAISON|RACCORD|RACCORDEMENT|PIQUAGE|ANTENNE)S?$/;
/**
 * A legend row whose words only speak of pipes and of a status that proves nothing alone (« Branchement EU existant »,
 * « Liaison existante », « EU DEP »), with the networks it names; null for any other. The row of a manhole, of a wall or of a
 * building, or a duct's, is none. `ofPipes`: whether it says that they are pipes, which « Existant » alone does not.
 * `printsLoop`: whether its sheet prints « dép. » over « ret. »: a loop's « dép. » is then its « départ ».
 */
export function askedPipesOf(text: string, printsLoop = false): { networks: NetworkCode[]; ofPipes: boolean } | null {
  const [network, other] = printsLoop ? networksNamedAnywhere(text) : [], supply = network && !other && isLoop(network);
  const said = pipeWords(supply ? normalizeToken(text).replace(LEAVES, " ") : text), words = withoutAnyStatus(said).split(" ").filter((word) => word !== "" && !SAYS_NOTHING.test(word));
  if (pipeStatus(said, ofPipe) === null || (words.length === 0 && !saysStatus(said))) return null;
  if (!words.every((word) => (ofPipe(word) || CONNECTION.test(word)) && !AIR_NETWORK_TOKENS[word] && !AIR_LAYER_WORDS[word])) return null;
  return { networks: networksNamedAnywhere(text), ofPipes: words.length > 0 };
}

/** The two letters an office or a trade puts first in the names of its layers, those of a status excepted (« EX_EU »). */
const INITIALS = /^((?:\d+ )*)(?!EX|H[LS])[A-Z]{2} (?=\S)/;
/** A layer's own name, without the « DEP » that is its « départ » where another layer of the sheet draws its return (« CHF_DEP », « CHF_RET »): a loop's. */
function withoutSupply(own: string, layers: readonly string[]) {
  const network = classOfLayerName(own);
  if (network === null || !isLoop(network)) return own;
  const rest = (text: string, word: RegExp) => text.replace(word, " ").replace(/\s+/g, " ").trim(), left = rest(own, LEAVES);
  return left !== own && layers.some((layer) => { const other = ownLayer(layer); return COMES_BACK.test(other) && rest(other, COMES_BACK) === left; }) ? left : own;
}
/**
 * What a layer says of a network nobody has to lay (statusOfText), with the networks it names; null when it says nothing.
 * `layers`: the names of all the layers of its sheet.
 */
export function statusOfLayer(name: string, layers: readonly string[] = []): { status: "out" | "unclear"; networks: NetworkCode[] } | null {
  const own = ownLayer(name), status = statusOfText(withoutSupply(own, layers).replace(INITIALS, "$1"));
  if (status === null) return null;
  const named = classOfLayerName(withoutStatus(own));
  return { status, networks: named === null ? networksNamedAnywhere(own) : (OTHER_CLASSES as readonly string[]).includes(named) ? [] : [named as NetworkCode] };
}
// Another work (OTHER_WORK), whose own size the label prints:
const WORK_BEFORE_SIZE = new RegExp(OTHER_WORK);
/** After the pipe's size, a work may also say where the pipe runs (« PER Ø 16 sous fourreau », « Ø 100 vers regard »). */
const WORK_AFTER_SIZE = new RegExp(String.raw`(?<!\b(?:SOUS|DANS|EN|VERS|AUX?|SUR) (?:L[AE] )?)${OTHER_WORK}`);
/** From here on a label says what its pipe serves: « Chauffage retour CTA EC EG Ø 25 » is one heating pipe. */
const SERVED = /\b(?:UTAC?|CTA|VCV?|PAC|VENTILO\w*|BATTERIES?|RADIATEURS?|PRODUCTION|VERS|POUR)\b.*$/i;
/** What may follow « et », « / », « + » or « & » besides neutralSegment: a size, a slope (« 1 cm/ml »), insulation. */
const JOINED_WORD = /^(?:DN\d*|[CM]M|ML|MIN|PENTE|CALO\w*|ISOL\w*)$/;

/**
 * The network a pipe's label names in full at its head (« Chauffage aller vestiaires Ø 25 mm »), its size at `sizeAt`:
 * null when any other word says it is not this pipe alone — another network, by its name even short or its code (« Eau
 * froide / eau chaude », « Eau froide et ECS »), an unknown word joined by « et », « / », « + » or « & », a pipe not to
 * lay, or a work whose size it prints (« Eau froide : fourreau Ø 63 »).
 */
function networkOfLabelName(label: string, sizeAt: number): NetworkCode | null {
  const start = label.slice(0, sizeAt), before = start.replace(SERVED, ""), after = label.slice(sizeAt);
  // « ép. » is a thickness, never the code EP.
  const codes = (part: string) => networksNamedIn(part.replace(HEAD_THICKNESS_STOP, " "), true);
  const head = networkOfName(before, false);
  if (head === null || head === "two") return null;
  const network = combinedNetwork(new Set([head, ...codes(before)]));
  // After the size, a second network is another pipe's, even EV after EU (« Eaux usées DN 40, eaux vannes DN 100 »).
  if (network === "two" || combinedNetwork(new Set([network, ...codes(after)])) !== network) return null;
  const [owned, noted] = [before, after].map((part) => nameWords(part.replace(/[/+&]/g, " et ")).join(" ").replace(FULL_NAMES, "0"));
  const rest = `${owned} ${noted}`;
  if (OTHER_FLUID.test(rest) || saysStatus(nameWords(label).join(" ")) || WORK_BEFORE_SIZE.test(nameWords(start).join(" ")) || WORK_AFTER_SIZE.test(noted)) return null;
  const joined = [...rest.matchAll(/\bET (?!ET\b)(\w+)/g)].map(([, word]) => word);
  return joined.every((word) => !/[A-Z]{2}/.test(word) || NETWORK_TOKENS[word] !== undefined || JOINED_WORD.test(word) || neutralSegment(word)) ? network : null;
}

/**
 * Whether a text names a network anywhere in it, however it is laid out (« B2 · ECS - cuivre DN 16 », « Eau chaude
 * sanitaire sous dalle »): one of its words is a network's code, or consecutive words a network's name. Wider than
 * networkOfLegendText, which wants the text to name one network and nothing else: it never gives a class, it only
 * keeps a guard from taking a network's row for another thing's (group-evidence.ts otherLegendRow, TI-704).
 */
export function mentionsNetwork(text: string) {
  const words = nameWords(text);
  return words.some((word, index) => NETWORK_TOKENS[word] !== undefined || NETWORK_NAMES.some(([parts]) => parts.every((part, offset) => words[index + offset] === part)));
}

/** Whether a network is a family read with a direction (CHW: its supply CHW-S and its return CHW-R). */
export function isDirectedFamily(network: NetworkCode) {
  return DIRECTED[network] !== undefined;
}

/**
 * The networks a text names anywhere in it, by codes or names in full (« Eau froide sous dalle », « Eau froide et eau
 * chaude sanitaire »), combined as a legend's are (EU with EV is EUV, a directed code refines its family): one, several
 * when it names two networks, none. Directions written as words are not read.
 */
export function networksNamedAnywhere(text: string): NetworkCode[] {
  const found = new Set(networksNamedIn(text, true));
  if (!found.size) return [];
  const combined = combinedNetwork(found);
  return combined === "two" ? [...found] : [combined];
}

/** The networks a text names in full (« eaux usées », « eau chaude sanitaire »), each as named: EU and EV stay two. */
export function networksNamedInFull(text: string): NetworkCode[] {
  return networksNamedIn(text, false);
}

function networksNamedIn(text: string, codes: boolean) {
  const words = nameWords(text);
  const found = new Set<NetworkCode>();
  for (let index = 0; index < words.length;) {
    const name = NETWORK_NAMES.find(([parts]) => parts.every((part, offset) => words[index + offset] === part));
    if (name) {
      found.add(name[1]);
      index += name[0].length;
      continue;
    }
    const code = codes ? NETWORK_TOKENS[words[index]] : undefined;
    if (code) found.add(code);
    index += 1;
  }
  return [...found];
}

/**
 * The network the text of a legend row names (TI-755): a code alone (networkOfLegendCode), a network named in full
 * (« Eau froide », « Retour eau glacée »), or a description followed by its code in brackets (« Eau froide (EF) »,
 * « Alimentation (EF) »), whose words, when they name a network, must name the code's (or combine with it as segments
 * do: « Eau glacée (EG-R) » is CHW-R). Null for anything else, and for a text naming two networks (« Eau froide et eau
 * chaude sanitaire », « Eau chaude sanitaire (EF) »): its colour stays « à revoir ».
 * An air duct reads the same ways, only where no pipe network does: its code alone in capitals (airNetworkOfLegendCode),
 * its name in full (« Soufflage », « Air extrait »), or a description with its code in brackets (« Air soufflé (AS) »).
 */
export function networkOfLegendText(legend: string): NetworkCode | null {
  const text = withoutCurrency(legend);
  const specification = legendPipeSpecification(text);
  if (specification) return specification.network;
  const code = networkOfLegendCode(text) ?? airNetworkOfLegendCode(text);
  if (code) return code;
  const bracketed = /^(.*?)\(([^()]*)\)\s*$/.exec(text.trim());
  if (!bracketed) {
    const named = networkOfName(text);
    return named === "two" ? null : named ?? airNetworkOfName(text);
  }
  const air = networkOfLegendCode(bracketed[2]) ? null : airNetworkOfLegendCode(bracketed[2]);
  if (air) {
    const described = bracketed[1].trim() === "" ? null : networkOfName(bracketed[1]) ?? airNetworkOfName(bracketed[1]);
    // A pipe network's name, or another air network's, before an air code is two things: « Eau froide (AS) » and
    // « Air repris (AS) » stay « à revoir ».
    return described === null || described === air ? air : null;
  }
  const inBrackets = networkOfLegendCode(bracketed[2]);
  if (!inBrackets) return null;
  const named = bracketed[1].trim() === "" ? null : networkOfName(bracketed[1]);
  if (named === null) return inBrackets;
  if (named === "two") return null;
  const combined = combinedNetwork(new Set([named, inBrackets]));
  return combined === "two" ? null : combined;
}

const MATERIAL_PATTERNS: Array<{ code: MaterialCode; label: string; pattern: RegExp }> = [
  { code: "inox-316l", label: "Inox 316L", pattern: /\b(?:inox\s*)?316\s*L\b/i },
  { code: "inox-304l", label: "Inox 304L", pattern: /\b(?:inox\s*)?304\s*L\b/i },
  { code: "inox", label: "Inox", pattern: /\binox\b/i },
  { code: "pvc-pression", label: "PVC pression", pattern: /\bPVC\s*(?:pression|PN)\b/i },
  { code: "pvc", label: "PVC", pattern: /\bPVC\b/i },
  { code: "multicouche", label: "multicouche", pattern: /\bmulticouche\b|\bPER-?Al\b/i },
  { code: "per", label: "PER", pattern: /\bPE-?X\b|\bPER\b/ },
  { code: "pehd", label: "PEHD", pattern: /\bPEHD\b|\bPE100\b/ },
  { code: "cuivre", label: "cuivre", pattern: /\b[Cc]uivre\b|\bCUIVRE\b|\bCu\b/ },
  { code: "fonte", label: "fonte SMU", pattern: /\bfonte\b|\bSMU\b/i },
  { code: "acier-galvanise", label: "acier galvanisé", pattern: /\bgalva(?:nis[ée])?\b/i },
  { code: "acier-noir", label: "acier noir", pattern: /\bacier\s+noir\b|\btube\s+noir\b/i },
  { code: "acier", label: "acier", pattern: /\bacier\b/i },
];

/** Some legends print three separate fields beside a sample. Each field must be
 * fully accounted for: an extra network, material or scope note is ambiguous. */
export function legendPipeSpecification(text: string) {
  const fields = text.split("·").map(field => field.trim());
  if (fields.length !== 3 || !/^(?:DN\s*|[Øø⌀∅]\s*)\d{1,4}(?:[.,]\d)?$/i.test(fields[2])) return null;
  const network = networkOfLegendCode(fields[0]);
  const material = MATERIAL_PATTERNS.find(({ pattern }) => pattern.exec(fields[1])?.[0].length === fields[1].length);
  if (!network || !material) return null;
  const { dn, notation } = parsePipeLabel(fields[2]);
  return dn && notation ? { network, material: material.code, dn, notation } : null;
}

/**
 * The height of a rectangular air duct's section, in millimetres, as the notation of its size: « 400x200 » is the size
 * 400 (its width, the one a plan draws) in the notation « x200 ». Two sections compare as two sizes do, by size and notation.
 */
export type RectangularNotation = `x${number}`;
/** How a plan prints a size: a nominal DN (« DN 100 »), an outer diameter (« Ø 110 »), or a duct's width by its height. */
export type SizeNotation = "DN" | "Ø" | RectangularNotation;

export function isRectangularNotation(notation: SizeNotation | null | undefined): notation is RectangularNotation {
  return typeof notation === "string" && notation.startsWith("x");
}

/**
 * A size as its plan label prints it (TI-683, D7): « DN 100 » and « Ø 110 » are never rewritten into one another, the
 * series of the material and of its usage tells what tube each names. A size whose notation was not kept (a reading
 * of before TI-683) prints « DN n », as it always was. A rectangular duct prints its section, « 400x200 ».
 */
export function printedSize(dn: number, notation: SizeNotation | null | undefined) {
  return isRectangularNotation(notation) ? `${dn}${notation}` : `${notation ?? "DN"} ${dn}`;
}

// A rectangular section (« 400x200 », « 400 x 200 », « L400xH200 », « 40x20 »): two whole numbers, never a tube's outer
// diameter by its wall (« 16x2 », « 110x6,6 »), which a pipe label prints.
const RECTANGULAR_SECTION = /(?<![\p{L}\p{N}.,])L?\s*(\d{2,4})\s*[x×]\s*H?\s*(\d{2,4})(?![\p{N}.,])(?:\s*(mm|cm)(?![\p{L}\p{N}]))?/iu;
/**
 * The smallest side of a rectangular duct in millimetres: a section printed without a unit whose sides are both shorter
 * is printed in centimetres.
 */
const DUCT_SIDE_MIN_MM = 100;
/** The widest duct a section reads (3 m): a longer side is no duct's. */
const DUCT_SIDE_MAX_MM = 3000;

/**
 * The rectangular section a label prints, in millimetres (« 40x20 » is 400 by 200, « 120x100 cm » 1200 by 1000), or
 * null; a size outside a duct's, in its printed unit (« 80x50 mm »), is no section.
 */
function rectangularSection(text: string): { width: number; height: number } | null {
  const found = RECTANGULAR_SECTION.exec(text);
  if (!found) return null;
  const sides = [Number(found[1]), Number(found[2])];
  const unit = found[3]?.toLowerCase();
  const centimetres = unit === "cm" || (unit === undefined && sides.every((side) => side < DUCT_SIDE_MIN_MM));
  const millimetres = centimetres ? sides.map((side) => side * 10) : sides;
  if (millimetres.some((side) => side < DUCT_SIDE_MIN_MM || side > DUCT_SIDE_MAX_MM)) return null;
  return { width: millimetres[0], height: millimetres[1] };
}

/**
 * The air network a label's head prints in capitals as its first word (« AS 400x200 »), or right after a duct's word
 * (« Gaine VMC Ø 160 »): never a capital word further on (« SUPPLY AND RETURN Ø 50 » names no AND).
 */
function airNetworkOfHead(head: string): AirNetworkCode | null {
  const words = head.split(/[\s\-/.]+/).filter(Boolean);
  const word = DUCT_WORDS.has(normalizeToken(words[0] ?? "")) ? words[1] : words[0];
  if (!word || word !== word.toUpperCase()) return null;
  const token = normalizeToken(word);
  return NETWORK_TOKENS[token] === undefined ? AIR_NETWORK_TOKENS[token] ?? null : null;
}

const DUCT_WORDS = new Set(["GAINE", "GAINES"]);
/** A label that prints a duct's section and nothing else (« 400x200 », « L400xH200 », « Gaine 600×300 », « 40x20 cm »). */
const SECTION_ALONE = /^(?:gaines?\s+)?L?\s*\d{2,4}\s*[x×]\s*H?\s*\d{2,4}(?:\s*(?:mm|cm))?$/iu;

export type PipeLabel = {
  /** Physical fluid printed on the pipe which has no class in the estimate vocabulary. */
  unlistedFluid?: string;
  network: NetworkCode | null;
  material: MaterialCode | null;
  materialLabel: string | null;
  dn: number | null;
  /** The notation of the size the label prints, null without a size. */
  notation: SizeNotation | null;
  /** The label says the run is insulated (« + calo », « +c20 », « calorifugé »): its insulation length is its length. */
  insulated: boolean;
};

/** A label's text as it is read: the hyphen and the non-breaking hyphen written « - », spaces collapsed, no currency, trimmed. */
function cleanLabelText(text: string) {
  return withoutCurrency(text).replace(/[‐‑]/g, "-").replace(/\s+/g, " ").trim();
}

/**
 * Network, material and size of a pipe label (« EU - PVC Me DN 40 », « EG-A Plf - Inox 316L DN 22 +c20 »,
 * « EU - Fonte Ø 110 »): the size with the notation it is printed in.
 * The network is read in the head of the label (before its first « - » followed by a space, or its first
 * two words), so that a material or a note never reads as a network.
 */
/**
 * `air`: also read an air duct's label (lot 1), for the vector reading's measure only (labels.ts readLabelBlocks); every
 * other reader of pipe labels keeps the reading of before the air codes.
 */
export function parsePipeLabel(text: string, options: { air?: boolean } = {}): PipeLabel {
  const clean = cleanLabelText(text);
  const head = clean.split(/\s-\s|\s–\s/)[0] ?? clean;
  const headSegments = head.split(/[\s\-/.]+/).slice(0, 3).map(normalizeToken).filter(Boolean);
  let network = networkOfSegments(headSegments.slice(0, 2));
  if (!network && headSegments.length > 0) network = networkOfSegments(headSegments.slice(0, 1));
  const size = /\bDN\s*\d|[Øø⌀∅]\s*\d{2}/i.exec(clean);
  if (!network && size) network = networkOfLabelName(clean, size.index);
  const material = MATERIAL_PATTERNS.find((entry) => entry.pattern.test(clean)) ?? null;
  const nominal = /\bDN\s*(\d{1,4}(?:[.,]\d)?)\b/i.exec(clean);
  const dnMatch = nominal ?? /[Øø⌀∅]\s*(\d{2,4}(?:[.,]\d)?)\b/.exec(clean);
  const value = dnMatch ? Number(dnMatch[1].replace(",", ".")) : null;
  const dn = value !== null && Number.isFinite(value) ? value : null;
  const insulated = /\+\s*c\s*\d{2}\b|\+\s*calo\b|\bcalorifug/i.test(clean);
  // An unfamiliar abbreviation needs the syntax of a pipe label: uppercase designator, material and size.
  // Ordinary notes, bare sizes and material headings are not names of fluids.
  const code = /^([A-Z][A-Z0-9]{1,5}(?:[-.][A-Z0-9]{1,4})*\.?)\s+[-–—]\s+(.+)$/.exec(clean);
  // An air duct's code in capitals (« AEX - galva Ø 250 ») is no unlisted fluid's.
  const air = options.air && network === null && nominal === null ? airNetworkOfHead(head) : null;
  let unlistedFluid: string | null = null;
  // A code only its page can read (« REC-Lot2 - Inox DN 18 »), on a label that is a pipe's: with a material and a size.
  if (network === null && material && dn !== null && Object.hasOwn(PAGE_CODES, headSegments[0] ?? "")) {
    unlistedFluid = headSegments[0];
  } else if (/^(?:EAU\s+MITIGEE|E[-.]M\.?)(?=$|[\s–—-])/u.test(normalizeToken(clean))) {
    unlistedFluid = "eau mitigée";
  } else if (network === null && air === null && dn !== null && code && !/^(?:DN|AXE|TYPE|REP|NOTE|NOTA|VOIR|COUPE|DETAIL|TUBE)$/.test(code[1])
    && !MATERIAL_PATTERNS.some(({ pattern }) => pattern.test(code[1]))
    && MATERIAL_PATTERNS.some(({ pattern }) => pattern.exec(code[2])?.index === 0)) {
    unlistedFluid = code[1];
  }
  const read = { material: material?.code ?? null, materialLabel: material?.label ?? null, insulated };
  // An air duct (lot 1), only where the label reads no pipe network, no DN and no other fluid: its code in capitals at
  // its head with a size (« AS 400x200 », « Gaine VMC Ø 160 »; a code without a size is no duct's), or a label printing
  // a rectangular section and nothing else (« 400x200 »; never « Receveur 90x90 »), which only an air duct's run takes
  // (run-labels.ts).
  if (options.air && network === null && nominal === null && unlistedFluid === null) {
    const section = rectangularSection(clean);
    if (air && (section || dn !== null)) {
      return { network: air, ...read, ...(section ? { dn: section.width, notation: `x${section.height}` as const } : { dn, notation: "Ø" as const }) };
    }
    if (!air && section && dn === null && SECTION_ALONE.test(clean)) return { network: null, ...read, dn: section.width, notation: `x${section.height}` };
  }
  return { ...(unlistedFluid ? { unlistedFluid } : {}), network, ...read, dn, notation: dn === null ? null : nominal ? "DN" : "Ø" };
}

/** A label that prints a duct's diameter and nothing else (« Ø 1000 », « Gaine Ø 250 », « ⌀160 mm »). */
const DIAMETER_ALONE = /^(?:gaines?\s+)?[Øø⌀∅]\s*\d{2,4}(?:\s*mm)?$/iu;

/**
 * Whether a label block prints an air duct's size and nothing else, without a network (« 400x200 », « Ø 1000 »): the
 * only label without a network a duct takes (run-labels.ts) or sizes its band by (air-ducts.ts). A pipe's or a
 * fitting's callout (« Cuivre Ø 22 », « Diffuseur Ø 600 ») is none.
 */
export function isDuctSizeAlone(block: { text: string; label: Pick<PipeLabel, "network" | "dn" | "notation"> }) {
  const { label } = block;
  if (label.network !== null || label.dn === null || label.notation === null || label.notation === "DN") return false;
  const clean = cleanLabelText(block.text);
  return SECTION_ALONE.test(clean) || DIAMETER_ALONE.test(clean);
}

/** Whether a label prints an air duct's size alone: a rectangular section without a network (parsePipeLabel). */
export function isDuctSectionLabel(label: Pick<PipeLabel, "network" | "notation">) {
  return label.network === null && isRectangularNotation(label.notation);
}

/** The longest sub-network kept (its head as printed): a longer head is a note, not a network's name. */
export const SUB_NETWORK_MAX_LENGTH = 24;

/** A network a head names, with the sub-network it prints beside its codes (« EF-Nord »), null when it prints none. */
export type NetworkHead = { network: NetworkCode; subNetwork: string | null };

// Words of a head that say on which level, where or in what state a pipe runs (« RDC », « R+1 », « Plf », « ext »,
// « existant », « à remplacer », « chute », « vide sanitaire »), and the link words between them: never a sub-network,
// wherever they stand in the head. Generic French words only, compared without case nor accents.
const PLACES = new Set([
  "RDC", "RDJ", "SS", "SOUSSOL", "PLF", "PLAFOND", "FAUX", "FP", "SOL", "DALLE", "DALLES", "DALLAGE", "EN", "SOUS", "SUR", "DANS",
  "GAINE", "GAINES", "CANIVEAU", "CANIVEAUX", "ENTERRE", "ENTERREE", "APPARENT", "APPARENTE", "ENCASTRE", "ENCASTREE", "VS", "VT", "VIDE",
  "EXT", "EXTERIEUR", "EXTERIEURE", "INT", "INTERIEUR", "INTERIEURE", "TT",
  "NEUF", "NEUVE", "CHUTE", "CHUTES", "DESCENTE", "DESCENTES", "COLONNE", "COLONNES", "MONTANTE", "MONTANTES", "VERTICALE", "VERTICAL",
  "HORIZONTALE", "HORIZONTAL", "CHAUFFERIE", "TERRASSE", "TOITURE", "COMBLES",
  "REMPLACER", "REMPLACE", "REMPLACEE", "CREER", "CREE", "CREEE", "NOUVEAU", "NOUVELLE", "PROJET",
  "AU", "AUX", "DE", "DU", "DES", "NIV", "NIVEAU", "NIVEAUX", "ETAGE", "ETAGES",
]);
const isPlaceWord = (word: string) => PLACES.has(word) || saysStatus(word);
// Words that qualify the fluid or the run (« EF sanitaire », « ECS bouclage », « eau potable »): kept as printed, never
// enough on their own to make a sub-network.
const QUALIFIER_WORDS = new Set([
  "EAU", "EAUX", "SANITAIRE", "SANITAIRES", "POTABLE", "FROIDE", "CHAUDE", "RETOUR", "BOUCLAGE", "BOUCLE", "ALLER", "DEPART",
  "ADOUCIE", "TRAITEE", "RESEAU", "ALIMENTATION", "ALIM", "DISTRIBUTION", "TUBE", "TUYAU", "CANALISATION", "CONDUITE",
]);
// A word that only completes a place word before it (« vide sanitaire », « vide technique »).
const PLACE_COMPLEMENTS: Readonly<Record<string, ReadonlySet<string>>> = { VIDE: new Set(["SANITAIRE", "TECHNIQUE"]) };
const LEVEL_WORD = /^(?:[RN][+-]\d{1,2}|SS\d{1,2}|SOUS-SOL)$/i;
// Where a head stops: a size (« DN 20 », « Ø 22 », « 20x1 », « 14/16 », « 3/4" », « 20 mm », a bare « 22 » after a
// space, « ép. », « L=12m »), a note (« + calo », « ( », « , ») or a material (MATERIAL_PATTERNS, MATERIALS aliases,
// HEAD_MATERIAL_STOP): « CS-ESC B2 Acier galva DN 65 » is « CS-ESC B2 ». A size is read from its whole first number
// (« EF 16x2 » stops before « 16 », never inside it), so a digit of it is never left in the head.
const HEAD_STOP = new RegExp([
  String.raw`\bDN\s*-?\s*\d`, "[Øø⌀∅]", String.raw`(?<![\p{L}\p{N}])[Oo]\s*\d`,
  String.raw`(?<![\p{N}.,])\d+(?:[.,]\d+)?\s*(?:[x×]\s*\d|\/\s*\d|mm\b|["”″])`,
  String.raw`\bpouces?\b`, String.raw`(?<![\p{L}\p{N}])L\s*=`, String.raw`\+(?!\d)`, "[(,;:]",
].join("|"), "iu");
// A thickness (« ép. », « Ép. 1 », « épaisseur »): its lowercase « p » keeps it from a network code such as « EP ».
const HEAD_THICKNESS_STOP = /(?<![\p{L}\p{N}])[EeÉé]p(?:ais|aisseur)?(?![\p{L}\p{N}])/u;
// Materials a plan prints in a head that the vocabulary's patterns do not read, in any case: a trade name of multilayer
// tube (« Fluxo »), copper with its size (« Cu22 »), PVC with a suffix (« PVCP »), a lone « PE ».
const HEAD_MATERIAL_STOP = /(?<![\p{L}\p{N}])(?:fluxo|pvc[a-z]*|cu\s*\d|pe)(?![\p{L}])/iu;
/** The aliases of a vocabulary as the bench's reader of designations matches them (bench/item-keys.ts compileAliases). */
function aliasPatterns<T extends string>(vocabulary: Record<T, KeyInfo>) {
  return (Object.keys(vocabulary) as T[]).flatMap((code) => [...new Set([code, ...vocabulary[code].aliases])].map((raw) => {
    const alias = stripAccents(raw);
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    return { code, length: alias.length, pattern: aliasPattern(alias, escaped) };
  })).sort((left, right) => right.length - left.length);
}
const NETWORK_ALIAS_PATTERNS = aliasPatterns(PIPE_NETWORKS);
const MATERIAL_ALIAS_PATTERNS = aliasPatterns(MATERIALS);

/** The codes a text names as that reader reads them: longest alias first, never two overlapping. */
function aliasCodes<T extends string>(text: string, patterns: ReadonlyArray<{ code: T; pattern: RegExp }>) {
  const plain = stripAccents(text);
  const taken: Array<[number, number]> = [];
  const codes = new Set<T>();
  for (const { code, pattern } of patterns) {
    for (const found of plain.matchAll(pattern)) {
      const start = found.index, end = start + found[0].length;
      if (taken.some(([from, to]) => start < to && from < end)) continue;
      taken.push([start, end]);
      codes.add(code);
    }
  }
  return codes;
}

/** Folded codes and aliases of the vocabulary (foldSubNetwork) to the networks they name: « EUEV » names EUV, « EGA » CHW-S. */
const NAMED_BY = new Map<string, Set<NetworkCode>>();
for (const [code, info] of Object.entries(PIPE_NETWORKS) as Array<[NetworkCode, KeyInfo]>) {
  for (const name of [code, ...info.aliases]) {
    const folded = foldSubNetwork(name);
    NAMED_BY.set(folded, (NAMED_BY.get(folded) ?? new Set<NetworkCode>()).add(code));
  }
}

/** Whether a network has a supply and a return (CHW, CHW-S, CHW-R…): only then is « S », « A » or « R » a direction of it. */
function isDirected(network: NetworkCode) {
  return DIRECTED[network] !== undefined
    || Object.values(DIRECTED).some((directed) => directed?.supply === network || directed?.return === network);
}

// The materials as a head stops at them: in any case (« dn 22 », « CUIVRE », « cu », « Pehd »), as plans print them.
const anyCase = (pattern: RegExp) => new RegExp(pattern.source, pattern.flags.includes("i") ? pattern.flags : `${pattern.flags}i`);
const HEAD_MATERIAL_PATTERNS = MATERIAL_PATTERNS.map(({ pattern }) => anyCase(pattern));
const HEAD_MATERIAL_ALIAS_PATTERNS = MATERIAL_ALIAS_PATTERNS.map(({ pattern }) => anyCase(pattern));

/** The first index where a head stops (HEAD_STOP), its length when it never does. */
function headStop(text: string) {
  const stops = [HEAD_STOP.exec(text)?.index, HEAD_THICKNESS_STOP.exec(text)?.index, HEAD_MATERIAL_STOP.exec(text)?.index, ...HEAD_MATERIAL_PATTERNS.map((pattern) => pattern.exec(text)?.index)];
  const plain = stripAccents(text);
  for (const pattern of HEAD_MATERIAL_ALIAS_PATTERNS) for (const found of plain.matchAll(pattern)) stops.push(found.index);
  // A bare number is a size only right after a network's code or alias (« EF 22 », « EU 100 PVC »): after another word it
  // belongs to it (« EF Lot 2 », « EF Bât 1 »).
  for (const found of text.matchAll(BARE_NUMBER)) {
    const before = text.slice(0, found.index).trimEnd().split(/[\s\-/.]+/).at(-1) ?? "";
    if (NETWORK_TOKENS[normalizeToken(before)] !== undefined || NAMED_BY.has(foldSubNetwork(before))) stops.push(found.index);
  }
  return Math.min(text.length, ...stops.filter((index): index is number => index !== undefined));
}
const BARE_NUMBER = /(?<=\s)\d+(?:[.,]\d+)?(?![\p{L}\p{N}])/gu;

/** The words of a head with where each starts and ends (« R-1 » is one word, not a return and a 1). */
function headWords(head: string) {
  return [...head.matchAll(/(?<![\p{L}\p{N}])[RN][+-]\d{1,2}(?![\p{L}\p{N}])|sous-sol|[^\s\-/.]+/giu)]
    .map((found) => ({ text: found[0], start: found.index, end: found.index + found[0].length, token: normalizeToken(found[0]) }));
}

/** The head without its place words (isPlaceWord), its other words and the separators before them kept as printed. */
function withoutPlaces(head: string) {
  const words = headWords(head);
  // « à » only as printed with its accent: « A » is a supply, or a letter of a sub-network (« CS-ESC A »).
  const place = words.map((word) => isPlaceWord(word.token.replace(/-/g, "")) || LEVEL_WORD.test(word.text) || /^[àÀ]$/.test(word.text));
  words.forEach((word, index) => {
    if (index > 0 && place[index - 1] && PLACE_COMPLEMENTS[words[index - 1].token]?.has(word.token)) place[index] = true;
  });
  const kept = words.filter((_, index) => !place[index]);
  const printed = kept.map((word, index) => {
    if (index === 0) return word.text;
    const before = words[words.indexOf(word) - 1];
    return head.slice(before.end, word.start) + word.text;
  }).join("");
  return { printed: printed.trim(), segments: kept.map((word) => word.token) };
}

/**
 * The network a head names through its segments (networkOfSegments: « EF-Nord » is EF, « ECS-Lot2 » ECS, « EG-A » CHW-S),
 * and the sub-network it prints, read thus:
 * - the head stops before a size, a note or a material (« EF-Nord DN 22 », « CS-ESC B2 Acier galva » are « EF-Nord »,
 *   « CS-ESC B2 »);
 * - its place words go, wherever they stand (« EF RDC Nord » and « EF R+1 Nord » are « EF Nord », « EP ext » is « EP »);
 * - what is left is a sub-network when one of its segments is no word of the vocabulary: no network code or alias token
 *   (NETWORK_TOKENS), and no direction of a network that has one (« EG-A », « CHW-S »; « ECS-A » is a sub-network). So
 *   « EF », « EFS », « AEP », « EU/EV », « EG-A » print none; « EF-Nord » (NORD), « EFS-Lot » (LOT) one;
 * - it is kept as printed (case and separators), at most SUB_NETWORK_MAX_LENGTH characters.
 * A head naming no network, or two, is null. A head that would read as another network once folded (« EU-G » is EUG), or
 * that names another network (« EF-Incendie »), keeps its network without a sub-network: the line reads as before.
 * A code only its page can read (PAGE_CODES) names `known`, the network the page gave it; « read » for a text the reading
 * itself kept: its page bore the code out.
 */
export function networkOfHead(text: string, known: NetworkCode | "read" | null = null): NetworkHead | null {
  const pageCode = (token: string) => (known === "read" || PAGE_CODES[token] === known ? PAGE_CODES[token] : undefined);
  const tokenOf = (token: string) => NETWORK_TOKENS[token] ?? pageCode(token);
  const clean = cleanLabelText(text);
  const stopped = clean.slice(0, headStop(clean)).replace(/[\s\-/.]+$/, "");
  // Only what follows a network's code can name a sub-network: words before it are the article's (« Canalisations EF »,
  // « Collecteur EP », « Évacuation EV »).
  const code = headWords(stopped).find((word) => tokenOf(word.token) !== undefined);
  const head = code ? stopped.slice(code.start) : stopped;
  const { printed, segments } = withoutPlaces(head);
  const network = segments.length === 0 ? null : networkOfSegments(segments) ?? pageCode(segments[0]) ?? null;
  if (!network) return null;
  const directed = isDirected(network);
  const vocabularyOnly = segments.every((segment) => (tokenOf(segment) !== undefined && !PART_CODES.has(segment))
    || (directed && (SUPPLY.has(segment) || RETURN.has(segment))) || neutralSegment(segment));
  const folded = foldSubNetwork(printed);
  const readsOther = [...(NAMED_BY.get(folded) ?? [])].some((code) => code !== network) || (NETWORK_TOKENS[folded] ?? network) !== network
    || [...aliasCodes(printed, NETWORK_ALIAS_PATTERNS)].some((code) => code !== network);
  return { network, subNetwork: !vocabularyOnly && printed.length <= SUB_NETWORK_MAX_LENGTH && !readsOther ? printed : null };
}

const MATERIAL_WORD = /^(?:CU\d*|CUIVRE|PE|PER|PEX|PEHD|PE100|PVC[A-Z]*|FLUXO|MULTICOUCHE|INOX|ACIER|FONTE|SMU|GALVA[A-Z]*)$/;

/**
 * A segment that never makes a sub-network on its own: one without a letter (a size, « 22 »), an ordinal (« 1er »,
 * « 2ème »), a material, a level (« N+1 », « Niv1 »), a length (« L=12M ») or a word that qualifies the fluid or the run (QUALIFIER_WORDS).
 */
function neutralSegment(segment: string) {
  return !/[A-Z]/.test(segment) || /^\d+(?:ER|ERE|E|EME|ND|NDE)$/.test(segment) || MATERIAL_WORD.test(segment) || LEVEL_WORD.test(segment) || /^(?:NIV|NIVEAU)\d{0,2}$/.test(segment)
    || /^L=/.test(segment) || QUALIFIER_WORDS.has(segment) || isPlaceWord(segment);
}

/** The head of a pipe label: before its first « - » between spaces (parsePipeLabel), else the label, which networkOfHead stops. */
export function pipeLabelHead(text: string) {
  const clean = cleanLabelText(text);
  return clean.split(/\s-\s|\s–\s/)[0].trim();
}

/**
 * The spelling of a sub-network several runs or lines print alike once folded (« EF-Nord », « EF Nord »): the most
 * printed, then the first in UTF-16 code-unit order (« EF-Nord » before « EF-nord », uppercase first), whatever the
 * drawing order.
 */
export function preferredSpelling(counts: ReadonlyMap<string, number>) {
  return [...counts].sort(([left, a], [right, b]) => b - a || (left < right ? -1 : left > right ? 1 : 0))[0]?.[0] ?? null;
}

/** A sub-network compared without case, accents nor anything but letters and digits: « EF-Nord » is « ef nord ». */
export function foldSubNetwork(value: string) {
  return stripAccents(value).toUpperCase().replace(/[^A-Z0-9]/g, "");
}

const subNetworks = new Map<string, string | null>();

/**
 * The sub-network a pipe label prints for a run of `network` (its head, networkOfHead), or null: a label without one,
 * a run without label, or a label whose head names another network than the run's (even its parent or a member: the
 * designation would then read two networks).
 */
export function subNetworkOfLabel(label: string | null | undefined, network: NetworkCode | null): string | null {
  if (!label || network === null) return null;
  const key = `${network}\u0000${label}`;
  const known = subNetworks.get(key);
  if (known !== undefined) return known;
  const head = networkOfHead(pipeLabelHead(label), network);
  const subNetwork = head?.network === network ? head.subNetwork : null;
  if (subNetworks.size > 10_000) subNetworks.clear();
  subNetworks.set(key, subNetwork);
  return subNetwork;
}
