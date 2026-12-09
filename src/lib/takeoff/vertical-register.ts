import type { LevelAltitudeNature } from "@/lib/takeoff/level-altitudes";
import { cleanLevelText, levelHeight } from "@/lib/takeoff/level-stack";

/**
 * The « Liaisons verticales » rubric of an affaire (lot 2a): the vertical networks a member declares by hand, grouped
 * by gaine technique, each made of tronçons between the levels validated at the cadrage. What is stored is what the
 * member chose (levels, typed heights, complements); every height, length and slab count is computed here from the
 * levels as they are now, and never stored. Client-safe: no server import.
 */

/** A level of the stack, as the reader returns it. */
export type VerticalLevel = {
  id: string;
  building: string;
  level: string;
  rank: number;
  altitude_m: number | null;
  altitude_nature: LevelAltitudeNature;
  altitude_datum: string | null;
};
export type StoredVerticalRun = {
  id: string;
  position: number;
  bottom_level_id: string | null;
  bottom_level_label: string | null;
  top_level_id: string | null;
  top_level_label: string | null;
  crosses_top_slab: boolean;
  typed_height_m: number | null;
  extra_length_m: number;
  extra_note: string | null;
  material: string | null;
  diameter: string | null;
};
export type StoredVertical = {
  id: string;
  nature: string;
  number: string;
  shaft_id: string | null;
  rank: number;
  note: string | null;
  set_by: string;
  set_at: string;
  runs: StoredVerticalRun[];
};
export type StoredVerticalShaft = { id: string; number: number; label: string | null };
/** The whole rubric read in one snapshot: both generations (0 before a first save), the levels, shafts and verticals. */
export type StoredVerticalRegister = {
  revision: number;
  stack_revision: number;
  levels: VerticalLevel[];
  shafts: StoredVerticalShaft[];
  verticals: StoredVertical[];
};

/**
 * One end of a tronçon: no level chosen (`level_id` and `label` null), a level of the stack (`level_id`, its label as
 * last read), or a level removed from the stack since (`level_id` null, its label kept).
 */
export type RunEnd = { level_id: string | null; label: string | null };
export type EditableRun = {
  key: string;
  id: string | null;
  bottom: RunEnd;
  top: RunEnd;
  crosses_top_slab: boolean;
  typed_height_m: number | null;
  extra_length_m: number;
  extra_note: string;
  material: string;
  diameter: string;
};
export type EditableVertical = {
  key: string;
  id: string | null;
  nature: string;
  number: string;
  /** The shaft's number (« GT n »), or null: « Hors gaine ». */
  shaft: number | null;
  note: string;
  runs: EditableRun[];
};
export type EditableShaft = { key: string; id: string | null; number: number; label: string };
export type EditableRegister = { shafts: EditableShaft[]; verticals: EditableVertical[] };

export type RegisterPayloadRun = {
  id: string | null;
  bottom_level_id: string | null;
  bottom_removed?: true;
  top_level_id: string | null;
  top_removed?: true;
  crosses_top_slab: boolean;
  typed_height_m: number | null;
  extra_length_m: number;
  extra_note: string | null;
  material: string | null;
  diameter: string | null;
};
export type RegisterPayloadVertical = {
  id: string | null;
  nature: string;
  number: string;
  shaft: number | null;
  note: string | null;
  runs: RegisterPayloadRun[];
};
export type RegisterPayloadShaft = { id: string | null; number: number; label: string | null };
export type RegisterPayload = { shafts: RegisterPayloadShaft[]; verticals: RegisterPayloadVertical[] };

/** The writer's bounds. */
export const VERTICAL_LIMITS = { shafts: 200, verticals: 400, runsPerVertical: 12, runs: 1200, shaftNumber: 999, metres: 999 } as const;
export const VERTICAL_TEXT_MAX = { shaftLabel: 60, note: 120, extraNote: 120, material: 60, diameter: 20 } as const;
const NATURE_PATTERN = /^[A-Z][A-Z0-9]{0,7}$/u;
const NUMBER_PATTERN = /^[A-Z0-9]{1,6}$/u;

/** The base list of natures; a code it does not know is accepted as typed. */
export const VERTICAL_NATURES: ReadonlyArray<{ code: string; label: string }> = [
  { code: "EU", label: "Eaux usées" },
  { code: "EV", label: "Eaux vannes" },
  { code: "EP", label: "Eaux pluviales" },
  { code: "EF", label: "Eau froide" },
  { code: "ECS", label: "Eau chaude sanitaire" },
  { code: "CS", label: "Colonne sèche" },
  { code: "VMC", label: "Ventilation" },
];

export function verticalNatureLabel(code: string): string | null {
  return VERTICAL_NATURES.find((nature) => nature.code === code)?.label ?? null;
}

/** A nature code as typed (« eu », « E U »): upper case, without spaces; null when it is not a code. */
export function normalizeVerticalNature(text: string): string | null {
  const code = text.normalize("NFC").toUpperCase().replace(/\s+/gu, "");
  return NATURE_PATTERN.test(code) ? code : null;
}

