import { resolveNetworkSize } from "@/lib/takeoff/rules/network-diameters";
import { isTakeoffCountUnit, toUnitToken } from "@/lib/takeoff/units";
import { NETWORKS, type NetworkCode } from "@/lib/takeoff/trade-keys";
import {
  isDirectedFamily, networkOfLegendText, networkOfSegments, networksNamedAnywhere, networksNamedInFull, normalizeToken, parsePipeLabel,
} from "@/lib/takeoff/vectors/vocabulary";

/**
 * What a row of the BIM model and a poste of the list name, read the same way so that they can be compared (« Comparer à la
 * maquette »): a network, a diameter and a kind of element. The network and the size of a designation are read by the
 * takeoff's own readers (vocabulary.ts, network-diameters.ts); a network code they do not know (« EUH ») is kept as
 * printed, in capitals, and only ever matches the same code. Nothing is guessed: two networks, or no network, is no network.
 */

/** A network: a code of the takeoff vocabulary (« EU », « SPK »), or a code as printed (« EUH »). */
export type ModelNetwork = { key: string; label: string };

export type ElementKind = "tube" | "insulation" | "other";

export type ModelKey = {
  /** The identity of a network and diameter of the model, every level together. */
  key: string;
  /** As the model writes it: « Tube EUH · Ø 100 ». */
  label: string;
  category: string;
  kind: ElementKind;
  network: ModelNetwork | null;
  diameter: number | null;
};

export type PosteMeasure = "length" | "count" | "other";

export type PosteIdentity = {
  /** Networks the designation names (else its closest section): one is a network, several are an ambiguity. */
  networks: ModelNetwork[];
  networkSource: "label" | "section" | "ambiguous" | null;
  /** The size as printed (« Ø 100 » → 100), null without one. */
  printed: number | null;
  /** The other diameters the printed size names in its material's series (outer diameter, nominal DN). */
  equivalents: number[];
  measure: PosteMeasure;
  /** Metres per unit of the poste for a length (1 for m and ml), null otherwise. */
  metres: number | null;
  words: Set<string>;
  /** The designation names a fitting, a valve or an insulation of its own: never a model's tube, whatever its size. */
  notATube: boolean;
};

const TUBE_WORDS = new Set(["TUBE", "TUBES", "TUYAU", "TUYAUX", "TUYAUTERIE", "TUYAUTERIES", "CANALISATION", "CANALISATIONS",
  "CONDUITE", "CONDUITES", "CANA", "PIPE", "PIPES"]);
const INSULATION_WORDS = new Set(["CALORIFUGE", "CALORIFUGES", "CALORIFUGEAGE", "ISOLANT", "ISOLANTS", "ISOLATION", "CALO"]);
/** Words of a designation that say it is no pipe run, whatever its size: never compared to a model's tube. */
const NOT_A_TUBE = new Set([...INSULATION_WORDS, "RACCORD", "RACCORDS", "COUDE", "COUDES", "TE", "TES", "MANCHON", "MANCHONS",
  "REDUCTION", "REDUCTIONS", "VANNE", "VANNES", "ROBINET", "ROBINETS", "CLAPET", "CLAPETS", "COLLIER", "COLLIERS", "SUPPORT",
  "SUPPORTS", "FOURREAU", "FOURREAUX", "SIPHON", "SIPHONS", "REGARD", "REGARDS", "TAMPON", "TAMPONS", "BOUCHON", "BOUCHONS",
  "TRAVERSEE", "TRAVERSEES", "CALFEUTREMENT", "ESSAI", "ESSAIS", "DESINFECTION"]);

/** How a run's designation says it is insulated (« + calo », « + C13 », « calorifugé »), as the vocabulary reads it. */
const QUALIFYING_INSULATION = /\+\s*c(?:alo\b|\s*\d{2}\b)|calorifugée?s?(?![\p{L}])/iu;

