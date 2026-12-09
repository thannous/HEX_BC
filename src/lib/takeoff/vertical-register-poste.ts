import { verticalPartInPosteUnit, type ItemVerticalPart, type ItemVerticalPartLine, type ItemVerticalPartScope } from "@/lib/takeoff/item-table";
import { cleanLevelText } from "@/lib/takeoff/level-stack";
import { formatHandFigure, handMeasureOf, quantityInUnit } from "@/lib/takeoff/plan-traces/hand-measures";
import { isTakeoffCountUnit, toUnitToken } from "@/lib/takeoff/units";
import {
  editableRegister, NOT_GIVEN, registerQuantities, shaftName, spellingKey, VERTICAL_NATURES, verticalGroups, verticalLineKey,
  verticalNatureLabel, type EditableRegister, type EditableVertical, type QuantityLine, type RegisterQuantities, type StoredVerticalRegister,
} from "@/lib/takeoff/vertical-register";
import { networkOfHead, networkOfLegendText } from "@/lib/takeoff/vectors/vocabulary";
import { stripAccents } from "@/lib/text/fold";

/**
 * « Liaisons verticales » taken into a poste: the rubric's total lines a poste may take (lot 2b) as its vertical part
 * (lot 2c), and what the poste says afterwards. A poste in a metric length takes the lines' lengths; a poste counted in
 * units takes their slabs crossed. The part stores its selection (scope and lines by their keys), so the poste compares
 * it with the rubric as it is now. Pure and client-safe: the rubric comes from 2a's reader, the qualifiers from the
 * poste's list entry; the server computes the part again with these same functions before writing it.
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
export type RubricScope = { kind: "affaire" } | { kind: "shaft"; number: number; label?: string; id?: string } | { kind: "unshafted" };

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
const lineKey = verticalLineKey;

export const sameRubricScope = (left: RubricScope, right: RubricScope) => left.kind === right.kind
  && (left.kind !== "shaft" || right.kind !== "shaft" || (left.id && right.id ? left.id === right.id : left.number === right.number));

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
    return { kind: "shaft", number: group.shaft.number, ...(label && { label }), ...(group.shaft.id && { id: group.shaft.id }) };
  };
  // A gaine named by its identifier is that gaine whatever its number now; one named by its number alone, the gaine of
  // that number.
  const group = scope.kind === "affaire" ? null : groups.find((entry) => (scope.kind === "unshafted" ? entry.shaft === null
    : scope.id ? entry.shaft?.id === scope.id : entry.shaft?.number === scope.number)) ?? null;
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

const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;

// ── The part ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a part stores of a selection, besides its identity and the list revision: what the server writes. */
export type VerticalPartFacts = Pick<ItemVerticalPart, "measure" | "quantity" | "unit" | "scope" | "lines" | "verticals" | "leftOut"
  | "registerRevision" | "stackRevision">;

/** Two texts in code point order: the order the database checks the lines in (`collate "C"`, UTF-8 bytes). */
function byCodePoints(left: string, right: string) {
  const [a, b] = [[...left], [...right]];
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const difference = a[index]!.codePointAt(0)! - b[index]!.codePointAt(0)!;
    if (difference) return difference;
  }
  return a.length - b.length;
}

function partScope(scope: RubricScope): ItemVerticalPartScope | null {
  if (scope.kind === "affaire") return { kind: "all" };
  if (scope.kind === "unshafted") return { kind: "outside" };
  return scope.id ? { kind: "shaft", id: scope.id, number: scope.number, label: scope.label ?? null } : null;
}

/**
 * The part a selection gives a poste: its figure in the poste's unit (`rubricQuantity`), the scope as the rubric holds it
 * now (a gaine by its identifier, number and label as read), its lines by their keys with the spellings shown (null where
 * the key says « not given »), in code point order, and the rubric's two generations. Null when there is nothing to add.
 */
export function verticalPartFacts(view: Pick<RubricView, "revision" | "stackRevision" | "scope">, selection: RubricSelection,
  measure: PosteVerticalMeasure, unit: string): VerticalPartFacts | null {
  const quantity = rubricQuantity(selection.total, measure, unit);
  const scope = partScope(view.scope);
  if (quantity === null || !(quantity > 0) || !selection.lines.length || !scope) return null;
  const lines: ItemVerticalPartLine[] = selection.lines.map((line) => ({ nature: line.nature, materialKey: line.materialKey,
    diameterKey: line.diameterKey, material: line.materialKey ? line.material : null, diameter: line.diameterKey ? line.diameter : null }))
    .sort((left, right) => byCodePoints(left.nature, right.nature) || byCodePoints(left.materialKey, right.materialKey)
      || byCodePoints(left.diameterKey, right.diameterKey));
  return { measure, quantity, unit: unit.trim(), scope, lines, verticals: selection.verticals, leftOut: selection.leftOut,
    registerRevision: view.revision, stackRevision: view.stackRevision };
}