/** A number as typed (« 3 », « b1 »): upper case, without spaces; null when it is not one. */
export function normalizeVerticalNumber(text: string): string | null {
  const number = text.normalize("NFC").toUpperCase().replace(/\s+/gu, "");
  return NUMBER_PATTERN.test(number) ? number : null;
}

export function verticalName(vertical: Pick<EditableVertical, "nature" | "number">) {
  return `${vertical.nature}.${vertical.number}`;
}

/** The number proposed for a new vertical of this nature: one more than its highest number in digits. */
export function nextVerticalNumber(verticals: readonly Pick<EditableVertical, "nature" | "number">[], nature: string): string {
  const used = verticals.filter((vertical) => vertical.nature === nature && /^\d+$/u.test(vertical.number)).map((vertical) => Number(vertical.number));
  const next = used.length ? Math.max(...used) + 1 : 1;
  return String(next).length <= 6 ? String(next) : "1";
}

/** The numbers of a series of this nature: the next free ones after its highest number in digits. */
export function nextVerticalNumbers(verticals: readonly Pick<EditableVertical, "nature" | "number">[], nature: string, count: number): string[] {
  const used = new Set(verticals.filter((vertical) => vertical.nature === nature).map((vertical) => vertical.number));
  const first = Number(nextVerticalNumber(verticals, nature));
  const numbers: string[] = [];
  for (let number = first; numbers.length < count && String(number).length <= 6; number += 1) {
    if (!used.has(String(number))) numbers.push(String(number));
  }
  return numbers;
}

/** The names a series will take, as the screen says them before adding: « EU.4 à EU.9 », or « EU.4 ». */
export function seriesLabel(names: readonly string[]) {
  return names.length > 1 ? `${names[0]} à ${names.at(-1)}` : names[0] ?? "";
}

export function shaftName(number: number) {
  return `GT ${number}`;
}

/**
 * Editor keys for rows not saved yet. Each module instance draws its own prefix, as the level stack's editor does, so
 * a key made in the browser never takes one made on the server.
 */
const KEY_PREFIX = Math.random().toString(36).slice(2, 10);
let sequence = 0;
function newKey(kind: string) {
  sequence += 1;
  return `new-${kind}-${KEY_PREFIX}-${sequence}`;
}

const NO_END: RunEnd = { level_id: null, label: null };

export function emptyRun(bottom: RunEnd = NO_END): EditableRun {
  return { key: newKey("run"), id: null, bottom, top: NO_END, crosses_top_slab: true, typed_height_m: null, extra_length_m: 0,
    extra_note: "", material: "", diameter: "" };
}

/** The stored rubric, as the screen edits it: verticals in their stored order, runs from the bottom up. */
export function editableRegister(stored: Pick<StoredVerticalRegister, "shafts" | "verticals">): EditableRegister {
  const shaftNumbers = new Map(stored.shafts.map((shaft) => [shaft.id, shaft.number]));
  return {
    shafts: [...stored.shafts].sort((left, right) => left.number - right.number)
      .map((shaft) => ({ key: shaft.id, id: shaft.id, number: shaft.number, label: shaft.label ?? "" })),
    verticals: [...stored.verticals].sort((left, right) => left.rank - right.rank).map((vertical) => ({
      key: vertical.id, id: vertical.id, nature: vertical.nature, number: vertical.number,
      shaft: vertical.shaft_id ? shaftNumbers.get(vertical.shaft_id) ?? null : null, note: vertical.note ?? "",
      runs: [...vertical.runs].sort((left, right) => left.position - right.position).map((run) => ({
        key: run.id, id: run.id,
        bottom: { level_id: run.bottom_level_id, label: run.bottom_level_label },
        top: { level_id: run.top_level_id, label: run.top_level_label },
        crosses_top_slab: run.crosses_top_slab, typed_height_m: run.typed_height_m, extra_length_m: run.extra_length_m,
        extra_note: run.extra_note ?? "", material: run.material ?? "", diameter: run.diameter ?? "",
      })),
    })),
  };
}

/** The groups the screen shows: « GT 1 », « GT 2 »… by number, then « Hors gaine », each in the rubric's order. */
export function verticalGroups(register: EditableRegister): Array<{ shaft: EditableShaft | null; verticals: EditableVertical[] }> {
  const shafts = [...register.shafts].sort((left, right) => left.number - right.number);
  return [
    ...shafts.map((shaft) => ({ shaft, verticals: register.verticals.filter((vertical) => vertical.shaft === shaft.number) })),
    { shaft: null, verticals: register.verticals.filter((vertical) => vertical.shaft === null || !shafts.some((shaft) => shaft.number === vertical.shaft)) },
  ];
}

function optionalText(text: string, max: number) {
  return cleanLevelText(text, max) || null;
}

function endPayload(end: RunEnd): { level_id: string | null; removed: boolean } {
  return { level_id: end.level_id, removed: end.level_id === null && end.label !== null };
}

