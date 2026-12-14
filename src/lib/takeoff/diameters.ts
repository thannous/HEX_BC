import type { MaterialCode } from "@/lib/takeoff/trade-keys";

// Versioned diameter correspondence of the takeoff bench (TI-659), from public
// product standards only, no client data. A devis writes « 22x1,2 », a plan
// « DN 22 »: both resolve to one entry, and the truth key is one of that entry's
// keys (`dnKeysOf`). Thin-wall and plastic series are printed by their outer
// diameter (`plan_label: "outer_diameter"`), steel, welded stainless and cast
// iron by their nominal DN.
// - A plan may round an outer diameter to the millimetre (« DN 76 » for the
//   76.1x2 press stainless tube, « DN 89 » for 88.9): the label resolves to the
//   entry, whose truth key stays its outer diameter (`DN 76.1`); `DN 76` is no
//   truth key. The rounding never applies to a series printed by nominal DN.
// - « AxB » reads as outer diameter x wall only when B can be a wall (under a
//   quarter of A). Any other pair (« 20x25 », « 15x20 », a multilayer or PER
//   inner x outer pair) is an unmapped notation: no entry, unless an alias of
//   the table names it (none today), and the truth line is ambiguous with the
//   reason `diameter_notation: ...`.
// - When one text matches entries with different outer diameters, the case is
//   ambiguous and goes to the reviewer; this module never picks one.

// v2 (TI-664): copper 6 and 8 mm, cast iron DN 80, PE-X 40 to 63 and PP 16, sizes of the same standards the DN
// rule of the fixed rules reads (rules/network-diameters.ts).
export const DIAMETER_TABLE_VERSION = 3;

export const DN_KEY_PATTERN = /^DN \d+(?:\.\d+)?$/;

export type DiameterFamily =
  | "cuivre"
  | "inox-sertir"
  | "inox-soude"
  | "inox-evacuation"
  | "multicouche"
  | "per"
  | "pvc"
  | "pehd"
  | "pp"
  | "fonte-smu"
  | "acier";

type FamilyInfo = {
  label: string;
  standard: string;
  plan_label: "outer_diameter" | "nominal_dn";
  materials: readonly MaterialCode[];
};

const STAINLESS: readonly MaterialCode[] = ["inox", "inox-304l", "inox-316l"];

export const DIAMETER_FAMILIES: Record<DiameterFamily, FamilyInfo> = {
  cuivre: { label: "Tube cuivre", standard: "NF EN 1057", plan_label: "outer_diameter", materials: ["cuivre"] },
  "inox-sertir": {
    label: "Tube inox à sertir", standard: "NF EN 10312 série 2", plan_label: "outer_diameter", materials: STAINLESS,
  },
  "inox-soude": {
    label: "Tube inox soudé", standard: "NF EN ISO 1127, ISO 6708", plan_label: "nominal_dn", materials: STAINLESS,
  },
  "inox-evacuation": {
    label: "Tube inox d’évacuation (table provisoire)", standard: "NF EN 1124 (à recouper)",
    plan_label: "nominal_dn", materials: STAINLESS,
  },
  multicouche: { label: "Tube multicouche", standard: "NF EN ISO 21003", plan_label: "outer_diameter", materials: ["multicouche"] },
  per: { label: "Tube PER", standard: "NF EN ISO 15875", plan_label: "outer_diameter", materials: ["per"] },
  pvc: {
    label: "Tube PVC évacuation et pression", standard: "NF EN 1329-1, NF EN 1452",
    plan_label: "outer_diameter", materials: ["pvc", "pvc-pression"],
  },
  pehd: { label: "Tube PEHD", standard: "NF EN 12201", plan_label: "outer_diameter", materials: ["pehd"] },
  pp: { label: "Tube polypropylène", standard: "NF EN 1451, NF EN ISO 15874", plan_label: "outer_diameter", materials: ["pp"] },
  "fonte-smu": { label: "Fonte d'évacuation SMU", standard: "NF EN 877", plan_label: "nominal_dn", materials: ["fonte"] },
  acier: {
    label: "Tube acier", standard: "NF EN 10255 série moyenne, NF EN 10220", plan_label: "nominal_dn",
    materials: ["acier", "acier-noir", "acier-galvanise"],
  },
};

export type DiameterEntry = {
  family: DiameterFamily;
  /** Outer diameter in millimetres. */
  od_mm: number;
  /** Typical wall thickness in millimetres; informative, never used to match. */
  wall_mm: number | null;
  /** Nominal DN (ISO 6708 equivalence) when the standard or its usage gives one. */
  nominal_dn: number | null;
  /** Other spellings: French ID/OD pairs (« 20/22 », « 20/27 ») and inch sizes. */
  aliases: readonly string[];
};

