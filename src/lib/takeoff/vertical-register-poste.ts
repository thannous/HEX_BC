import { cleanLevelText } from "@/lib/takeoff/level-stack";
import { formatHandFigure, handMeasureOf, quantityInUnit } from "@/lib/takeoff/plan-traces/hand-measures";
import { QUANTITY_ENTRY_NOTE_MAX } from "@/lib/takeoff/quantity-entry";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";
import {
  editableRegister, NOT_GIVEN, registerQuantities, shaftName, spellingKey, verticalGroups, verticalNatureLabel,
  type QuantityLine, type StoredVerticalRegister,
} from "@/lib/takeoff/vertical-register";
import { networkOfHead, networkOfLegendText } from "@/lib/takeoff/vectors/vocabulary";
import { stripAccents } from "@/lib/text/fold";

/**
 * « Liaisons verticales » taken into a poste (lot 2b): the rubric's total lines a poste may retain, through the confirmed
 * entry (« Calcul documenté »), and what the poste says afterwards. A poste in a metric length takes the lines' lengths; a
 * poste counted in units takes their slabs crossed. The entry's note is the only link back to the rubric: it is written
 * by `writeRubricNote` and read by `readRubricNote`, its inverse; a note the member rewrote reads as nothing. Pure and
 * client-safe: the rubric comes from 2a's reader, the qualifiers from the poste's list entry.
 */

/** What a poste takes from the rubric, from its unit: the lengths, the slabs crossed, or nothing. */
export type PosteVerticalMeasure = "length" | "slabs";

export function posteVerticalMeasure(unit: string | null | undefined): PosteVerticalMeasure | null {
  if (handMeasureOf(unit) === "length") return "length";
  return isTakeoffCountUnit(unit) ? "slabs" : null;
}

/** Which verticals the lines add up: the whole affaire, one « GT n », or those out of any gaine. */
export type RubricScope = { kind: "affaire" } | { kind: "shaft"; number: number } | { kind: "unshafted" };

/** A total line as the tool lists it: the rubric's line, its identity (nature and grouped spellings) and the verticals it holds. */
export type RubricLine = QuantityLine & { key: string; verticalKeys: ReadonlySet<string> };

/** The rubric as the tool reads it: its generations, the scopes it offers and, for the scope asked, its lines. */
export type RubricView = {
  revision: number;
  stackRevision: number;
  /** How many verticals the rubric holds: none, and the tool is not offered. */
  verticals: number;
  scopes: Array<{ scope: RubricScope; label: string }>;
  scope: RubricScope;
  /** Null when the scope asked no longer exists (a gaine removed). */
  lines: RubricLine[] | null;
};

const textKey = (text: string, kind: "material" | "diameter") => (text === NOT_GIVEN ? "" : spellingKey(text, kind));
/** A line's identity: its nature and its spellings grouped as the rubric's totals group them. */
export const rubricLineKey = (line: Pick<QuantityLine, "nature" | "material" | "diameter">) =>
  [line.nature, textKey(line.material, "material"), textKey(line.diameter, "diameter")].join("|");

export const sameRubricScope = (left: RubricScope, right: RubricScope) => left.kind === right.kind
  && (left.kind !== "shaft" || right.kind !== "shaft" || left.number === right.number);

export function rubricScopeLabel(scope: RubricScope) {
  return scope.kind === "affaire" ? "Toute l’affaire" : scope.kind === "unshafted" ? "Hors gaine" : shaftName(scope.number);
}

/** The rubric's lines for a scope: the affaire's totals, or a gaine's subtotal, each with the verticals it holds. */
export function rubricView(stored: StoredVerticalRegister, scope: RubricScope = { kind: "affaire" }): RubricView {
  const register = editableRegister(stored);
  const quantities = registerQuantities(register, stored.levels);
  const groups = verticalGroups(register).filter((group) => group.verticals.length > 0);
  // Which verticals each line holds, in the scope asked (a vertical counts once on a line, whatever its tronçons).
  const scoped = scope.kind === "affaire" ? register.verticals : groups.find((group) => (scope.kind === "unshafted"
    ? group.shaft === null : group.shaft?.number === scope.number))?.verticals ?? null;
  const holds = new Map<string, Set<string>>();
  for (const vertical of scoped ?? []) for (const run of vertical.runs) {
    const key = [vertical.nature, spellingKey(cleanLevelText(run.material, Infinity), "material"),
      spellingKey(cleanLevelText(run.diameter, Infinity), "diameter")].join("|");
    holds.set(key, (holds.get(key) ?? new Set()).add(vertical.key));
  }
  const source = scope.kind === "affaire" ? quantities.lines : quantities.groups.find((group) => (scope.kind === "unshafted"
    ? group.shaft === null : group.shaft?.number === scope.number))?.lines ?? [];
  const scopes: RubricView["scopes"] = [{ scope: { kind: "affaire" }, label: rubricScopeLabel({ kind: "affaire" }) },
    ...groups.map((group) => {
      const groupScope: RubricScope = group.shaft ? { kind: "shaft", number: group.shaft.number } : { kind: "unshafted" };
      const label = group.shaft?.label ? `${rubricScopeLabel(groupScope)} — ${group.shaft.label}` : rubricScopeLabel(groupScope);
      return { scope: groupScope, label };
    })];
  return {
    revision: stored.revision, stackRevision: stored.stack_revision, verticals: register.verticals.length, scopes, scope,
    lines: scoped === null ? null : source.map((line) => {
      const key = rubricLineKey(line);
      return { ...line, key, verticalKeys: holds.get(key) ?? new Set() };
    }),
  };
}