/** The writer's payload. Verticals in the order the screen shows them (by gaine, then out of any), runs bottom up. */
export function toRegisterPayload(register: EditableRegister): RegisterPayload {
  const shafts = [...register.shafts].sort((left, right) => left.number - right.number);
  return {
    shafts: shafts.map((shaft) => ({ id: shaft.id, number: shaft.number, label: optionalText(shaft.label, VERTICAL_TEXT_MAX.shaftLabel) })),
    verticals: verticalGroups(register).flatMap(({ shaft, verticals }) => verticals.map((vertical) => ({
      id: vertical.id, nature: vertical.nature, number: vertical.number, shaft: shaft?.number ?? null,
      note: optionalText(vertical.note, VERTICAL_TEXT_MAX.note),
      runs: vertical.runs.map((run) => {
        const bottom = endPayload(run.bottom), top = endPayload(run.top);
        return {
          id: run.id, bottom_level_id: bottom.level_id, ...(bottom.removed && run.id && { bottom_removed: true as const }),
          top_level_id: top.level_id, ...(top.removed && run.id && { top_removed: true as const }),
          crosses_top_slab: run.crosses_top_slab, typed_height_m: run.typed_height_m, extra_length_m: run.extra_length_m,
          extra_note: optionalText(run.extra_note, VERTICAL_TEXT_MAX.extraNote), material: optionalText(run.material, VERTICAL_TEXT_MAX.material),
          diameter: optionalText(run.diameter, VERTICAL_TEXT_MAX.diameter),
        };
      }),
    }))),
  };
}

/**
 * What a save may send: under the Server Action's body limit (1 MB by default), with a margin for the action's own
 * envelope. At the bounds (1,200 tronçons, every text at its length) an ASCII rubric weighs about 0.6 MB; texts made
 * of multi-byte characters can pass the limit, which the transport would refuse without a word.
 */
export const VERTICAL_PAYLOAD_MAX_BYTES = 1_000_000;

/** The payload's weight in bytes as the transport sends it (UTF-8 JSON). */
export function registerPayloadBytes(payload: RegisterPayload & Record<string, unknown>): number {
  return new TextEncoder().encode(JSON.stringify([payload])).length;
}

/** A length in metres as typed (« 2,80 »): at most two decimals, within the bounds; else null. */
export function parseVerticalMetres(text: string, bounds: { min: number; max: number; exclusiveMin?: boolean }): number | null {
  const value = text.trim().replace(/\s+/gu, "").replace(",", ".");
  if (!/^\d{1,3}(?:\.\d{1,2})?$/u.test(value)) return null;
  const number = Number(value);
  if (number > bounds.max || number < bounds.min || (bounds.exclusiveMin && number === bounds.min)) return null;
  return number;
}

/** A level's name on screen: its label, with its building when the affaire has several. */
export function verticalLevelName(level: Pick<VerticalLevel, "building" | "level">) {
  return level.building ? `${level.level} (${level.building})` : level.level;
}

/** The levels a tronçon may name, each building from the bottom up. */
export function verticalLevelOptions(levels: readonly VerticalLevel[]): VerticalLevel[] {
  return [...levels].sort((left, right) => left.building.localeCompare(right.building, "fr") || left.rank - right.rank);
}

/** What stops a save, in French: what the writer would refuse, said before sending. */
export function verticalRegisterIssues(register: EditableRegister): string[] {
  const issues: string[] = [];
  if (register.shafts.length > VERTICAL_LIMITS.shafts) issues.push(`Une affaire compte au plus ${VERTICAL_LIMITS.shafts} gaines.`);
  if (register.verticals.length > VERTICAL_LIMITS.verticals) issues.push(`Une affaire compte au plus ${VERTICAL_LIMITS.verticals} liaisons verticales.`);
  const runs = register.verticals.reduce((total, vertical) => total + vertical.runs.length, 0);
  if (runs > VERTICAL_LIMITS.runs) issues.push(`Une affaire compte au plus ${VERTICAL_LIMITS.runs.toLocaleString("fr-FR")} tronçons.`);
  const numbers = new Set<number>();
  for (const shaft of register.shafts) {
    if (!Number.isInteger(shaft.number) || shaft.number < 1 || shaft.number > VERTICAL_LIMITS.shaftNumber) issues.push(`Numérotez les gaines de 1 à ${VERTICAL_LIMITS.shaftNumber}.`);
    else if (numbers.has(shaft.number)) issues.push(`La gaine ${shaftName(shaft.number)} apparaît deux fois.`);
    numbers.add(shaft.number);
  }
  const names = new Set<string>();
  for (const vertical of register.verticals) {
    const name = verticalName(vertical);
    if (!NATURE_PATTERN.test(vertical.nature)) issues.push(`Nature invalide pour ${name} : des lettres et chiffres, 8 au plus, commençant par une lettre.`);
    if (!NUMBER_PATTERN.test(vertical.number)) issues.push(`Numéro invalide pour ${name} : des lettres et chiffres, 6 au plus.`);
    if (names.has(name)) issues.push(`La liaison ${name} apparaît deux fois.`);
    names.add(name);
    if (vertical.runs.length > VERTICAL_LIMITS.runsPerVertical) issues.push(`${name} compte plus de ${VERTICAL_LIMITS.runsPerVertical} tronçons.`);
    vertical.runs.forEach((run, index) => {
      if (run.bottom.level_id && run.bottom.level_id === run.top.level_id) issues.push(`${name}, tronçon ${index + 1} : choisissez deux niveaux différents.`);
    });
  }
  return issues;
}

