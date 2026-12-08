/**
 * The lines read from a file (item-template-import.ts) merged into the editor's definition, all or none. Nothing here
 * writes: the member reviews the editor and saves it through the existing save path, which validates it again.
 */
import { itemTemplateDefinitionSchema, type ItemTemplateDefinition, type ItemTemplateLine } from "./item-template";
import { ITEM_TEMPLATE_LIMITS } from "./item-template-ids";
import {
  itemTemplateLineFullKey, itemTemplateLineMatchKey, normalizedTemplateText, type ImportedItemTemplateFamily, type ImportedItemTemplateLine,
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
};
export type ItemTemplateMerge = {
  definition: ItemTemplateDefinition;
  added: number;
  updated: number;
  removed: number;
  notes: ItemTemplateImportNote[];
};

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
 * The line of the editor a file's line is, when the file names no identifier: among the lines of its family no other
 * line of the file claims, and whose reference does not differ from the file's, the one with the same designation,
 * unit and every qualifier; else the only one with the same designation, unit and DN. Two lines that differ only by a
 * discriminant (an EF and an ECS tube) are never swapped, whatever their order in the file. A reference names the
 * line when it is the only one of that reference in its family.
 */
function matchedLine(candidates: readonly ItemTemplateLine[], line: ImportedItemTemplateLine) {
  const compatible = candidates.filter((candidate) => !candidate.reference || !line.reference || candidate.reference === line.reference);
  const sameReference = line.reference ? compatible.filter((candidate) => candidate.reference === line.reference) : [];
  const only = <T,>(found: readonly T[]) => found.length === 1 ? found[0] : undefined;
  const full = itemTemplateLineFullKey(line);
  const loose = itemTemplateLineMatchKey(line);
  const fully = (pool: readonly ItemTemplateLine[]) => pool.filter((candidate) => itemTemplateLineFullKey(candidate) === full);
  const loosely = (pool: readonly ItemTemplateLine[]) => pool.filter((candidate) => itemTemplateLineMatchKey(candidate) === loose);
  return fully(sameReference)[0] ?? only(loosely(sameReference)) ?? only(sameReference)
    ?? fully(compatible)[0] ?? only(loosely(compatible));
}

/**
 * The editor's definition with the lines read merged in, all or none. A line keeps its identity: every « ID poste » the
 * file gives is its own first; a line without one is matched in its family (`matchedLine`), else takes a new identifier.
 * « Ajouter » keeps the editor's lines and updates those the file says again; « Remplacer » keeps only the file's lines.
 * In both, a family is matched by its identifier, else by its title, and takes the file's title. The template's limits
 * hold before anything fills the editor.
 */
export function mergeItemTemplateImport(current: ItemTemplateDefinition, families: readonly ImportedItemTemplateFamily[],
  options: ItemTemplateMergeOptions): ItemTemplateMerge | { refusal: string } {
  const lineCount = families.reduce((sum, family) => sum + family.lines.length, 0);
  if (lineCount === 0) return { refusal: "Aucun poste à reprendre dans ce fichier." };
  if (options.mode === "replace" && (options.rowErrors ?? 0) > 0) {
    return { refusal: "« Remplacer » est indisponible tant que des lignes du fichier sont en erreur : leurs postes seraient retirés. Rien n’a été repris." };
  }
  if (options.mode === "replace" && options.incompleteRead) {
    return { refusal: "« Remplacer » est indisponible : le fichier n’a peut-être pas été lu en entier, et les postes des lignes non lues seraient retirés. Rien n’a été repris." };
  }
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

  const targets = familyTargets(current, families, options.newFamilyId);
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
    const candidates = () => (current.families.find((other) => other.id === target.id)?.lines ?? [])
      .filter((line) => !explicit.has(line.id) && !assigned.has(line.id));
    for (const { row, id: givenId, ...fields } of imported.lines) {
      let id = givenId;
      if (id && retired(id)) {
        notes.push({ row, message: `ID poste « ${id} » retiré du gabarit : un nouvel identifiant est attribué.` });
        id = undefined;
      }
      if (!id) id = matchedLine(candidates(), { row, ...fields })?.id;
      if (id && assigned.has(id)) id = undefined;
      id ??= options.newLineId(fields.label, taken());
      assigned.add(id);
      const line: ItemTemplateLine = { id, ...fields };
      if (currentLines.has(id)) updated += 1;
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
    return { refusal: `Le gabarit compterait ${total} postes : 1 000 au plus. Rien n’a été repris.` };
  }
  if (base.length > ITEM_TEMPLATE_LIMITS.families) {
    return { refusal: `Le gabarit compterait ${base.length} familles : ${ITEM_TEMPLATE_LIMITS.families} au plus. Rien n’a été repris.` };
  }
  // The save path validates again; the title is the member's to type and is not checked here.
  const checked = itemTemplateDefinitionSchema.safeParse({ ...definition, title: "Gabarit importé" });
  if (!checked.success) return { refusal: `${checked.error.issues[0]?.message ?? "Gabarit invalide"} Rien n’a été repris.` };
  return { definition, added, updated, removed, notes };
}