/** The scope the dialog opens on to modify a part: the gaine by its identifier. */
export function verticalPartRubricScope(part: Pick<ItemVerticalPart, "scope">): RubricScope {
  if (part.scope.kind === "all") return { kind: "affaire" };
  if (part.scope.kind === "outside") return { kind: "unshafted" };
  return { kind: "shaft", number: part.scope.number, id: part.scope.id, ...(part.scope.label && { label: part.scope.label }) };
}

/** The keys of a part's lines, as the rubric keys its lines. */
export const verticalPartKeys = (part: Pick<ItemVerticalPart, "lines">) =>
  part.lines.map((line) => lineKey(line.nature, line.materialKey, line.diameterKey));

/** How a part's line is named in a sentence: « EU PVC Ø100 ». */
export const verticalPartLineName = (line: ItemVerticalPartLine) =>
  [line.nature, line.material ?? NOT_GIVEN, line.diameter ?? NOT_GIVEN].join(" ");

/** The scope of a part as a sentence names it: « GT 2 — noyau nord », « Hors gaine », « Toute l’affaire ». */
export const verticalPartScopeLabel = (part: Pick<ItemVerticalPart, "scope">) => rubricScopeLabel(verticalPartRubricScope(part));

// ── Afterwards ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What the poste says of its part, compared with the rubric now for the same scope and lines:
 * - `equal`: the rubric still gives the part's figure;
 * - `different`: it gives another one, and the part that would replace it;
 * - `gone`: lines the part names are no longer in the rubric, or give nothing now: no figure is guessed;
 * - `gaine`: the gaine (or « Hors gaine ») the part names is gone (a gaine is known by its identifier: renamed or
 *   renumbered, it is still the same; another that took its number is not); no figure is guessed.
 * - `unit`: the poste is no longer in the part's unit (a new list): the part counts nothing and is not compared; it is to
 *   redo in the poste's unit or to withdraw, never updated in its old one.
 * `leftOut` counts the tronçons of the lines the totals leave out now (to complete, or on a route made invalid).
 */
export type VerticalPartCheck =
  | { kind: "unit"; part: string; poste: string | null }
  | { kind: "equal"; leftOut: number }
  | { kind: "different"; now: string; retained: string; facts: VerticalPartFacts; leftOut: number }
  | { kind: "gone"; missing: string[]; leftOut: number }
  | { kind: "gaine"; name: string };

/**
 * The comparison of a part with the rubric as read now, for the poste in its unit now; null once the part's unit no
 * longer takes its measure.
 */
export function checkVerticalPart(part: Pick<ItemVerticalPart, "measure" | "quantity" | "unit" | "scope" | "lines"> & Partial<Pick<ItemVerticalPart,"verticals" | "leftOut">>,
  stored: StoredVerticalRegister, posteUnit: string | null): VerticalPartCheck | null {
  if (!verticalPartInPosteUnit(part.unit, posteUnit)) return { kind: "unit", part: part.unit, poste: posteUnit?.trim() || null };
  if (posteVerticalMeasure(part.unit) !== part.measure) return null;
  const view = rubricView(stored, verticalPartRubricScope(part));
  if (view.lines === null) return { kind: "gaine", name: verticalPartScopeLabel(part) };
  const present = new Set(view.lines.map((line) => line.key));
  const keys = verticalPartKeys(part);
  const missing = part.lines.filter((_, index) => !present.has(keys[index]!)).map(verticalPartLineName);
  const selection = rubricSelection(view.lines, keys, part.measure);
  if (missing.length) return { kind: "gone", missing, leftOut: selection.leftOut };
  const now = rubricQuantity(selection.total, part.measure, part.unit);
  if (now === null) return null;
  const same = part.measure === "length" ? Math.abs(now - part.quantity) < 0.005 : now === part.quantity;
  if (same && (part.verticals === undefined || part.verticals === selection.verticals)
    && (part.leftOut === undefined || part.leftOut === selection.leftOut)) return { kind: "equal", leftOut: selection.leftOut };
  // Written in the poste's spelling of the unit (the same unit, another case or space): the one the server compares.
  const facts = verticalPartFacts(view, selection, part.measure, posteUnit?.trim() || part.unit);
  if (!facts) return { kind: "gone", missing: [], leftOut: selection.leftOut };
  return { kind: "different", now: formatRubricQuantity(now, part.measure, part.unit),
    retained: formatRubricQuantity(part.quantity, part.measure, part.unit), facts, leftOut: selection.leftOut };
}

