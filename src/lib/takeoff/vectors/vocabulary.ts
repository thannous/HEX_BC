import { MATERIALS, NETWORKS, type KeyInfo, type MaterialCode, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { stripAccents } from "@/lib/text/fold";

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
  ECS: "ECS", RECS: "RECS", EU: "EU", EV: "EV", EUV: "EUV", EUEV: "EUV", EUG: "EUG",
  EP: "EP", EPR: "EP", EPL: "EP", CS: "CS", COND: "COND", VP: "VP", GAZ: "GAZ", RIA: "RIA", SPK: "SPK",
  CHW: "CHW", EG: "CHW", EGVC: "CHW", CHWS: "CHW-S", CHWR: "CHW-R", EGA: "CHW-S", EGD: "CHW-S", EGR: "CHW-R",
  HW: "HW", EC: "HW", ECVC: "HW", HWS: "HW-S", HWR: "HW-R", ECA: "HW-S", ECD: "HW-S", ECR: "HW-R",
  GLY: "GLY", GLYS: "GLY-S", GLYR: "GLY-R", HRC: "HRC", HRCS: "HRC-S", HRCR: "HRC-R", CW: "CW", CWS: "CW-S", CWR: "CW-R",
};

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
  return name.replace(/(?:^|(?<=[_\s/]))(?:R[+-]\d{1,2}|RDC|SS\d{1,2})(?=$|[_\s/-])/gi, " ")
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
  const network = networkOfSegments(segments);
  if (network) return network;
  return OTHER_PRIORITY.find((candidate) => others.has(candidate)) ?? null;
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

// Air-duct codes of a French ventilation legend (TI-704): fresh, supply, return, rejected and extract air, smoke
// extraction and its make-up air, mechanical ventilation. None is a network code (NETWORK_TOKENS), and none a
// plumbing code: « EA » (softened water), « AE » or « AT » are left out, as the English forms are.
const AIR_DUCT_TOKENS = new Set(["AN", "AS", "AR", "ARJ", "AREJ", "AEX", "AX", "VMC", "EXD", "AND"]);

/**
 * The air-duct code a legend entry names (« AN », « AEX »), or null: the code alone, written in capitals, so that a
 * word of a sentence (« an », « as ») never reads as one.
 */
export function airDuctOfLegendCode(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed !== trimmed.toUpperCase()) return null;
  const compact = normalizeToken(trimmed).replace(/\s+/g, "");
  return AIR_DUCT_TOKENS.has(compact) && NETWORK_TOKENS[compact] === undefined ? compact : null;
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
  ["EAU FROIDE", "EF"], ["EAU FROIDE SANITAIRE", "EF"], ["EAU FROIDE ADOUCIE", "EFA"], ["EAU ADOUCIE", "EFA"],
  ["EAU CHAUDE SANITAIRE", "ECS"],
  ["BOUCLAGE EAU CHAUDE SANITAIRE", "RECS"], ["BOUCLAGE EAU CHAUDE", "RECS"], ["BOUCLAGE ECS", "RECS"],
  ["RETOUR EAU CHAUDE SANITAIRE", "RECS"], ["RETOUR ECS", "RECS"],
  ["EAUX USEES", "EU"], ["EAU USEE", "EU"], ["EAUX VANNES", "EV"], ["EAU VANNE", "EV"],
  ["EAUX USEES GRASSES", "EUG"], ["EAUX GRASSES", "EUG"], ["EAUX PLUVIALES", "EP"], ["EAU PLUVIALE", "EP"],
  ["COLONNE SECHE", "CS"], ["COLONNES SECHES", "CS"], ["CONDENSATS", "COND"],
  ["VENTILATION PRIMAIRE", "VP"], ["VENTILATIONS PRIMAIRES", "VP"], ["GAZ", "GAZ"], ["GAZ NATUREL", "GAZ"],
  ["ROBINET INCENDIE ARME", "RIA"], ["ROBINETS INCENDIE ARMES", "RIA"], ["SPRINKLER", "SPK"], ["SPRINKLERS", "SPK"],
  ["EAU GLACEE", "CHW"], ["EAU CHAUDE CHAUFFAGE", "HW"], ["CHAUFFAGE", "HW"], ["EAU GLYCOLEE", "GLY"],
] as const).map(([name, network]): [string[], NetworkCode] => [name.split(" "), network]).sort((left, right) => right[0].length - left[0].length);
const NAME_LINK_WORDS = new Set(["D", "DE", "DES", "L", "LES"]);
const NAME_SUPPLY = new Set(["ALLER", "DEPART"]);
const NAME_RETURN = new Set(["RETOUR"]);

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
 * existante »), « two » when it names two networks (« Eau froide et eau chaude sanitaire »).
 */