export function entryId(entry: DiameterEntry) {
  return `${entry.family}:${entry.od_mm}`;
}

type Row = [od: number, wall: number | null, dn: number | null, ...aliases: string[]];

function series(family: DiameterFamily, rows: readonly Row[]): DiameterEntry[] {
  return rows.map(([od_mm, wall_mm, nominal_dn, ...aliases]) => ({ family, od_mm, wall_mm, nominal_dn, aliases }));
}

function outerDiameters(family: DiameterFamily, values: readonly number[]) {
  return series(family, values.map((od): Row => [od, null, null]));
}

export const DIAMETER_TABLE: readonly DiameterEntry[] = [
  ...series("cuivre", [
    [6, 1, null, "4/6"], [8, 1, null, "6/8"], [10, 1, null, "8/10"], [12, 1, 10, "10/12"], [14, 1, null, "12/14"], [15, 1, 12, "13/15"],
    [16, 1, null, "14/16"], [18, 1, 15, "16/18"], [22, 1, 20, "20/22"], [28, 1, 25, "26/28"],
    [32, 1, null, "30/32"], [35, 1, 32, "33/35"], [42, 1, 40, "40/42"], [54, 1, 50, "52/54"],
    [64, 2, null], [76.1, 2, 65], [88.9, 2, 80], [108, 2.5, 100],
  ]),
  ...series("inox-sertir", [
    [15, 1, 12], [18, 1, 15], [22, 1.2, 20], [28, 1.2, 25], [35, 1.5, 32], [42, 1.5, 40],
    [54, 1.5, 50], [76.1, 2, 65], [88.9, 2, 80], [108, 2, 100], [139.7, 2.6, 125], [168.3, 2.6, 150],
  ]),
  ...series("inox-soude", [
    [21.3, null, 15], [26.9, null, 20], [33.7, null, 25], [42.4, null, 32], [48.3, null, 40],
    [60.3, null, 50], [76.1, null, 65], [88.9, null, 80], [114.3, null, 100], [139.7, null, 125],
    [168.3, null, 150], [219.1, null, 200], [273, null, 250], [323.9, null, 300],
  ]),
  // TI-685: provisional drainage series, never an automatic admission. Blücher EuroPipe catalogue v24,
  // pp. 1–2; second-manufacturer cross-check remains open. In particular DN 90 → OD 82 is not frozen.
  ...series("inox-evacuation", [
    [40, null, 40], [50, null, 50], [75, null, 70], [82, null, null], [110, null, 100],
    [125, null, 125], [160, null, 150], [200, null, 200], [250, null, 250], [315, null, 300],
  ]),
  ...series("multicouche", [
    [14, 2, null], [16, 2, 12], [18, 2, null], [20, 2, 15], [26, 3, 20], [32, 3, 25],
    [40, 3.5, 32], [50, 4, 40], [63, 4.5, 50], [75, 5, 65],
  ]),
  ...series("per", [[12, 1.1, null], [16, 1.5, null], [20, 1.9, null], [25, 2.3, null], [32, 2.9, null], [40, 3.7, null], [50, 4.6, null],
    [63, 5.8, null]]),
  ...outerDiameters("pvc", [16, 20, 25, 32, 40, 50, 63, 75, 80, 90, 100, 110, 125, 140, 160, 200, 250, 315]),
  ...outerDiameters("pehd", [20, 25, 32, 40, 50, 63, 75, 90, 110, 125, 140, 160, 200, 250, 315]),
  ...outerDiameters("pp", [16, 20, 25, 32, 40, 50, 63, 75, 90, 110, 125, 160]),
  // NF EN 877 designates the 78 mm pipe DN 70; French catalogues print it DN 75.
  ...series("fonte-smu", [
    [48, null, 40], [58, null, 50], [78, null, 70], [78, null, 75], [83, null, 80], [110, null, 100], [135, null, 125],
    [160, null, 150], [210, null, 200], [274, null, 250], [326, null, 300],
  ]),
  ...series("acier", [
    [13.5, 2.3, 8, "1/4\"", "8/13"], [17.2, 2.3, 10, "3/8\"", "12/17"], [21.3, 2.6, 15, "1/2\"", "15/21"],
    [26.9, 2.6, 20, "3/4\"", "20/27"], [33.7, 3.2, 25, "1\"", "26/34"], [42.4, 3.2, 32, "1\"1/4", "33/42"],
    [48.3, 3.2, 40, "1\"1/2", "40/49"], [60.3, 3.6, 50, "2\"", "50/60"], [76.1, 3.6, 65, "2\"1/2", "66/76"],
    [88.9, 4, 80, "3\"", "80/90"], [114.3, 4.5, 100, "4\"", "102/114"], [139.7, 5, 125, "5\""],
    [168.3, null, 150, "6\""], [219.1, null, 200, "8\""], [273, null, 250, "10\""], [323.9, null, 300, "12\""],
  ]),
];

