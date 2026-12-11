import type { LevelAltitudeCandidate, LevelAltitudeNature } from "@/lib/takeoff/level-altitudes";
import { LEVEL_ALTITUDE_RANGE, takeoffLevelLabelRank } from "@/lib/takeoff/level-altitudes";

/**
 * The levels of each building of an affaire, as the cadrage shows and edits them: what the plans' reading proposes,
 * what the member corrects, and the payload of `save_takeoff_level_stack`. A stack is kept in display order: buildings
 * in name order, each from its top level down, as a section is read. A height is never stored: it is the difference of
 * two altitudes, shown only when both are known and share a datum. Client-safe: no server import.
 */

export type LevelSourceKind = "intake_document" | "plan_file";
export type LevelAltitudeSource = "reading" | "value" | "unknown";

/** A plan page: a revision of a source of the affaire (as plan locations name it), and its page. */
export type LevelSheet = {
  source_kind: LevelSourceKind;
  source_id: string;
  content_hash: string;
  page: number;
  document_name: string;
  /** The plan's index (title block or dossier) when the server read it. */
  plan_revision: string | null;
};
export type LevelReadingProof = LevelSheet & { text: string };
export type LevelLink = LevelSheet & { zone: string | null; basis: "printed" | "stands_for" };
/** The drawing a typed value comes from: a sheet the server saw, or a name alone. */
export type LevelReference =
  | { source_kind: LevelSourceKind; source_id: string; page: number | null; document_name: string }
  | { source_kind?: undefined; source_id?: undefined; page?: undefined; document_name: string };
export type LevelVariant = {
  altitude_m: number;
  altitude_nature: LevelAltitudeNature;
  altitude_datum: string | null;
  proofs: LevelReadingProof[];
};

export type EditableLevel = {
  /** The row's key on screen; a stored level's id when it has one. */
  key: string;
  id: string | null;
  building: string;
  level: string;
  altitude_m: number | null;
  altitude_nature: LevelAltitudeNature;
  altitude_datum: string | null;
  altitude_source: LevelAltitudeSource;
  /** Where a reading was read: the plan revision, the page and the printed line. */
  proof: LevelReadingProof | null;
  /** The drawing a typed value comes from, when the member names it. */
  reference: LevelReference | null;
  plans: LevelLink[];
  /** The altitudes read for this level (not saved): the member may pick another. */
  variants: LevelVariant[];
  /** Two altitudes read for this level and nature: the member chooses, nothing is chosen for them. */
  conflict: boolean;
  /** Read only on the sheet of another level (that level's name, or « ? » when the sheet's own level is unknown). */
  read_on: string | null;
};

/** What the server read on one plan page. */
export type LevelSheetReading = {
  sheet: LevelSheet & {
    plan_file_id: string;
    /** The page triage's zone and level for this page, when it has them. */
    zone: string | null;
    sheet_level: string | null;
  };
  candidates: LevelAltitudeCandidate[];
};

export type StoredLevelPlan = LevelSheet & { zone: string | null; basis: "printed" | "stands_for" };
export type StoredLevel = {
  id: string;
  building: string;
  level: string;
  rank: number;
  altitude_m: number | null;
  altitude_nature: LevelAltitudeNature;
  altitude_datum: string | null;
  altitude_source: LevelAltitudeSource;
  proof_source_kind: LevelSourceKind | null;
  proof_source_id: string | null;
  proof_content_hash: string | null;
  proof_page: number | null;
  proof_text: string | null;
  proof_document_name: string | null;
  plans: StoredLevelPlan[];
};
export type StoredLevelStack = { revision: number; levels: StoredLevel[] };

export type LevelUnreadSheet = { document_name: string; page: number | null; reason: string };
/** What « Lire les niveaux du dossier » answers: the server's proposal, its levels and the sheets it could not read. */
export type LevelReadingOutcome = {
  proposal_id: string;
  expires_at: string;
  levels: EditableLevel[];
  /** Pages read. */
  sheets: number;
  /** Pages that printed at least one level altitude. */
  sheets_with_altitude: number;
  unread: LevelUnreadSheet[];
};

