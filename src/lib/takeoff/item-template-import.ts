/**
 * An item template (« gabarit de postes ») read from a file, then merged into the editor's definition. Nothing here
 * writes: the member reviews the editor and saves it through the existing save path, which validates it again.
 *
 * A spreadsheet comes in one of two shapes. With a « Famille » column (the export's shape), each row is a line of the
 * family it names, or of the family named above it when its cell is empty (a family written once per block). Without
 * one (a quote-like list), a row with a designation and no unit opens a family, and the rows with a unit are its lines.
 * In both, the lines read before any family go to « Postes », and the reading counts them. Rows are compared on their
 * effective base of measurement, written else implied by the unit (`measurementBasisFromUnit`), so that an inferred base
 * never conflicts; a line without a written base then takes the one its unit implies (`storedBasis`), counted too, so
 * that a list read twice gives the same lines. Every row in error is listed with its spreadsheet row number, never
 * dropped silently.
 */
import { ITEM_TEMPLATE_REFERENCE_MAX, itemTemplateDefinitionSchema, type ItemTemplateLine } from "./item-template";
import { cellText, type ItemTemplateColumn, type ItemTemplateColumnRole } from "./item-template-columns";
import { isItemTemplateSheet } from "./item-template-file-read";
import { frenchText, say, word, type ItemTemplateWord, type Translate } from "./item-template-messages";
import { measurementBasisFromUnit } from "./measurement-basis";

const IDENTIFIER = /^[a-z0-9][a-z0-9-]{0,63}$/;
const QUALIFIER_ROLES = { network: "network", material: "material", diameter: "diameter", convention: "convention", scope: "scope" } as const;
type Qualifiers = ItemTemplateLine["qualifiers"];
/** The family of the lines a file gives before naming any. */
export const ITEM_TEMPLATE_DEFAULT_FAMILY_TITLE = "Postes";

/** A line read from a file: its identifier only when the file gave one; `row` its spreadsheet row (null for JSON). */
export type ImportedItemTemplateLine = Omit<ItemTemplateLine, "id"> & {
  id?: string; row: number | null;
  /** Its base of measurement was deduced from its unit, the row giving none. */
  basisDeduced?: true;
};
export type ImportedItemTemplateFamily = { id?: string; title: string; lines: ImportedItemTemplateLine[] };
/** A row (or a JSON path) and what is wrong with it, or what was done with it. */
export type ItemTemplateImportNote = {
  row: number | null; where?: string; message: string;
  /** A row repeating an earlier row's « ID poste » with another definition: said in the member's language by the dialog. */
  conflictingIdRow?: number;
};
export type ItemTemplateImportReading = {
  shape: "families" | "headings" | "definition";
  families: ImportedItemTemplateFamily[];
  /** Rows not taken, each with its reason. */
  errors: ItemTemplateImportNote[];
  /** Rows taken as the same line as an earlier one of their family. */
  collapsed: ItemTemplateImportNote[];
  /** The definition's title, for a JSON definition. */
  title?: string;
  /** Lines of a sheet read before any family, put in « Postes » (ITEM_TEMPLATE_DEFAULT_FAMILY_TITLE). */
  unfiled?: number;
  /** Lines of a sheet whose base of measurement was deduced from their unit. */
  deducedBases?: number;
  /**
   * The fields a sheet has a column for. A field without one says nothing: a line the merge matches keeps the editor's
   * value. Absent for a JSON definition, which is whole.
   */
  fields?: readonly ItemTemplateColumnRole[];
};