/** Canonical truth key of a DN or outer-diameter label: `DN 22`, `DN 76.1`. */
export function dnKey(value: number) {
  return `DN ${value}`;
}

/** Keys a plan may print for this entry: its label and, when known, its nominal DN. */
export function dnKeysOf(entry: DiameterEntry): string[] {
  const keys = DIAMETER_FAMILIES[entry.family].plan_label === "outer_diameter" ? [dnKey(entry.od_mm)] : [];
  if (entry.nominal_dn !== null) keys.push(dnKey(entry.nominal_dn));
  return [...new Set(keys)];
}

const SERIES_MATERIALS = new Set(Object.values(DIAMETER_FAMILIES).flatMap((series) => series.materials));

/** Whether the table has a series for this material (calorifuge, cordon chauffant and no material have none). */
export function hasDiameterSeries(material: MaterialCode | null | undefined) {
  return !!material && SERIES_MATERIALS.has(material);
}

function entriesFor(
  material: MaterialCode | null | undefined,
  candidates: readonly DiameterEntry[] = DIAMETER_TABLE,
  families?: readonly DiameterFamily[],
) {
  // Drainage is opt-in. An insulation follows the pipe it wraps unless a caller restricted the families.
  if (families) return candidates.filter((entry) => families.includes(entry.family)
    && (!material || DIAMETER_FAMILIES[entry.family].materials.includes(material)));
  const unrestricted = !material || !SERIES_MATERIALS.has(material);
  return candidates.filter((entry) => entry.family !== "inox-evacuation"
    && (unrestricted || DIAMETER_FAMILIES[entry.family].materials.includes(material)));
}

const knownKeysCache = new Map<MaterialCode | null, ReadonlySet<string>>();

/** DN keys a truth line may use for this material (every series when null). */
export function knownDnKeys(material: MaterialCode | null): ReadonlySet<string> {
  let keys = knownKeysCache.get(material);
  if (!keys) {
    keys = new Set(entriesFor(material).flatMap(dnKeysOf));
    knownKeysCache.set(material, keys);
  }
  return keys;
}

const NUMBER = String.raw`(\d+(?:\.\d+)?)`;
const NOMINAL = new RegExp(String.raw`\bdn\s*-?\s*${NUMBER}(?![\d.])`);
const OUTER_WALL = new RegExp(String.raw`(?<![\d.])${NUMBER}x${NUMBER}`);
const OUTER_LABEL = new RegExp(String.raw`\bo\s*${NUMBER}(?![\d.])`);
const MILLIMETRES = new RegExp(String.raw`(?<![\d.x/])${NUMBER}\s*mm\b`);
const OUTER_DIAMETER_TOLERANCE_MM = 0.15;
/** The thickest wall of the table is under a fifth of its outer diameter; « AxB » with B from A/4 up is no wall. */
const MAX_WALL_FRACTION = 0.25;

function normalize(text: string) {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[″”“]|''/g, "\"").replace(/\s*\bpouces?\b/g, "\"")
    .replace(/[ø⌀]/g, " o ").replace(/\bdiam(?:etre)?\b\.?/g, " o ").replace(/×/g, "x")
    .replace(/(\d),(\d)/g, "$1.$2")
    .replace(/(\d)\s*([x/])\s*(?=\d)/g, "$1$2")
    .replace(/(\d+)\s+(\d+\/\d+)\s*"/g, "$1\"$2")
    .replace(/"\s+(?=\d+\/)/g, "\"")
    .replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