export type LevelStackPayloadLevel = {
  id: string | null;
  building: string;
  level: string;
  rank: number;
  altitude_m: number | null;
  altitude_nature: LevelAltitudeNature;
  altitude_datum: string | null;
  altitude_source: LevelAltitudeSource;
  proof: Record<string, string | number> | null;
  plans: Array<{ source_kind: LevelSourceKind; source_id: string; content_hash: string; page: number; zone: string | null;
    basis: "printed" | "stands_for" }>;
};

export const LEVEL_LABEL_MAX = 40;
export const LEVEL_BUILDING_MAX = 40;
export const LEVEL_DATUM_MAX = 20;
export const LEVEL_DOCUMENT_NAME_MAX = 500;

/**
 * A label as the writer accepts it: control characters become spaces, whitespace is collapsed and trimmed, then the
 * length is bounded (the server refuses a control character, an untrimmed text or a longer one).
 */
export function cleanLevelText(text: string, max: number) {
  return text.normalize("NFC").replace(/\p{Cc}/gu, " ").replace(/\s+/gu, " ").trim().slice(0, max).trim();
}

/** The label a level is matched by: « R+0 » is the ground floor, written as the member typed it. */
function levelMatchKey(label: string) {
  const clean = cleanLevelText(label, LEVEL_LABEL_MAX).toUpperCase();
  return clean === "R+0" ? "RDC" : clean;
}

function sameProof(left: LevelReadingProof | null, right: LevelReadingProof | null) {
  return Boolean(left && right) && left!.source_kind === right!.source_kind && left!.source_id === right!.source_id
    && left!.content_hash === right!.content_hash && left!.page === right!.page && left!.text === right!.text;
}

/**
 * An editor key for a level not saved yet. The server builds the proposal's levels and the browser adds its own: each
 * module instance draws its own prefix, so a level added in the browser never takes the key of a proposed one.
 */
const KEY_PREFIX = Math.random().toString(36).slice(2, 10);
let sequence = 0;
function newKey() {
  sequence += 1;
  return `new-${KEY_PREFIX}-${sequence}`;
}

export function levelPageKey(page: Pick<LevelSheet, "source_kind" | "source_id" | "content_hash" | "page">) {
  return [page.source_kind, page.source_id, page.content_hash, page.page].join("|");
}

function sheetOf(sheet: LevelSheet): LevelSheet {
  return { source_kind: sheet.source_kind, source_id: sheet.source_id, content_hash: sheet.content_hash, page: sheet.page,
    document_name: sheet.document_name, plan_revision: sheet.plan_revision };
}

const NATURE_ORDER: Record<LevelAltitudeNature, number> = { fini: 0, brut: 1, unknown: 2 };

/** Buildings in name order, each from its top level down; a label of unknown rank on top, for the member to place. */
function displayOrder(levels: EditableLevel[]) {
  const position = new Map(levels.map((level, index) => [level.key, index]));
  return [...levels].sort((left, right) => {
    if (left.building !== right.building) return left.building.localeCompare(right.building, "fr");
    const a = takeoffLevelLabelRank(left.level), b = takeoffLevelLabelRank(right.level);
    if (a !== null && b !== null && a !== b) return b - a;
    if ((a === null) !== (b === null)) return a === null ? -1 : 1;
    return (position.get(left.key) ?? 0) - (position.get(right.key) ?? 0);
  });
}

function applyVariant(level: EditableLevel, variant: LevelVariant | null): EditableLevel {
  if (!variant) {
    return { ...level, altitude_m: null, altitude_nature: "unknown", altitude_datum: null, altitude_source: "unknown", proof: null, reference: null };
  }
  // The proof of a sheet the level is printed on, when there is one.
  const own = new Set(level.plans.filter((plan) => plan.basis === "printed").map(levelPageKey));
  const proof = variant.proofs.find((entry) => own.has(levelPageKey(entry))) ?? variant.proofs[0];
  return { ...level, altitude_m: variant.altitude_m, altitude_nature: variant.altitude_nature, altitude_datum: variant.altitude_datum,
    altitude_source: "reading", proof, reference: null };
}