export type RunQuantities = {
  /** The height counted (in metres, and in whole millimetres): typed by the member, or the difference of the two
   *  altitudes. Null: « à compléter ». */
  height: { value: number; mm: number; typed: boolean; hint: string | null } | null;
  /** Height plus complement, rounded once to the centimetre (half up): in centimetres, and in metres. Null while the
   *  height is to complete. Every total is the sum of these centimetres, so the lengths shown add up to the total. */
  length_cm: number | null;
  length: number | null;
  /** Slabs crossed; null when it cannot be counted. */
  slabs: number | null;
  /** Why the run is left out of a total, in French. */
  missing: string[];
};
export type VerticalQuantities = { route: string | null; runs: RunQuantities[] };
/** One line of totals: a nature, a material and a diameter (spellings grouped), with what it counts and leaves out. */
export type QuantityLine = {
  /** The line's identity: its nature and the spelling keys of its material and diameter, as a structured triple. */
  key: string;
  nature: string;
  material: string;
  diameter: string;
  /** Verticals with a tronçon on this line. */
  verticals: number;
  length_m: number;
  slabs: number;
  /** Tronçons left out of the length, and out of the slabs crossed, of this line. */
  left_out_of_length: number;
  left_out_of_slabs: number;
};
export type RegisterQuantities = {
  verticals: Map<string, VerticalQuantities>;
  /** The affaire's totals. */
  lines: QuantityLine[];
  /** The same lines as a subtotal under each « GT n », then « Hors gaine » (a group without a tronçon has none). */
  groups: Array<{ shaft: EditableShaft | null; lines: QuantityLine[] }>;
  /** Tronçons left out of the lengths, and out of the slab counts. */
  left_out_of_lengths: number;
  left_out_of_slabs: number;
};

/** Metres given to the millimetre (an altitude) in whole millimetres. */
function millimetres(value: number) {
  return Math.round(value * 1000);
}

/** Metres given to the centimetre (a typed height, a complement) in whole millimetres. */
function centimetresAsMillimetres(value: number) {
  return Math.round(value * 100) * 10;
}

/** Whole millimetres rounded to the centimetre, half up, in integers. */
function roundToCentimetre(mm: number) {
  return Math.floor((mm + 5) / 10);
}

/**
 * Whether the stack made a vertical's route invalid: its known ends in two buildings, a tronçon going down, or a
 * tronçon starting below the end of the previous one. The writer refuses such a route when it is new; an old one the
 * stack moved stays, flagged, and out of the totals.
 */
export function verticalRouteIssue(runs: readonly Pick<EditableRun, "bottom" | "top">[], levels: ReadonlyMap<string, VerticalLevel>): string | null {
  const ends = runs.flatMap((run, index) => [run.bottom, run.top].map((end, side) => ({ index, side, level: end.level_id ? levels.get(end.level_id) : undefined })))
    .filter((end): end is { index: number; side: number; level: VerticalLevel } => Boolean(end.level));
  if (new Set(ends.map((end) => end.level.building)).size > 1) return "tracé sur deux bâtiments";
  for (let index = 1; index < ends.length; index += 1) {
    const previous = ends[index - 1], current = ends[index];
    if (current.level.rank < previous.level.rank || (current.level.rank === previous.level.rank && current.index === previous.index)) {
      return current.index === previous.index ? "tronçon descendant" : "tronçons qui se chevauchent";
    }
  }
  return null;
}

/**
 * The quantities of one tronçon, from the levels as they are now. A typed height counts at once when no end is removed;
 * else the height is the upper altitude minus the lower one, when both ends are levels of one building with known
 * altitudes in the same datum and the difference is positive. Different natures (fini, brut) at the two ends: computed,
 * with a hint. Slabs crossed: the upper rank minus the lower one, one less when the tronçon stops under the upper slab.
 */
export function runQuantities(run: EditableRun, levels: ReadonlyMap<string, VerticalLevel>): RunQuantities {
  const missing: string[] = [];
  const bottom = run.bottom.level_id ? levels.get(run.bottom.level_id) : undefined;
  const top = run.top.level_id ? levels.get(run.top.level_id) : undefined;
  const removed = [run.bottom, run.top].filter((end) => end.level_id === null && end.label !== null || (end.level_id !== null && !levels.has(end.level_id)));
  for (const end of removed) missing.push(`niveau retiré : ${end.label ?? "?"}`);
  let height: RunQuantities["height"] = null;
  if (run.typed_height_m !== null) {
    if (!removed.length) {
      const mm = centimetresAsMillimetres(run.typed_height_m);
      height = { value: mm / 1000, mm, typed: true, hint: null };
    }
  } else if (!bottom || !top) {
    if (!removed.length) missing.push(!bottom && !top ? "niveaux à choisir" : !bottom ? "niveau bas à choisir" : "niveau haut à choisir");
  } else if (bottom.building !== top.building) {
    missing.push("niveaux de deux bâtiments");
  } else {
    const computed = levelHeight(top, bottom);
    if (!computed) missing.push(top.altitude_m === null || bottom.altitude_m === null ? "altitude inconnue" : "référentiels différents");
    else {
      // From the altitudes in whole millimetres: no binary-float residue in the difference.
      const mm = millimetres(top.altitude_m!) - millimetres(bottom.altitude_m!);
      if (mm <= 0) missing.push("hauteur nulle ou négative");
      else height = { value: mm / 1000, mm, typed: false, hint: computed.note };
    }
  }
  const length_cm = height === null ? null : roundToCentimetre(height.mm + centimetresAsMillimetres(run.extra_length_m));
  const length = length_cm === null ? null : length_cm / 100;
  const slabs = bottom && top && bottom.building === top.building && bottom.rank < top.rank
    ? top.rank - bottom.rank - (run.crosses_top_slab ? 0 : 1) : null;
  return { height, length_cm, length, slabs, missing };
}