/** The qualifiers of a poste the tool reads (its list entry's). */
export type PosteVerticalQualifiers = { network?: string | null; material?: string | null; diameter?: string | null };

const fold = (text: string) => stripAccents(text).toLocaleLowerCase("fr").replace(/\s+/gu, " ").trim();
const given = (text: string | null | undefined) => {
  const clean = cleanLevelText(text ?? "", Infinity);
  return clean === "" ? null : clean;
};

/**
 * Whether a nature of the rubric is the network a poste names: by the takeoff's network vocabulary (« EU », « Eaux
 * usées », « Chute EU »; « EU/EV » names both), else by the nature's code or the base list's label as written.
 */
export function natureMatchesNetwork(nature: string, network: string) {
  const code = networkOfLegendText(network) ?? networkOfHead(network)?.network ?? null;
  if (code) return nature === code || (code === "EUV" && (nature === "EU" || nature === "EV"));
  const folded = fold(network);
  const label = verticalNatureLabel(nature);
  return folded === fold(nature) || (label !== null && folded === fold(label));
}

/**
 * The lines ticked on opening: those whose material and diameter are the poste's (spellings grouped as the totals group
 * them), and whose nature is its network when it names one. A poste that gives neither material nor diameter ticks
 * nothing: summing every network into one poste is never proposed. A diameter stays in its family as the totals keep
 * it: a poste in « DN 100 » never ticks a « Ø100 » line, and a bare « 100 » ticks only a line written as a bare « 100 »;
 * a wrong diameter ticked silently costs more than one box to tick by hand.
 */
export function defaultRubricKeys(lines: readonly RubricLine[], qualifiers: PosteVerticalQualifiers): string[] {
  const material = given(qualifiers.material), diameter = given(qualifiers.diameter), network = given(qualifiers.network);
  if (material === null && diameter === null) return [];
  return lines.filter((line) => (material === null || textKey(line.material, "material") === spellingKey(material, "material"))
    && (diameter === null || textKey(line.diameter, "diameter") === spellingKey(diameter, "diameter"))
    && (network === null || natureMatchesNetwork(line.nature, network))).map((line) => line.key);
}

/** What the qualifiers ticked the lines by, said in the dialog (« PVC, Ø100, réseau EU »); null without any. */
export function qualifiersSentence(qualifiers: PosteVerticalQualifiers) {
  const words = [given(qualifiers.material), given(qualifiers.diameter), given(qualifiers.network) && `réseau ${given(qualifiers.network)}`]
    .filter(Boolean);
  return words.length ? words.join(", ") : null;
}

/** A selection of lines: the lines, the verticals they hold, the figure of the measure and the tronçons it leaves out. */
export type RubricSelection = {
  lines: RubricLine[];
  verticals: number;
  /** Metres (to the centimetre) for a length, slabs for a count. */
  total: number;
  leftOut: number;
};

/**
 * The selection's figure is the sum of its lines as the rubric shows them: each line already the sum of its tronçons'
 * lengths rounded once to the centimetre, so the poste's figure is the page's, to the centimetre. Summed in whole
 * centimetres: no binary-float residue.
 */
export function rubricSelection(lines: readonly RubricLine[], keys: Iterable<string>, measure: PosteVerticalMeasure): RubricSelection {
  const chosen = new Set(keys);
  const selected = lines.filter((line) => chosen.has(line.key));
  const verticals = new Set(selected.flatMap((line) => [...line.verticalKeys]));
  const total = measure === "length"
    ? selected.reduce((sum, line) => sum + Math.round(line.length_m * 100), 0) / 100
    : selected.reduce((sum, line) => sum + line.slabs, 0);
  const leftOut = selected.reduce((sum, line) => sum + (measure === "length" ? line.left_out_of_length : line.left_out_of_slabs), 0);
  return { lines: selected, verticals: verticals.size, total, leftOut };
}