/**
 * The stack the reading proposes. One row per building and level: the same level, nature, datum and altitude printed
 * on several sheets is one altitude with several plan pages. A line is the sheet's own level when the page triage says
 * so, or when the sheet prints one level only; another level read on a sheet is flagged, without making the sheet its
 * own. A sheet whose own level prints no altitude still gives its level, to complete. Two altitudes for one level whose
 * natures and datums may be the same (equal, or one absent) are a conflict: the row keeps no altitude until the
 * member chooses.
 */
export function proposeLevelStack(readings: readonly LevelSheetReading[], building = ""): EditableLevel[] {
  type Group = { level: string; variants: Map<string, LevelVariant>; plans: Map<string, LevelLink>; readOn: string | null };
  const groups = new Map<string, Group>();
  const group = (level: string) => {
    let entry = groups.get(levelMatchKey(level));
    if (!entry) groups.set(levelMatchKey(level), entry = { level, variants: new Map(), plans: new Map(), readOn: null });
    return entry;
  };
  for (const { sheet, candidates } of readings) {
    const labels = new Set(candidates.map((candidate) => candidate.level));
    const own = sheet.sheet_level ?? (labels.size === 1 ? [...labels][0] : null);
    const link: LevelLink = { ...sheetOf(sheet), zone: sheet.zone, basis: "printed" };
    if (own) group(own).plans.set(levelPageKey(sheet), link);
    for (const candidate of candidates) {
      const entry = group(candidate.level);
      const variantKey = [candidate.altitude_nature, candidate.altitude_datum, candidate.altitude_m].join("|");
      let variant = entry.variants.get(variantKey);
      if (!variant) entry.variants.set(variantKey, variant = { altitude_m: candidate.altitude_m, altitude_nature: candidate.altitude_nature,
        altitude_datum: candidate.altitude_datum, proofs: [] });
      variant.proofs.push({ ...sheetOf(sheet), text: candidate.text });
      if (own === null || levelMatchKey(candidate.level) !== levelMatchKey(own)) entry.readOn ??= own ?? "?";
    }
  }
  const levels = [...groups.values()].map((entry): EditableLevel => {
    const variants = [...entry.variants.values()].sort((left, right) => right.proofs.length - left.proofs.length
      || NATURE_ORDER[left.altitude_nature] - NATURE_ORDER[right.altitude_nature]
      || Number(left.altitude_datum === null) - Number(right.altitude_datum === null));
    // An absent datum or an unknown nature is compatible with any other: two such altitudes of one level conflict.
    const compatible = (left: LevelVariant, right: LevelVariant) =>
      (left.altitude_nature === right.altitude_nature || left.altitude_nature === "unknown" || right.altitude_nature === "unknown")
      && (left.altitude_datum === right.altitude_datum || left.altitude_datum === null || right.altitude_datum === null);
    const conflict = variants.some((left, index) => variants.slice(index + 1).some((right) => compatible(left, right)
      && right.altitude_m !== left.altitude_m));
    const base: EditableLevel = {
      key: newKey(), id: null, building, level: entry.level, altitude_m: null, altitude_nature: "unknown", altitude_datum: null,
      altitude_source: "unknown", proof: null, reference: null, plans: [...entry.plans.values()], variants, conflict,
      read_on: entry.plans.size ? null : entry.readOn,
    };
    return conflict ? base : applyVariant(base, variants[0] ?? null);
  });
  return displayOrder(levels);
}

/**
 * The readings within the proposal's bound of lines, in reading order: a sheet keeps its place (its level, its pages),
 * the lines beyond the bound leave it, and each sheet that loses some is listed as partly unread. The server records
 * and the screen proposes the same bounded readings, so a save never needs a line the proposal does not hold.
 */