/** The tool's words, in one place. */
export const RUBRIC_POSTE_SENTENCES = {
  tool: "Liaisons verticales",
  title: "Liaisons verticales du poste",
  add: (figure: string) => `Ajouter ${figure} au poste`,
  update: (figure: string) => `Remplacer la part par ${figure}`,
  modify: "Modifier",
  withdraw: "Retirer",
  withdrawn: "Liaisons verticales retirées du poste.",
  added: (figure: string) => `Liaisons verticales ajoutées au poste : ${figure}.`,
  updated: (figure: string) => `Part des liaisons verticales mise à jour : ${figure}.`,
  equal: "La part correspond à la rubrique.",
  different: (now: string, retained: string) => `La rubrique donne maintenant ${now} (retenu : ${retained}).`,
  refresh: "Mettre à jour",
  gaine: (name: string) => `« ${name} » n’est plus dans la rubrique : la part n’est plus comparée. Modifiez-la pour reprendre les lignes.`,
  throughDialog: "Pour mettre la part à jour, modifiez-la : les tronçons à compléter y sont signalés avant d’ajouter.",
  rereadFailed: "La rubrique n’a pas pu être relue : la part n’est pas modifiée. Réessayez.",
  movedAgain: "La rubrique a encore changé : vérifiez le nouveau chiffre avant de mettre la part à jour.",
  changed: "La rubrique a changé : relisez le total. Les lignes et le total ci-dessous sont relus ; vérifiez-les avant d’ajouter.",
  posteRead: "Le poste a changé entre-temps : il est relu avec la rubrique. Vérifiez sa part, les lignes et le total ci-dessous avant d’ajouter.",
  gone: (missing: readonly string[]) => missing.length
    ? `${missing.length > 1 ? "Ces lignes ne sont" : "Cette ligne n’est"} plus dans la rubrique : ${missing.join(" ; ")}. La part n’est plus comparée ; modifiez-la pour reprendre les lignes.`
    : "La rubrique ne donne plus de quantité pour ces lignes. La part n’est plus comparée.",
  noMatch: (words: string | null) => words
    ? `Aucune ligne ne correspond au poste (${words}) : cochez celles à ajouter.`
    : "Le poste ne précise ni matériau ni diamètre : cochez les lignes à ajouter.",
  matched: (words: string) => `Lignes cochées d’après le poste : ${words}.`,
  fromPart: "Lignes cochées d’après la part du poste : vérifiez-les, et les tronçons à compléter, avant de l’enregistrer.",
  leftOut: (count: number) => `${plural(count, "tronçon « à compléter » n’est", "tronçons « à compléter » ne sont")} pas compté${count > 1 ? "s" : ""} dans ce total.`,
  sum: (plans: string, part: string, total: string) => `Plans ${plans} + liaisons verticales ${part} = ${total}`,
  alone: (part: string) => `Liaisons verticales ${part}, sans mesure de plan retenue`,
  status: {
    whole_entry: "Un total saisi pour toute l’affaire remplace cette part : elle n’est pas comptée dans le total du poste.",
    set_aside: "Toutes les réponses du poste sont écartées : cette part n’est pas comptée non plus.",
    unit_conflict: "Les plans et cette part ne sont pas dans la même unité : le poste n’a pas de total.",
  },
  unitChanged: (part: string, poste: string | null) => poste
    ? `L’unité du poste est passée de ${part} à ${poste} : cette part n’est plus comptée. Modifiez-la pour la refaire en ${poste}, ou retirez-la.`
    : `Le poste n’a plus d’unité : cette part en ${part} n’est plus comptée. Retirez-la, ou modifiez-la une fois l’unité du poste renseignée.`,
  planScope: "La part des liaisons verticales n’appartient à aucun plan : elle compte dans le total de l’affaire, pas dans celui d’un plan.",
  sendPreview: (figure: string) => `Liaisons verticales · ${figure} · envoi séparé depuis la rubrique.`,
  rubricPage: "Les totaux de cette rubrique s’ajoutent à un poste depuis son détail, par « Liaisons verticales ».",
  refusals: {
    stale: "La rubrique a changé : relisez le total.",
    posteChanged: "Le poste a changé entre-temps : relisez-le avant de modifier ses liaisons verticales.",
    wholeEntry: "Ce poste a un total saisi pour toute l’affaire : rattachez-le à un plan ou retirez-le avant d’ajouter les liaisons verticales.",
    notFound: "Ce poste n’est plus dans la liste de l’affaire.",
    forbidden: "Seuls les chiffreurs de l’affaire ajoutent des liaisons verticales à un poste.",
    conflict: "Cette modification a déjà été envoyée avec un autre contenu : relisez le poste avant de recommencer.",
    invalid: "Ces lignes ne peuvent pas être ajoutées au poste : vérifiez la sélection.",
    unit: "L’unité du poste ne prend ni longueurs ni dalles traversées : les liaisons verticales ne s’y ajoutent pas.",
  },
} as const;
