/**
 * The lines read from a file (item-template-import.ts) merged into the editor's definition, all or none. Nothing here
 * writes: the member reviews the editor and saves it through the existing save path, which validates it again.
 */
import { itemTemplateDefinitionSchema, type ItemTemplateDefinition, type ItemTemplateLine } from "./item-template";
import type { ItemTemplateColumnRole } from "./item-template-columns";
import { ITEM_TEMPLATE_LIMITS } from "./item-template-ids";
import { frenchText, say, type Translate } from "./item-template-messages";
import {
  describeItemTemplateIssue, itemTemplateLineFullKey, itemTemplateLineMatchKey, normalizedTemplateText, type ItemTemplateIssue, type ImportedItemTemplateFamily, type ImportedItemTemplateLine,
  type ItemTemplateImportNote,
} from "./item-template-import";

export type ItemTemplateImportMode = "add" | "replace";
export type ItemTemplateMergeOptions = {
  mode: ItemTemplateImportMode;
  /** A new line's identifier, never one of `taken`: a slug for the company's template, a UUID for a member's. */
  newLineId: (label: string, taken: ReadonlySet<string>) => string;
  /** Identifiers a new line never takes (every identifier a company template ever used). */
  reservedLineIds?: ReadonlySet<string>;
  /** Identifiers a file may not bring back (a company template's retired lines): their lines take a new one. */
  retiredLineIds?: ReadonlySet<string>;
  /** A new family's identifier, never one of `taken`. */
  newFamilyId: (title: string, taken: ReadonlySet<string>) => string;
  /** Rows of the file left out in error: « Remplacer » would retire their lines, so it refuses while there are some. */
  rowErrors?: number;
  /** The file may not have been read whole (rows or columns past the bounds): « Remplacer » refuses for the same reason. */
  incompleteRead?: boolean;
  /** The member's language for the refusals and notes; French by default. */
  translate?: Translate;
  /**
   * The fields the file has a column for (`ItemTemplateImportReading.fields`): a line matching an editor line keeps the
   * editor's value of every other field. Absent: the file says every field (a JSON definition).
   */
  fields?: readonly ItemTemplateColumnRole[];
};
export type ItemTemplateMerge = {
  definition: ItemTemplateDefinition;
  added: number;
  updated: number;
  removed: number;
  notes: ItemTemplateImportNote[];
  /** Lines whose base of measurement, deduced from their unit, went into the editor. */
  deducedBases: number;
};

const QUALIFIER_FIELDS = ["network", "material", "diameter", "convention", "scope"] as const;

/**
 * The line a file says over the editor's `existing` one: a field the file has no column for keeps the editor's value; a
 * column with an empty cell clears it. A base deduced from the unit goes in only where the editor's line has none.
 */
function keepUnsaid(line: ItemTemplateLine, existing: ItemTemplateLine, fields: ReadonlySet<ItemTemplateColumnRole>) {
  const kept: ItemTemplateLine = { ...line, qualifiers: { ...line.qualifiers } };
  if (!fields.has("unit")) kept.expectedUnit = existing.expectedUnit;
  if (!fields.has("basis")) kept.measurementBasis = existing.measurementBasis ?? line.measurementBasis;
  if (!fields.has("synonyms")) kept.synonyms = existing.synonyms;
  if (!fields.has("reference")) {
    if (existing.reference) kept.reference = existing.reference;
    else delete kept.reference;
  }
  for (const field of QUALIFIER_FIELDS) {
    if (fields.has(field)) continue;
    if (existing.qualifiers[field]) kept.qualifiers[field] = existing.qualifiers[field];
    else delete kept.qualifiers[field];
  }
  return kept;
}

type Family = ItemTemplateDefinition["families"][number];

const sameTitle = (left: string, right: string) => normalizedTemplateText(left) === normalizedTemplateText(right);

/**
 * The identifier each family of the file goes to. Every identifier the file names that the editor knows is that
 * family's, decided before any title is compared: two families « Réseaux » named `a` and `b` stay two families. A file
 * family without an identifier, or with one the editor does not know, takes the editor family of the same title (without
 * case or accents) that no other file family names or already took; else its own identifier, else a new one.
 */