export function boundLevelReadings(readings: readonly LevelSheetReading[], max: number): { readings: LevelSheetReading[]; unread: LevelUnreadSheet[] } {
  let lines = 0;
  const unread: LevelUnreadSheet[] = [];
  const bounded = readings.map((reading) => {
    const kept = reading.candidates.slice(0, Math.max(0, max - lines));
    lines += kept.length;
    if (kept.length < reading.candidates.length) {
      unread.push({ document_name: reading.sheet.document_name, page: reading.sheet.page,
        reason: `${reading.candidates.length - kept.length} ligne(s) de niveau au-delà du plafond de lecture` });
    }
    return kept.length === reading.candidates.length ? reading : { ...reading, candidates: kept };
  });
  return { readings: bounded, unread };
}

/** The stored stack, in display order. */
export function storedLevelStack(stack: StoredLevelStack): EditableLevel[] {
  const levels = [...stack.levels].sort((left, right) => left.building.localeCompare(right.building, "fr") || right.rank - left.rank);
  return levels.map((level) => ({
    key: level.id, id: level.id, building: level.building, level: level.level, altitude_m: level.altitude_m,
    altitude_nature: level.altitude_nature, altitude_datum: level.altitude_datum, altitude_source: level.altitude_source,
    proof: level.altitude_source === "reading" && level.proof_source_kind && level.proof_source_id && level.proof_content_hash
      && level.proof_page && level.proof_text && level.proof_document_name
      ? { source_kind: level.proof_source_kind, source_id: level.proof_source_id, content_hash: level.proof_content_hash, page: level.proof_page,
        document_name: level.proof_document_name, text: level.proof_text,
        plan_revision: level.plans.find((plan) => plan.source_id === level.proof_source_id && plan.content_hash === level.proof_content_hash)?.plan_revision ?? null }
      : null,
    reference: level.altitude_source !== "value" || !level.proof_document_name ? null
      : level.proof_source_kind && level.proof_source_id
        ? { source_kind: level.proof_source_kind, source_id: level.proof_source_id, page: level.proof_page, document_name: level.proof_document_name }
        : { document_name: level.proof_document_name },
    plans: level.plans.map((plan) => ({ ...sheetOf(plan), zone: plan.zone, basis: plan.basis })),
    variants: [], conflict: false, read_on: null,
  }));
}

/** The labels read that several buildings of the stack share: a reading is tied to no building, it takes none. */
export function unattributedReadings(current: readonly EditableLevel[], proposed: readonly EditableLevel[]): string[] {
  return proposed.filter((proposal) => current.filter((level) => levelMatchKey(level.level) === levelMatchKey(proposal.level)).length > 1)
    .map((proposal) => proposal.level);
}

/**
 * A new reading over the stack on screen. A level of the same label keeps its row, its place and its id: its plan pages
 * gain the new ones; a stored reading takes the new reading; a typed value stays the member's, and becomes a reading
 * when the new reading says the same. Levels the reading does not name stay where the member put them; new levels take
 * their place by rank. A reading is tied to no building: a label several buildings share takes none of the reading,
 * and is listed as not attributed.
 */
export function mergeProposalIntoStack(current: readonly EditableLevel[], proposed: readonly EditableLevel[]): {
  levels: EditableLevel[]; unattributed: string[];
} {
  if (!current.length) return { levels: [...proposed], unattributed: [] };
  const building = current.every((level) => level.building === current[0].building) ? current[0].building : "";
  const merged = current.map((level) => level);
  const added: EditableLevel[] = [];
  const unattributed = unattributedReadings(current, proposed);
  for (const proposal of proposed) {
    const targets = current.filter((level) => levelMatchKey(level.level) === levelMatchKey(proposal.level));
    if (targets.length > 1) continue;
    const [target] = targets;
    if (!target) {
      added.push({ ...proposal, building: proposal.building || building });
      continue;
    }
    const plans = new Map(target.plans.map((plan) => [levelPageKey(plan), plan]));
    for (const plan of proposal.plans) if (!plans.has(levelPageKey(plan))) plans.set(levelPageKey(plan), plan);
    let next: EditableLevel = { ...target, plans: [...plans.values()], variants: proposal.variants, conflict: proposal.conflict, read_on: proposal.read_on };
    const same = proposal.altitude_source === "reading" && proposal.altitude_m === target.altitude_m
      && proposal.altitude_nature === target.altitude_nature && proposal.altitude_datum === target.altitude_datum;
    if (target.altitude_source !== "value" || same) {
      next = proposal.conflict ? { ...next, altitude_m: null, altitude_nature: "unknown", altitude_datum: null, altitude_source: "unknown", proof: null, reference: null }
        : proposal.altitude_source === "reading" ? { ...next, altitude_m: proposal.altitude_m, altitude_nature: proposal.altitude_nature,
          altitude_datum: proposal.altitude_datum, altitude_source: "reading", proof: proposal.proof, reference: null } : next;
    } else {
      next = { ...next, conflict: false };
    }
    merged[merged.indexOf(target)] = next;
  }
  return { levels: placeLevels(merged, added), unattributed };
}