export const NOT_GIVEN = "non précisé";

/**
 * A total line's identity: its nature and the spelling keys of its material and diameter (« » when not given), as a
 * structured triple. Never a join with a separator a spelling may hold.
 */
export const verticalLineKey = (nature: string, materialKey: string, diameterKey: string) =>
  JSON.stringify([nature, materialKey, diameterKey]);

/**
 * What groups two spellings of a material or a diameter in the totals: case and spaces do not split a total; a diameter
 * keeps its family (outside diameter, nominal size, bare number). Empty: not given.
 */
export function spellingKey(text: string, kind: "material" | "diameter"): string {
  const key = text.normalize("NFKC").toLocaleLowerCase("fr").replace(/\s+/gu, "");
  if (kind === "material") return key;
  // Three families never grouped together: an outside diameter (« Ø », « ⌀ », « ∅ », « diam. », « diamètre »), a
  // nominal size (« DN »), a bare number. Within a family, case, spaces and a trailing « mm » do not split a total.
  const size = key.replace(/mm$/u, "");
  const outside = /^(?:ø|⌀|∅|diam[èe]tre|diam\.?)(.*)$/u.exec(size);
  if (outside) return `ø:${outside[1]}`;
  const nominal = /^dn(.*)$/u.exec(size);
  if (nominal) return `dn:${nominal[1]}`;
  return size;
}

/** The spellings the rubric already uses, the first entered of each group: what the screen offers to type. */
export function usedSpellings(register: EditableRegister, kind: "material" | "diameter"): string[] {
  const spellings = new Map<string, string>();
  for (const vertical of register.verticals) for (const run of vertical.runs) {
    const text = cleanLevelText(run[kind], Infinity);
    const key = spellingKey(text, kind);
    if (key && !spellings.has(key)) spellings.set(key, text);
  }
  return [...spellings.values()];
}

function natureOrder(nature: string) {
  const index = VERTICAL_NATURES.findIndex((entry) => entry.code === nature);
  return index < 0 ? VERTICAL_NATURES.length : index;
}

function routeKey(runs: readonly Pick<EditableRun, "bottom" | "top">[]) {
  return JSON.stringify(runs.map((run) => [run.bottom.level_id, run.top.level_id]));
}

/** The route of each stored vertical, by its id, as the writer compares it: its tronçons' levels in order. */
export function storedRoutes(register: EditableRegister): Map<string, string> {
  return new Map(register.verticals.filter((vertical) => vertical.id).map((vertical) => [vertical.id!, routeKey(vertical.runs)]));
}

/**
 * The routes the writer would refuse, by vertical key, with the reason: new or changed, and invalid against the levels
 * (two buildings, a tronçon going down, an overlap). A stored route the stack made invalid is saved back unchanged.
 */
export function refusedRoutes(register: EditableRegister, levelList: readonly VerticalLevel[], stored: ReadonlyMap<string, string>): Map<string, string> {
  const levels = new Map(levelList.map((level) => [level.id, level]));
  const refused = new Map<string, string>();
  for (const vertical of register.verticals) {
    if (vertical.id && stored.get(vertical.id) === routeKey(vertical.runs)) continue;
    const issue = verticalRouteIssue(vertical.runs, levels);
    if (issue) refused.set(vertical.key, issue);
  }
  return refused;
}

/**
 * Every vertical's quantities and the rubric's totals: one line per nature, material and diameter (spellings grouped,
 * shown as first entered) with its verticals, length and slabs crossed, for the affaire and under each gaine, and on
 * each line how many tronçons it leaves out (« à compléter », or a route the stack made invalid).
 */
