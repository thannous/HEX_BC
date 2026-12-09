import { cleanLevelText } from "@/lib/takeoff/level-stack";
import { formatHandFigure, handMeasureOf, quantityInUnit } from "@/lib/takeoff/plan-traces/hand-measures";
import { QUANTITY_ENTRY_NOTE_MAX } from "@/lib/takeoff/quantity-entry";
import { isTakeoffCountUnit, toUnitToken } from "@/lib/takeoff/units";
import {
  editableRegister, NOT_GIVEN, registerQuantities, shaftName, spellingKey, VERTICAL_NATURES, verticalGroups, verticalNatureLabel,
  type EditableRegister, type EditableVertical, type QuantityLine, type RegisterQuantities, type StoredVerticalRegister,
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

/** Units that price a whole (« ens », « lot », « forfait »): a count of slabs is never a quantity of them. */
const LUMP_SUM_TOKENS: ReadonlySet<string> = new Set(["ens", "ensemble", "lot", "forfait", "fft", "ff"]);

/**
 * What a poste takes from the rubric, from its unit: the lengths on a metric length, the slabs crossed on a unit of pieces
 * (« u », « pce », « nb »…), nothing elsewhere. Never slabs on a lump sum: « Retenir 104 ens » would be 104 times its price.
 */
export function posteVerticalMeasure(unit: string | null | undefined): PosteVerticalMeasure | null {
  if (handMeasureOf(unit) === "length") return "length";
  return isTakeoffCountUnit(unit) && !LUMP_SUM_TOKENS.has(toUnitToken(unit!)) ? "slabs" : null;
}

/**
 * Which verticals the lines add up: the whole affaire, one « GT n » (with its label when it has one: what tells it from
 * another gaine that later took its number), or those out of any gaine.
 */
export type RubricScope = { kind: "affaire" } | { kind: "shaft"; number: number; label?: string } | { kind: "unshafted" };

/**
 * A total line as the tool lists it: the rubric's figures, its identity (the nature and the material's and diameter's
 * spelling keys, « » when not given; never the words shown) and the verticals it holds.
 */
export type RubricLine = QuantityLine & { key: string; materialKey: string; diameterKey: string; verticalKeys: ReadonlySet<string> };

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

/** A line's identity: its nature and the spelling keys of its material and diameter, as the rubric's totals group them. */
const lineKey = (nature: string, materialKey: string, diameterKey: string) => JSON.stringify([nature, materialKey, diameterKey]);
/** The spelling key of a material or diameter as a note names it (« » when not given). */
const noteTextKey = (text: string, kind: "material" | "diameter") => (text === "" ? "" : spellingKey(cleanLevelText(text, Infinity), kind));

export const sameRubricScope = (left: RubricScope, right: RubricScope) => left.kind === right.kind
  && (left.kind !== "shaft" || right.kind !== "shaft" || left.number === right.number);

export function rubricScopeLabel(scope: RubricScope) {
  if (scope.kind === "affaire") return "Toute l’affaire";
  if (scope.kind === "unshafted") return "Hors gaine";
  return scope.label ? `${shaftName(scope.number)} — ${scope.label}` : shaftName(scope.number);
}

const natureRank = (nature: string) => {
  const index = VERTICAL_NATURES.findIndex((entry) => entry.code === nature);
  return index < 0 ? VERTICAL_NATURES.length : index;
};

/**
 * The lines of some verticals, as the rubric's totals make them: each tronçon's length the rubric rounded once to the
 * centimetre, summed in whole centimetres; a tronçon left out (to complete, or on a route the stack made invalid) counted
 * apart; spellings shown as first entered in the affaire; ordered as the page orders them. Keyed by spelling keys, so a
 * material typed as the words shown for « not given » is a line of its own.
 */
function rubricLines(register: EditableRegister, quantities: RegisterQuantities, verticals: readonly EditableVertical[]): RubricLine[] {
  const shown = { material: new Map<string, string>(), diameter: new Map<string, string>() };
  const keyOf = (text: string, kind: "material" | "diameter") => {
    const clean = cleanLevelText(text, Infinity);
    const key = spellingKey(clean, kind);
    if (key && !shown[kind].has(key)) shown[kind].set(key, clean);
    return key;
  };
  for (const vertical of register.verticals) for (const run of vertical.runs) {
    keyOf(run.material, "material");
    keyOf(run.diameter, "diameter");
  }
  type Line = RubricLine & { cm: number; verticalKeys: Set<string> };
  const lines = new Map<string, Line>();
  for (const vertical of verticals) {
    const counted = quantities.verticals.get(vertical.key);
    if (!counted) continue;
    vertical.runs.forEach((run, index) => {
      const run_ = counted.runs[index];
      if (!run_) return;
      const materialKey = keyOf(run.material, "material"), diameterKey = keyOf(run.diameter, "diameter");
      const key = lineKey(vertical.nature, materialKey, diameterKey);
      const line = lines.get(key) ?? { key, nature: vertical.nature, materialKey, diameterKey,
        material: materialKey ? shown.material.get(materialKey)! : NOT_GIVEN, diameter: diameterKey ? shown.diameter.get(diameterKey)! : NOT_GIVEN,
        verticals: 0, length_m: 0, slabs: 0, left_out_of_length: 0, left_out_of_slabs: 0, cm: 0, verticalKeys: new Set<string>() };
      line.verticalKeys.add(vertical.key);
      if (counted.route === null && run_.length_cm !== null) line.cm += run_.length_cm; else line.left_out_of_length += 1;
      if (counted.route === null && run_.slabs !== null) line.slabs += run_.slabs; else line.left_out_of_slabs += 1;
      lines.set(key, line);
    });
  }
  return [...lines.values()].map(({ cm, ...line }) => ({ ...line, verticals: line.verticalKeys.size, length_m: cm / 100 }))
    .sort((left, right) => natureRank(left.nature) - natureRank(right.nature) || left.nature.localeCompare(right.nature)
      || left.material.localeCompare(right.material, "fr") || left.diameter.localeCompare(right.diameter, "fr", { numeric: true }));
}

/** The rubric's lines for a scope: the affaire's totals, or a gaine's subtotal, each with the verticals it holds. */
export function rubricView(stored: StoredVerticalRegister, scope: RubricScope = { kind: "affaire" }): RubricView {
  const register = editableRegister(stored);
  const quantities = registerQuantities(register, stored.levels);
  const groups = verticalGroups(register).filter((group) => group.verticals.length > 0);
  const scopeOf = (group: (typeof groups)[number]): RubricScope => {
    if (!group.shaft) return { kind: "unshafted" };
    const label = cleanLevelText(group.shaft.label, Infinity);
    return label ? { kind: "shaft", number: group.shaft.number, label } : { kind: "shaft", number: group.shaft.number };
  };
  const group = scope.kind === "affaire" ? null : groups.find((entry) => (scope.kind === "unshafted"
    ? entry.shaft === null : entry.shaft?.number === scope.number)) ?? null;
  const scoped = scope.kind === "affaire" ? register.verticals : group?.verticals ?? null;
  return {
    revision: stored.revision, stackRevision: stored.stack_revision, verticals: register.verticals.length,
    scopes: [{ scope: { kind: "affaire" }, label: rubricScopeLabel({ kind: "affaire" }) },
      ...groups.map((entry) => ({ scope: scopeOf(entry), label: rubricScopeLabel(scopeOf(entry)) }))],
    // The scope as the rubric holds it now: a gaine with its label of today.
    scope: group ? scopeOf(group) : scope,
    lines: scoped === null ? null : rubricLines(register, quantities, scoped),
  };
}

/** The qualifiers of a poste the tool reads (its list entry's). */
export type PosteVerticalQualifiers = { network?: string | null; material?: string | null; diameter?: string | null };

const fold = (text: string) => stripAccents(text).toLocaleLowerCase("fr").replace(/\s+/gu, " ").trim();
const given = (text: string | null | undefined) => {
  const clean = cleanLevelText(text ?? "", Infinity);
  return clean === "" ? null : clean;
};

const natureIsCode = (nature: string, code: string) => nature === code || (code === "EUV" && (nature === "EU" || nature === "EV"));
const codeWords = (code: string) => (code === "EUV" ? "EU/EV" : code);

/**
 * Whether a nature of the rubric is the network a poste names: by the takeoff's network vocabulary (« EU », « Eaux
 * usées », « Chute EU »; « EU/EV » names both), else by the nature's code or the base list's label as written.
 */
export function natureMatchesNetwork(nature: string, network: string) {
  const code = networkOfLegendText(network) ?? networkOfHead(network)?.network ?? null;
  if (code) return natureIsCode(nature, code);
  const folded = fold(network);
  const label = verticalNatureLabel(nature);
  return folded === fold(nature) || (label !== null && folded === fold(label));
}

/**
 * The lines ticked on opening, and what they were ticked by, said in the dialog. Only when the poste gives both a material
 * and a diameter, both the line's (spellings grouped as the totals group them; a diameter in its family: « DN 100 » never
 * ticks « Ø100 », a bare « 100 » only a bare « 100 »). Then the nature, which the poste must name: the network of its
 * qualifier, else the network its label names (« Chute EU »). A poste that names no network the application reads, or
 * that spells the codes of several (« EU+EP », « Chute EP raccordée EU »), ticks nothing: a label the reader does not
 * understand (« Descente pluviale ») may well name another network than the one the lines have. A wrong line ticked
 * silently costs more than one box to tick by hand: summing networks or materials is never proposed.
 */
export function rubricDefaults(lines: readonly RubricLine[], qualifiers: PosteVerticalQualifiers, label: string):
  { keys: string[]; matched: string | null } {
  const none = { keys: [], matched: null };
  const material = given(qualifiers.material), diameter = given(qualifiers.diameter), network = given(qualifiers.network);
  if (material === null || diameter === null) return none;
  const materialKey = spellingKey(material, "material"), diameterKey = spellingKey(diameter, "diameter");
  const candidates = lines.filter((line) => line.materialKey === materialKey && line.diameterKey === diameterKey);
  const ticked = (chosen: readonly RubricLine[], words: string) => (chosen.length
    ? { keys: chosen.map((line) => line.key), matched: `${material}, ${diameter}, ${words}` } : none);
  // The codes a text spells as words, among the base list's and the rubric's natures; « EU » with « EV » is one network.
  const known = new Set([...VERTICAL_NATURES.map((entry) => entry.code), ...lines.map((line) => line.nature)]);
  const several = (text: string) => {
    const codes = new Set(text.toLocaleUpperCase("fr").split(/[^\p{L}\p{N}]+/u).filter((word) => known.has(word)));
    return codes.size > 1 && !(codes.size === 2 && codes.has("EU") && codes.has("EV"));
  };
  if (network !== null) {
    return several(network) ? none : ticked(candidates.filter((line) => natureMatchesNetwork(line.nature, network)), `réseau ${network}`);
  }
  const named = given(label) === null || several(label) ? null : networkOfHead(label)?.network ?? null;
  return named ? ticked(candidates.filter((line) => natureIsCode(line.nature, named)), `réseau ${codeWords(named)} d’après le libellé du poste`) : none;
}

export const defaultRubricKeys = (lines: readonly RubricLine[], qualifiers: PosteVerticalQualifiers, label: string) =>
  rubricDefaults(lines, qualifiers, label).keys;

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

const quoted = (text: string) => `«${text.replaceAll("»", "»»")}»`;

/** A material or diameter in the note: as written when it is one word, else between « » with any » doubled (and « — » alone is « not given »). */
function noteToken(text: string) {
  if (text === "") return EMPTY;
  return !text.startsWith(EMPTY) && BARE.exec(text)?.[0] === text ? text : quoted(text);
}

/** The scope in the note: « Hors gaine », « GT n », or « GT n «label» » (the label always between « »). */
function noteScope(scope: RubricScope) {
  if (scope.kind === "shaft") return scope.label ? `${shaftName(scope.number)} ${quoted(scope.label)}` : shaftName(scope.number);
  return rubricScopeLabel(scope);
}

const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;

function noteText(note: RubricNote, lines: RubricNoteLine[] | { count: number }) {
  const named = Array.isArray(lines)
    ? lines.map((line) => `${line.nature} ${noteToken(line.material)} ${noteToken(line.diameter)}`).join(LINE_SEPARATOR)
    : plural(lines.count, "ligne", "lignes");
  return [
    `${PREFIX}${note.measure === "slabs" ? SLABS : ""}`,
    ...(note.scope.kind === "affaire" ? [] : [noteScope(note.scope)]),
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
  next(expected: string) {
    return this.text.startsWith(expected, this.at);
  }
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
    return this.next("«") ? this.quoted() : this.match(BARE);
  }
  quoted(): string | null {
    if (!this.take("«")) return null;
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

/** The scope at the reader's place, its separator consumed; null when none is there. */
function readScope(reader: NoteReader): RubricScope | null {
  const shaft = reader.match(/^(?:Hors gaine|GT [1-9]\d{0,2})/u);
  if (shaft === null) return null;
  let scope: RubricScope = { kind: "unshafted" };
  if (shaft !== "Hors gaine") {
    const number = Number(shaft.slice(3));
    const label = reader.next(" «") && reader.take(" ") ? reader.quoted() : undefined;
    if (label === null || label === "") return null;
    scope = label === undefined ? { kind: "shaft", number } : { kind: "shaft", number, label };
  }
  return reader.take(SEPARATOR) ? scope : null;
}

/**
 * The note an entry carries, read back; null for anything `writeRubricNote` does not write (a note the member rewrote).
 * What follows the measure is read first as a scope, then, if the rest does not read, as the lines of the whole affaire:
 * « GT 2 «x» » may be the gaine GT 2 or a line of a nature « GT »; only one reading leaves a note the writer writes.
 */
export function readRubricNote(text: string | null | undefined): RubricNote | null {
  if (!text) return null;
  const reader = new NoteReader(text);
  if (!reader.take(PREFIX)) return null;
  const measure: PosteVerticalMeasure = reader.take(SLABS) ? "slabs" : "length";
  if (!reader.take(SEPARATOR)) return null;
  const start = reader.at;
  const scope = readScope(reader);
  if (scope) {
    const scoped = readRest(text, reader, measure, scope);
    if (scoped) return scoped;
  }
  return readRest(text, new NoteReader(text, start), measure, { kind: "affaire" });
}

function readRest(text: string, reader: NoteReader, measure: PosteVerticalMeasure, scope: RubricScope): RubricNote | null {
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

/** The note's lines for a selection: each line as the rubric shows it, empty where its key says « not given ». */
export const rubricNoteLines = (lines: readonly RubricLine[]): RubricNoteLine[] =>
  lines.map((line) => ({ nature: line.nature, material: line.materialKey ? line.material : "", diameter: line.diameterKey ? line.diameter : "" }));

/** The key of a line a note names: its nature and spelling keys, as the rubric keys its lines. */
export const rubricNoteLineKey = (line: RubricNoteLine) =>
  lineKey(line.nature, noteTextKey(line.material, "material"), noteTextKey(line.diameter, "diameter"));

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
 * - `gone`: lines the note names are no longer in the rubric, or give nothing now: no figure is guessed;
 * - `gaine`: the gaine (or « Hors gaine ») the note names is gone, or no longer the one it was: another label, or other
 *   verticals on its lines (a new gaine that took its number); no figure is guessed;
 * `leftOut` counts the tronçons of the lines the totals leave out now (to complete, or on a route made invalid).
 * - `unnamed`: the note counts its lines without naming them, so nothing can be compared.
 */
export type RubricEntryCheck =
  | { kind: "equal"; leftOut: number }
  | { kind: "different"; now: string; retained: string; prefill: RubricPrefill; leftOut: number }
  | { kind: "gone"; missing: string[]; leftOut?: number }
  | { kind: "gaine"; name: string }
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
  const gaine = { kind: "gaine", name: rubricScopeLabel(note.scope) } as const;
  if (view.lines === null) return gaine;
  if (note.scope.kind === "shaft" && (view.scope.kind !== "shaft" || (view.scope.label ?? null) !== (note.scope.label ?? null))) return gaine;
  const present = new Set(view.lines.map((line) => line.key));
  const named = note.lines.map((line) => ({ line, key: rubricNoteLineKey(line) }));
  const missing = named.filter(({ key }) => !present.has(key)).map(({ line }) => rubricNoteLineName(line));
  if (missing.length) return { kind: "gone", missing };
  const selection = rubricSelection(view.lines, named.map(({ key }) => key), note.measure);
  // A gaine's note counted its verticals: others on its lines mean another gaine, or another selection, than the one retained.
  if (note.scope.kind === "shaft" && selection.verticals !== note.verticals) return gaine;
  const now = rubricQuantity(selection.total, note.measure, entry.unit);
  if (now === null) return null;
  const same = note.measure === "length" ? Math.abs(now - entry.quantity) < 0.005 : now === entry.quantity;
  if (same) return { kind: "equal", leftOut: selection.leftOut };
  const prefill = rubricPrefill(view, selection, note.measure, entry.unit);
  if (!prefill) return { kind: "gone", missing: [], leftOut: selection.leftOut };
  return { kind: "different", now: formatRubricQuantity(now, note.measure, entry.unit),
    retained: formatRubricQuantity(entry.quantity, note.measure, entry.unit), prefill, leftOut: selection.leftOut };
}

/** The tool's words, in one place. */
export const RUBRIC_POSTE_SENTENCES = {
  tool: "Liaisons verticales",
  title: "Reprendre les liaisons verticales",
  equal: "La saisie correspond à la rubrique.",
  different: (now: string, retained: string) => `La rubrique donne maintenant ${now} (retenu : ${retained}).`,
  replace: (now: string) => `Remplacer la saisie par ${now}`,
  gaine: (name: string) => `« ${name} » n’est plus dans la rubrique telle que la saisie l’a reprise. La quantité retenue n’est plus comparée ; reprenez les lignes depuis « Liaisons verticales ».`,
  throughDialog: "Pour remplacer la saisie, reprenez les lignes depuis « Liaisons verticales » : les tronçons à compléter y sont signalés avant de retenir.",
  rereadFailed: "La rubrique n’a pas pu être relue : la saisie n’est pas ouverte. Réessayez.",
  movedAgain: "La rubrique a encore changé : vérifiez le nouveau chiffre avant de remplacer la saisie.",
  refused: "Le poste affiché a changé : la saisie n’est pas ouverte. Reprenez les liaisons verticales depuis ce poste.",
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
  fromEntry: "Lignes cochées d’après la saisie à remplacer : vérifiez-les, et les tronçons à compléter, avant de retenir.",
  leftOut: (count: number) => `${plural(count, "tronçon « à compléter » n’est", "tronçons « à compléter » ne sont")} pas compté${count > 1 ? "s" : ""} dans ce total.`,
  rubricPage: "Les totaux de cette rubrique se reprennent dans un poste depuis son détail, par « Liaisons verticales » dans « Obtenir la quantité ».",
} as const;