function familyTargets(current: ItemTemplateDefinition, families: readonly ImportedItemTemplateFamily[],
  newFamilyId: ItemTemplateMergeOptions["newFamilyId"]) {
  const editorIds = new Set(current.families.map((family) => family.id));
  const claimed = new Set(families.flatMap((family) => family.id && editorIds.has(family.id) ? [family.id] : []));
  const taken = new Set<string>();
  const used = new Set([...editorIds, ...families.flatMap((family) => family.id ? [family.id] : [])]);
  return families.map((imported) => {
    let id = imported.id && editorIds.has(imported.id) ? imported.id : undefined;
    id ??= current.families.find((family) => !claimed.has(family.id) && !taken.has(family.id)
      && sameTitle(family.title, imported.title))?.id;
    if (!id && imported.id && !taken.has(imported.id)) id = imported.id;
    id ??= newFamilyId(imported.title, used);
    taken.add(id);
    used.add(id);
    return id;
  });
}

/**
 * The editor line each file line without an identifier is, decided over the whole file before any line is placed, so
 * that identity never depends on the file's order. Passes, each over every remaining line, among the lines of the
 * target family that no identifier of the file and no earlier pass claimed:
 * 1. the same reference (or none on both), designation, unit and every qualifier;
 * 2. the same designation, unit and every qualifier, whatever the reference (a corrected reference), only where one
 *    file line and one editor line name each other alone;
 * 3. the same reference: the only line of that reference left, or the only one of them with the same designation,
 *    unit and DN;
 * 4. the same designation, unit and DN, with a reference that does not differ, only where one file line and one
 *    editor line name each other alone.
 * Two lines that differ only by a discriminant (an EF and an ECS tube) are never swapped, and a new line never takes
 * the identity of an unchanged one listed after it.
 */
function matchLines(current: ItemTemplateDefinition, families: readonly ImportedItemTemplateFamily[], targets: readonly string[],
  claimed: ReadonlySet<string>) {
  type Pending = { family: number; line: number; value: ImportedItemTemplateLine };
  const matched = new Map<string, string>();
  const used = new Set(claimed);
  const key = (family: number, line: number) => `${family}:${line}`;
  let pending: Pending[] = families.flatMap((family, index) => family.lines.flatMap((value, line) =>
    value.id ? [] : [{ family: index, line, value }]));
  const candidates = ({ family }: Pending) => (current.families.find((other) => other.id === targets[family])?.lines ?? [])
    .filter((line) => !used.has(line.id));
  const take = (item: Pending, id: string) => {
    matched.set(key(item.family, item.line), id);
    used.add(id);
  };
  const pass = (choose: (item: Pending, pool: ItemTemplateLine[]) => ItemTemplateLine | undefined) => {
    pending = pending.filter((item) => {
      const found = choose(item, candidates(item));
      if (found) take(item, found.id);
      return !found;
    });
  };
  const only = <T,>(found: readonly T[]) => found.length === 1 ? found[0] : undefined;
  // A pairing kept only where one file line and one editor line name each other alone.
  const pairAlone = (matches: (line: ItemTemplateLine, value: ImportedItemTemplateLine) => boolean) => {
    const options = pending.map((item) => ({ item, found: candidates(item).filter((line) => matches(line, item.value)) }));
    for (const { item, found } of options) {
      const [line] = found;
      if (found.length !== 1 || used.has(line!.id)) continue;
      if (options.filter((other) => other.found.some((candidate) => candidate.id === line!.id)).length === 1) take(item, line!.id);
    }
    pending = pending.filter((item) => !matched.has(key(item.family, item.line)));
  };
  pass(({ value }, pool) => pool.find((line) => (line.reference ?? null) === (value.reference ?? null)
    && itemTemplateLineFullKey(line) === itemTemplateLineFullKey(value)));
  // A corrected reference: the same designation, unit and every qualifier (the network included), whatever the reference.
  pairAlone((line, value) => itemTemplateLineFullKey(line) === itemTemplateLineFullKey(value));
  pass(({ value }, pool) => {
    if (!value.reference) return undefined;
    const sameReference = pool.filter((line) => line.reference === value.reference);
    return only(sameReference.filter((line) => itemTemplateLineMatchKey(line) === itemTemplateLineMatchKey(value))) ?? only(sameReference);
  });
  // The loose key alone, with a reference that does not differ.
  pairAlone((line, value) => itemTemplateLineMatchKey(line) === itemTemplateLineMatchKey(value)
    && (!line.reference || !value.reference || line.reference === value.reference));
  return (family: number, line: number) => matched.get(key(family, line));
}

/**
 * The editor's definition with the lines read merged in, all or none. A line keeps its identity: every « ID poste » the
 * file gives is its own first; a line without one is matched in its family (`matchLines`), else takes a new identifier.
 * « Ajouter » keeps the editor's lines and updates those the file says again; « Remplacer » keeps only the file's lines.
 * In both, a family is matched by its identifier, else by its title, and takes the file's title. The template's limits
 * hold before anything fills the editor.
 */