export function registerQuantities(register: EditableRegister, levelList: readonly VerticalLevel[]): RegisterQuantities {
  const levels = new Map(levelList.map((level) => [level.id, level]));
  const spelling = { material: new Map<string, string>(), diameter: new Map<string, string>() };
  const shown = (text: string, kind: "material" | "diameter") => {
    const key = spellingKey(cleanLevelText(text, Infinity), kind);
    if (!key) return { key, text: NOT_GIVEN };
    if (!spelling[kind].has(key)) spelling[kind].set(key, cleanLevelText(text, Infinity));
    return { key, text: spelling[kind].get(key)! };
  };
  type Line = QuantityLine & { cm: number; keys: Set<string> };
  const affaire = new Map<string, Line>();
  const groups = verticalGroups(register).map((group) => ({ ...group, lines: new Map<string, Line>() }));
  const groupOf = new Map(groups.flatMap((group) => group.verticals.map((vertical) => [vertical.key, group.lines] as const)));
  const verticals = new Map<string, VerticalQuantities>();
  let leftOutOfLengths = 0, leftOutOfSlabs = 0;
  for (const vertical of register.verticals) {
    const route = verticalRouteIssue(vertical.runs, levels);
    const runs = vertical.runs.map((run) => runQuantities(run, levels));
    verticals.set(vertical.key, { route, runs });
    vertical.runs.forEach((run, index) => {
      const quantities = runs[index];
      const material = shown(run.material, "material"), diameter = shown(run.diameter, "diameter");
      const key = verticalLineKey(vertical.nature, material.key, diameter.key);
      const counted = { length: route === null && quantities.length !== null, slabs: route === null && quantities.slabs !== null };
      if (!counted.length) leftOutOfLengths += 1;
      if (!counted.slabs) leftOutOfSlabs += 1;
      for (const lines of [affaire, groupOf.get(vertical.key)]) {
        if (!lines) continue;
        const line = lines.get(key) ?? { key, nature: vertical.nature, material: material.text, diameter: diameter.text, verticals: 0, length_m: 0, slabs: 0,
          left_out_of_length: 0, left_out_of_slabs: 0, cm: 0, keys: new Set<string>() };
        line.keys.add(vertical.key);
        if (counted.length) line.cm += quantities.length_cm!; else line.left_out_of_length += 1;
        if (counted.slabs) line.slabs += quantities.slabs!; else line.left_out_of_slabs += 1;
        lines.set(key, line);
      }
    });
  }
  const finish = (lines: Map<string, Line>): QuantityLine[] => [...lines.values()]
    .map(({ cm, keys, ...line }) => ({ ...line, verticals: keys.size, length_m: cm / 100 }))
    .sort((left, right) => natureOrder(left.nature) - natureOrder(right.nature) || left.nature.localeCompare(right.nature)
      || left.material.localeCompare(right.material, "fr") || left.diameter.localeCompare(right.diameter, "fr", { numeric: true }));
  return {
    verticals,
    lines: finish(affaire),
    groups: groups.filter((group) => group.lines.size > 0).map((group) => ({ shaft: group.shaft, lines: finish(group.lines) })),
    left_out_of_lengths: leftOutOfLengths,
    left_out_of_slabs: leftOutOfSlabs,
  };
}

/**
 * Metres given to the centimetre, with a French comma and two decimals, no thousands separator: what a spreadsheet
 * reads as a number. Formatted from whole centimetres, never rounded from a binary float.
 */
export function frenchMetres(value: number) {
  const cm = Math.round(value * 100);
  const sign = cm < 0 ? "-" : "";
  return `${sign}${Math.trunc(Math.abs(cm) / 100)},${String(Math.abs(cm) % 100).padStart(2, "0")}`;
}

/** A height in whole millimetres, as metres with two decimals, or three when the millimetre counts. */
export function frenchHeight(mm: number) {
  const metres = `${Math.trunc(mm / 1000)},${String(mm % 1000).padStart(3, "0")}`;
  return metres.endsWith("0") ? metres.slice(0, -1) : metres;
}

function altitude(value: number) {
  return value.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 3, useGrouping: false });
}

/**
 * How a tronçon's length is reached, to check it without opening the cadrage: « R+2 (37,50) − RDC (31,20) = 6,30 »,
 * or « 2,80 saisie », then « + 0,50 (raccordement) = 6,80 m ». Null while the height is to complete.
 */
export function runCalculation(run: EditableRun, levels: ReadonlyMap<string, VerticalLevel>, quantities: RunQuantities): string | null {
  if (!quantities.height || quantities.length === null) return null;
  const name = (level: VerticalLevel) => verticalLevelName(level);
  let text: string;
  if (quantities.height.typed) {
    text = `${frenchHeight(quantities.height.mm)} saisie`;
  } else {
    const top = levels.get(run.top.level_id!)!, bottom = levels.get(run.bottom.level_id!)!;
    text = `${name(top)} (${altitude(top.altitude_m!)}) − ${name(bottom)} (${altitude(bottom.altitude_m!)}) = ${frenchHeight(quantities.height.mm)}`;
  }
  const rounded = quantities.length_cm !== quantities.height.mm / 10;
  if (!run.extra_length_m) return rounded ? `${text}, soit ${frenchMetres(quantities.length)} m` : `${text} m`;
  const note = cleanLevelText(run.extra_note, Infinity);
  return `${text} + ${frenchMetres(run.extra_length_m)}${note ? ` (${note})` : ""} = ${frenchMetres(quantities.length)} m`;
}

/**
 * A cell of the copied table: one line, no tab, and never read as a formula by the spreadsheet. A text that starts like
 * a formula (« = », « + », « - », « @ ») is quoted, unless it is a plain number (« -1 », « -0,50 »): « -1+2 » is a text.
 */