function networkOfName(text: string): NetworkCode | "two" | null {
  const words = normalizeToken(text).replace(/['’‘ʼ`´]/g, " ").split(/[^A-Z0-9]+/).filter((word) => word.length > 0 && !NAME_LINK_WORDS.has(word));
  const found = new Set<NetworkCode>();
  let supply = false, back = false;
  for (let index = 0; index < words.length;) {
    const name = NETWORK_NAMES.find(([parts]) => parts.every((part, offset) => words[index + offset] === part));
    if (name) {
      found.add(name[1]);
      index += name[0].length;
      continue;
    }
    if (NAME_SUPPLY.has(words[index])) supply = true;
    else if (NAME_RETURN.has(words[index])) back = true;
    else if (words[index] !== "ET") return null;
    index += 1;
  }
  if (found.size === 0) return null;
  const network = combinedNetwork(found);
  if (network === "two" || (!supply && !back)) return network;
  const directed = DIRECTED[network];
  if (!directed) return null;
  return supply === back ? network : supply ? directed.supply : directed.return;
}

/**
 * Whether a text names a network anywhere in it, however it is laid out (« B2 · ECS - cuivre DN 16 », « Eau chaude
 * sanitaire sous dalle »): one of its words is a network's code, or consecutive words a network's name. Wider than
 * networkOfLegendText, which wants the text to name one network and nothing else: it never gives a class, it only
 * keeps a guard from taking a network's row for another thing's (group-evidence.ts otherLegendRow, TI-704).
 */
export function mentionsNetwork(text: string) {
  const words = normalizeToken(text).replace(/['’‘ʼ`´]/g, " ").split(/[^A-Z0-9]+/).filter((word) => word.length > 0 && !NAME_LINK_WORDS.has(word));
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
  const words = normalizeToken(text).replace(/['’‘ʼ`´]/g, " ").split(/[^A-Z0-9]+/).filter((word) => word.length > 0 && !NAME_LINK_WORDS.has(word));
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
 */
export function networkOfLegendText(text: string): NetworkCode | null {
  const specification = legendPipeSpecification(text);
  if (specification) return specification.network;
  const code = networkOfLegendCode(text);
  if (code) return code;
  const bracketed = /^(.*?)\(([^()]*)\)\s*$/.exec(text.trim());
  if (!bracketed) {
    const named = networkOfName(text);
    return named === "two" ? null : named;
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
  { code: "cuivre", label: "cuivre", pattern: /\bcuivre\b|\bCu\b/ },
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

/** How a plan prints a size: a nominal DN (« DN 100 ») or an outer diameter (« Ø 110 »). */
export type SizeNotation = "DN" | "Ø";

/**
 * A size as its plan label prints it (TI-683, D7): « DN 100 » and « Ø 110 » are never rewritten into one another, the
 * series of the material and of its usage tells what tube each names. A size whose notation was not kept (a reading
 * of before TI-683) prints « DN n », as it always was.
 */
export function printedSize(dn: number, notation: SizeNotation | null | undefined) {
  return `${notation ?? "DN"} ${dn}`;
}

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

/**
 * Network, material and size of a pipe label (« EU - PVC Me DN 40 », « EG-A Plf - Inox 316L DN 22 +c20 »,
 * « EU - Fonte Ø 110 »): the size with the notation it is printed in.
 * The network is read in the head of the label (before its first « - » followed by a space, or its first
 * two words), so that a material or a note never reads as a network.
 */
export function parsePipeLabel(text: string): PipeLabel {
  const clean = text.replace(/[‐‑]/g, "-").replace(/\s+/g, " ").trim();
  const head = clean.split(/\s-\s|\s–\s/)[0] ?? clean;
  const headSegments = head.split(/[\s\-/.]+/).slice(0, 3).map(normalizeToken).filter(Boolean);
  let network = networkOfSegments(headSegments.slice(0, 2));
  if (!network && headSegments.length > 0) network = networkOfSegments(headSegments.slice(0, 1));
  const material = MATERIAL_PATTERNS.find((entry) => entry.pattern.test(clean)) ?? null;
  const nominal = /\bDN\s*(\d{1,4}(?:[.,]\d)?)\b/i.exec(clean);
  const dnMatch = nominal ?? /[Øø⌀∅]\s*(\d{2,4}(?:[.,]\d)?)\b/.exec(clean);
  const value = dnMatch ? Number(dnMatch[1].replace(",", ".")) : null;
  const dn = value !== null && Number.isFinite(value) ? value : null;
  const insulated = /\+\s*c\s*\d{2}\b|\+\s*calo\b|\bcalorifug/i.test(clean);
  // An unfamiliar abbreviation needs the syntax of a pipe label: uppercase designator, material and size.
  // Ordinary notes, bare sizes and material headings are not names of fluids.
  const code = /^([A-Z][A-Z0-9]{1,5}(?:[-.][A-Z0-9]{1,4})*\.?)\s+[-–—]\s+(.+)$/.exec(clean);
  let unlistedFluid: string | null = null;
  if (/^(?:EAU\s+MITIGEE|E[-.]M\.?)(?=$|[\s–—-])/u.test(normalizeToken(clean))) {
    unlistedFluid = "eau mitigée";
  } else if (network === null && dn !== null && code && !/^(?:DN|AXE|TYPE|REP|NOTE|NOTA|VOIR|COUPE|DETAIL|TUBE)$/.test(code[1])
    && !MATERIAL_PATTERNS.some(({ pattern }) => pattern.test(code[1]))
    && MATERIAL_PATTERNS.some(({ pattern }) => pattern.exec(code[2])?.index === 0)) {
    unlistedFluid = code[1];
  }
  return { ...(unlistedFluid ? { unlistedFluid } : {}), network, material: material?.code ?? null, materialLabel: material?.label ?? null, dn,
    notation: dn === null ? null : nominal ? "DN" : "Ø", insulated };
}

/** The longest sub-network kept (its head as printed): a longer head is a note, not a network's name. */
export const SUB_NETWORK_MAX_LENGTH = 24;

/** A network a head names, with the sub-network it prints beside its codes (« EF-Nord »), null when it prints none. */
export type NetworkHead = { network: NetworkCode; subNetwork: string | null };

// Words of a head that say on which level, where or in what state a pipe runs (« RDC », « R+1 », « Plf », « ext »,
// « existant », « à remplacer », « chute », « vide sanitaire »), and the link words between them: never a sub-network,
// wherever they stand in the head. Generic French words only, compared without case nor accents.
const PLACE_WORDS = new Set([
  "RDC", "RDJ", "SS", "SOUSSOL", "PLF", "PLAFOND", "FAUX", "FP", "SOL", "DALLE", "DALLES", "DALLAGE", "EN", "SOUS", "SUR", "DANS",
  "GAINE", "GAINES", "CANIVEAU", "CANIVEAUX", "ENTERRE", "ENTERREE", "APPARENT", "APPARENTE", "ENCASTRE", "ENCASTREE", "VS", "VT", "VIDE",
  "EXT", "EXTERIEUR", "EXTERIEURE", "INT", "INTERIEUR", "INTERIEURE", "TT", "EXISTANT", "EXISTANTE", "EXISTANTS", "EXISTANTES", "EXIST",
  "NEUF", "NEUVE", "CHUTE", "CHUTES", "DESCENTE", "DESCENTES", "COLONNE", "COLONNES", "MONTANTE", "MONTANTES", "VERTICALE", "VERTICAL",
  "HORIZONTALE", "HORIZONTAL", "CHAUFFERIE", "TERRASSE", "TOITURE", "COMBLES",
  "CONSERVE", "CONSERVEE", "CONSERVES", "MAINTENU", "MAINTENUE", "REMPLACER", "REMPLACE", "REMPLACEE", "DEPOSE", "DEPOSEE", "DEPOSER",
  "SUPPRIME", "SUPPRIMEE", "SUPPRIMER", "ABANDONNE", "ABANDONNEE", "CREER", "CREE", "CREEE", "NOUVEAU", "NOUVELLE", "PROJET",
  "AU", "AUX", "DE", "DU", "DES", "NIV", "NIVEAU", "NIVEAUX", "ETAGE", "ETAGES",
]);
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
    const caseSensitive = alias.replace(/[^A-Za-z]/g, "").length <= 2;
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    return { code, length: alias.length,
      pattern: new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, caseSensitive ? "gu" : "giu") };
  })).sort((left, right) => right.length - left.length);
}
const NETWORK_ALIAS_PATTERNS = aliasPatterns(NETWORKS);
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
for (const [code, info] of Object.entries(NETWORKS) as Array<[NetworkCode, KeyInfo]>) {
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

/** The head without its place words (PLACE_WORDS), its other words and the separators before them kept as printed. */
function withoutPlaces(head: string) {
  const words = headWords(head);
  // « à » only as printed with its accent: « A » is a supply, or a letter of a sub-network (« CS-ESC A »).
  const place = words.map((word) => PLACE_WORDS.has(word.token.replace(/-/g, "")) || LEVEL_WORD.test(word.text) || /^[àÀ]$/.test(word.text));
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
 */
export function networkOfHead(text: string): NetworkHead | null {
  const clean = text.replace(/[‐‑]/g, "-").replace(/\s+/g, " ").trim();
  const stopped = clean.slice(0, headStop(clean)).replace(/[\s\-/.]+$/, "");
  // Only what follows a network's code can name a sub-network: words before it are the article's (« Canalisations EF »,
  // « Collecteur EP », « Évacuation EV »).
  const code = headWords(stopped).find((word) => NETWORK_TOKENS[word.token] !== undefined);
  const head = code ? stopped.slice(code.start) : stopped;
  const { printed, segments } = withoutPlaces(head);
  const network = segments.length === 0 ? null : networkOfSegments(segments);
  if (!network) return null;
  const directed = isDirected(network);
  const vocabularyOnly = segments.every((segment) => NETWORK_TOKENS[segment] !== undefined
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
    || /^L=/.test(segment) || QUALIFIER_WORDS.has(segment) || PLACE_WORDS.has(segment);
}

/** The head of a pipe label: before its first « - » between spaces (parsePipeLabel), else the label, which networkOfHead stops. */
export function pipeLabelHead(text: string) {
  const clean = text.replace(/[‐‑]/g, "-").replace(/\s+/g, " ").trim();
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
  const head = networkOfHead(pipeLabelHead(label));
  const subNetwork = head?.network === network ? head.subNetwork : null;
  if (subNetworks.size > 10_000) subNetworks.clear();
  subNetworks.set(key, subNetwork);
  return subNetwork;
}