/** The height from a level to the one above it, shown only; never stored. */
export function levelHeight(upper: Pick<EditableLevel, "altitude_m" | "altitude_nature" | "altitude_datum">,
  lower: Pick<EditableLevel, "altitude_m" | "altitude_nature" | "altitude_datum">): { value: number; note: string | null } | null {
  if (upper.altitude_m === null || lower.altitude_m === null || upper.altitude_datum !== lower.altitude_datum) return null;
  const value = Math.round((upper.altitude_m - lower.altitude_m) * 1000) / 1000;
  const natures = [upper.altitude_nature, lower.altitude_nature];
  const note = natures[0] === natures[1] && natures[0] !== "unknown" ? null
    : natures.includes("unknown") ? "nature à préciser"
      : `natures différentes (${natures[0]} au-dessus, ${natures[1]} au-dessous)`;
  return { value, note };
}

/** An altitude typed in metres (« 34,35 », « -3.4 »): at most three decimals, between -1000 and 10000; else null. */
export function parseLevelAltitude(text: string): number | null {
  const value = text.trim().replace(/\s+/gu, "").replace("−", "-").replace(",", ".");
  if (!/^[+-]?\d{1,5}(?:\.\d{1,3})?$/u.test(value)) return null;
  const number = Number(value);
  return number >= LEVEL_ALTITUDE_RANGE.min && number <= LEVEL_ALTITUDE_RANGE.max ? number : null;
}

function asValue(level: EditableLevel): EditableLevel {
  if (level.altitude_source !== "reading" || !level.proof) return level;
  const { source_kind, source_id, page, document_name } = level.proof;
  return { ...level, altitude_source: "value", proof: null, reference: { source_kind, source_id, page, document_name } };
}

/** The level's label as the member types it: a reading of another label becomes a typed value. */
export function renameLevel(level: EditableLevel, label: string): EditableLevel {
  if (label === level.level) return level;
  return { ...asValue(level), level: label };
}

/** The level's building as the member types it: a reading is tied to no building, it becomes a typed value. */
export function setLevelBuilding(level: EditableLevel, building: string): EditableLevel {
  if (building === level.building) return level;
  return { ...asValue(level), building };
}

/**
 * The member's altitude: a typed value (the sheet of a reading kept as its reference). Empty: unknown, the
 * reference kept in the editor (not saved while unknown) so clearing the field before retyping does not lose it.
 */
export function correctLevelAltitude(level: EditableLevel, text: string): EditableLevel {
  if (!text.trim()) return { ...asValue(level), altitude_m: null, altitude_source: "unknown", proof: null, conflict: false };
  const value = parseLevelAltitude(text);
  if (value === null) throw new RangeError("Saisissez une altitude en mètres, par exemple 34,35.");
  return { ...asValue(level), altitude_m: value, altitude_source: "value", conflict: false };
}

/** The nature or the datum the member sets: a reading they change becomes a typed value. */
export function changeLevelAltitudeMeta(level: EditableLevel, change: { nature?: LevelAltitudeNature; datum?: string | null }): EditableLevel {
  const next = level.altitude_m === null ? level : asValue(level);
  return { ...next, ...(change.nature && { altitude_nature: change.nature }),
    ...(change.datum !== undefined && { altitude_datum: change.datum === null || !change.datum.trim() ? null : change.datum.slice(0, LEVEL_DATUM_MAX) }) };
}

