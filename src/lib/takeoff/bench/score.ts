import { DEFAULT_TAKEOFF_BENCHMARK_THRESHOLDS, designationSimilarity } from "@/lib/takeoff/benchmark";
import { entryId, findDiameterEntries, hasDiameterSeries, sameSizeWithoutSeries, type DiameterEntry } from "@/lib/takeoff/diameters";
import { readItemKey, scoredUnit, type BenchItemKey, type ScoredUnit, type UnreadableReason } from "@/lib/takeoff/bench/item-keys";
import { AIR_DUCT_CATEGORY } from "@/lib/takeoff/vectors/items";
import type { LineKind, OrganCode, PlanCause, TruthLot } from "@/lib/takeoff/bench/keys";
import type { MaterialCode, NetworkCode } from "@/lib/takeoff/trade-keys";
import type { SymbolReadFailure } from "@/lib/takeoff/bench/run";
import type { GuardTier, TierCounts } from "@/lib/takeoff/bench/rules";
import type { ManifestDocument, TruthFile, TruthLine } from "@/lib/takeoff/bench/schemas";
import type { TakeoffItem } from "@/lib/takeoff/types";
import { toUnitToken } from "@/lib/takeoff/units";
import { byText } from "@/lib/text/compare";

// Per-key score of the takeoff bench (TI-660), next to evaluateTakeoffBenchmark
// (benchmark.ts), which stays the line-by-line check of the fictional fixture.
// - Scope: the truth files that share a document are scored together, their
//   documents' items pooled; a key priced by two devis adds their lines.
// - Keys: networks zone x level x network x material x DN x unit; counts zone x
//   level x organ x DN x unit, across networks; surfaces zone x level x room,
//   rooms repeated on a level (« Bureau #2 ») added under their printed label.
//   The lot C phases (atelier, chantier) of a key are added. An attribute the
//   truth leaves null is no wildcard. Zone and level come from the manifest
//   (document, or page range by source_page); a zone the manifest cannot give
//   is reported, never guessed. A truth without zone (or level) adds the items
//   of all its documents, whatever their zone (or level).
// - Confounded networks (v3): an EU or EV item counts on an EUV key, a supply
//   or return item on its CHW, HW, GLY, HRC or CW key, when the scope prices
//   the parent and never the member in that material (CONFOUNDED_NETWORKS); an
//   item hesitating between members of one parent reads as that parent.
// - DN: a key whose material has a series matches an item that shares one of
//   its entries (diameters.ts); a key without series (a count, an insulation)
//   matches only an item that names its size (sameSizeWithoutSeries), never
//   the next DN up or down through an entry of another series.
// - Score: the items of one key are added and compared with the sum of its
//   observable lines: u exact, ml ±10 %, m2 ±max(2 %, 0.5 m²). A key with no
//   observable line, a key adding observable lines and lines the plan cannot
//   give (partly_observable: its items cannot be told apart), an ambiguous line
//   or another unit is out of score: its items are neither matched nor false
//   positives, nor is an item that matches no key in its unit but an
//   out-of-score key in another (a WC priced « ens », an insulation in m2).
// - A scope with a document that did not run, or whose reading lost a chunk
//   (timeout, rejection, provider or schema failure), is not scored: the keys of
//   its unread pages would be blamed on the model. Its pages are listed.
// - Causes, in this priority: the plan (plan_cause of an observable line,
//   entered after review); « nous » per zone: a wrong network or DN (a missed
//   key and an unmatched item identical but for the network or the DN, network
//   first), a double count (a sum above tolerance with two identical items on
//   two pages or read by two chunks, or an item of Zi whose key exists only in
//   another zone of the scopes of its role: the reserve never explains a main
//   lot), missed, invented; « indéterminé » for any other deviation, with its
//   sign, « indéterminé:unite » for a key read in another scored unit, and
//   « indéterminé:illisible » for unreadable items.
// - A key is missed only when no item may be it. Pairs, one to one: a missed
//   key and an unmatched group one network, one DN or one unit apart (network
//   first, keys and groups in their order) are one deviation, the group taking
//   the key's cause, a reviewed plan cause included; then an unreviewed missed
//   key and an unreadable item that reads like it but for what it could not
//   read (network, organ, DN, room or zone), with the quantity of the key or of
//   one of its lines within tolerance: the reader, not the model, may have lost
//   the key, which is « indéterminé:illisible ».
// - Causes count once per key and per unpaired false-positive group, unpaired
//   unreadable items making one group per reason.
// - Provisional conventions (v6, TI-748). A key with a line whose expectation
//   rests on a provisional convention (schemas.ts, validation) never decides a
//   verdict by an answer the convention admits: the provisional quantity (within
//   tolerance of the key, as `ok`), the other reading (the key's sum with each
//   line's other-reading quantity, read by at least one item), or an abstention
//   (nothing read and nothing may be the key: no group nor unreadable item paired
//   with it). Such a key is out of score (reason `provisional`), its items
//   neither matched nor false positives, and its answer is counted apart. Any
//   other answer (out of tolerance under every reading, a miss paired with a
//   wrong network, DN, unit or an unreadable item) scores the key as any other.

export const SCORE_VERSION = 6;

/**
 * Networks a confounded truth key collects (score v3, TI-662): a devis that
 * prices EU and EV together (EUV), or supply and return together (CHW, HW,
 * GLY, HRC, CW), while the plan draws and labels them apart. An item of a
 * member network is read as its parent only in a scope that has a key of the
 * parent and none of the member: a scope pricing EU apart keeps its EU items.
 * RECS is never ECS (a return loop is priced apart).
 */
export const CONFOUNDED_NETWORKS: Partial<Record<NetworkCode, NetworkCode>> = {
  EU: "EUV", EV: "EUV", "CHW-S": "CHW", "CHW-R": "CHW", "HW-S": "HW", "HW-R": "HW", "GLY-S": "GLY", "GLY-R": "GLY",
  "HRC-S": "HRC", "HRC-R": "HRC", "CW-S": "CW", "CW-R": "CW",
};