function cell(value: string | number) {
  const text = String(value).replace(/[\t\r\n]+/gu, " ").trim();
  return /^[=+\-@]/u.test(text) && !/^-?\d+(?:,\d+)?$/u.test(text) ? `'${text}` : text;
}

const LINE_COLUMNS = ["Nature", "Matériau", "Diamètre", "Liaisons", "Longueur (m)", "Dalles traversées", "Tronçons hors longueur", "Tronçons hors dalles"];

function lineCells(line: QuantityLine) {
  return [line.nature, line.material, line.diameter, line.verticals, frenchMetres(line.length_m), line.slabs, line.left_out_of_length, line.left_out_of_slabs];
}

/**
 * « Copier le tableau »: the affaire's totals, the subtotals per gaine, then the detail per vertical and tronçon, as
 * tab-separated lines with French decimals, which paste into a spreadsheet as columns.
 */
export function registerTableText(register: EditableRegister, levelList: readonly VerticalLevel[]): string {
  const levels = new Map(levelList.map((level) => [level.id, level]));
  const totals = registerQuantities(register, levelList);
  const rows: Array<Array<string | number>> = [["Totaux de l’affaire"], LINE_COLUMNS, ...totals.lines.map(lineCells), []];
  rows.push(["Sous-totaux par gaine"], ["Gaine", ...LINE_COLUMNS]);
  for (const group of totals.groups) {
    const title = group.shaft ? shaftName(group.shaft.number) : "Hors gaine";
    for (const line of group.lines) rows.push([title, ...lineCells(line)]);
  }
  rows.push([], ["Détail par liaison"], ["Gaine", "Liaison", "Tronçon", "Niveau bas", "Niveau haut", "Hauteur (m)", "Hauteur", "Complément (m)",
    "Motif du complément", "Matériau", "Diamètre", "Longueur (m)", "Dalles traversées", "À compléter"]);
  const end = (value: RunEnd) => {
    const level = value.level_id ? levels.get(value.level_id) : undefined;
    return level ? verticalLevelName(level) : value.label ? `${value.label} (niveau retiré)` : "";
  };
  for (const { shaft, verticals } of verticalGroups(register)) for (const vertical of verticals) {
    const quantities = totals.verticals.get(vertical.key)!;
    vertical.runs.forEach((run, index) => {
      const counted = quantities.runs[index];
      const missing = [...(quantities.route ? [`tracé invalide : ${quantities.route}`] : []), ...counted.missing].join(", ");
      rows.push([shaft ? shaftName(shaft.number) : "Hors gaine", verticalName(vertical), index + 1, end(run.bottom), end(run.top),
        counted.height ? frenchHeight(counted.height.mm) : "", counted.height ? (counted.height.typed ? "saisie" : "calculée") : "",
        frenchMetres(run.extra_length_m), run.extra_note, run.material, run.diameter,
        counted.length !== null && !quantities.route ? frenchMetres(counted.length) : "", counted.slabs ?? "", missing]);
    });
  }
  return rows.map((row) => row.map(cell).join("\t")).join("\n");
}

/** The buildings of the stack, in the order the screen offers them. */
export function verticalBuildings(levels: readonly VerticalLevel[]): string[] {
  return [...new Set(levels.map((level) => level.building))].sort((left, right) => left.localeCompare(right, "fr"));
}

/** The tronçon proposed for a new vertical: from the lowest to the highest level of its building, when it has two. */
export function proposedRun(levels: readonly VerticalLevel[], building: string): EditableRun {
  const own = levels.filter((level) => level.building === building).sort((left, right) => left.rank - right.rank);
  if (own.length < 2) return emptyRun();
  return { ...emptyRun({ level_id: own[0].id, label: own[0].level }), top: { level_id: own.at(-1)!.id, label: own.at(-1)!.level } };
}

export const VERTICAL_SERIES_MAX = 30;

export type AddVerticalInput = {
  nature: string;
  /** The number typed for one vertical; empty: the next free one. A series always takes the next free ones. */
  number: string;
  shaft: number | "new" | null;
  /** How many verticals to add, the same tronçons each (1 to 30). */
  count?: number;
  /** The stack, and the building whose levels the first tronçon is proposed between. */
  levels?: readonly VerticalLevel[];
  building?: string;
};

/** The verticals a series adds, by name, or the reason it cannot. */
export function verticalSeriesNames(register: EditableRegister, input: Pick<AddVerticalInput, "nature" | "number" | "count">): string[] {
  const nature = normalizeVerticalNature(input.nature);
  if (!nature) throw new RangeError("Saisissez une nature : des lettres et chiffres, 8 au plus, commençant par une lettre (EU, EP, CS…).");
  const count = input.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > VERTICAL_SERIES_MAX) throw new RangeError(`Ajoutez de 1 à ${VERTICAL_SERIES_MAX} liaisons à la fois.`);
  if (register.verticals.length + count > VERTICAL_LIMITS.verticals) throw new RangeError(`Une affaire compte au plus ${VERTICAL_LIMITS.verticals} liaisons verticales.`);
  if (count > 1 || !input.number.trim()) {
    const numbers = nextVerticalNumbers(register.verticals, nature, count);
    if (numbers.length < count) throw new RangeError(`Plus de numéro libre pour la nature ${nature}.`);
    return numbers.map((number) => `${nature}.${number}`);
  }
  const number = normalizeVerticalNumber(input.number);
  if (!number) throw new RangeError("Saisissez un numéro : des lettres et chiffres, 6 au plus (1, 2, B1…).");
  if (register.verticals.some((vertical) => vertical.nature === nature && vertical.number === number)) {
    throw new RangeError(`La liaison ${nature}.${number} existe déjà.`);
  }
  return [`${nature}.${number}`];
}