/** One of the altitudes read for the level, chosen by the member. */
export function chooseLevelVariant(level: EditableLevel, index: number): EditableLevel {
  const variant = level.variants[index];
  return variant ? { ...applyVariant(level, variant), conflict: false } : level;
}

export function moveLevel(levels: readonly EditableLevel[], key: string, direction: "up" | "down"): EditableLevel[] {
  const index = levels.findIndex((level) => level.key === key);
  const other = index + (direction === "up" ? -1 : 1);
  if (index < 0 || other < 0 || other >= levels.length || levels[other].building !== levels[index].building) return [...levels];
  const next = [...levels];
  [next[index], next[other]] = [next[other], next[index]];
  return next;
}

export function emptyLevel(building: string, label: string): EditableLevel {
  return { key: newKey(), id: null, building, level: label, altitude_m: null, altitude_nature: "unknown", altitude_datum: null,
    altitude_source: "unknown", proof: null, reference: null, plans: [], variants: [], conflict: false, read_on: null };
}

/** A level added by the member, placed by its rank when it has one, else on top of its building. */
export function addLevel(levels: readonly EditableLevel[], building: string, label: string): EditableLevel[] {
  const name = cleanLevelText(label, Infinity);
  if (!name || name.length > LEVEL_LABEL_MAX) throw new RangeError("Saisissez le nom du niveau (40 caractères au plus).");
  if (levels.some((level) => level.building === building && levelMatchKey(level.level) === levelMatchKey(name))) {
    throw new RangeError(`Le niveau ${name} existe déjà.`);
  }
  return placeLevels(levels, [emptyLevel(building, name)]);
}

function placeLevels(levels: readonly EditableLevel[], added: EditableLevel[]) {
  const next = [...levels];
  for (const level of added) {
    const rank = takeoffLevelLabelRank(level.level);
    // Above the first level of its building (top down) whose known rank is lower; else after its building's last.
    let at = next.findIndex((other) => other.building === level.building && rank !== null
      && (takeoffLevelLabelRank(other.level) ?? Infinity) < rank);
    if (at < 0) {
      const first = next.findIndex((other) => other.building === level.building);
      at = rank === null ? (first < 0 ? next.length : first) : next.reduce((last, other, index) => other.building === level.building ? index + 1 : last, first < 0 ? next.length : first);
    }
    next.splice(at, 0, level);
  }
  return next;
}

const RUN = /^(R\+|SS)(\d{1,2})$/u;

/**
 * The levels from one label to another (R+2 to R+6, SS2 to SS4) in one gesture: those missing are added with an
 * unknown altitude. With a standing level, its own sheets stand for every level of the run (étage courant); the
 * standing sheet's altitude is never passed on.
 */
export function addLevelRun(levels: readonly EditableLevel[], run: { building: string; from: string; to: string; standsFor?: string }): EditableLevel[] {
  const from = RUN.exec(run.from.trim().toUpperCase().replace(/\s+/gu, "")), to = RUN.exec(run.to.trim().toUpperCase().replace(/\s+/gu, ""));
  if (!from || !to || from[1] !== to[1]) throw new RangeError("Indiquez deux niveaux de même type, par exemple R+2 et R+6.");
  const [low, high] = [Number(from[2]), Number(to[2])].sort((a, b) => a - b);
  if (high - low > 60) throw new RangeError("Ajoutez au plus 60 niveaux à la fois.");
  const labels = Array.from({ length: high - low + 1 }, (_, index) => `${from[1]}${low + index}`);
  const standing = run.standsFor ? levels.find((level) => level.key === run.standsFor) : undefined;
  const sheets = standing?.plans.filter((plan) => plan.basis === "printed") ?? [];
  const existing = new Map(levels.filter((level) => level.building === run.building).map((level) => [levelMatchKey(level.level), level]));
  const withLinks = (level: EditableLevel): EditableLevel => {
    if (!sheets.length || level.key === standing?.key) return level;
    const plans = new Map(level.plans.map((plan) => [levelPageKey(plan), plan]));
    for (const sheet of sheets) if (!plans.has(levelPageKey(sheet))) plans.set(levelPageKey(sheet), { ...sheet, basis: "stands_for" });
    return { ...level, plans: [...plans.values()] };
  };
  const wanted = new Set(labels.map(levelMatchKey));
  const updated = levels.map((level) => level.building === run.building && wanted.has(levelMatchKey(level.level)) ? withLinks(level) : level);
  return placeLevels(updated, labels.filter((label) => !existing.has(levelMatchKey(label))).map((label) => withLinks(emptyLevel(run.building, label))));
}

