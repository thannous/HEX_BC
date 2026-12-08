/**
 * An item template (« gabarit de postes ») read from a file, then merged into the editor's definition. Nothing here
 * writes: the member reviews the editor and saves it through the existing save path, which validates it again.
 *
 * A spreadsheet comes in one of two shapes. With a « Famille » column (the export's shape), each row is a line of the
 * family it names. Without one (a quote-like list), a row with a designation and no unit opens a family, and the rows
 * with a unit are its lines. Every row in error is listed with its spreadsheet row number, never dropped silently.
 */
import { ITEM_TEMPLATE_REFERENCE_MAX, itemTemplateDefinitionSchema, type ItemTemplateLine } from "./item-template";
import { cellText, type ItemTemplateColumn, type ItemTemplateColumnRole } from "./item-template-columns";

const IDENTIFIER = /^[a-z0-9][a-z0-9-]{0,63}$/;
const QUALIFIER_ROLES = { network: "network", material: "material", diameter: "diameter", convention: "convention", scope: "scope" } as const;
type Qualifiers = ItemTemplateLine["qualifiers"];

/** A line read from a file: its identifier only when the file gave one; `row` its spreadsheet row (null for JSON). */
export type ImportedItemTemplateLine = Omit<ItemTemplateLine, "id"> & { id?: string; row: number | null };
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
};

