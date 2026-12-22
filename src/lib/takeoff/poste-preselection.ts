import { readInchSizes, readItemKey } from "@/lib/takeoff/bench/item-keys";
import { normalizeTakeoffZone, takeoffLevelTokens } from "@/lib/takeoff/page-triage";
import { findNetworkDiameterEntries } from "@/lib/takeoff/rules/network-diameters";
import { MATERIALS, NETWORKS, PIPE_NETWORKS, type MaterialCode, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { toUnitToken } from "@/lib/takeoff/units";
import { parsePipeLabel, printedSize } from "@/lib/takeoff/vectors/vocabulary";

/**
 * « Postes compatibles » (TI-807): when the member points at something on the plan (a printed run selected with « Suivre
 * un trait », the stroke being traced, a printed label tapped), the postes of the list that it may belong to, ranked, each
 * with why in a few words (« EU Ø100 · PVC · ml »). A ranking and a suggestion only: nothing here assigns a quantity, and
 * a clue with nothing readable ranks nothing (the list stays as it is).
 *
 * What is compared, each read with the takeoff's own readers, never a new vocabulary:
 * - the network, the size (DN or Ø) and the material of the clue, read in the printed label next to what was pointed
 *   (vectors/vocabulary.ts parsePipeLabel), and of each poste, read in its designation then its sections
 *   (bench/item-keys.ts readItemKey); two sizes are the same tube when the diameter table gives them an outer diameter
 *   in common (rules/network-diameters.ts), else when they print the same number;
 * - the measure: a length goes to a poste in metres, a mark to a poste counted in units; a lump sum (Ft, ens) takes none;
 * - the levels and zones of the sheet (its plan's name, else the one level its page prints) against those the poste
 *   names (page-triage.ts takeoffLevelTokens), when it names one.
 * An attribute both sides read and that differs rules the poste out; one side without it neither helps nor rules out.
 * A poste is proposed only when its network, its size or its material agrees: a unit alone proposes nothing.
 */

export type PreselectionMeasure = "length" | "surface" | "count";

/** What was pointed, as the plan says it. */
export type PlanClue = {
  network: NetworkCode | null;
  material: MaterialCode | null;
  /** The material as the label prints it (« PVC », « Fonte SMU »), for the reasons. */
  materialLabel: string | null;
  /** The size as the label prints it, « DN 100 » or « Ø 110 ». */
  size: string | null;
  /** What the gesture measures: a run or a stroke is a length (a surface in m²), a mark a count; null for a label alone. */
  measure: PreselectionMeasure | null;
  /** The sheet's levels and zones (« R+1 », « Z2 »). */
  places: readonly string[];
  /** The printed text read, as printed: the clue's source. */
  printed: string | null;
};

/** A poste of the list as the ranking reads it. */
export type PreselectionPoste = { itemId: string; label: string; sectionPath: readonly string[]; expectedUnit: string | null };

export type PosteMatch = {
  itemId: string;
  score: number;
  /** What agrees, in a few words, in the order network and size, material, unit, place: « EU Ø100 · PVC · ml ». */
  reasons: string;
  /** How many of the network, the size and the material agree (preselectedMatch). */
  agreeing: number;
};

type PosteKey = {
  networks: readonly NetworkCode[];
  material: MaterialCode | null;
  /** The sizes it prints: one for a tube, two for a reducer (« Ø100 Ø50 »); none when it prints none or none is readable. */
  sizes: ReadonlyArray<{ printed: string; outer: readonly number[] }>;
  measure: PreselectionMeasure | null;
  places: readonly string[];
};

const LENGTH = new Set(["m", "ml", "mm", "cm", "km", "mlin", "metre", "metres", "metrelineaire", "metreslineaires"]);
const SURFACE = new Set(["m2", "mm2", "cm2"]);
const COUNT = new Set(["u", "un", "unite", "unites", "unit", "units", "pce", "piece", "pieces", "pcs", "pc", "nb"]);

/** What a poste's unit measures; null for a lump sum (Ft, ens, lot) or a unit the plan does not measure (kg). */
export function preselectionMeasureOf(unit: string | null | undefined): PreselectionMeasure | null {
  if (!unit) return null;
  const token = toUnitToken(unit);
  return LENGTH.has(token) ? "length" : SURFACE.has(token) ? "surface" : COUNT.has(token) ? "count" : null;
}

const MEASURE_WORDS: Record<PreselectionMeasure, string> = { length: "ml", surface: "m²", count: "u" };

/** The levels (RDC, R+n, R-n, SSn) and the zone (Zn) a text names, in text order, each once. */
export function placesOf(texts: readonly string[]): string[] {
  const found = texts.flatMap((text) => [...takeoffLevelTokens(text), ...[normalizeTakeoffZone(text)].filter((zone): zone is string => zone !== null)]);
  return [...new Set(found)];
}

/**
 * The sheet's places: those its plan's name gives; else the one level and the one zone its page prints (a page printing
 * two levels, a note « vers R+2 » beside its title block, proves neither).
 */
export function sheetPlaces(planName: string | null, pageTexts: readonly string[]): string[] {
  const named = placesOf(planName ? [planName] : []);
  if (named.length) return named;
  const printed = placesOf(pageTexts);
  const levels = printed.filter((place) => !place.startsWith("Z"));
  const zones = printed.filter((place) => place.startsWith("Z"));
  return [...(levels.length === 1 ? levels : []), ...(zones.length === 1 ? zones : [])];
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/**
 * A size as printed, once the inch sizes are read (bench/item-keys.ts readInchSizes, as every reader of designations
 * reads them): a DN, a diameter, an ID/OD pair (« 20/22 »). A fraction still followed by its inch mark is never a pair.
 * « 400x200 » (a duct) or « 3x2,5 » (a cable) are the dimensions of other trades, never a pipe's.
 */
const PRINTED_SIZE = new RegExp([
  String.raw`(?:\bdn|[øφ⌀])\s*\d+(?:[.,]\d+)?`,
  String.raw`(?<![\d.,/])\d+(?:[.,]\d+)?\s*\/\s*\d+(?:[.,]\d+)?(?![\d.,"])`,
].join("|"), "gu");

function outerDiameters(size: string, network: NetworkCode | null, material: MaterialCode | null) {
  return [...new Set(findNetworkDiameterEntries(size, network, material).map((entry) => entry.od_mm))];
}

/** Each poste read once (the list keeps its objects while it is not read again): a new clue ranks without reading it again. */
const posteKeys = new WeakMap<PreselectionPoste, PosteKey>();

/** The network, material and size a poste names, read in its designation then in its sections (the nearest first). */
export function readPosteKey(poste: PreselectionPoste): PosteKey {
  const known = posteKeys.get(poste);
  if (known) return known;
  const key = readKey(poste);
  posteKeys.set(poste, key);
  return key;
}

function readKey(poste: PreselectionPoste): PosteKey {
  // Read as a length whatever its unit: a fitting counted in units names its network and size the same way. The
  // designation first, then each section on its own, the nearest first: an attribute the designation leaves out is the
  // nearest section's that names it, never a further one's (« EU » under « EU/EV » is EU alone). A section naming two
  // networks gives them as an ambiguity, and none further up is read for the network.
  // The size the generic reader leaves out (stainless drainage Ø110, Ø125) is kept as printed (parsePipeLabel), each text on
  // its own, to be read below in the series of the poste's network. A size the generic reader resolves is the one kept
  // (« 20/22 Ø22 », « DN100 Ø100 » print one tube twice); a text printing two it does not resolve (a reducer,
  // « Ø100 Ø50 ») gives each, and none further up is read for the size.
  const read = (category: string | null) => {
    const reading = readItemKey({ designation: poste.label, category, unit: "ml" }, { rooms: [] });
    const key = reading.status === "out_of_score" ? null : reading.key;
    const networks = key?.network ? [key.network]
      : reading.status === "unreadable" && reading.reason === "network_ambiguous" ? reading.among as NetworkCode[] : [];
    const text = category ?? poste.label;
    const printed = printedSizes(text);
    const pipe = parsePipeLabel(text);
    const dnAmbiguous = reading.status === "unreadable" && reading.reason === "dn_ambiguous";
    const sizes: PrintedSize[] = key?.dn ? [{ printed: key.dn.printed, generic: key.dn.entries.map((entry) => entry.od_mm) }]
      : printed.length > 1 ? printed.map((size) => ({ printed: size, generic: [] }))
        : dnAmbiguous ? [] : pipe.dn !== null ? [{ printed: printedSize(pipe.dn, pipe.notation), generic: [] }] : [];
    // A text naming a size it cannot read (two sizes the generic reader hesitates between) still names it.
    const namesSize = sizes.length > 0 || dnAmbiguous;
    return { networks, material: key?.material ?? null, sizes, namesSize };
  };
  let { networks, material, sizes, namesSize } = read(null);
  for (const section of [...poste.sectionPath].reverse()) {
    if (networks.length && material && namesSize) break;
    const found = read(section);
    if (!networks.length) networks = found.networks;
    material ??= found.material;
    if (!namesSize) ({ sizes, namesSize } = found);
  }
  // Each size read in the series of the poste's network and material, as the label's is (sizeFacet): the generic reader
  // leaves out some series (stainless drainage), which would make an identical label and poste disagree. A size it does
  // not read at all is kept as printed, with no outer diameter when no series of the poste has it (sizeFacet reads it
  // in the label's network, else compares the numbers printed).
  const resolved = sizes.map(({ printed, generic }) => {
    const series = networks.length === 1 ? outerDiameters(printed, networks[0]!, material) : [];
    return { printed, outer: series.length ? series : [...new Set(generic)] };
  });
  return { networks, material, sizes: resolved, measure: preselectionMeasureOf(poste.expectedUnit),
    places: placesOf([poste.label, ...poste.sectionPath]) };
}

type PrintedSize = { printed: string; generic: readonly number[] };

/**
 * The sizes a text prints, each once, as a label prints them (« Ø 100 », « DN 100 », « 20/22 »), its inches as the
 * generic reader reads them (« 1"1/4 », « 1/2" »).
 */
function printedSizes(text: string) {
  const inches = readInchSizes(fold(text));
  const others = (inches.rest.match(PRINTED_SIZE) ?? []).map((size) => {
    const compacted = size.replace(/\s+/g, "");
    const value = /\d+(?:[.,]\d+)?$/.exec(compacted)?.[0] ?? compacted;
    if (compacted.startsWith("dn")) return `DN ${value}`;
    if (/^[øφ⌀]/u.test(compacted)) return `Ø ${value}`;
    return compacted;
  });
  return [...new Set([...inches.sizes, ...others])];
}

/** A reducer may print two explicit DNs even when neither is in the material's catalogue. */
export function hasConflictingNominalSizes(text: string) {
  const values = printedSizes(text).filter(size => size.startsWith("DN ")).map(size => Number(size.slice(3).replace(",", ".")));
  return new Set(values).size > 1;
}

/**
 * A network and the confounded one that holds it: EU or EV and EU/EV printed together, a supply or a return and its
 * network both ways (CHW-S and CHW). EU and EV, or a supply and its return, are two networks.
 */
function holds(confounded: NetworkCode, network: NetworkCode) {
  return confounded === "EUV" ? network === "EU" || network === "EV" : network.replace(/-[SR]$/, "") === confounded && network !== confounded;
}
const related = (left: NetworkCode, right: NetworkCode) => holds(left, right) || holds(right, left);

const MATERIAL_FAMILY: Partial<Record<MaterialCode, string>> = {
  "inox-304l": "inox", "inox-316l": "inox", "acier-noir": "acier", "acier-galvanise": "acier", "pvc-pression": "pvc",
};
const materialFamily = (material: MaterialCode) => MATERIAL_FAMILY[material] ?? material;

/** How a size is printed: a DN, a diameter, inches, an ID/OD pair. */
const notationOf = (size: string) => /^dn/i.test(size) ? "dn" : /^[øφ⌀]/iu.test(size) ? "diameter" : /["″”]|''|pouce/iu.test(size) ? "inch"
  : size.includes("/") ? "pair" : "other";
const number = (size: string) => /\d+(?:[.,]\d+)?/.exec(size)?.[0].replace(",", ".") ?? null;
/** « Ø 100 » as the reasons print it: « Ø100 », « DN100 ». */
const compact = (size: string) => size.replace(/\s+/g, "");

function capitalised(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

type Facet = { score: number; words: string | null } | "conflict" | null;

function networkFacet(clue: PlanClue, poste: PosteKey): Facet {
  if (!clue.network || !poste.networks.length) return null;
  // As a plan prints it: « EU/EV », not its code.
  const words = NETWORKS[clue.network].aliases[0] ?? clue.network;
  if (poste.networks.includes(clue.network)) return { score: 4, words };
  return poste.networks.some((network) => related(network, clue.network!)) ? { score: 3, words } : "conflict";
}

function sizeFacet(clue: PlanClue, poste: PosteKey): Facet {
  if (!clue.size || !poste.sizes.length) return null;
  const words = compact(clue.size);
  const network = clue.network ?? poste.networks[0] ?? null;
  const material = clue.material ?? poste.material;
  // Read in the series of that network and material, else of the network alone, else in the whole table: a copper pair
  // read against a PVC poste is still a copper tube's outer diameter.
  const resolve = (size: string) => {
    for (const [inNetwork, ofMaterial] of [[network, material], [network, null], [null, null]] as const) {
      const found = outerDiameters(size, inNetwork, ofMaterial);
      if (found.length) return found;
    }
    return [];
  };
  const outer = resolve(clue.size);
  // Each size of the poste on its own (a reducer agrees with either end); a poste naming no network, or a size no series
  // of its own has, read in the label's (« Tube inox Ø125 » under EU). Two sizes no series tells are compared by their
  // number in one notation only (Ø37 is not Ø110); in two not comparable (an inch, a DN), they neither agree nor differ.
  const scores = poste.sizes.map((size) => {
    const theirs = size.outer.length ? size.outer : resolve(size.printed);
    if (outer.length && theirs.length) return outer.some((value) => theirs.includes(value)) ? 4 : 0;
    // An outer diameter printed (Ø, in mm) against one resolved on the other side: the same tube only at that diameter,
    // known to the table or not (« Ø37 » is not the 22 mm of « 20/22 »).
    const explicit = (printed: string, resolved: readonly number[]) => notationOf(printed) === "diameter" && resolved.length > 0
      ? (resolved.some((value) => Math.abs(value - Number(number(printed))) <= 0.5) ? 3 : 0) : null;
    const across = explicit(clue.size!, theirs) ?? explicit(size.printed, outer);
    if (across !== null) return across;
    if (notationOf(clue.size!) !== notationOf(size.printed)) return null;
    return number(clue.size!) === number(size.printed) ? 3 : 0;
  });
  const score = Math.max(0, ...scores.filter((value) => value !== null));
  return score ? { score, words } : scores.includes(null) ? null : "conflict";
}

function materialFacet(clue: PlanClue, poste: PosteKey): Facet {
  if (!clue.material || !poste.material) return null;
  const words = clue.materialLabel ? capitalised(clue.materialLabel) : capitalised(MATERIALS[clue.material].aliases[0] ?? clue.material);
  if (clue.material === poste.material) return { score: 2, words };
  return materialFamily(clue.material) === materialFamily(poste.material) ? { score: 1, words } : "conflict";
}

function measureFacet(clue: PlanClue, poste: PosteKey): Facet {
  if (!clue.measure) return null;
  return poste.measure === clue.measure ? { score: 1, words: MEASURE_WORDS[clue.measure] } : "conflict";
}

/**
 * Levels and zones compared each on its own: one both sides name and that differs is a conflict, even when the other
 * agrees (a sheet « R+1 zone 2 » and a poste under « R+2 zone 2 »).
 */
function placeFacet(clue: PlanClue, poste: PosteKey): Facet {
  const shared: string[] = [];
  for (const zone of [false, true]) {
    const ours = clue.places.filter((place) => place.startsWith("Z") === zone);
    const theirs = poste.places.filter((place) => place.startsWith("Z") === zone);
    if (!ours.length || !theirs.length) continue;
    const common = theirs.filter((place) => ours.includes(place));
    if (!common.length) return "conflict";
    shared.push(...common);
  }
  return shared.length ? { score: 2, words: shared.join(" ") } : null;
}

/** Whether a clue has anything to compare: a network, a size or a material (a unit alone ranks nothing). */
export function clueIsReadable(clue: PlanClue | null): clue is PlanClue {
  return Boolean(clue && (clue.network || clue.size || clue.material));
}

/**
 * The postes a clue may go to, best first: every attribute read on both sides agrees, and the network, the size or the
 * material is one of them. Equal scores keep the list's order. A clue with nothing readable ranks nothing.
 */
export function rankPostesForClue(clue: PlanClue | null, postes: readonly PreselectionPoste[]): PosteMatch[] {
  if (!clueIsReadable(clue)) return [];
  const ranked: Array<PosteMatch & { order: number }> = [];
  postes.forEach((poste, order) => {
    const key = readPosteKey(poste);
    const facets = [networkFacet(clue, key), sizeFacet(clue, key), materialFacet(clue, key), measureFacet(clue, key), placeFacet(clue, key)];
    if (facets.includes("conflict")) return;
    const [network, size, material, measure, place] = facets as Array<Exclude<Facet, "conflict">>;
    if (!network && !size && !material) return;
    const head = [network?.words, size?.words].filter(Boolean).join(" ");
    const reasons = [head || null, material?.words, measure?.words, place?.words].filter(Boolean).join(" · ");
    const score = facets.reduce((sum, facet) => sum + (facet && facet !== "conflict" ? facet.score : 0), 0);
    ranked.push({ itemId: poste.itemId, score, reasons, agreeing: [network, size, material].filter(Boolean).length, order });
  });
  return ranked.sort((left, right) => right.score - left.score || left.order - right.order)
    .map(({ itemId, score, reasons, agreeing }) => ({ itemId, score, reasons, agreeing }));
}

/**
 * The poste preselected among the ranked ones, on clear evidence only: the first, when it ranks strictly ahead of the
 * next and at least two of its network, size and material agree (the unit, which every run gives, proves nothing). A
 * size alone (« 20/22 »), a network alone or a tie lists the postes without preselecting any.
 */
export function preselectedMatch(matches: readonly PosteMatch[]): PosteMatch | null {
  const [first, second] = matches;
  return first && first.agreeing >= 2 && (!second || first.score > second.score) ? first : null;
}

/**
 * The clue a printed label gives (« EU - PVC Ø 100 »), read as the vector reading reads a pipe label (its network in its
 * head, the size with its notation), completed by the reader of designations for what that leaves out (a network after
 * the size, « Ø100 PVC EU »; « Cuivre » capitalised; an ID/OD pair, « 20/22 »).
 */
export function clueFromLabel(text: string, context: { measure: PreselectionMeasure | null; places: readonly string[] }): PlanClue {
  const label = parsePipeLabel(text);
  const loose = readItemKey({ designation: text, unit: "ml" }, { rooms: [] });
  const key = loose.status === "out_of_score" ? null : loose.key;
  const material = label.material ?? key?.material ?? null;
  // A text naming two networks, wherever they stand (« EF Cuivre 20/22 ECS »: two lines read as one), gives none.
  const several = loose.status === "unreadable" && loose.reason === "network_ambiguous";
  return {
    network: several ? null : label.network ?? key?.network ?? null, material,
    materialLabel: label.material ? label.materialLabel : material ? MATERIALS[material].aliases[0] ?? null : null,
    size: label.dn !== null ? printedSize(label.dn, label.notation) : key?.dn?.printed ?? null,
    measure: context.measure, places: context.places, printed: text.replace(/\s+/g, " ").trim(),
  };
}

/** The words of a pipe annotation, longest first: networks and materials as a plan prints them. */
const PIPE_WORDS = [...new Set([...Object.values(PIPE_NETWORKS), ...Object.values(MATERIALS)].flatMap(({ aliases }) => aliases).map(fold))]
  .sort((left, right) => right.length - left.length)
  .map((word) => new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu"));

/** A slope as a pipe annotation prints it: « pente 1 % »; a bare percentage (« 2 % ») only after a size (labelNamesPipe). */
const PRINTED_SLOPE = /\bpente\s*:?\s*\d+(?:[.,]\d+)?\s*%/gu;
const PERCENTAGE = /\d+(?:[.,]\d+)?\s*%/gu;
/** A size followed by its unit: « 20/22 mm », « Ø110mm ». */
const PRINTED_SIZE_UNIT = new RegExp(`(?:${PRINTED_SIZE.source})(?:\\s*mm(?![\\p{L}\\p{N}]))?`, "gu");

/**
 * A printed text that is a pipe annotation as « Postes compatibles » reads it (clueFromLabel), the pipe label's reader
 * leaving it out: nothing but a network, a material, a size (in mm or not) and a slope, in any order (« Cuivre 20/22 EF »,
 * « 20/22 », « 20/22 pente 1 % »), naming a network or a size. A title, a sheet number or a dimension printing other
 * words (« Feuille 20/22 ») is none.
 */
export function labelNamesPipe(text: string) {
  const inches = readInchSizes(fold(text).replace(PRINTED_SLOPE, " "));
  let rest = inches.rest;
  const clue = clueFromLabel(text, { measure: null, places: [] });
  // A percentage without « pente » is a slope only after a size, in a text naming a network or a material (« Ø110 mm
  // EU 2 % »): a title block's « 90 % EF » or « 20/22 90 % » is none.
  const percentages = [...rest.matchAll(PERCENTAGE)];
  if (percentages.length) {
    const sizes = [...inches.at, rest.search(PRINTED_SIZE)].filter((index) => index >= 0);
    const size = sizes.length ? Math.min(...sizes) : -1;
    if (size < 0 || percentages.some(({ index }) => index < size) || !(clue.network || clue.material)) return false;
    rest = rest.replace(PERCENTAGE, " ");
  }
  rest = rest.replace(PRINTED_SIZE_UNIT, " ");
  for (const word of PIPE_WORDS) rest = rest.replace(word, " ");
  if (/[\p{L}\p{N}]/u.test(rest)) return false;
  return clue.network !== null || clue.size !== null;
}

/**
 * A printed line that heads its own label as « Postes compatibles » reads it: one naming a network wherever it stands
 * (« Cuivre 20/22 ECS » under « EF » is another pipe's), as the pipe label's reader starts one at a network in its head.
 */
export function lineNamesNetwork(text: string) {
  const loose = readItemKey({ designation: text, unit: "ml" }, { rooms: [] });
  return loose.status !== "out_of_score" && (loose.key.network !== null || loose.status === "unreadable" && loose.reason === "network_ambiguous");
}

/** What a title block, a level or a mark prints before a size that is not a pipe's: « Repère DN100 », « Niveau Ø110 ». */
const DESIGNATOR = /^(?:rep(?:eres?)?|niv(?:eaux?)?|feuilles?|folios?|planches?|pages?|plans?|coupes?|details?|axes?|files?|zones?|locaux|local|indices?)(?![\p{L}\p{N}])/u;

/**
 * A block the pipe label's reader keeps whose size or network is not a pipe's (#1196): it names something else before its
 * size, no network (« Repère DN100 »), or prints a percentage no pipe slopes at (« EF 90 % », a progress). « Ø110
 * calorifugé » and « EU PVC DN100 pente 1 % » stay labels.
 */
export function labelNamesOtherThing({ text, label }: { text: string; label: { network: unknown } }) {
  const printed = fold(text).trim();
  if (label.network === null && DESIGNATOR.test(printed)) return true;
  return [...printed.replace(PRINTED_SLOPE, " ").matchAll(PERCENTAGE)].some(([value]) => parseFloat(value.replace(",", ".")) > 10);
}

/** How « Postes compatibles » groups the page's text into labels (vectors/labels.ts readLabelBlocks). */
export const PRESELECTION_LABEL_BLOCKS = { alsoKeeps: labelNamesPipe, alsoStarts: lineNamesNetwork };

/**
 * The clue of several labels read along what was pointed (a long run passes several): what they all agree on, the rest
 * left unread. Labels that disagree on everything give no clue.
 */
export function agreedClue(clues: readonly PlanClue[]): PlanClue | null {
  const [first, ...others] = clues;
  if (!first) return null;
  const same = <K extends "network" | "material" | "size">(key: K) => (others.every((clue) => clue[key] === first[key]) ? first[key] : null);
  const material = same("material");
  const agreed: PlanClue = { ...first, network: same("network"), material, materialLabel: material ? first.materialLabel : null, size: same("size"),
    printed: [...new Set(clues.map((clue) => clue.printed).filter(Boolean))].join(" / ") || null };
  return clueIsReadable(agreed) ? agreed : null;
}