/** What still stops a save, in French: what the writer would refuse, said before sending. */
export function levelStackIssues(levels: readonly EditableLevel[]): string[] {
  const issues: string[] = [];
  const buildings = new Set(levels.map((level) => cleanLevelText(level.building, LEVEL_BUILDING_MAX)));
  if (buildings.has("") && buildings.size > 1) issues.push("Indiquez le bâtiment de chaque niveau, ou aucun bâtiment pour tous.");
  if (buildings.size > 20) issues.push("Une affaire compte au plus 20 bâtiments.");
  if (levels.length > 200) issues.push("Une affaire compte au plus 200 niveaux.");
  const seen = new Set<string>();
  if (levels.some((level) => !cleanLevelText(level.level, LEVEL_LABEL_MAX))) issues.push("Nommez chaque niveau.");
  const proofs: EditableLevel[] = [];
  for (const level of levels) {
    const name = levelName(level);
    if (level.conflict) issues.push(`Choisissez l’altitude de ${name} : des valeurs différentes ont été lues.`);
    const key = `${cleanLevelText(level.building, LEVEL_BUILDING_MAX)}|${levelMatchKey(level.level)}`;
    if (seen.has(key)) issues.push(`Le niveau ${name} apparaît deux fois.`);
    seen.add(key);
    if (!level.conflict && level.altitude_source === "reading" && level.proof) {
      const other = proofs.find((entry) => sameProof(entry.proof, level.proof));
      if (other) issues.push(`L’altitude de ${name} est la ligne lue pour ${levelName(other)} : une ligne lue vaut pour un seul niveau. Saisissez l’altitude de ${name}.`);
      else proofs.push(level);
    }
  }
  return issues;
}

function levelName(level: Pick<EditableLevel, "building" | "level">) {
  return level.building ? `${level.level} (${level.building})` : level.level;
}

/**
 * The readings the writer can keep only with the server's live proposal: those the stored stack does not hold, as they
 * are, on the same level id. A save without them needs no proposal.
 */
export function readingsNeedingProposal(levels: readonly EditableLevel[], stored: readonly EditableLevel[]): EditableLevel[] {
  const byId = new Map(stored.filter((level) => level.id).map((level) => [level.id, level]));
  return levels.filter((level) => !level.conflict && level.altitude_source === "reading" && level.proof
    && !(level.id && byId.get(level.id)?.altitude_source === "reading" && sameProof(byId.get(level.id)!.proof, level.proof)));
}

/** The sheet a level's reading or typed value names, as « kind|source|page ». */
function namedSheet(level: Pick<EditableLevel, "proof" | "reference">): string | null {
  const named = level.proof ?? level.reference;
  return named?.source_kind ? `${named.source_kind}|${named.source_id}|${named.page ?? ""}` : null;
}

/** A typed value's reference the server cannot check without the reading: a sheet neither the level nor the stack holds. */
function unlinkedReference(level: EditableLevel, stored: readonly EditableLevel[], byId: ReadonlyMap<string | null, EditableLevel>): boolean {
  const reference = level.altitude_source === "value" ? level.reference : null;
  if (!reference?.source_kind) return false;
  const own = level.id ? byId.get(level.id) : undefined;
  if (own && namedSheet(own) === namedSheet(level)) return false;
  return !stored.some((other) => other.plans.some((plan) => plan.source_kind === reference.source_kind
    && plan.source_id === reference.source_id && (reference.page === null || plan.page === reference.page)));
}