export const BENCH_TOLERANCES: Record<ScoredUnit, { absolute: number; relative: number }> = {
  u: { absolute: 0, relative: 0 },
  ml: { absolute: 0, relative: 0.1 },
  m2: { absolute: 0.5, relative: 0.02 },
};

const EPSILON = 1e-9;

export function toleranceOf(unit: ScoredUnit, expected: number) {
  const { absolute, relative } = BENCH_TOLERANCES[unit];
  return Math.max(absolute, Math.abs(expected) * relative);
}

export function withinTolerance(unit: ScoredUnit, expected: number, actual: number) {
  return Math.abs(actual - expected) <= toleranceOf(unit, expected) + EPSILON;
}

function round(value: number) {
  return Math.round(value * 1e6) / 1e6;
}

export type ScoreTruthFile = { file: string; truth: TruthFile };
export type ScopeLine = { ref: string; line: TruthLine };

export type ScoreScope = {
  id: string;
  lot: TruthLot;
  role: "truth" | "reserve";
  truthFiles: string[];
  documents: ManifestDocument[];
  lines: ScopeLine[];
};

/** Truth files sharing a document form one scope (connected components), sorted by id. */
export function buildScoreScopes(truthFiles: readonly ScoreTruthFile[], manifest: readonly ManifestDocument[]): ScoreScope[] {
  const files = [...truthFiles].sort((left, right) => byText(left.file, right.file));
  const parent = files.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  const owner = new Map<string, number>();
  for (const [index, { truth }] of files.entries()) {
    for (const id of truth.documents) {
      const other = owner.get(id);
      if (other === undefined) owner.set(id, index);
      else parent[find(index)] = find(other);
    }
  }
  const documents = new Map(manifest.map((document) => [document.id, document]));
  const groups = new Map<number, ScoreTruthFile[]>();
  for (const [index, file] of files.entries()) groups.set(find(index), [...(groups.get(find(index)) ?? []), file]);
  return [...groups.values()].map((group) => {
    const ids = [...new Set(group.flatMap(({ truth }) => truth.documents))].sort(byText);
    const covered = ids.map((id) => {
      const document = documents.get(id);
      if (!document) throw new Error(`${id} is in a truth file but not in the manifest.`);
      return document;
    });
    return {
      id: group.map(({ file }) => file).join(" + "),
      lot: group[0].truth.lot,
      role: covered.some((document) => document.role === "reserve") ? "reserve" as const : "truth" as const,
      truthFiles: group.map(({ file }) => file),
      documents: covered,
      lines: group.flatMap(({ file, truth }) => truth.lines.map((line, index) => ({ ref: `${file}#lines[${index}]`, line }))),
    };
  }).sort((left, right) => byText(left.id, right.id));
}

export type KeyLabel = {
  kind: LineKind;
  zone: string | null;
  level: string | null;
  network: NetworkCode | null;
  material: MaterialCode | null;
  organ: OrganCode | null;
  dn: string | null;
  room: string | null;
  unit: string;
};

export type BenchCause = {
  label: string;
  origin: "plan" | "nous" | "indetermine";
  plan_cause?: PlanCause;
  sign?: "+" | "-";
  relative_deviation?: number | null;
  reason?: string;
};

/** The answers a provisional convention admits (TI-748): its own quantity, an abstention, the other reading in debate. */
export const PROVISIONAL_ANSWERS = ["provisional", "abstention", "other_reading"] as const;
export type ProvisionalAnswer = (typeof PROVISIONAL_ANSWERS)[number];

export type KeyScore = {
  key: KeyLabel;
  status: "ok" | "out_of_tolerance" | "missed" | "out_of_score";
  /** `provisional`: an answer a provisional convention admits (TI-748), out of the headline count. */
  reason: "not_observable" | "partly_observable" | "ambiguous" | "unit" | "symbol_unread" | "provisional" | null;
  expected: number | null;
  actual: number | null;
  tolerance: number | null;
  relative_deviation: number | null;
  items: number;
  lines: number;
  sources: string[];
  plan_causes: PlanCause[];
  cause: BenchCause | null;
  /** The lines attached to the key, when the scoring was asked for them (ScoreReadings.itemRefs, TI-749). */
  item_refs?: ItemRef[];
  /**
   * On a key that rests on a provisional convention and is not out of score for another reason (TI-748): where its
   * conventions await their decision, and the answer read; null when it is none the conventions admit (scored as any).
   */
  provisional?: { awaits: string[]; answer: ProvisionalAnswer | null };
};

export type FalsePositiveReason = UnreadableReason | "zone_unresolved" | "key_ambiguous";

export type FalsePositiveGroup = {
  key: KeyLabel | null;
  reason: FalsePositiveReason | null;
  items: number;
  quantity: number;
  pages: string[];
  designations: string[];
  cause: BenchCause;
  /** The missed key this group is one deviation with: the cause counts on that key only. */
  paired_with: KeyLabel | null;
  /** Its lines, when the scoring was asked for them (ScoreReadings.itemRefs, TI-749). */
  item_refs?: ItemRef[];
};

/** A line of a document's items, by its position in them. */
export type ItemRef = { document: string; index: number };

export type ScopeCounts = {
  items: number;
  attached: number;
  unreadable: number;
  out_of_score_items: number;
  attachment_rate: number | null;
  keys_scored: number;
  keys_ok: number;
  keys_out_of_tolerance: number;
  keys_missed: number;
  keys_out_of_score: number;
  false_positive_groups: number;
  false_positive_items: number;
  not_reviewed: number;
  causes: Record<string, number>;
  /**
   * Keys resting on a provisional convention (TI-748) and out of score for no other reason, by answer. The admitted
   * answers are out of score (keys_out_of_score); `not_admitted` keys are scored as any, in the counts above.
   */
  provisional: ProvisionalCounts;
};

export type ProvisionalCounts = Record<ProvisionalAnswer, number> & { keys: number; not_admitted: number };