/**
 * Verticals added by the member: one, or a series of the next free numbers, in the same gaine, each with the same
 * proposed tronçon (from the lowest to the highest level of the building) to adjust.
 */
export function addVertical(register: EditableRegister, input: AddVerticalInput): EditableRegister {
  const names = verticalSeriesNames(register, input);
  let shafts = register.shafts;
  let shaft = input.shaft === "new" ? null : input.shaft;
  if (input.shaft === "new") {
    const added = newShaft(register.shafts);
    shafts = [...shafts, added];
    shaft = added.number;
  }
  const template = input.levels ? proposedRun(input.levels, input.building ?? "") : emptyRun();
  const added = names.map((name): EditableVertical => {
    const [nature, number] = name.split(".");
    return { key: newKey("vertical"), id: null, nature, number, shaft, note: "", runs: [{ ...template, key: newKey("run") }] };
  });
  return { shafts, verticals: [...register.verticals, ...added] };
}

/**
 * A copy of a vertical, right after it: same nature, gaine and tronçons (a level the stack removed is left to choose),
 * the next free number. Returns the copy's key, which the screen opens for editing.
 */
export function duplicateVertical(register: EditableRegister, key: string): { register: EditableRegister; key: string } {
  const index = register.verticals.findIndex((vertical) => vertical.key === key);
  if (index < 0) throw new RangeError("Liaison introuvable.");
  const source = register.verticals[index];
  const [name] = verticalSeriesNames(register, { nature: source.nature, number: "", count: 1 });
  const keep = (end: RunEnd) => end.level_id ? { ...end } : NO_END;
  const copy: EditableVertical = { ...source, key: newKey("vertical"), id: null, number: name.split(".")[1], note: "",
    runs: source.runs.map((run) => ({ ...run, key: newKey("run"), id: null, bottom: keep(run.bottom), top: keep(run.top) })) };
  return { register: { ...register, verticals: [...register.verticals.slice(0, index + 1), copy, ...register.verticals.slice(index + 1)] }, key: copy.key };
}

function newShaft(shafts: readonly EditableShaft[]): EditableShaft {
  if (shafts.length >= VERTICAL_LIMITS.shafts) throw new RangeError(`Une affaire compte au plus ${VERTICAL_LIMITS.shafts} gaines.`);
  const number = shafts.length ? Math.max(...shafts.map((shaft) => shaft.number)) + 1 : 1;
  if (number > VERTICAL_LIMITS.shaftNumber) throw new RangeError(`Numérotez les gaines de 1 à ${VERTICAL_LIMITS.shaftNumber}.`);
  return { key: newKey("shaft"), id: null, number, label: "" };
}

/** A gaine removed: its verticals stay, out of any gaine. */
export function removeShaft(register: EditableRegister, number: number): EditableRegister {
  return { shafts: register.shafts.filter((shaft) => shaft.number !== number),
    verticals: register.verticals.map((vertical) => vertical.shaft === number ? { ...vertical, shaft: null } : vertical) };
}

export function updateVertical(register: EditableRegister, key: string, change: (vertical: EditableVertical) => EditableVertical): EditableRegister {
  return { ...register, verticals: register.verticals.map((vertical) => vertical.key === key ? change(vertical) : vertical) };
}

export function updateRun(vertical: EditableVertical, key: string, change: (run: EditableRun) => EditableRun): EditableVertical {
  return { ...vertical, runs: vertical.runs.map((run) => run.key === key ? change(run) : run) };
}

/**
 * A tronçon added on top of the vertical (a change of diameter or material): it starts where the last one ends, with its
 * material and diameter proposed.
 */
export function addRun(vertical: EditableVertical): EditableVertical {
  if (vertical.runs.length >= VERTICAL_LIMITS.runsPerVertical) {
    throw new RangeError(`Une liaison compte au plus ${VERTICAL_LIMITS.runsPerVertical} tronçons.`);
  }
  const last = vertical.runs.at(-1);
  const start = last?.top.level_id ? { ...last.top } : NO_END;
  return { ...vertical, runs: [...vertical.runs, { ...emptyRun(start), material: last?.material ?? "", diameter: last?.diameter ?? "" }] };
}

/** A tronçon's end set by the member: a level of the stack (its label read now), or none. */
export function setRunEnd(run: EditableRun, side: "bottom" | "top", level: VerticalLevel | null): EditableRun {
  return { ...run, [side]: level ? { level_id: level.id, label: level.level } : NO_END };
}