/**
 * Whether the save needs the reading's proposal: a reading the stored stack does not hold on that level, a plan page
 * the stack does not link, or a typed value naming a sheet the stack does not link.
 */
export function needsLevelProposal(levels: readonly EditableLevel[], stored: readonly EditableLevel[]): boolean {
  if (readingsNeedingProposal(levels, stored).length) return true;
  const pages = new Set(stored.flatMap((level) => level.plans.map(levelPageKey)));
  const byId = new Map(stored.filter((level) => level.id).map((level) => [level.id, level]));
  return levels.some((level) => level.plans.some((plan) => !pages.has(levelPageKey(plan))) || unlinkedReference(level, stored, byId));
}

/**
 * When the reading has expired: the readings it alone attested become typed values, the references to sheets the
 * stored stack does not link keep only the document's name, and the plan pages the stack does not link leave the levels.
 */
export function keepReadingsAsValues(levels: readonly EditableLevel[], stored: readonly EditableLevel[]): EditableLevel[] {
  const pages = new Set(stored.flatMap((level) => level.plans.map(levelPageKey)));
  const byId = new Map(stored.filter((level) => level.id).map((level) => [level.id, level]));
  const pending = new Set(readingsNeedingProposal(levels, stored).map((level) => level.key));
  return levels.map((level) => {
    let next = pending.has(level.key) ? asValue(level) : level;
    if (next.reference && unlinkedReference(next, stored, byId)) next = { ...next, reference: { document_name: next.reference.document_name } };
    const plans = next.plans.filter((plan) => pages.has(levelPageKey(plan)));
    return plans.length === next.plans.length ? next : { ...next, plans };
  });
}

/** The writer's payload: ranks from the lowest level of each building up, 0 first. */
export function toLevelStackPayload(levels: readonly EditableLevel[]): LevelStackPayloadLevel[] {
  const counts = new Map<string, number>();
  const buildingOf = (level: EditableLevel) => cleanLevelText(level.building, LEVEL_BUILDING_MAX);
  for (const level of levels) counts.set(buildingOf(level), (counts.get(buildingOf(level)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return levels.map((level) => {
    const building = buildingOf(level);
    const index = seen.get(building) ?? 0;
    seen.set(building, index + 1);
    const source = level.conflict ? "unknown" : level.altitude_source;
    const proof: LevelStackPayloadLevel["proof"] = source === "reading" && level.proof
      ? { source_kind: level.proof.source_kind, source_id: level.proof.source_id, content_hash: level.proof.content_hash, page: level.proof.page,
        text: level.proof.text }
      : source === "value" && level.reference
        ? level.reference.source_kind
          ? { source_kind: level.reference.source_kind, source_id: level.reference.source_id,
            ...(level.reference.page !== null && { page: level.reference.page }),
            document_name: cleanLevelText(level.reference.document_name, LEVEL_DOCUMENT_NAME_MAX) || "Plan" }
          : { document_name: cleanLevelText(level.reference.document_name, LEVEL_DOCUMENT_NAME_MAX) || "Autre document" }
        : null;
    return {
      id: level.id, building, level: cleanLevelText(level.level, LEVEL_LABEL_MAX), rank: (counts.get(building) ?? 1) - 1 - index,
      altitude_m: source === "unknown" ? null : level.altitude_m, altitude_nature: level.altitude_nature,
      altitude_datum: cleanLevelText(level.altitude_datum ?? "", LEVEL_DATUM_MAX) || null, altitude_source: source, proof,
      plans: level.plans.map((plan) => ({ source_kind: plan.source_kind, source_id: plan.source_id, content_hash: plan.content_hash,
        page: plan.page, zone: plan.zone === null ? null : cleanLevelText(plan.zone, 40) || null, basis: plan.basis })),
    };
  });
}