export function emptyProvisionalCounts(): ProvisionalCounts {
  return { keys: 0, provisional: 0, abstention: 0, other_reading: 0, not_admitted: 0 };
}

/** Raw counts for the indicative checks of evaluateTakeoffBenchmark's thresholds (fictional fixture). */
export type IndicativeCounts = {
  expected_keys: number;
  matched_keys: number;
  ok_keys: number;
  candidates: number;
  items: number;
  localized_items: number;
  high_confidence_items: number;
  high_confidence_errors: number;
};

/**
 * Confidence of a scope's keys as the apply guard sees its lines (TI-664), when the run gives each line its tier
 * (bench/rules.ts). A key is at high confidence when it has lines and all of them are; a high-confidence key is in
 * error when it is out of tolerance or invented (any false-positive group: a key the truth does not have, an
 * unreadable line). Missed keys have no line; keys out of score are not counted.
 */
export type ConfidenceCounts = {
  lines: TierCounts;
  keys_high_confidence: number;
  keys_high_confidence_error: number;
  high_confidence_errors: Array<{
    key: KeyLabel | null;
    kind: "out_of_tolerance" | "invented";
    items: number;
    cause: string | null;
    /** Why an unreadable line has no key (network_missing…); null for a key read. */
    reason: FalsePositiveReason | null;
  }>;
};

/** Pages of a document that ran but whose chunk got no usable answer. */
export type ReadFailure = { start_page: number; end_page: number; status: string };

export type ScopeScore = {
  id: string;
  lot: TruthLot;
  role: "truth" | "reserve";
  documents: string[];
  truth_files: string[];
  status: "scored" | "not_run" | "read_failed";
  warnings: string[];
  unread_pages: Array<ReadFailure & { document: string }>;
  symbol_read_failures?: Array<SymbolReadFailure & { document: string }>;
  keys: KeyScore[];
  false_positives: FalsePositiveGroup[];
  /** « evidence_only »: an air duct's length (vectors/items.ts AIR_DUCT_CATEGORY), checked on the fictional plans' control file. */
  out_of_score_items: Array<{ document: string; page: number | null; unit: string; reason: "unit" | "key_out_of_score" | "evidence_only" }>;
  counts: ScopeCounts;
  indicative: IndicativeCounts;
  /** Only when the run classed its lines (TI-664). */
  confidence?: ConfidenceCounts;
};

type TruthKey = {
  id: string;
  label: KeyLabel;
  unit: ScoredUnit | null;
  entries: readonly DiameterEntry[] | null;
  /** No series restricts the DN (a count, an insulation): the item must name its size. */
  bySize: boolean;
  lines: ScopeLine[];
  /** Why the key is out of score; null when it is scored. */
  outOfScore: KeyScore["reason"];
  /**
   * When a line rests on a provisional convention (TI-748): where the conventions await their decision, and the key's
   * expectation under the other reading (null without one).
   */
  provisional: { awaits: string[]; other: number | null } | null;
};