export const normalizedTemplateText = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "")
  .toLocaleLowerCase("fr").replace(/[’'`]/g, " ").replace(/\s+/g, " ").trim();

const FIELD_BOUNDS: ReadonlyArray<[ItemTemplateColumnRole, ItemTemplateWord, number]> = [
  ["label", "label", 300], ["unit", "unit", 16], ["basis", "basis", 300],
  ["reference", "reference", ITEM_TEMPLATE_REFERENCE_MAX], ["network", "network", 120], ["material", "material", 120],
  ["diameter", "diameter", 120], ["convention", "convention", 120], ["scope", "scope", 120], ["family", "family", 120],
];

/**
 * The synonyms of a cell as the export writes them: separated by « ; », a « ; » inside a synonym written `\;` and a
 * backslash `\\`. Any other backslash stays as written, so a cell typed by hand without them reads as it always did.
 */
export function joinItemTemplateSynonyms(synonyms: readonly string[]) {
  return synonyms.map((synonym) => synonym.replace(/\\/g, "\\\\").replace(/;/g, "\\;")).join("; ");
}

/** The synonyms of a cell (`joinItemTemplateSynonyms`), each kept once whatever its case or accents. */
export function splitItemTemplateSynonyms(text: string) {
  const parts: string[] = [];
  let part = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    const next = text[index + 1];
    if (character === "\\" && (next === "\\" || next === ";")) {
      part += next;
      index += 1;
    } else if (character === ";") {
      parts.push(part);
      part = "";
    } else part += character;
  }
  parts.push(part);
  return parts.map((synonym) => synonym.trim()).filter(Boolean)
    .filter((synonym, index, all) => all.findIndex((other) => normalizedTemplateText(other) === normalizedTemplateText(synonym)) === index);
}

/**
 * What makes a line the same line as another of its family when neither names its identifier: its designation, unit
 * and DN, without case or accents. A reference alone never does: one article code may serve an EF line and an ECS line.
 */
export function itemTemplateLineMatchKey(line: Pick<ItemTemplateLine, "label" | "expectedUnit" | "qualifiers">) {
  return JSON.stringify([normalizedTemplateText(line.label), normalizedTemplateText(line.expectedUnit ?? ""),
    normalizedTemplateText(line.qualifiers.diameter ?? "")]);
}

/** A line's designation, unit and every qualifier, without case or accents: what two lines must share to say one line. */
export function itemTemplateLineFullKey(line: Pick<ItemTemplateLine, "label" | "expectedUnit" | "qualifiers">) {
  const { network, material, diameter, convention, scope } = line.qualifiers;
  return JSON.stringify([line.label, line.expectedUnit, diameter, network, material, convention, scope]
    .map((value) => normalizedTemplateText(value ?? "")));
}

/**
 * Everything a line defines, as two rows naming one « ID poste » must both say it: designation, unit, base of
 * measurement and every qualifier (without case or accents), reference as written, synonyms as a set. The base is the
 * row's effective one, written else implied by its unit: an inferred base is never a conflict, two written bases can be.
 */
function definitionKey(line: Omit<ImportedItemTemplateLine, "row">) {
  const basis = line.measurementBasis ?? measurementBasisFromUnit(line.expectedUnit);
  return JSON.stringify([itemTemplateLineFullKey(line), normalizedTemplateText(basis ?? ""), line.reference ?? "",
    [...new Set(line.synonyms.map(normalizedTemplateText))].sort()]);
}

/** Two rows of a family that say the same line: the same reference, designation, unit and qualifiers. */
function duplicateKey(line: Omit<ImportedItemTemplateLine, "row">) {
  return JSON.stringify([line.reference ?? "", itemTemplateLineFullKey(line)]);
}

type RowValues = Partial<Record<ItemTemplateColumnRole, string>>;

function rowProblems(values: RowValues, t: Translate) {
  const problems = FIELD_BOUNDS.flatMap(([role, field, max]) =>
    (values[role]?.length ?? 0) > max ? [say(t, "tooLong", { field: word(t, field), max })] : []);
  if (values.lineId && !IDENTIFIER.test(values.lineId)) problems.push(say(t, "invalidLineId", { id: values.lineId }));
  if (values.familyId && !IDENTIFIER.test(values.familyId)) problems.push(say(t, "invalidFamilyId", { id: values.familyId }));
  const synonyms = splitItemTemplateSynonyms(values.synonyms ?? "");
  if (synonyms.length > 20) problems.push(say(t, "tooManySynonyms"));
  if (synonyms.some((synonym) => synonym.length > 120)) problems.push(say(t, "synonymTooLong"));
  return problems;
}

/** The line a row says, its base as written (null when the row gives none): `storedBasis` decides it once rows are merged. */
function lineOf(values: RowValues, row: number): ImportedItemTemplateLine {
  const qualifiers: Qualifiers = {};
  for (const role of Object.keys(QUALIFIER_ROLES) as Array<keyof typeof QUALIFIER_ROLES>) {
    if (values[role]) qualifiers[QUALIFIER_ROLES[role]] = values[role];
  }
  return {
    row,
    ...(values.lineId ? { id: values.lineId } : {}),
    label: values.label!,
    expectedUnit: values.unit || null,
    measurementBasis: values.basis || null,
    qualifiers,
    synonyms: splitItemTemplateSynonyms(values.synonyms ?? ""),
    ...(values.reference ? { reference: values.reference } : {}),
  };
}

/**
 * The base a line read from a sheet keeps, once the rows that say it are merged (`line.measurementBasis` is then the base
 * any of them wrote): that written base; else none for an exported line, which names its « ID poste » in a file with a
 * « Base de mesure » column and states its base whole, an empty one included, so that an export reads back exactly;
 * else the base its unit implies.
 */
function storedBasis(line: ImportedItemTemplateLine, basisColumn: boolean): ImportedItemTemplateLine {
  if (line.measurementBasis || (basisColumn && line.id)) return line;
  const deduced = measurementBasisFromUnit(line.expectedUnit);
  return deduced ? { ...line, measurementBasis: deduced, basisDeduced: true } : line;
}

/**
 * The families and lines of a sheet's rows under its heading row (`headerIndex`, 0-based in the matrix), as the columns
 * map them. `rowNumber` turns a matrix index into the spreadsheet's own row number; `pastHeadings` holds the rows of a CSV
 * whose values may stand under another heading, listed in error.
 */
export function readItemTemplateRows(matrix: readonly (readonly unknown[])[], columns: readonly ItemTemplateColumn[],
  headerIndex: number, rowNumber: (index: number) => number = (index) => index + 1, t: Translate = frenchText,
  pastHeadings: ReadonlySet<number> = new Set()): ItemTemplateImportReading {
  const mapped = columns.filter((column): column is ItemTemplateColumn & { role: ItemTemplateColumnRole } => column.role !== null);
  const shape = mapped.some((column) => column.role === "family") ? "families" : "headings";
  const basisColumn = mapped.some((column) => column.role === "basis");
  const reading: ItemTemplateImportReading = { shape, families: [], errors: [], collapsed: [], unfiled: 0, deducedBases: 0,
    fields: [...new Set(mapped.map((column) => column.role))] };
  if (!mapped.some((column) => column.role === "label")) {
    reading.errors.push({ row: rowNumber(headerIndex), message: say(t, "noLabelColumn") });
    return reading;
  }
  type Family = ImportedItemTemplateFamily & { key: string; row: number; invalid?: number;
    seen: Map<string, { row: number; line: ImportedItemTemplateLine }>; ids: Map<string, string> };
  const families = new Map<string, Family>();
  const lineIds = new Map<string, { row: number; key: string; definition: string; family: string }>();
  let current: Family | null = null;
  // Whether `current` is « Postes » for want of a family named above: its lines are counted.
  let unfiled = false;
  const familyFor = (title: string, id: string | undefined, row: number) => {
    const key = id ? `id:${id}` : `title:${normalizedTemplateText(title)}`;
    const byTitle = id ? undefined : [...families.values()].find((family) => normalizedTemplateText(family.title) === normalizedTemplateText(title));
    let family = families.get(key) ?? byTitle;
    if (!family) {
      family = { key, row, title, ...(id ? { id } : {}), lines: [], seen: new Map(), ids: new Map() };
      families.set(key, family);
    }
    return family;
  };
  // Takes the rows under it that name none (merged cells), each listed with it.
  const familyInError = (title: string, row: number): Family =>
    ({ key: `invalid:${row}`, row, title, lines: [], seen: new Map(), ids: new Map(), invalid: row });

  for (let index = headerIndex + 1; index < matrix.length; index += 1) {
    const cells = matrix[index] ?? [];
    const row = rowNumber(index);
    const values: RowValues = {};
    for (const column of mapped) {
      const text = cellText(cells[column.index]);
      if (text) values[column.role] = text;
    }
    if (Object.keys(values).length === 0) continue;
    if (pastHeadings.has(index)) {
      reading.errors.push({ row, message: say(t, "pastHeadings") });
      // It may open a family: the rows under it are not filed in the one above. A heading row is a designation alone,
      // two cells once shifted or followed by a stray value.
      const opensFamily = shape === "headings" ? cells.filter((cell) => cellText(cell)).length <= 2
        : (values.family && normalizedTemplateText(values.family) !== normalizedTemplateText(current?.title ?? ""))
          || (values.familyId && values.familyId !== current?.id);
      if (opensFamily) {
        current = familyInError(values.family ?? values.label ?? "", row);
        unfiled = false;
      }
      continue;
    }
    const problems = rowProblems(values, t);

    if (shape === "headings" && values.label && !values.unit && !values.lineId && !values.reference) {
      // A heading row opens the family of the rows under it: a designation alone, without unit, identifier or reference.
      current = familyFor(values.label.slice(0, 120), values.familyId, row);
      unfiled = false;
      if (problems.length) {
        current.invalid = row;
        reading.errors.push({ row, message: problems.join(" ; ") });
      }
      continue;
    }
    if (shape === "families" && (values.family || values.familyId)) {
      const title = values.family ?? [...families.values()].find((family) => family.id === values.familyId)?.title;
      if (!title) {
        reading.errors.push({ row, message: say(t, "missingFamily") });
        continue;
      }
      current = problems.length && (title.length > 120 || (values.familyId && !IDENTIFIER.test(values.familyId)))
        ? familyInError(title, row)
        : familyFor(title, values.familyId, row);
      unfiled = false;
    }
    if (!values.label) {
      reading.errors.push({ row, message: say(t, "missingLabel") });
      continue;
    }
    if (problems.length) {
      reading.errors.push({ row, message: problems.join(" ; ") });
      continue;
    }
    // A line before any family: « Postes », counted so that the dialog says it.
    if (!current) {
      current = familyFor(ITEM_TEMPLATE_DEFAULT_FAMILY_TITLE, undefined, row);
      unfiled = true;
    }
    if (current.invalid && current.row !== row) {
      reading.errors.push({ row, message: say(t, "familyInError", { row: current.invalid }) });
      continue;
    }
    const line = lineOf(values, row);
    const key = duplicateKey(line);
    const earlier = current.seen.get(key);
    if (line.id) {
      const used = lineIds.get(line.id);
      if (used && used.family !== current.key) {
        reading.errors.push({ row, message: say(t, "lineIdUsed", { id: line.id, row: used.row }) });
        continue;
      }
      // The same « ID poste » twice must say the same line whole: a different base or synonym is never dropped silently.
      if (used && used.definition !== definitionKey(line)) {
        reading.errors.push({ row, conflictingIdRow: used.row, message: say(t, "conflictingId", { row: used.row }) });
        continue;
      }
      if (!used) lineIds.set(line.id, { row, key, definition: definitionKey(line), family: current.key });
    }
    // A row repeating an identifier already read (same content, checked above) is that line again.
    const same = line.id ? current.lines.find((other) => other.id === line.id) : undefined;
    if (same) {
      same.measurementBasis ??= line.measurementBasis;
      reading.collapsed.push({ row, message: say(t, "collapsed", { row: lineIds.get(line.id!)!.row }) });
      continue;
    }
    // Two rows naming different identifiers are two lines, whatever they say. Collapsed, the line keeps the
    // identifier either row names, so a later row's « ID poste » is never lost.
    if (earlier && !(line.id && earlier.line.id && line.id !== earlier.line.id)) {
      // Collapsed only when the rows say the same line whole: a base or synonyms of the later row are never dropped
      // silently, and an identifier is never adopted by a line it does not define.
      if (definitionKey(earlier.line) !== definitionKey(line)) {
        reading.errors.push({ row, conflictingIdRow: earlier.row, message: say(t, "conflictingRow", { row: earlier.row }) });
        continue;
      }
      if (line.id && !earlier.line.id) earlier.line.id = line.id;
      // The same base, one row writing it and the other leaving it to the unit: the written one is kept.
      earlier.line.measurementBasis ??= line.measurementBasis;
      reading.collapsed.push({ row, message: say(t, "collapsed", { row: earlier.row }) });
      continue;
    }
    if (!earlier) current.seen.set(key, { row, line });
    current.lines.push(line);
    if (unfiled) reading.unfiled! += 1;
  }
  reading.families = [...families.values()].filter((family) => family.lines.length > 0)
    .map(({ id, title, lines }) => ({ ...(id ? { id } : {}), title, lines: lines.map((line) => storedBasis(line, basisColumn)) }));
  reading.deducedBases = reading.families.reduce((sum, family) => sum + family.lines.filter((line) => line.basisDeduced).length, 0);
  return reading;
}

/**
 * Why a sheet gives nothing to take: its rows in error, an unfilled « Gabarit » sheet (nothing under its headings), or
 * no line at all.
 */
export function itemTemplateNothingToTake(reading: Pick<ItemTemplateImportReading, "errors">,
  sheet: { name: string; matrix: readonly (readonly unknown[])[] } | null, headerIndex: number, t: Translate = frenchText) {
  const blank = sheet && isItemTemplateSheet(sheet.name)
    && !sheet.matrix.slice(headerIndex + 1).some((cells) => cells.some((cell) => cellText(cell)));
  if (blank) return say(t, "emptyTemplateSheet", { sheet: sheet.name });
  return say(t, reading.errors.length ? "nothingReadable" : "nothingToTake");
}

/** Where a JSON issue's path points, in the member's words: « Famille 2, poste 3 ». */
function whereInDefinition(path: readonly PropertyKey[], t: Translate) {
  const family = path[0] === "families" && typeof path[1] === "number" ? path[1] + 1 : null;
  const line = family !== null && path[2] === "lines" && typeof path[3] === "number" ? path[3] + 1 : null;
  if (family !== null && line !== null) return say(t, "whereFamilyLine", { family, line });
  return family !== null ? say(t, "whereFamily", { family }) : say(t, "whereDefinition");
}

const FIELD_WORDS: Record<string, ItemTemplateWord> = {
  contract: "contract", title: "title", families: "families", id: "id", lines: "lines", label: "label",
  expectedUnit: "unit", measurementBasis: "basis", qualifiers: "qualifiers", network: "network", material: "material",
  diameter: "diameter", convention: "convention", scope: "scope", synonyms: "synonyms", reference: "reference",
};
const TYPE_WORDS: Record<string, ItemTemplateWord> = {
  string: "typeString", number: "typeNumber", array: "typeArray", object: "typeObject", boolean: "typeBoolean",
};

export type ItemTemplateIssue = { code?: string; path?: readonly PropertyKey[]; [key: string]: unknown };

/** The value an issue's path names in what was read: the identifier a duplicate names. */
function valueAt(value: unknown, path: readonly PropertyKey[]) {
  return path.reduce<unknown>((at, part) => at && typeof at === "object" ? (at as Record<PropertyKey, unknown>)[part] : undefined, value);
}

/**
 * An issue of a definition (read from a JSON file, or a merge the template schema refuses) in the member's language:
 * said from its code and path, never from the schema's own French messages, which are the server's.
 */
export function describeItemTemplateIssue(issue: ItemTemplateIssue, input: unknown, t: Translate) {
  const path = issue.path ?? [];
  const key = [...path].reverse().find((part) => typeof part === "string");
  const field = word(t, typeof path.at(-1) === "number" && key === "synonyms" ? "synonym"
    : (typeof key === "string" && FIELD_WORDS[key]) || "value");
  switch (issue.code) {
    case "unrecognized_keys": return say(t, "unknownKey", { keys: (issue.keys as string[] | undefined)?.join(", ") ?? "" });
    case "invalid_type": return say(t, "expectedType", { field, type: word(t, TYPE_WORDS[String(issue.expected)] ?? "typeOther") });
    case "too_big": return issue.origin === "string" ? say(t, "tooLongSentence", { field, max: String(issue.maximum) })
      : say(t, "atMost", { field, max: String(issue.maximum) });
    case "too_small": return issue.origin === "string" ? say(t, "required", { field }) : say(t, "atLeast", { field, min: String(issue.minimum) });
    case "invalid_value": return key === "contract" ? say(t, "contractVersion") : say(t, "unsupportedValue", { field });
    case "invalid_format": return say(t, "invalidIdentifier");
    case "custom": {
      // The schema's own checks (item-template.ts): a family or a line named twice, the count of lines.
      if (path.length === 1 && path[0] === "families") return say(t, "lineCount");
      const id = String(valueAt(input, path) ?? "");
      return path.includes("lines") ? say(t, "duplicateLine", { id }) : say(t, "duplicateFamily", { id });
    }
    default: return say(t, "invalidValue", { field });
  }
}

/** A MergeOne definition (the JSON export) as families to merge: every identifier kept. Invalid: nothing is taken. */
export function readItemTemplateDefinition(value: unknown, t: Translate = frenchText): ItemTemplateImportReading {
  const parsed = itemTemplateDefinitionSchema.safeParse(value);
  if (!parsed.success) {
    return { shape: "definition", families: [], collapsed: [], errors: parsed.error.issues.slice(0, 50).map((issue) =>
      ({ row: null, where: whereInDefinition(issue.path, t), message: describeItemTemplateIssue(issue as unknown as ItemTemplateIssue, value, t) })) };
  }
  return {
    shape: "definition", errors: [], collapsed: [], title: parsed.data.title,
    families: parsed.data.families.map((family) => ({ id: family.id, title: family.title,
      lines: family.lines.map((line) => ({ ...line, row: null })) })),
  };
}