// Only the public table is compiled. Never keep a plan or a user-entered designation.
const ALIAS_ENTRIES = DIAMETER_TABLE.filter((entry) => entry.aliases.length).map((entry) => ({
  entry,
  patterns: entry.aliases.map((alias) => new RegExp(`(?<![\\w./"])${escapeRegExp(normalize(alias))}(?![\\w./])`)),
}));
const ALIASES_REQUIRE_SLASH_OR_QUOTE = DIAMETER_TABLE.every((entry) =>
  entry.aliases.every((alias) => /["/]/.test(normalize(alias))));

// For whole millimetres, the tolerance is under half a millimetre. The only possible match is the rounded value.
const BY_DN = new Map<number, DiameterEntry[]>();
const BY_OUTER = new Map<number, DiameterEntry[]>();
for (const entry of DIAMETER_TABLE) {
  const rounded = Math.round(entry.od_mm);
  BY_OUTER.set(rounded, [...(BY_OUTER.get(rounded) ?? []), entry]);
  const keys = new Set<number>();
  if (entry.nominal_dn !== null) keys.add(entry.nominal_dn);
  if (DIAMETER_FAMILIES[entry.family].plan_label === "outer_diameter") keys.add(rounded);
  for (const key of keys) BY_DN.set(key, [...(BY_DN.get(key) ?? []), entry]);
}

function outerEntries(value: number) {
  return Number.isInteger(value) ? BY_OUTER.get(value) ?? []
    : DIAMETER_TABLE.filter((entry) => printsOuterDiameter(entry, value));
}

/** A printed size: within the tolerance, or a size rounded to the millimetre (« 76 » for 76.1). */
function sameSize(actual: number, printed: number) {
  return Math.abs(actual - printed) <= OUTER_DIAMETER_TOLERANCE_MM || (Number.isInteger(printed) && Math.round(actual) === printed);
}

function printsOuterDiameter(entry: DiameterEntry, printed: number) {
  return sameSize(entry.od_mm, printed);
}

export type DiameterLabel = { printed: string; entries: readonly DiameterEntry[] };

/** Sizes a label names: the size it prints, and the one nominal DN and the one outer diameter its entries agree on. */
function namedSizes({ printed, entries }: DiameterLabel) {
  const agreed = (values: ReadonlyArray<number | null>) => {
    const distinct = new Set(values.filter((value): value is number => value !== null));
    return distinct.size === 1 ? [...distinct] : [];
  };
  // « DN 22 », « Ø 22 », « 22 mm », « 22x1.2 »; an alias (« 20/22 », « 3/4" ») prints no size of its own.
  const size = /^(?:DN |Ø )?(\d+(?:\.\d+)?)(?:x\d+(?:\.\d+)?| mm)?$/.exec(printed.trim());
  return [...(size ? [Number(size[1])] : []), ...agreed(entries.map((entry) => entry.nominal_dn)), ...agreed(entries.map((entry) => entry.od_mm))];
}

/**
 * Whether two labels name one size when no series restricts them (a count, an
 * insulation): one prints the size the other names. « DN 22 », « Ø22 » and
 * « 3/4" » name DN 20 (every series agrees on it), « DN 76 » names DN 76.1. A
 * shared entry is not enough: « DN 20 » is also a multilayer 20, whose nominal
 * is 15, but its series disagree on that nominal, so it never names DN 15.
 */
export function sameSizeWithoutSeries(left: DiameterLabel, right: DiameterLabel) {
  const named = namedSizes(right);
  return namedSizes(left).some((size) => named.some((other) => sameSize(size, other) || sameSize(other, size)));
}

/**
 * Entries a devis or plan designation refers to, restricted to the material's
 * series. Reads, in this order: an alias (« 20/22 », « 3/4" »), a DN, an
 * outer diameter x wall, « Ø n », « n mm ». The first form found decides;
 * several entries with different outer diameters mean an ambiguous size, and
 * no entry an unknown size or an unmapped notation (« 20x25 »).
 */
export function findDiameterEntries(text: string, material?: MaterialCode | null, families?: readonly DiameterFamily[]): DiameterEntry[] {
  const select = (rows: readonly DiameterEntry[]) => entriesFor(material, rows, families);
  // A dimension already read by the plan parser has no surrounding designation.
  const plain = ALIASES_REQUIRE_SLASH_OR_QUOTE && /^(DN|Ø) (\d+)$/.exec(text);
  if (plain) {
    const index = plain[1] === "DN" ? BY_DN : BY_OUTER;
    return select(index.get(Number(plain[2])) ?? []);
  }

  const normalized = normalize(text);
  if (!ALIASES_REQUIRE_SLASH_OR_QUOTE || /["/]/.test(normalized)) {
    const byAlias: DiameterEntry[] = [];
    for (const { entry, patterns } of ALIAS_ENTRIES) {
      if (patterns.some((pattern) => pattern.test(normalized))) byAlias.push(entry);
    }
    // An alias outside the requested series must not mask a valid DN in the same label.
    const aliases = select(byAlias);
    if (aliases.length) return aliases;
  }

  const dn = NOMINAL.exec(normalized);
  if (dn) {
    const value = Number(dn[1]);
    if (Number.isInteger(value)) return select(BY_DN.get(value) ?? []);
    return select(DIAMETER_TABLE.filter((entry) => entry.nominal_dn === value
      || (DIAMETER_FAMILIES[entry.family].plan_label === "outer_diameter" && printsOuterDiameter(entry, value))));
  }

  const pair = OUTER_WALL.exec(normalized);
  if (pair) {
    const [outer, wall] = [Number(pair[1]), Number(pair[2])];
    if (wall >= outer * MAX_WALL_FRACTION) return [];
    return select(outerEntries(outer));
  }
  const outer = OUTER_LABEL.exec(normalized)
    ?? MILLIMETRES.exec(normalized);
  if (!outer) return [];
  const value = Number(outer[1]);
  return select(outerEntries(value));
}