function roomLabel(room: string) {
  return room.replace(/\s+#\d+$/, "");
}

function truthLabel({ line }: ScopeLine): KeyLabel {
  const base = { kind: line.kind, zone: line.zone, level: line.level, unit: line.unit, network: null, material: null, organ: null, dn: null, room: null };
  if (line.kind === "count") return { ...base, organ: line.organ, dn: line.dn };
  if (line.kind === "surface") return { ...base, room: line.room === null ? null : roomLabel(line.room) };
  return { ...base, network: line.network, material: line.material, dn: line.dn };
}

function labelId(label: KeyLabel) {
  return JSON.stringify([label.kind, label.zone, label.level, label.network, label.material, label.organ, label.dn, label.room, label.unit]);
}

/** The quantity a line admits under the other reading of its provisional convention, or null. */
function otherReading(line: TruthLine) {
  if (line.validation?.status !== "convention provisoire" || line.quantity === null) return null;
  const quantity = line.quantity;
  return line.validation.admits.find((answer): answer is number => typeof answer === "number"
    && Math.abs(answer - quantity) > Math.max(0.01, Math.abs(quantity) * 1e-6)) ?? null;
}

function provisionalOf(lines: readonly TruthLine[]): TruthKey["provisional"] {
  const awaits = [...new Set(lines.flatMap((line) => (line.validation?.status === "convention provisoire" ? [line.validation.awaits] : [])))];
  if (awaits.length === 0) return null;
  const observable = lines.filter((line) => line.observable_on_plan);
  const others = observable.map(otherReading);
  return { awaits: awaits.sort(byText), other: others.some((value) => value !== null)
    ? sum(observable.map((line, index) => others[index] ?? line.quantity ?? 0)) : null };
}

function outOfScoreReason(unit: ScoredUnit | null, lines: readonly TruthLine[]): KeyScore["reason"] {
  if (unit === null) return "unit";
  if (lines.some((line) => line.ambiguous === true || line.quantity === null)) return "ambiguous";
  const observable = lines.filter((line) => line.observable_on_plan).length;
  return observable === 0 ? "not_observable" : observable < lines.length ? "partly_observable" : null;
}

function truthKeysOf(lines: readonly ScopeLine[]): TruthKey[] {
  const keys = new Map<string, Omit<TruthKey, "outOfScore" | "provisional">>();
  for (const scopeLine of lines) {
    const label = truthLabel(scopeLine);
    const id = labelId(label);
    const known = keys.get(id);
    if (known) {
      known.lines.push(scopeLine);
      continue;
    }
    const material = label.kind === "network" ? label.material : null;
    keys.set(id, {
      id, label, unit: scoredUnit(label.unit), lines: [scopeLine],
      entries: label.dn === null ? null : findDiameterEntries(label.dn, material), bySize: !hasDiameterSeries(material),
    });
  }
  return [...keys.values()].map((key) => {
    const lines = key.lines.map(({ line }) => line);
    return { ...key, outOfScore: outOfScoreReason(key.unit, lines), provisional: provisionalOf(lines) };
  }).sort((left, right) => byText(left.id, right.id));
}

/** The length keys of a scope (network lines in ml), pooled as the scorer pools them, each with the reason it is out of score (null: scored). */
export function scopeLengthKeys(scope: Pick<ScoreScope, "lines">): Array<{ label: KeyLabel; out_of_score: KeyScore["reason"] }> {
  return truthKeysOf(scope.lines).filter((key) => key.label.kind === "network" && key.label.unit === "ml")
    .map((key) => ({ label: key.label, out_of_score: key.outOfScore }));
}

type LocatedKey = BenchItemKey & { zone: string | null; level: string | null };

function sameDiameter(item: LocatedKey, key: TruthKey) {
  if (item.dn === null || key.entries === null || key.label.dn === null) return item.dn === null && key.entries === null;
  if (key.bySize) return sameSizeWithoutSeries(item.dn, { printed: key.label.dn, entries: key.entries });
  const ids = new Set(key.entries.map(entryId));
  return item.dn.entries.some((entry) => ids.has(entryId(entry)));
}

type Ignored = Partial<Record<"zone" | "level" | "unit" | "network" | "organ" | "dn" | "room", boolean>>;

function sameKey(item: LocatedKey, key: TruthKey, ignore: Ignored = {}) {
  const label = key.label;
  if (item.kind !== label.kind) return false;
  if (!ignore.level && item.level !== label.level) return false;
  if (!ignore.unit && item.unit !== key.unit) return false;
  if (!ignore.zone && item.zone !== label.zone) return false;
  if (item.kind === "surface") return ignore.room === true || item.room === label.room;
  const dn = ignore.dn === true || sameDiameter(item, key);
  if (item.kind === "count") return (ignore.organ === true || item.organ === label.organ) && dn;
  return (ignore.network === true || item.network === label.network) && item.material === label.material && dn;
}

/** Pairs in this order: the network first, then the DN, then the unit. */
const PAIR_KINDS = ["mauvais_reseau", "mauvais_dn", "unite"] as const;
type PairKind = (typeof PAIR_KINDS)[number];

/** The single difference between an unmatched item and a missed key, when it is the network, the DN or the unit. */
function pairKind(item: LocatedKey, key: TruthKey): PairKind | null {
  const label = key.label;
  if (item.kind !== label.kind || item.zone !== label.zone || item.level !== label.level) return null;
  if (item.unit !== key.unit) return sameKey(item, key, { unit: true }) ? "unite" : null;
  const dnDiffers = !sameDiameter(item, key);
  if (item.kind === "count") return item.organ === label.organ && dnDiffers ? "mauvais_dn" : null;
  if (item.kind !== "network" || item.material !== label.material) return null;
  const networkDiffers = item.network !== label.network;
  if (networkDiffers === dnDiffers) return null;
  return networkDiffers ? "mauvais_reseau" : "mauvais_dn";
}

function itemLabel(key: LocatedKey): KeyLabel {
  const network = key.kind === "network" ? key.network : null;
  const material = key.kind === "network" ? key.material : null;
  return { kind: key.kind, zone: key.zone, level: key.level, network, material, organ: key.organ, dn: key.dn?.printed ?? null, room: key.room, unit: key.unit };
}

function itemIdentity(key: LocatedKey) {
  const label = itemLabel(key);
  return JSON.stringify([label.kind, label.zone, label.level, label.network, label.material, label.organ, label.room, label.unit,
    key.dn === null ? null : key.dn.entries.map(entryId).sort().join(",")]);
}

type Located = { zone: string | null; level: string | null } | null;

function locate(document: ManifestDocument, page: number | undefined, zones: ReadonlySet<string>, levels: ReadonlySet<string>): Located {
  let zone = document.zone;
  let level = document.level;
  if ((document.page_ranges ?? []).length > 0) {
    const range = page === undefined ? undefined : document.page_ranges?.find((entry) => entry.from <= page && page <= entry.to);
    if (!range) return null;
    zone = range.zone ?? document.zone;
    level = range.level ?? document.level;
  }
  if ((zone === null && zones.size > 0) || (level === null && levels.size > 0)) return null;
  // A truth without zone (or level) covers its documents whatever their zone (or level).
  return { zone: zones.size === 0 ? null : zone, level: levels.size === 0 ? null : level };
}

/** `chunks`: the chunks (1-based) of its document that read the item; null when unknown. `index`: its position in its document's items. */
type ScopedItem = { document: string; index: number; item: TakeoffItem; chunks: readonly number[] | null };
type AttachedItem = ScopedItem & { key: LocatedKey };
/** `key`: what the item read, where (null when not located); `among`: the networks or rooms it hesitates between. */
type UnreadableItem = ScopedItem & { reason: FalsePositiveReason; key: LocatedKey | null; among: readonly string[] };

/** What each reason leaves unread: an unreadable item may differ from a key by that only. */
const UNREAD: Record<FalsePositiveReason, Ignored> = {
  network_missing: { network: true }, network_ambiguous: { network: true }, organ_missing: { organ: true },
  dn_ambiguous: { dn: true }, dn_unknown: { dn: true }, room_missing: { room: true }, room_ambiguous: { room: true },
  zone_unresolved: { zone: true, level: true }, key_ambiguous: {},
};

/**
 * An unreadable item may be a key it reads like but for what it could not read, with the key's quantity or one of its
 * lines', or under the other reading of a provisional convention.
 */
function mayBe(entry: UnreadableItem, key: TruthKey) {
  const unit = key.unit;
  if (entry.key === null || unit === null || !sameKey(entry.key, key, UNREAD[entry.reason])) return false;
  const named = entry.reason === "room_ambiguous" ? key.label.room : key.label.network;
  if (entry.among.length > 0 && (named === null || !entry.among.includes(named))) return false;
  const lines = key.lines.filter(({ line }) => line.observable_on_plan).map(({ line }) => line);
  const observable = lines.map((line) => line.quantity ?? 0);
  const others = [key.provisional?.other ?? null, ...lines.map(otherReading)].filter((value): value is number => value !== null);
  return [sum(observable), ...observable, ...others].some((quantity) => withinTolerance(unit, quantity, entry.item.quantity));
}

function pageOf({ document, item }: ScopedItem) {
  return `${document}:${item.source_page ?? "?"}`;
}

/** Two items no chunk read together: the blocks of two chunks (on the pages they overlap). */
function twoBlocks(left: ScopedItem, right: ScopedItem) {
  const [one, other] = [left.chunks ?? [], right.chunks ?? []];
  return one.length > 0 && other.length > 0 && !one.some((chunk) => other.includes(chunk));
}

function hasIdenticalPair(items: readonly ScopedItem[]) {
  return items.some((left, index) => items.slice(index + 1).some((right) =>
    designationSimilarity(left.item.designation, right.item.designation) === 1
    && toUnitToken(left.item.unit) === toUnitToken(right.item.unit)
    && Math.abs(left.item.quantity - right.item.quantity) < EPSILON
    && (pageOf(left) !== pageOf(right) || twoBlocks(left, right))));
}

function nous(kind: string): BenchCause {
  return { label: `nous:${kind}`, origin: "nous" };
}

function pairCause(kind: PairKind): BenchCause {
  return kind === "unite" ? { label: "indetermine:unite", origin: "indetermine", reason: "unit" } : nous(kind);
}

function planCause(planCause: PlanCause): BenchCause {
  return { label: `plan:${planCause}`, origin: "plan", plan_cause: planCause };
}

function emptyCounts(): ScopeCounts {
  return {
    items: 0, attached: 0, unreadable: 0, out_of_score_items: 0, attachment_rate: null, keys_scored: 0, keys_ok: 0,
    keys_out_of_tolerance: 0, keys_missed: 0, keys_out_of_score: 0, false_positive_groups: 0, false_positive_items: 0,
    not_reviewed: 0, causes: {}, provisional: emptyProvisionalCounts(),
  };
}

function emptyIndicative(): IndicativeCounts {
  return { expected_keys: 0, matched_keys: 0, ok_keys: 0, candidates: 0, items: 0, localized_items: 0, high_confidence_items: 0, high_confidence_errors: 0 };
}

function scopeWarnings(scope: ScoreScope, zones: ReadonlySet<string>, levels: ReadonlySet<string>) {
  const warnings: string[] = [];
  for (const document of scope.documents) {
    if ((document.page_ranges ?? []).length > 0) continue;
    if (document.zone === null && zones.size > 0) {
      warnings.push(`${document.id} has no zone nor page range while its truth has zones ${[...zones].sort(byText).join(", ")}: `
        + "its items are not attributed to a zone");
    }
    if (document.level === null && levels.size > 0) {
      warnings.push(`${document.id} has no level nor page range while its truth has levels ${[...levels].sort(byText).join(", ")}: `
        + "its items are not attributed to a level");
    }
  }
  return warnings;
}

function sum(values: readonly number[]) {
  return round(values.reduce((total, value) => total + value, 0));
}

export type ScoreReadings = {
  /** Pages of each document that ran but whose chunk got no usable answer. */
  failures?: ReadonlyMap<string, readonly ReadFailure[]>;
  symbolFailures?: ReadonlyMap<string, readonly SymbolReadFailure[]>;
  /** Per document, the chunks (1-based) that read each of its items, in the order of its items. */
  chunks?: ReadonlyMap<string, ReadonlyArray<readonly number[]>>;
  /** Per document, the guard tier of each of its items, in the order of its items (TI-664). */
  tiers?: ReadonlyMap<string, readonly GuardTier[]>;
  /** Name the lines of each key and false-positive group (`item_refs`, TI-749): the bench's doubts count needs them. */
  itemRefs?: boolean;
};

type MissedKey = { key: TruthKey; score: KeyScore; reviewed: PlanCause | undefined; paired: boolean };

function scoreScope(scope: ScoreScope, truthKeys: readonly TruthKey[], roleKeys: readonly TruthKey[],
  items: ReadonlyMap<string, readonly TakeoffItem[]>, readings: ScoreReadings): ScopeScore {
  const zones = new Set(scope.lines.map(({ line }) => line.zone).filter((zone): zone is string => zone !== null));
  const levels = new Set(scope.lines.map(({ line }) => line.level).filter((level): level is string => level !== null));
  const result: ScopeScore = {
    id: scope.id, lot: scope.lot, role: scope.role, documents: scope.documents.map((document) => document.id),
    truth_files: scope.truthFiles, status: "scored", warnings: scopeWarnings(scope, zones, levels), unread_pages: [],
    keys: [], false_positives: [], out_of_score_items: [], counts: emptyCounts(), indicative: emptyIndicative(),
  };
  if (scope.documents.some((document) => !items.has(document.id))) return { ...result, status: "not_run" };
  const unread = scope.documents.flatMap((document) =>
    (readings.failures?.get(document.id) ?? []).map((failure) => ({ document: document.id, ...failure })));
  if (unread.length > 0) {
    return {
      ...result, status: "read_failed", unread_pages: unread,
      warnings: [...result.warnings, ...unread.map((entry) =>
        `${entry.document} pages ${entry.start_page}-${entry.end_page} not read (${entry.status}): the scope is not scored`)],
    };
  }

  const symbolFailures = scope.documents.flatMap((document) =>
    (readings.symbolFailures?.get(document.id) ?? []).map((failure) => ({
      entry: { document: document.id, ...failure },
      location: locate(document, failure.page, zones, levels),
    })));
  if (symbolFailures.length) result.symbol_read_failures = symbolFailures.map(({ entry }) => entry);
  const keys = truthKeys.map((key) => {
    const { kind, organ, zone, level } = key.label;
    if (key.outOfScore !== null || kind !== "count" || organ === null) return key;
    const unread = symbolFailures.some(({ entry, location }) =>
      entry.organs.includes(organ) && (location === null || (location.zone === zone && location.level === level)));
    return unread ? { ...key, outOfScore: "symbol_unread" as const } : key;
  });

  const rooms = [...new Set(keys.filter((key) => key.label.room !== null).map((key) => key.label.room as string))];
  // Decided per network and material: a devis may price supply and return pipes apart and their insulation together.
  const priced = new Set(keys.filter((key) => key.label.network !== null).map((key) => `${key.label.network}|${key.label.material ?? ""}`));
  const rollUp = (network: NetworkCode | null, material: MaterialCode | null) => {
    const parent = network === null ? undefined : CONFOUNDED_NETWORKS[network];
    const shape = (code: NetworkCode) => `${code}|${material ?? ""}`;
    return parent && network !== null && !priced.has(shape(network)) && priced.has(shape(parent)) ? parent : network;
  };
  const resolveNetworks = (among: readonly NetworkCode[], material: MaterialCode | null) => {
    const parents = [...new Set(among.map((network) => rollUp(network, material)))];
    return parents.length === 1 ? parents[0] : null;
  };
  const rolledUp = <T extends { kind: LineKind; network: NetworkCode | null; material: MaterialCode | null }>(key: T): T =>
    (key.kind === "network" ? { ...key, network: rollUp(key.network, key.material) } : key);
  const attachedByKey = new Map<string, AttachedItem[]>(keys.map((key) => [key.id, []]));
  const unmatched: AttachedItem[] = [];
  const unreadable: UnreadableItem[] = [];
  // Item identity, never a copy of its entry: entries are spread into AttachedItem.
  const highConfidence = new Set<TakeoffItem>();
  const erroneous = new Set<TakeoffItem>();
  const tierOf = new Map<TakeoffItem, GuardTier>();
  const confidence: ConfidenceCounts | undefined = readings.tiers
    ? { lines: { rejected: 0, uncertain: 0, high: 0 }, keys_high_confidence: 0, keys_high_confidence_error: 0, high_confidence_errors: [] }
    : undefined;
  /** Lines all at high confidence (at least one): the key or group would be applied without anybody's look. */
  const allHigh = (lines: ReadonlyArray<{ item: TakeoffItem }>) => lines.length > 0 && lines.every(({ item }) => tierOf.get(item) === "high");
  const highError = (key: KeyLabel | null, kind: "out_of_tolerance" | "invented", lines: ReadonlyArray<{ item: TakeoffItem }>, cause: BenchCause | null,
    reason: FalsePositiveReason | null = null) => {
    if (!confidence || !allHigh(lines)) return;
    confidence.keys_high_confidence_error += 1;
    confidence.high_confidence_errors.push({ key, kind, items: lines.length, cause: cause?.label ?? null, reason });
  };
  const counts = result.counts;
  const indicative = result.indicative;
  const refsOf = (entries: readonly ScopedItem[]) => (readings.itemRefs
    ? { item_refs: entries.map(({ document, index }) => ({ document, index })) } : {});
  const addUnreadable = (reason: FalsePositiveReason, entry: ScopedItem, key: LocatedKey | null, among: readonly string[] = []) =>
    unreadable.push({ ...entry, reason, key, among });
  const outOfScore = (entry: ScopedItem) => {
    result.out_of_score_items.push({ document: entry.document, page: entry.item.source_page ?? null, unit: entry.item.unit, reason: "key_out_of_score" });
    highConfidence.delete(entry.item);
  };

  for (const document of scope.documents) {
    const chunks = readings.chunks?.get(document.id);
    const tiers = readings.tiers?.get(document.id);
    for (const [index, item] of (items.get(document.id) ?? []).entries()) {
      const entry: ScopedItem = { document: document.id, index, item, chunks: chunks?.[index] ?? null };
      // An air duct's length (lot 1) is evidence only: no line of the scored set, nor of the attachment rate.
      if (item.category === AIR_DUCT_CATEGORY) {
        result.out_of_score_items.push({ document: document.id, page: item.source_page ?? null, unit: item.unit, reason: "evidence_only" });
        continue;
      }
      if (confidence) {
        const tier = tiers?.[index] ?? "rejected";
        tierOf.set(item, tier);
        confidence.lines[tier] += 1;
      }
      counts.items += 1;
      indicative.items += 1;
      if (item.evidence?.trim() && typeof item.source_page === "number" && item.source_page >= 1) indicative.localized_items += 1;
      // « CHW-S / CHW-R » on a scope pricing CHW: one network once confounded, the item reads as it, its DN checked as any.
      const reading = readItemKey(item, { rooms, resolveNetworks });
      if (reading.status === "out_of_score") {
        result.out_of_score_items.push({ document: document.id, page: item.source_page ?? null, unit: item.unit, reason: "unit" });
        continue;
      }
      if (typeof item.confidence === "number" && item.confidence >= DEFAULT_TAKEOFF_BENCHMARK_THRESHOLDS.highConfidenceThreshold) {
        highConfidence.add(item);
      }
      const located = locate(document, item.source_page, zones, levels);
      if (reading.status === "unreadable") {
        const among = reading.reason === "network_missing" || reading.reason === "network_ambiguous"
          ? [...new Set(reading.among.map((network) => rollUp(network as NetworkCode, reading.key.material) as string))] : reading.among;
        addUnreadable(reading.reason, entry, located === null ? null : rolledUp({ ...reading.key, ...located }), among);
        continue;
      }
      if (located === null) {
        addUnreadable("zone_unresolved", entry, rolledUp({ ...reading.key, zone: null, level: null }));
        continue;
      }
      const key: LocatedKey = rolledUp({ ...reading.key, ...located });
      let candidates = keys.filter((truthKey) => sameKey(key, truthKey));
      if (candidates.length > 1) {
        const exact = key.dn === null ? "" : key.dn.entries.map(entryId).sort().join(",");
        candidates = candidates.filter((truthKey) => (truthKey.entries ?? []).map(entryId).sort().join(",") === exact);
        if (candidates.length !== 1) {
          addUnreadable("key_ambiguous", entry, key);
          continue;
        }
      }
      counts.attached += 1;
      if (candidates.length === 1) attachedByKey.get(candidates[0].id)?.push({ ...entry, key });
      // No key in its unit, but an out-of-score key in another (a WC priced « ens », an insulation in m2): neither matched nor invented.
      else if (keys.some((truthKey) => truthKey.outOfScore !== null && sameKey(key, truthKey, { unit: true }))) outOfScore(entry);
      else unmatched.push({ ...entry, key });
    }
  }

  const groups = new Map<string, AttachedItem[]>();
  for (const entry of unmatched) {
    const identity = itemIdentity(entry.key);
    groups.set(identity, [...(groups.get(identity) ?? []), entry]);
  }
  const fpGroups = [...groups.entries()].sort(([left], [right]) => byText(left, right)).map(([, entries]) => entries);
  const missed: MissedKey[] = [];
  const countScored = (key: TruthKey) => {
    counts.keys_scored += 1;
    indicative.expected_keys += 1;
    if (key.provisional) {
      counts.provisional.keys += 1;
      counts.provisional.not_admitted += 1;
    }
  };
  const countMissed = (key: TruthKey, reviewed: PlanCause | undefined) => {
    countScored(key);
    counts.keys_missed += 1;
    if (reviewed === undefined) counts.not_reviewed += 1;
  };
  const admit = (provisional: NonNullable<TruthKey["provisional"]>, answer: ProvisionalAnswer) => {
    counts.keys_out_of_score += 1;
    counts.provisional.keys += 1;
    counts.provisional[answer] += 1;
    return { status: "out_of_score" as const, reason: "provisional" as const, cause: null, provisional: { awaits: provisional.awaits, answer } };
  };

  for (const key of keys) {
    const attached = attachedByKey.get(key.id) ?? [];
    const lines = key.lines.map(({ line }) => line);
    const observable = lines.filter((line) => line.observable_on_plan);
    const planCauses = [...new Set(lines.map((line) => line.plan_cause).filter((cause): cause is PlanCause => cause !== undefined))];
    const reviewedCause = observable.map((line) => line.plan_cause).find((cause): cause is PlanCause => cause !== undefined);
    const actual = attached.length === 0 ? null : sum(attached.map(({ item }) => item.quantity));
    const base: KeyScore = {
      key: key.label, status: "out_of_score", reason: null, expected: null, actual, tolerance: null, relative_deviation: null,
      items: attached.length, lines: key.lines.length, sources: key.lines.map(({ ref }) => ref), plan_causes: planCauses, cause: null,
      ...refsOf(attached),
    };
    if (key.outOfScore !== null || key.unit === null) {
      counts.keys_out_of_score += 1;
      attached.forEach(outOfScore);
      result.keys.push({ ...base, reason: key.outOfScore });
      continue;
    }
    const expected = sum(observable.map((line) => line.quantity ?? 0));
    const total = actual ?? 0;
    const scored: KeyScore = {
      ...base, expected, actual: total, tolerance: round(toleranceOf(key.unit, expected)),
      relative_deviation: expected === 0 ? null : round((total - expected) / expected),
    };
    const within = withinTolerance(key.unit, expected, total);
    const { provisional } = key;
    // An answer a provisional convention admits leaves the headline count; an abstention once the pairs are known (below).
    const admitted: ProvisionalAnswer | null = provisional === null ? null : within ? "provisional"
      : provisional.other !== null && attached.length > 0 && withinTolerance(key.unit, provisional.other, total) ? "other_reading" : null;
    if (provisional !== null && admitted !== null) {
      attached.forEach(outOfScore);
      result.keys.push({ ...scored, ...admit(provisional, admitted) });
      continue;
    }
    const marked: KeyScore = provisional === null ? scored : { ...scored, provisional: { awaits: provisional.awaits, answer: null } };
    if (!within && attached.length === 0) {
      const score: KeyScore = { ...marked, actual: null, status: "missed", cause: reviewedCause ? planCause(reviewedCause) : null };
      missed.push({ key, score, reviewed: reviewedCause, paired: false });
      result.keys.push(score);
      // A provisional key nothing reads is counted once its pairs are known: an abstention, or a miss.
      if (provisional === null) countMissed(key, reviewedCause);
      continue;
    }
    countScored(key);
    if (confidence && allHigh(attached)) confidence.keys_high_confidence += 1;
    if (within) {
      counts.keys_ok += 1;
      indicative.matched_keys += 1;
      indicative.ok_keys += 1;
      result.keys.push({ ...marked, status: "ok" });
      continue;
    }
    counts.keys_out_of_tolerance += 1;
    indicative.matched_keys += 1;
    for (const { item } of attached) erroneous.add(item);
    const above = total > expected;
    const cause = reviewedCause ? planCause(reviewedCause)
      : above && hasIdenticalPair(attached) ? nous("compte_deux_fois")
        : { label: "indetermine", origin: "indetermine" as const, sign: above ? "+" as const : "-" as const, relative_deviation: scored.relative_deviation };
    result.keys.push({ ...marked, status: "out_of_tolerance", cause });
    highError(key.label, "out_of_tolerance", attached, cause);
  }

  // One deviation per pair, one to one: a missed key and the unmatched group one network, one DN or one unit apart
  // (network first, keys and groups in their order), then an unreviewed missed key and an unreadable item that may be it.
  const groupPairs = new Map<AttachedItem[], { miss: MissedKey; kind: PairKind }>();
  for (const kind of PAIR_KINDS) {
    for (const miss of missed.filter((entry) => !entry.paired)) {
      const group = fpGroups.find((entries) => !groupPairs.has(entries) && pairKind(entries[0].key, miss.key) === kind);
      if (!group) continue;
      groupPairs.set(group, { miss, kind });
      miss.paired = true;
      miss.score.cause ??= pairCause(kind);
    }
  }
  const itemPairs = new Map<UnreadableItem, MissedKey>();
  for (const miss of missed.filter((entry) => !entry.paired && entry.reviewed === undefined)) {
    const entry = unreadable.find((candidate) => !itemPairs.has(candidate) && mayBe(candidate, miss.key));
    if (entry) itemPairs.set(entry, miss);
    miss.paired = entry !== undefined;
    miss.score.cause = entry ? { label: "indetermine:illisible", origin: "indetermine", reason: entry.reason } : nous("manque");
  }
  // A provisional key nothing reads and nothing may be abstains, which its convention admits. One paired, or that an
  // unreadable line may be (paired with another key, or the key reviewed), was read under an answer the convention
  // does not admit (another network, DN or unit, or a line it cannot read): a miss as any.
  for (const miss of missed) {
    const { provisional } = miss.key;
    if (provisional === null) continue;
    if (miss.paired || unreadable.some((entry) => mayBe(entry, miss.key))) countMissed(miss.key, miss.reviewed);
    else Object.assign(miss.score, admit(provisional, "abstention"));
  }

  for (const entries of fpGroups) {
    const first = entries[0].key;
    // The group of a pair takes the cause of its missed key, a reviewed plan cause included, and counts on that key only.
    const pair = groupPairs.get(entries);
    const elsewhere = first.zone !== null
      && roleKeys.some((key) => key.label.zone !== null && key.label.zone !== first.zone && sameKey(first, key, { zone: true }))
      && !roleKeys.some((key) => key.label.zone === first.zone && sameKey(first, key, { zone: true }));
    const cause = pair ? (pair.miss.reviewed ? planCause(pair.miss.reviewed) : pairCause(pair.kind))
      : keys.some((key) => sameKey(first, key, { unit: true })) ? pairCause("unite")
        : nous(elsewhere ? "compte_deux_fois" : "invente");
    for (const { item } of entries) erroneous.add(item);
    result.false_positives.push({
      key: itemLabel(first), reason: null, items: entries.length, quantity: sum(entries.map(({ item }) => item.quantity)),
      pages: [...new Set(entries.map(pageOf))], designations: [...new Set(entries.map(({ item }) => item.designation))].slice(0, 5), cause,
      paired_with: pair ? pair.miss.key.label : null, ...refsOf(entries),
    });
    if (confidence && allHigh(entries)) confidence.keys_high_confidence += 1;
    highError(itemLabel(first), "invented", entries, cause);
  }
  const unreadableGroup = (reason: FalsePositiveReason, entries: readonly UnreadableItem[], pairedWith: KeyLabel | null): FalsePositiveGroup => ({
    key: null, reason, items: entries.length, quantity: sum(entries.map(({ item }) => item.quantity)),
    pages: [...new Set(entries.map(pageOf))], designations: [...new Set(entries.map(({ item }) => item.designation))].slice(0, 5),
    cause: { label: "indetermine:illisible", origin: "indetermine", reason }, paired_with: pairedWith, ...refsOf(entries),
  });
  for (const reason of [...new Set(unreadable.map((entry) => entry.reason))].sort(byText)) {
    const entries = unreadable.filter((entry) => entry.reason === reason);
    for (const { item } of entries) erroneous.add(item);
    // An item paired with a missed key is one deviation with it, counted on the key; the others make one group.
    for (const entry of entries) {
      const miss = itemPairs.get(entry);
      if (miss) result.false_positives.push(unreadableGroup(reason, [entry], miss.key.label));
    }
    const rest = entries.filter((entry) => !itemPairs.has(entry));
    if (rest.length > 0) result.false_positives.push(unreadableGroup(reason, rest, null));
    // An unreadable line is a key of its own for the confidence counter: the lines of one reason share nothing
    // but it, so a rule rejecting one of them never hides another's error.
    for (const entry of entries) {
      if (confidence && allHigh([entry])) confidence.keys_high_confidence += 1;
      highError(null, "invented", [entry], { label: "indetermine:illisible", origin: "indetermine", reason }, reason);
    }
  }

  counts.unreadable = unreadable.length;
  counts.out_of_score_items = result.out_of_score_items.length;
  counts.false_positive_groups = result.false_positives.length;
  counts.false_positive_items = unmatched.length + counts.unreadable;
  counts.attachment_rate = counts.items === 0 ? null : round(counts.attached / counts.items);
  // One unit: a key or an unpaired false-positive group (unpaired unreadable items: one group per reason).
  for (const cause of [...result.keys.map((score) => score.cause),
    ...result.false_positives.filter((group) => group.paired_with === null).map((group) => group.cause)]) {
    if (cause) counts.causes[cause.label] = (counts.causes[cause.label] ?? 0) + 1;
  }
  // The same unit for the indicative precision: matched keys and false-positive groups, unreadable ones included.
  indicative.candidates = indicative.matched_keys + result.false_positives.length;
  indicative.high_confidence_items = highConfidence.size;
  indicative.high_confidence_errors = [...highConfidence].filter((item) => erroneous.has(item)).length;
  return confidence ? { ...result, confidence } : result;
}

/**
 * Scores every scope whose documents all ran and were read whole; `items` holds the merged items of each
 * document that ran, `readings` the pages of its chunks that got no usable answer and the chunks that read
 * each item. A key of another zone is looked for in the scopes of the same lot and role only.
 */
export function scoreScopes(scopes: readonly ScoreScope[], items: ReadonlyMap<string, readonly TakeoffItem[]>,
  readings: ScoreReadings = {}): ScopeScore[] {
  const keysByScope = new Map(scopes.map((scope) => [scope.id, truthKeysOf(scope.lines)]));
  const roleOf = (scope: ScoreScope) => `${scope.lot}:${scope.role}`;
  const keysByRole = new Map<string, TruthKey[]>();
  for (const scope of scopes) keysByRole.set(roleOf(scope), [...(keysByRole.get(roleOf(scope)) ?? []), ...(keysByScope.get(scope.id) ?? [])]);
  return scopes.map((scope) => scoreScope(scope, keysByScope.get(scope.id) ?? [], keysByRole.get(roleOf(scope)) ?? [], items, readings));
}