/** Words of a text, in capitals without accents, apostrophes and punctuation. */
export function modelWords(text: string) {
  return normalizeToken(text).replace(/['’‘ʼ`´]/g, " ").split(/[^A-Z0-9+]+/).filter((word) => word.length > 0);
}

const singular = (word: string) => word.length > 3 ? word.replace(/[SX]$/, "") : word;

function vocabularyNetwork(code: NetworkCode): ModelNetwork {
  return { key: code, label: code };
}

/**
 * The network a model's text names: a code or a name of the takeoff vocabulary (« EF », « Eau froide », « Sprinkler »), else
 * a code as printed, one word of capitals and digits (« EUH »). Null for anything else.
 */
export function modelNetworkOf(text: string): ModelNetwork | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const known = networkOfLegendText(trimmed);
  if (known) return vocabularyNetwork(known);
  // One token, spaces allowed only around its separator (« EF / ECS »): « TUBE EU » is a category and a network, never the
  // code « TUBEEU ».
  const compact = normalizeToken(trimmed).replace(/\s*([/+-])\s*/g, "$1");
  if (/\s/.test(compact)) return null;
  if (/^[A-Z][A-Z0-9]{0,5}(?:[/+-][A-Z0-9]{1,6})?$/.test(compact) && /^[^a-z]+$/.test(trimmed)) return { key: compact, label: compact };
  return null;
}

/** Category and network of the model's « categorie_ou_reseau » (« Tube EUH »): the longest ending that names a network. */
export function splitModelLabel(label: string): { category: string; network: ModelNetwork | null } {
  const words = label.trim().split(/\s+/);
  for (let start = 0; start < words.length; start += 1) {
    const network = modelNetworkOf(words.slice(start).join(" "));
    if (network) return { category: words.slice(0, start).join(" "), network };
  }
  return { category: label.trim(), network: null };
}

export function elementKindOf(category: string): ElementKind {
  const words = modelWords(category);
  if (words.some((word) => INSULATION_WORDS.has(word))) return "insulation";
  if (!words.length || words.some((word) => TUBE_WORDS.has(word))) return "tube";
  return "other";
}

const diameterFormat = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
const formatDiameter = (value: number) => `Ø ${diameterFormat.format(value)}`;

export function modelKeyOf(row: { label: string; category: string | null; network: string | null; diameter: number | null }): ModelKey {
  const split = row.network !== null || row.category !== null
    ? { category: row.category ?? "", network: modelNetworkOf(row.network ?? "") }
    : splitModelLabel(row.label);
  const network = split.network;
  const category = split.category.trim();
  const kind = elementKindOf(category);
  const categoryKey = modelWords(category).map(singular).join(" ");
  const named = network ? `${category ? `${category} ` : ""}${network.label}` : row.label;
  return {
    key: `${categoryKey}|${network?.key ?? `?${normalizeToken(row.label)}`}|${row.diameter ?? ""}`,
    label: row.diameter === null ? named : `${named} · ${formatDiameter(row.diameter)}`,
    category,
    kind,
    network,
    diameter: row.diameter,
  };
}

const LENGTH_METRES: Record<string, number> = { m: 1, ml: 1, mm: 0.001, cm: 0.01 };

/** A compound code of the model (« ECS-NORD ») as a text writes it: its separator as is, nothing that prolongs it. */
// The non-word boundaries exclude a prolongation on either side, even
// with spaces around the separator (« ECS-NORD - EST », « EST / ECS-NORD »).
const WRITTEN_CODE = /(?=[A-Z0-9])(?<![A-Z0-9])(?<![A-Z0-9]\s*[/+-]\s*)[A-Z0-9]+[/+-][A-Z0-9]+(?![A-Z0-9])(?!\s*[/+-]\s*[A-Z0-9])/g;

/** Typographic dashes and minus signs stand for « - », within a code or prolonging it. */
const DASHES = /[\u2010-\u2015\u2212]/g;

type IndexedNetwork = { network: ModelNetwork; order: number };

/** Compile the model vocabulary once, including the fragments that rule out
 * a match. Keep the order of the file when several codes are named. */
export function indexModelNetworks(networks: readonly ModelNetwork[]) {
  const compounds = new Set<string>();
  const codes = new Map<string, IndexedNetwork>();
  const simple = new Map<string, IndexedNetwork>();
  for (const [order, network] of networks.entries()) {
    if ((NETWORKS as Record<string, unknown>)[network.key]) continue;
    const compound = /[/+-]/.test(network.key);
    const group = compound ? codes : simple;
    group.set(network.key, { network, order: group.get(network.key)?.order ?? order });
    if (compound) compounds.add(network.key.replace(/[/+-]/g, " "));
  }
  return { codes, compounds, simple };
}

type NetworkIndex = ReturnType<typeof indexModelNetworks>;

/** The model's compound codes a text writes in full, and the text left outside them, in capitals without accents. */
function compoundCodes(text: string, { codes, compounds }: NetworkIndex) {
  const normalized = normalizeToken(text.replace(DASHES, "-"));
  const found = new Set<IndexedNetwork>();
  const outside = !codes.size ? normalized : normalized.replace(WRITTEN_CODE, (match) => {
    const entry = codes.get(match);
    if (!entry) return match;
    found.add(entry);
    return " ".repeat(match.length);
  });
  // Only test what remains after exact matches. The same two words with another separator or in a longer code
  // are a reason to abstain, including when a known prefix would otherwise name its family (SPK+R1 + calo).
  const words = compounds.size ? modelWords(outside.replace(/\+/g, " ")) : [];
  const fragment = words.some((word, i) => {
    if (i === 0) return false;
    const pair = `${words[i - 1]} ${word}`;
    return compounds.has(pair) || compounds.has(pair.replace(/\d+$/, ""));
  });
  const ordered = [...found].sort((a, b) => a.order - b.order).map(({ network }) => network);
  return { found: ordered, outside, fragment };
}

/**
 * Networks a text names by their codes (one, or several: an ambiguity kept as such), a code of the model included. A
 * compound code of the model written in full (« ECS-NORD ») is one mention: its known codes (« ECS ») are read only
 * outside it, where any network named, by code or in full, is one more (« EV-NORD et eaux usées »). `read`: that text.
 */
function networksNamedBy(text: string, modelNetworks: NetworkIndex, parsed = parsePipeLabel(text).network) {
  const compound = compoundCodes(text, modelNetworks);
  const read = compound.found.length ? compound.outside : text;
  // Outside a compound code, a code stuck to a « + » is a code of its own (« ECS-NORD +EF »).
  const words = modelWords(compound.found.length ? read.replace(/\+/g, " ") : read);
  const networks = new Map<string, ModelNetwork>();
  // The size's series is the network's, a compound code's included (« ECS-NORD acier DN100 » is steel ECS).
  let known = parsed ?? networkOfSegments(modelWords(text));
  if (known && !compound.found.length) networks.set(known, vocabularyNetwork(known));
  // Every network the text names, even when its first words give one (« Tube EF et ECS Ø20 »): two stay an ambiguity. A
  // code with its direction is one mention (« CHW-S », « HW aller »): its family alone is not a second network.
  const refined = new Map<NetworkCode, NetworkCode>(), bare = new Set<NetworkCode>();
  words.forEach((word, index) => {
    const code = networkOfSegments([word]);
    if (!code) return;
    const directed = index + 1 < words.length ? networkOfSegments([word, words[index + 1]]) ?? code : code;
    if (directed !== code) refined.set(code, directed);
    else bare.add(code);
    networks.set(directed, vocabularyNetwork(directed));
  });
  for (const [family, directed] of refined) {
    if (bare.has(family)) continue;
    networks.delete(family);
    if (known === family) known = directed;
  }
  for (const network of compound.found) networks.set(network.key, network);
  const custom = words.map((word) => modelNetworks.simple.get(word)).filter((entry) => entry !== undefined);
  for (const { network } of custom.sort((a, b) => a.order - b.order)) networks.set(network.key, network);
  if (compound.found.length) {
    for (const code of networksNamedInFull(read)) if (!networks.has(code) && !refined.has(code)) networks.set(code, vocabularyNetwork(code));
  }
  return { known, networks, read, fragment: compound.fragment };
}

/**
 * Network, size and kind of measure of a poste, from its designation and unit. A designation that names no network takes
 * the one its closest section names (« Eaux usées », « Réseau EU »), the poste's own words first.
 */
export function posteIdentityOf(label: string, unit: string, source: readonly ModelNetwork[] | NetworkIndex,
  sections: readonly string[] = []): PosteIdentity {
  const modelNetworks = "codes" in source ? source : indexModelNetworks(source);
  // « ép. 19 », « Ep 13 mm »: a thickness, never the network EP.
  const text = label.replace(/(?<![\p{L}\p{N}])[ée]p(?:aisseur)?\.?\s*(?=\d)/giu, " ");
  const words = modelWords(text);
  const pipe = parsePipeLabel(text);
  const named = networksNamedBy(text, modelNetworks, pipe.network);
  let { known, networks } = named;
  // Two networks named in full (« Tube cuivre eau froide et ECS ») are an ambiguity, as two codes are; outside a compound
  // code of the model only (« EF/ECS »).
  const anywhere = networksNamedAnywhere(named.read);
  if (anywhere.length > 1 && networks.size < 2) for (const code of anywhere) networks.set(code, vocabularyNetwork(code));
  // One network named in full (« Tube cuivre eau froide Ø20 ») is the designation's own, before any section, and its
  // series resolves the size. A family whose direction is written in words (« retour eau glacée ») is not read so: its
  // direction is not read in full, so its section gives the network, as before.
  const directed = words.some((word) => word === "ALLER" || word === "DEPART" || word === "RETOUR");
  if (!networks.size && anywhere.length === 1 && !(directed && isDirectedFamily(anywhere[0]!))) {
    known = anywhere[0]!;
    networks.set(known, vocabularyNetwork(known));
  }
  let networkSource: PosteIdentity["networkSource"] = networks.size ? "label" : null;
  if (named.fragment) {
    // Neither exclude this poste as its family nor let a parent section silently assign it to another network.
    networks.clear();
    known = null;
    networkSource = "ambiguous";
  }
  // The closest section that names a network gives it, when it names one only: « EF / ECS » gives none, and so does
  // « Eau froide et eau chaude sanitaire », written in full; neither lets a further section give one.
  for (const title of networkSource ? [] : [...sections].reverse()) {
    const fromTitle = networksNamedBy(title, modelNetworks);
    if (fromTitle.fragment) break;
    const named = networkOfLegendText(title);
    if (!named && networksNamedAnywhere(title).length > 1) break;
    const found = named ? { known: named, networks: new Map([[named, vocabularyNetwork(named)]]) } : fromTitle;
    if (!found.networks.size) continue;
    if (found.networks.size === 1) {
      ({ known, networks } = found);
      networkSource = "section";
    }
    break;
  }
  const printed = pipe.dn;
  const equivalents = new Set<number>();
  if (printed !== null) {
    const size = resolveNetworkSize(`${pipe.notation ?? "DN"} ${printed}`, known, pipe.material);
    if (size.status === "resolved") {
      equivalents.add(size.size.od_mm);
      if (size.size.nominal_dn !== null) equivalents.add(size.size.nominal_dn);
    }
    equivalents.delete(printed);
  }
  const token = toUnitToken(unit);
  const metres = LENGTH_METRES[token] ?? null;
  // An insulation a run's designation qualifies it with (« Tube ECS cuivre Ø20 + calo », « calorifugé », « Tube cuivre
  // CALORIFUGE ») is the run's: only an insulation named first, or alone (« Calorifuge de tube cuivre »), is not a tube.
  const firstTube = words.findIndex((word) => TUBE_WORDS.has(word));
  const firstInsulation = words.findIndex((word) => INSULATION_WORDS.has(word));
  const qualifiedRun = firstInsulation > 0 && ((firstTube >= 0 && firstTube < firstInsulation) || QUALIFYING_INSULATION.test(text));
  const notATube = words.some((word) => NOT_A_TUBE.has(word) && !(qualifiedRun && INSULATION_WORDS.has(word)));
  return { networks: [...networks.values()], networkSource, printed, equivalents: [...equivalents], words: new Set(words.map(singular)),
    notATube, measure: metres !== null ? "length" : isTakeoffCountUnit(unit) ? "count" : "other", metres };
}

export type MatchVerdict =
  | { status: "matched"; key: string; how: "printed" | "series"; network: "label" | "section" }
  /** Several keys of the model fit the designation: none is chosen. */
  | { status: "ambiguous"; keys: string[]; reason: "networks" | "keys" }
  /** The designation names a network or a size that no key of the model has. */
  | { status: "absent" }
  /** Neither network nor size, or a network without size no key fits: no pipe run of the model to compare to. */
  | { status: "unread" };

function kindFits(key: ModelKey, poste: PosteIdentity) {
  if (key.kind === "tube") return poste.measure === "length" && !poste.notATube;
  // An insulation's size is its thickness: the designation's pipe size says nothing of it. Matched by hand only.
  if (key.kind === "insulation") return false;
  const category = modelWords(key.category).map(singular);
  return poste.measure !== "other" && category.length > 0 && category.every((word) => poste.words.has(word));
}

/**
 * The key of the model a poste is compared to, by its designation: the same network, the same kind of element and the
 * same printed size; failing a printed size, the outer diameter or DN that size names in its material's series. A poste
 * that names two networks, or fits several keys, stays unmatched: it is never guessed.
 */
export function matchPoste(poste: PosteIdentity, keys: readonly ModelKey[]): MatchVerdict {
  if (poste.networkSource === "ambiguous") return { status: "ambiguous", keys: [], reason: "networks" };
  if (!poste.networks.length && poste.printed === null) return { status: "unread" };
  if (poste.networks.length > 1) return { status: "ambiguous", keys: [], reason: "networks" };
  const network = poste.networks[0];
  // A size without network: a pipe the model may hold, under a network the designation does not say.
  if (!network) return { status: "absent" };
  const fitting = [...new Map(keys.map((key) => [key.key, key])).values()]
    .filter((key) => key.network?.key === network.key && kindFits(key, poste));
  const printed = fitting.filter((key) => key.diameter === poste.printed);
  const via = poste.networkSource ?? "label";
  if (printed.length === 1) return { status: "matched", key: printed[0].key, how: "printed", network: via };
  if (printed.length > 1) return { status: "ambiguous", keys: printed.map(({ key }) => key), reason: "keys" };
  const series = fitting.filter((key) => key.diameter !== null && poste.equivalents.includes(key.diameter));
  if (series.length === 1) return { status: "matched", key: series[0].key, how: "series", network: via };
  if (series.length > 1) return { status: "ambiguous", keys: series.map(({ key }) => key), reason: "keys" };
  // A fitting or an appliance of a network, without size: nothing of the model's pipes to say it is absent from.
  return { status: poste.printed === null ? "unread" : "absent" };
}

/** Narrow the search once per comparison. The keys are already unique by
 * identity. Keep excluded networks here: they still affect the verdict. */
export function modelMatcher(keys: ReadonlyMap<string, ModelKey>) {
  const byNetwork = new Map<string, Map<number | null, ModelKey[]>>();
  const position = new Map<ModelKey, number>();
  for (const key of keys.values()) {
    if (!key.network) continue;
    position.set(key, position.size);
    const diameters = byNetwork.get(key.network.key) ?? new Map<number | null, ModelKey[]>();
    byNetwork.set(key.network.key, diameters);
    const group = diameters.get(key.diameter);
    if (group) group.push(key);
    else diameters.set(key.diameter, [key]);
  }
  return (identity: PosteIdentity) => {
    // Match in model order even when several equivalent sizes fit.
    const network = identity.networks[0];
    const sizes = network && byNetwork.get(network.key);
    const direct = sizes?.get(identity.printed) ?? [];
    const candidates = identity.equivalents.length === 0 ? direct : [
      ...direct, ...identity.equivalents.flatMap((size) => sizes?.get(size) ?? []),
    ].sort((a, b) => position.get(a)! - position.get(b)!);
    return matchPoste(identity, candidates);
  };
}