export function mergeItemTemplateImport(current: ItemTemplateDefinition, families: readonly ImportedItemTemplateFamily[],
  options: ItemTemplateMergeOptions): ItemTemplateMerge | { refusal: string } {
  const lineCount = families.reduce((sum, family) => sum + family.lines.length, 0);
  const t = options.translate ?? frenchText;
  if (lineCount === 0) return { refusal: say(t, "nothingToTake") };
  if (options.mode === "replace" && (options.rowErrors ?? 0) > 0) return { refusal: say(t, "replaceWithErrors") };
  if (options.mode === "replace" && options.incompleteRead) return { refusal: say(t, "replaceIncomplete") };
  const notes: ItemTemplateImportNote[] = [];
  const currentLines = new Map(current.families.flatMap((family) => family.lines.map((line) => [line.id, line] as const)));
  const retired = (id: string) => Boolean(options.retiredLineIds?.has(id)) && !currentLines.has(id);
  // An editor without any line (a new template's empty « Postes ») keeps none of its empty families.
  const keep = options.mode === "add" && currentLines.size > 0;
  const base: Family[] = keep ? current.families.map((family) => ({ ...family, lines: [...family.lines] })) : [];
  // Every identifier the file names is its line's before any line is matched without one.
  const explicit = new Set(families.flatMap((family) => family.lines.flatMap((line) => line.id && !retired(line.id) ? [line.id] : [])));
  const assigned = new Set<string>();
  const taken = () => new Set([...(options.reservedLineIds ?? []), ...(options.retiredLineIds ?? []), ...currentLines.keys(),
    ...explicit, ...assigned]);
  let added = 0;
  let updated = 0;
  let deducedBases = 0;
  const fields = options.fields ? new Set(options.fields) : null;

  const targets = familyTargets(current, families, options.newFamilyId);
  const matchedId = matchLines(current, families, targets, explicit);
  for (const [index, imported] of families.entries()) {
    const id = targets[index]!;
    let family = base.find((other) => other.id === id);
    if (family) {
      family.title = imported.title;
    } else {
      family = { id, title: imported.title, lines: [] };
      base.push(family);
    }
    const target = family;
    for (const [lineIndex, { row, id: givenId, basisDeduced, ...said }] of imported.lines.entries()) {
      let id = givenId;
      if (id && retired(id)) {
        notes.push({ row, message: say(t, "retiredId", { id }) });
        id = undefined;
      }
      if (!givenId) id = matchedId(index, lineIndex);
      if (id && assigned.has(id)) id = undefined;
      id ??= options.newLineId(said.label, taken());
      assigned.add(id);
      const existing = currentLines.get(id);
      const line: ItemTemplateLine = existing && fields ? keepUnsaid({ id, ...said }, existing, fields) : { id, ...said };
      if (basisDeduced && line.measurementBasis === said.measurementBasis && existing?.measurementBasis !== said.measurementBasis) {
        deducedBases += 1;
      }
      if (existing) updated += 1;
      else added += 1;
      // The same line again: updated where it is when it stays in its family, moved to the family the file names.
      for (const other of base) {
        const index = other.lines.findIndex((existing) => existing.id === id);
        if (index < 0) continue;
        if (other === target) other.lines[index] = line;
        else other.lines.splice(index, 1);
      }
      if (!target.lines.some((existing) => existing.id === id)) target.lines.push(line);
    }
  }

  const removed = options.mode === "replace" ? [...currentLines.keys()].filter((id) => !assigned.has(id)).length : 0;
  const definition: ItemTemplateDefinition = { ...current, families: base };
  const total = base.reduce((sum, family) => sum + family.lines.length, 0);
  if (total > ITEM_TEMPLATE_LIMITS.lines) {
    return { refusal: say(t, "tooManyLines", { count: total }) };
  }
  if (base.length > ITEM_TEMPLATE_LIMITS.families) {
    return { refusal: say(t, "tooManyFamilies", { count: base.length }) };
  }
  // The save path validates again; the title is the member's to type and is not checked here.
  const titled = { ...definition, title: "Gabarit importé" };
  const checked = itemTemplateDefinitionSchema.safeParse(titled);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    return { refusal: say(t, "nothingTaken", { reason: issue
      ? describeItemTemplateIssue(issue as unknown as ItemTemplateIssue, titled, t) : say(t, "invalidTemplate") }) };
  }
  return { definition, added, updated, removed, notes, deducedBases };
}