/**
 * The selection's figure in the poste's unit, as the entry starts with it: a length to two decimals in the poste's metric
 * unit (the hand measures' rule), a whole number of slabs. Null when the unit does not take this measure.
 */
export function rubricQuantity(total: number, measure: PosteVerticalMeasure, unit: string | null | undefined): number | null {
  if (posteVerticalMeasure(unit) !== measure) return null;
  return measure === "length" ? quantityInUnit(total, unit) : Math.round(total);
}

/** « 352,40 ml » or « 104 u ». */
export function formatRubricQuantity(quantity: number, measure: PosteVerticalMeasure, unit: string) {
  return `${measure === "length" ? formatHandFigure(quantity) : String(quantity)} ${unit.trim()}`;
}

/** The figure as the entry's field starts with it: « 352,40 », « 104 ». */
export const rubricQuantityText = (quantity: number, measure: PosteVerticalMeasure) =>
  (measure === "length" ? formatHandFigure(quantity) : String(quantity));

// ── The note ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A line as the note names it: the nature, and the material and diameter as the rubric shows them (empty: not given). */
export type RubricNoteLine = { nature: string; material: string; diameter: string };
export type RubricNote = {
  measure: PosteVerticalMeasure;
  scope: RubricScope;
  /** The lines named, or only their count when naming them would not fit the note: such a note is not compared. */
  lines: RubricNoteLine[] | { count: number };
  verticals: number;
  revision: number;
  stackRevision: number;
};

const PREFIX = "Liaisons verticales";
const SLABS = " (dalles traversées)";
const SEPARATOR = " · ";
const LINE_SEPARATOR = " ; ";
/** A material or diameter not given. */
const EMPTY = "—";
const NATURE = /^[A-Z][A-Z0-9]{0,7}/u;
const BARE = /^[^\s;«»]+/u;

/** A material or diameter in the note: as written when it is one word, else between « » with any » doubled (and « — » alone is « not given »). */
function noteToken(text: string) {
  if (text === "") return EMPTY;
  return !text.startsWith(EMPTY) && BARE.exec(text)?.[0] === text ? text : `«${text.replaceAll("»", "»»")}»`;
}

const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;

function noteText(note: RubricNote, lines: RubricNoteLine[] | { count: number }) {
  const named = Array.isArray(lines)
    ? lines.map((line) => `${line.nature} ${noteToken(line.material)} ${noteToken(line.diameter)}`).join(LINE_SEPARATOR)
    : plural(lines.count, "ligne", "lignes");
  return [
    `${PREFIX}${note.measure === "slabs" ? SLABS : ""}`,
    ...(note.scope.kind === "affaire" ? [] : [rubricScopeLabel(note.scope)]),
    named,
    plural(note.verticals, "verticale", "verticales"),
    `rubrique ${note.revision}, niveaux ${note.stackRevision}`,
  ].join(SEPARATOR);
}

/**
 * The entry's note for a selection, for example « Liaisons verticales · EU PVC Ø100 ; EV PVC Ø100 · 26 verticales ·
 * rubrique 7, niveaux 3 ». It names each line; when that would pass the entry's note limit, it says how many lines
 * instead (never a cut name). `fits` says whether the lines are named, and so whether the entry can be compared later.
 */
export function writeRubricNote(note: RubricNote): { text: string; named: boolean } {
  if (Array.isArray(note.lines)) {
    const text = noteText(note, note.lines);
    if ([...text].length <= QUANTITY_ENTRY_NOTE_MAX) return { text, named: true };
  }
  return { text: noteText(note, { count: Array.isArray(note.lines) ? note.lines.length : note.lines.count }), named: false };
}

/** A small reader over the note: each step consumes what it expects, or fails the whole note. */
class NoteReader {
  constructor(private readonly text: string, public at = 0) {}
  take(expected: string) {
    if (!this.text.startsWith(expected, this.at)) return false;
    this.at += expected.length;
    return true;
  }
  match(pattern: RegExp) {
    const found = pattern.exec(this.text.slice(this.at))?.[0];
    if (found === undefined) return null;
    this.at += found.length;
    return found;
  }
  token(): string | null {
    if (this.take(EMPTY)) return "";
    if (!this.take("«")) return this.match(BARE);
    let value = "";
    while (this.at < this.text.length) {
      const char = this.text[this.at]!;
      this.at += 1;
      if (char !== "»") value += char;
      else if (this.take("»")) value += "»";
      else return value;
    }
    return null;
  }
  get done() { return this.at === this.text.length; }
}

