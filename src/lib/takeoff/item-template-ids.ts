/**
 * The identifiers and bounds the template editors and the file import use (not the readers of a template): kept out of
 * item-template.ts, which the affaire's hub loads through the template application, so that its page does not carry
 * them.
 */

/** The limits a definition holds (the database checks the same): what an import checks before filling the editor. */
export const ITEM_TEMPLATE_LIMITS = { lines: 1_000, families: 50 } as const;

export const ITEM_TEMPLATE_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** Rows read in a sheet: a template's lines, a heading per family, and a window above the headings. */
export const ITEM_TEMPLATE_SHEET_ROWS = ITEM_TEMPLATE_LIMITS.lines + ITEM_TEMPLATE_LIMITS.families + 150;

/** An identifier made of a text: lowercase letters, digits and hyphens, never empty. */
export function itemTemplateSlug(text: string) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 56) || "poste";
}

/** A new identifier made of a text, none of `taken`: the slug, then the slug and a number. */
export function freshItemTemplateId(base: string, taken: ReadonlySet<string>) {
  let id = itemTemplateSlug(base);
  for (let n = 2; taken.has(id); n += 1) id = `${itemTemplateSlug(base)}-${n}`;
  return id;
}