export const normalizedTemplateText = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "")
  .toLocaleLowerCase("fr").replace(/[’'`]/g, " ").replace(/\s+/g, " ").trim();

const FIELD_BOUNDS: ReadonlyArray<[ItemTemplateColumnRole, string, number]> = [
  ["label", "Désignation", 300], ["unit", "Unité", 16], ["basis", "Base de mesure", 300],
  ["reference", "Référence", ITEM_TEMPLATE_REFERENCE_MAX], ["network", "Réseau", 120], ["material", "Matériau", 120],
  ["diameter", "DN", 120], ["convention", "Convention", 120], ["scope", "Périmètre", 120], ["family", "Famille", 120],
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
 * measurement and every qualifier (without case or accents), reference as written, synonyms as a set.
 */
function definitionKey(line: Omit<ImportedItemTemplateLine, "row">) {
  return JSON.stringify([itemTemplateLineFullKey(line), normalizedTemplateText(line.measurementBasis ?? ""), line.reference ?? "",
    [...new Set(line.synonyms.map(normalizedTemplateText))].sort()]);
}

/** Two rows of a family that say the same line: the same reference, designation, unit and qualifiers. */
function duplicateKey(line: Omit<ImportedItemTemplateLine, "row">) {
  return JSON.stringify([line.reference ?? "", itemTemplateLineFullKey(line)]);
}

type RowValues = Partial<Record<ItemTemplateColumnRole, string>>;

function rowProblems(values: RowValues) {
  const problems = FIELD_BOUNDS.flatMap(([role, label, max]) =>
    (values[role]?.length ?? 0) > max ? [`${label} : ${max} caractères au plus`] : []);
  if (values.lineId && !IDENTIFIER.test(values.lineId)) problems.push(`ID poste « ${values.lineId} » invalide : lettres minuscules, chiffres et tirets, 64 caractères au plus`);
  if (values.familyId && !IDENTIFIER.test(values.familyId)) problems.push(`ID famille « ${values.familyId} » invalide : lettres minuscules, chiffres et tirets, 64 caractères au plus`);
  const synonyms = splitItemTemplateSynonyms(values.synonyms ?? "");
  if (synonyms.length > 20) problems.push("Synonymes : 20 au plus");
  if (synonyms.some((synonym) => synonym.length > 120)) problems.push("Synonymes : 120 caractères au plus chacun");
  return problems;
}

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
 * The families and lines of a sheet's rows under its heading row (`headerIndex`, 0-based in the matrix), as the columns
 * map them. `rowNumber` turns a matrix index into the spreadsheet's own row number.
 */
export function readItemTemplateRows(matrix: readonly (readonly unknown[])[], columns: readonly ItemTemplateColumn[],
  headerIndex: number, rowNumber: (index: number) => number = (index) => index + 1): ItemTemplateImportReading {
  const mapped = columns.filter((column): column is ItemTemplateColumn & { role: ItemTemplateColumnRole } => column.role !== null);
  const shape = mapped.some((column) => column.role === "family") ? "families" : "headings";
  const reading: ItemTemplateImportReading = { shape, families: [], errors: [], collapsed: [] };
  if (!mapped.some((column) => column.role === "label")) {
    reading.errors.push({ row: rowNumber(headerIndex), message: "Aucune colonne de désignation : choisissez la colonne « Désignation »." });
    return reading;
  }
  type Family = ImportedItemTemplateFamily & { key: string; row: number; invalid?: string;
    seen: Map<string, { row: number; line: ImportedItemTemplateLine }>; ids: Map<string, string> };
  const families = new Map<string, Family>();
  const lineIds = new Map<string, { row: number; key: string; definition: string; family: string }>();
  let current: Family | null = null;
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

  for (let index = headerIndex + 1; index < matrix.length; index += 1) {
    const cells = matrix[index] ?? [];
    const row = rowNumber(index);
    const values: RowValues = {};
    for (const column of mapped) {
      const text = cellText(cells[column.index]);
      if (text) values[column.role] = text;
    }
    if (Object.keys(values).length === 0) continue;
    const problems = rowProblems(values);

    if (shape === "headings" && values.label && !values.unit && !values.lineId && !values.reference) {
      // A heading row opens the family of the rows under it: a designation alone, without unit, identifier or reference.
      current = familyFor(values.label.slice(0, 120), values.familyId, row);
      if (problems.length) {
        current.invalid = `famille de la ligne ${row} en erreur`;
        reading.errors.push({ row, message: problems.join(" ; ") });
      }
      continue;
    }
    if (shape === "families" && (values.family || values.familyId)) {
      const title = values.family ?? [...families.values()].find((family) => family.id === values.familyId)?.title;
      if (!title) {
        reading.errors.push({ row, message: "Famille manquante : la colonne « Famille » est vide." });
        continue;
      }
      // A family in error takes the rows under it that name none (merged cells), each listed with it.
      current = problems.length && (title.length > 120 || (values.familyId && !IDENTIFIER.test(values.familyId)))
        ? { key: `invalid:${row}`, row, title, lines: [], seen: new Map(), ids: new Map(), invalid: `famille de la ligne ${row} en erreur` }
        : familyFor(title, values.familyId, row);
    }
    if (!values.label) {
      reading.errors.push({ row, message: "Désignation manquante." });
      continue;
    }
    if (problems.length) {
      reading.errors.push({ row, message: problems.join(" ; ") });
      continue;
    }
    if (shape === "headings" && !current) current = familyFor("Postes", undefined, row);
    if (!current) {
      reading.errors.push({ row, message: "Famille manquante : la colonne « Famille » est vide." });
      continue;
    }
    if (current.invalid && current.row !== row) {
      reading.errors.push({ row, message: `Non repris : ${current.invalid}.` });
      continue;
    }
    const line = lineOf(values, row);
    const key = duplicateKey(line);
    const earlier = current.seen.get(key);
    if (line.id) {
      const used = lineIds.get(line.id);
      if (used && used.family !== current.key) {
        reading.errors.push({ row, message: `ID poste « ${line.id} » déjà employé ligne ${used.row}.` });
        continue;
      }
      // The same « ID poste » twice must say the same line whole: a different base or synonym is never dropped silently.
      if (used && used.definition !== definitionKey(line)) {
        reading.errors.push({ row, conflictingIdRow: used.row,
          message: `Même ID poste que la ligne ${used.row} avec une autre définition.` });
        continue;
      }
      if (!used) lineIds.set(line.id, { row, key, definition: definitionKey(line), family: current.key });
    }
    // A row repeating an identifier already read (same content, checked above) is that line again.
    const same = line.id ? current.lines.find((other) => other.id === line.id) : undefined;
    if (same) {
      reading.collapsed.push({ row, message: `Même poste que la ligne ${lineIds.get(line.id!)!.row} : regroupé.` });
      continue;
    }
    // Two rows naming different identifiers are two lines, whatever they say. Collapsed, the line keeps the
    // identifier either row names, so a later row's « ID poste » is never lost.
    if (earlier && !(line.id && earlier.line.id && line.id !== earlier.line.id)) {
      if (line.id && !earlier.line.id) earlier.line.id = line.id;
      reading.collapsed.push({ row, message: `Même poste que la ligne ${earlier.row} : regroupé.` });
      continue;
    }
    if (!earlier) current.seen.set(key, { row, line });
    current.lines.push(line);
  }
  reading.families = [...families.values()].filter((family) => family.lines.length > 0)
    .map(({ id, title, lines }) => ({ ...(id ? { id } : {}), title, lines }));
  return reading;
}

/** Where a JSON issue's path points, in the member's words: « Famille 2, poste 3 ». */
function whereInDefinition(path: readonly PropertyKey[]) {
  const family = path[0] === "families" && typeof path[1] === "number" ? `Famille ${path[1] + 1}` : null;
  const line = path[2] === "lines" && typeof path[3] === "number" ? `poste ${path[3] + 1}` : null;
  return [family, line].filter(Boolean).join(", ") || "Définition";
}

const FIELD_NAMES: Record<string, string> = {
  contract: "Version du contrat", title: "Titre", families: "Familles", id: "Identifiant", lines: "Postes",
  label: "Désignation", expectedUnit: "Unité", measurementBasis: "Base de mesure", qualifiers: "Discriminants",
  network: "Réseau", material: "Matériau", diameter: "DN", convention: "Convention", scope: "Périmètre",
  synonyms: "Synonymes", reference: "Référence",
};
const TYPE_NAMES: Record<string, string> = {
  string: "un texte", number: "un nombre", array: "une liste", object: "un objet", boolean: "un booléen", null: "null",
};

/** The issue of a definition read from a file, in French: the schema's own messages are French already. */
function frenchIssue(issue: { code?: string; path?: readonly PropertyKey[]; [key: string]: unknown }) {
  const key = [...(issue.path ?? [])].reverse().find((part) => typeof part === "string");
  const field = typeof issue.path?.at(-1) === "number" && key === "synonyms" ? "Synonyme"
    : (typeof key === "string" && FIELD_NAMES[key]) || "Valeur";
  switch (issue.code) {
    case "unrecognized_keys": return `Clé inconnue : ${(issue.keys as string[] | undefined)?.join(", ") ?? ""}`;
    case "invalid_type": return `${field} : ${TYPE_NAMES[String(issue.expected)] ?? "une autre valeur"} est attendu.`;
    case "too_big": return issue.origin === "string" ? `${field} : ${String(issue.maximum)} caractères au plus.`
      : `${field} : ${String(issue.maximum)} au plus.`;
    case "too_small": return issue.origin === "string" ? `${field} : champ obligatoire.` : `${field} : ${String(issue.minimum)} au moins.`;
    case "invalid_value": return key === "contract" ? "Version du contrat non prise en charge : exportez de nouveau le gabarit."
      : `${field} : valeur non prise en charge.`;
    default: return `${field} : valeur invalide.`;
  }
}

/** A MergeOne definition (the JSON export) as families to merge: every identifier kept. Invalid: nothing is taken. */
export function readItemTemplateDefinition(value: unknown): ItemTemplateImportReading {
  const parsed = itemTemplateDefinitionSchema.safeParse(value, { error: frenchIssue });
  if (!parsed.success) {
    return { shape: "definition", families: [], collapsed: [], errors: parsed.error.issues.slice(0, 50).map((issue) =>
      ({ row: null, where: whereInDefinition(issue.path), message: issue.message })) };
  }
  return {
    shape: "definition", errors: [], collapsed: [], title: parsed.data.title,
    families: parsed.data.families.map((family) => ({ id: family.id, title: family.title,
      lines: family.lines.map((line) => ({ ...line, row: null })) })),
  };
}