const count = (text: string | null) => (text === null ? null : Number(text));

/** The note an entry carries, read back; null for anything `writeRubricNote` does not write (a note the member rewrote). */
export function readRubricNote(text: string | null | undefined): RubricNote | null {
  if (!text) return null;
  const reader = new NoteReader(text);
  if (!reader.take(PREFIX)) return null;
  const measure: PosteVerticalMeasure = reader.take(SLABS) ? "slabs" : "length";
  if (!reader.take(SEPARATOR)) return null;
  // A scope is followed by the separator: « GT 1 Ø100 » is a line of a nature « GT », never the gaine « GT 1 ».
  let scope: RubricScope = { kind: "affaire" };
  const shaft = reader.match(/^(?:Hors gaine|GT [1-9]\d{0,2})(?= · )/u);
  if (shaft !== null) {
    scope = shaft === "Hors gaine" ? { kind: "unshafted" } : { kind: "shaft", number: Number(shaft.slice(3)) };
    reader.take(SEPARATOR);
  }
  let lines: RubricNote["lines"];
  const counted = count(reader.match(/^[1-9]\d* (?=lignes?\b)/u));
  if (counted !== null) {
    if (!reader.take(counted > 1 ? "lignes" : "ligne")) return null;
    lines = { count: counted };
  } else {
    const named: RubricNoteLine[] = [];
    do {
      const nature = reader.match(NATURE);
      if (nature === null || !reader.take(" ")) return null;
      const material = reader.token();
      if (material === null || !reader.take(" ")) return null;
      const diameter = reader.token();
      if (diameter === null) return null;
      named.push({ nature, material, diameter });
    } while (reader.take(LINE_SEPARATOR));
    lines = named;
  }
  if (!reader.take(SEPARATOR)) return null;
  const verticals = count(reader.match(/^(?:0|[1-9]\d*)(?= verticales?\b)/u));
  if (verticals === null || !reader.take(verticals > 1 ? " verticales" : " verticale")) return null;
  if (!reader.take(`${SEPARATOR}rubrique `)) return null;
  const revision = count(reader.match(/^(?:0|[1-9]\d*)/u));
  if (revision === null || !reader.take(", niveaux ")) return null;
  const stackRevision = count(reader.match(/^(?:0|[1-9]\d*)/u));
  if (stackRevision === null || !reader.done) return null;
  const note: RubricNote = { measure, scope, lines, verticals, revision, stackRevision };
  // Only what the writer writes: the same note written again is the text read (one spelling per note).
  return writeRubricNote(note).text === text ? note : null;
}

/** The note's lines for a selection: each line as the rubric shows it (« non précisé » is not given). */
export const rubricNoteLines = (lines: readonly Pick<QuantityLine, "nature" | "material" | "diameter">[]): RubricNoteLine[] =>
  lines.map((line) => ({ nature: line.nature, material: line.material === NOT_GIVEN ? "" : line.material,
    diameter: line.diameter === NOT_GIVEN ? "" : line.diameter }));

/** How a line of the note is named in a sentence: « EU PVC Ø100 ». */
export const rubricNoteLineName = (line: RubricNoteLine) =>
  [line.nature, line.material || NOT_GIVEN, line.diameter || NOT_GIVEN].join(" ");

/** The entry a selection opens: its quantity as the field starts with it, its unit and its note. */
export type RubricPrefill = { quantity: string; value: number; unit: string; note: string; named: boolean };

export function rubricPrefill(view: Pick<RubricView, "revision" | "stackRevision" | "scope">, selection: RubricSelection,
  measure: PosteVerticalMeasure, unit: string): RubricPrefill | null {
  const value = rubricQuantity(selection.total, measure, unit);
  if (value === null || !(value > 0) || !selection.lines.length) return null;
  const { text, named } = writeRubricNote({ measure, scope: view.scope, lines: rubricNoteLines(selection.lines),
    verticals: selection.verticals, revision: view.revision, stackRevision: view.stackRevision });
  return { quantity: rubricQuantityText(value, measure), value, unit: unit.trim(), note: text, named };
}

// ── Afterwards ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What the poste says of an entry the rubric gave, compared with the rubric now for the same lines and scope:
 * - `equal`: the rubric still gives the quantity retained;
 * - `different`: it gives another one, and the entry that would replace it;
 * - `gone`: lines (or the gaine) the note names are no longer in the rubric: no figure is guessed;
 * - `unnamed`: the note counts its lines without naming them, so nothing can be compared.
 */
export type RubricEntryCheck =
  | { kind: "equal" }
  | { kind: "different"; now: string; retained: string; prefill: RubricPrefill }
  | { kind: "gone"; missing: string[] }
  | { kind: "unnamed"; lines: number };

/**
 * The comparison for an entry (its quantity, unit and note) against the rubric as read now; null when its note is not
 * one the application wrote and can read back, or when its unit no longer takes the note's measure.
 */
export function checkRubricEntry(entry: { quantity: number; unit: string; note: string | null }, stored: StoredVerticalRegister):
  RubricEntryCheck | null {
  const note = readRubricNote(entry.note);
  if (!note || posteVerticalMeasure(entry.unit) !== note.measure) return null;
  if (!Array.isArray(note.lines)) return { kind: "unnamed", lines: note.lines.count };
  const view = rubricView(stored, note.scope);
  if (view.lines === null) return { kind: "gone", missing: [rubricScopeLabel(note.scope)] };
  const present = new Map(view.lines.map((line) => [line.key, line]));
  const named = note.lines.map((line) => ({ line, key: rubricLineKey({ nature: line.nature, material: line.material || NOT_GIVEN,
    diameter: line.diameter || NOT_GIVEN }) }));
  const missing = named.filter(({ key }) => !present.has(key)).map(({ line }) => rubricNoteLineName(line));
  if (missing.length) return { kind: "gone", missing };
  const selection = rubricSelection(view.lines, named.map(({ key }) => key), note.measure);
  const now = rubricQuantity(selection.total, note.measure, entry.unit);
  if (now === null) return null;
  const same = note.measure === "length" ? Math.abs(now - entry.quantity) < 0.005 : now === entry.quantity;
  if (same) return { kind: "equal" };
  const prefill = rubricPrefill(view, selection, note.measure, entry.unit);
  if (!prefill) return { kind: "gone", missing: [] };
  return { kind: "different", now: formatRubricQuantity(now, note.measure, entry.unit),
    retained: formatRubricQuantity(entry.quantity, note.measure, entry.unit), prefill };
}

/** The tool's words, in one place. */
export const RUBRIC_POSTE_SENTENCES = {
  tool: "Liaisons verticales",
  title: "Reprendre les liaisons verticales",
  equal: "La saisie correspond à la rubrique.",
  different: (now: string, retained: string) => `La rubrique donne maintenant ${now} (retenu : ${retained}).`,
  replace: (now: string) => `Remplacer la saisie par ${now}`,
  gone: (missing: readonly string[]) => missing.length
    ? `${missing.length > 1 ? "Ces lignes ne sont" : "Cette ligne n’est"} plus dans la rubrique : ${missing.join(" ; ")}. La quantité retenue n’est plus comparée ; reprenez les lignes depuis « Liaisons verticales ».`
    : "La rubrique ne donne plus de quantité pour ces lignes. La quantité retenue n’est plus comparée.",
  unnamed: (lines: number) => `La saisie reprend ${plural(lines, "ligne", "lignes")} de la rubrique sans les nommer : elle n’est pas comparée à la rubrique.`,
  origin: (measure: PosteVerticalMeasure) => measure === "length"
    ? "Longueur des lignes cochées de la rubrique « Liaisons verticales »."
    : "Dalles traversées des lignes cochées de la rubrique « Liaisons verticales ».",
  changed: "La rubrique a changé depuis l’ouverture : les lignes et le total ci-dessous sont relus. Vérifiez-les avant de retenir.",
  unnamedWarning: "Trop de lignes pour les nommer dans la note : elle dira seulement leur nombre, et la saisie ne sera pas comparée à la rubrique ensuite.",
  noMatch: (words: string | null) => words
    ? `Aucune ligne ne correspond au poste (${words}) : cochez celles à reprendre.`
    : "Le poste ne précise ni matériau ni diamètre : cochez les lignes à reprendre.",
  matched: (words: string) => `Lignes cochées d’après le poste : ${words}.`,
  leftOut: (count: number) => `${plural(count, "tronçon « à compléter » n’est", "tronçons « à compléter » ne sont")} pas compté${count > 1 ? "s" : ""} dans ce total.`,
  rubricPage: "Les totaux de cette rubrique se reprennent dans un poste depuis son détail, par « Liaisons verticales » dans « Obtenir la quantité ».",
} as const;
