import { normalizedReference } from "@/lib/catalogue/product-price-template-client";
import { maxPriceValidTo, PRICE_VALIDITY_ERROR } from "@/lib/catalogue/price-validity";
import { PRODUCT_UNIT_HAS_PACKAGINGS_MESSAGE } from "@/lib/catalogue/packagings";
import {
  ARTICLE_COLUMNS,
  HIDDEN_ARTICLE_LABOR_ROLE,
  LEGACY_ARTICLE_COLUMNS,
  MERGEONE_SHEETS,
  TARIFF_COLUMNS,
  NO,
  YES,
  cellText,
  isWorkbookId,
  parseWorkbookCents,
  parseWorkbookDate,
  parseWorkbookNumber,
  parseYesNo,
  workbookKey,
  type ArticleColumnKey,
  type MergeOneColumn,
  type MergeOneDataSheetKey,
  type TariffColumnKey,
} from "@/lib/catalogue/mergeone-workbook-format";
import type { MergeOneRawCell, MergeOneRawRow } from "@/lib/catalogue/mergeone-workbook-read";
import { supplierOfferZeroPriceLabel } from "@/lib/estimates/supplier-offer-price";
import type { ArticleLayingValues } from "@/lib/estimates/assembly-article-link";

/**
 * Re-import of the MergeOne workbook, Articles and Tarifs fournisseurs sheets: what each line of the file does to the
 * catalogue of the active company, decided without any database access from a snapshot of the rows the file names.
 *
 * - A line with an « ID MergeOne » changes that row; an ID the company does not hold (unknown, or another company's)
 *   is an error of the line and nothing is written for it.
 * - A line without ID is matched by its natural key first (article: Référence; tariff: fournisseur + référence
 *   article + valide du, then devise + quantité minimale when that is not enough), and created otherwise.
 * - The file is the source of every editable column: an empty optional cell clears the value. A row missing from the
 *   file is never deleted; « Archiver » (oui / non) archives or reactivates it.
 * - An existing article's reference price is never written: it is validated on the article. A different price in
 *   the file is shown as a note of the line, not applied. A new article takes the file's price.
 * - A tariff's dates follow the single validity rule (valid_to at most six months after valid_from).
 * Any line in error makes the whole file refused: the import is all or nothing.
 */

export type MergeOneFieldChange = { field: string; before: string; after: string };

export type MergeOnePreviewRow = {
  row: number;
  label: string;
  /** « unchanged » only for a line that carries a note (a reference price not applied). */
  status: "create" | "update" | "unchanged" | "error";
  changes: MergeOneFieldChange[];
  errors: string[];
  notes: string[];
};

export type MergeOneSheetPreview = {
  sheet: MergeOneDataSheetKey;
  name: string;
  counts: { created: number; updated: number; unchanged: number; errors: number };
  /** Lines created, changed or in error, in the order of the file; an unchanged line only when it has a note. */
  rows: MergeOnePreviewRow[];
};

// ---------------------------------------------------------------------------------------------------------------
// Snapshot: the company's rows the file can reach, read by the server scoped to the active company.
// ---------------------------------------------------------------------------------------------------------------

export type PlanProduct = ArticleLayingValues & {
  id: string;
  reference: string | null;
  designation: string;
  supply_type_id: string | null;
  product_type: string | null;
  material: string | null;
  grade: string | null;
  dimensions: string | null;
  standard: string | null;
  unit: string;
  unit_price_cents: number;
  reference_price_validated: boolean;
  has_packagings: boolean;
  is_active: boolean;
  updated_at: string;
  can_edit: boolean;
};

export type PlanPrice = {
  id: string;
  product_id: string;
  supplier_id: string;
  supplier_sku: string | null;
  zero_price_kind: string | null;
  estimate_units_per_purchase_unit: number | null;
  unit_price_cents: number;
  unit: string;
  currency: string;
  min_quantity: number;
  valid_from: string;
  valid_to: string;
  notes: string | null;
  is_active: boolean;
  updated_at: string;
  can_edit: boolean;
};

/** The supplier reference of an article at a supplier (supplier_catalog_items). */
export type PlanSupplierItem = {
  product_id: string;
  supplier_id: string;
  supplier_sku: string | null;
  reference_needs_review: boolean;
};

export type PlanSnapshot = {
  /** The day the tariffs are judged on, `YYYY-MM-DD`. */
  today: string;
  families: Array<{ id: string; name: string }>;
  /** Every supplier of the company (an inactive one is named but cannot receive a new tariff). */
  suppliers: Array<{ id: string; name: string; is_active: boolean }>;
  /** Roles visible to the member in the active company, including archived roles already on an article. */
  laborRoles: Array<{ id: string; name: string; is_active: boolean; own: boolean }>;
  products: PlanProduct[];
  prices: PlanPrice[];
  supplierItems: PlanSupplierItem[];
  /** The member may add articles and tariffs (admin or engineer). */
  canAdd: boolean;
};

// ---------------------------------------------------------------------------------------------------------------
// Payload of public.import_mergeone_workbook_batch (articles and tariffs).
// ---------------------------------------------------------------------------------------------------------------

export type ProductPayload = Partial<ArticleLayingValues> & {
  id: string;
  is_new: boolean;
  expected_updated_at?: string;
  /** Null only for an existing article without reference: an update never writes the reference. */
  reference: string | null;
  designation: string;
  supply_type_id: string | null;
  product_type: string | null;
  material: string | null;
  grade: string | null;
  dimensions: string | null;
  standard: string | null;
  unit: string;
  unit_price_cents?: number;
  is_active: boolean;
};

export type PriceCreatePayload = {
  product_id: string;
  supplier_id: string;
  supplier_sku: string | null;
  unit: string;
  unit_price_cents: number;
  currency: string;
  min_quantity: number;
  valid_from: string;
  valid_to: string;
  notes: string | null;
  is_active: boolean;
};

export type PriceUpdatePayload = {
  id: string;
  expected_updated_at: string;
  unit_price_cents: number;
  unit: string;
  currency: string;
  min_quantity: number;
  valid_from: string;
  valid_to: string;
  notes: string | null;
  is_active: boolean;
};

export type CataloguePlan = {
  sheets: MergeOneSheetPreview[];
  products: ProductPayload[];
  price_creates: PriceCreatePayload[];
  price_updates: PriceUpdatePayload[];
  /** Articles of the file (created or existing) by reference key: the kit lines name them too. */
  articleIdsByReference: Map<string, {
    id: string; designation: string; unit_price_cents: number; unit: string; supply_type_id: string | null; inError: boolean;
  }>;
};

export type CataloguePlanInput = {
  articles?: readonly MergeOneRawRow[];
  legacyArticles?: boolean;
  tariffs?: readonly MergeOneRawRow[];
};

// ---------------------------------------------------------------------------------------------------------------
// Display of values in the preview.
// ---------------------------------------------------------------------------------------------------------------

const euros = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const quantities = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 6 });

export function displayCents(cents: number | null): string {
  return cents === null ? "" : `${euros.format(cents / 100)} €`;
}

export function displayQuantity(value: number | null): string {
  return value === null ? "" : quantities.format(value);
}

export function displayDate(iso: string | null): string {
  if (!iso) return "";
  const [year, month, day] = iso.split("-");
  return `${day}/${month}/${year}`;
}

const displayYesNo = (value: boolean) => (value ? YES : NO);

// ---------------------------------------------------------------------------------------------------------------
// Reading a line.
// ---------------------------------------------------------------------------------------------------------------

class LineReader<Key extends string> {
  readonly errors: string[] = [];

  constructor(
    private readonly columns: readonly MergeOneColumn<Key>[],
    private readonly cells: readonly MergeOneRawCell[],
  ) {}

  private column(key: Key) {
    const index = this.columns.findIndex((column) => column.key === key);
    return { index, header: this.columns[index]?.header ?? key };
  }

  raw(key: Key): MergeOneRawCell {
    return this.cells[this.column(key).index] ?? null;
  }

  header(key: Key) {
    return this.column(key).header;
  }

  text(key: Key, max: number): string | null {
    const value = cellText(this.raw(key));
    if (value.length > max) {
      this.errors.push(`« ${this.header(key)} » dépasse ${max} caractères.`);
      return null;
    }
    return value || null;
  }

  required(key: Key, max: number): string | null {
    const value = this.text(key, max);
    if (value === null && cellText(this.raw(key)).length <= max) {
      this.errors.push(`« ${this.header(key)} » est obligatoire.`);
    }
    return value;
  }

  id(key: Key): string | null {
    const value = cellText(this.raw(key));
    if (!value) return null;
    if (!isWorkbookId(value)) {
      this.errors.push(`« ${this.header(key)} » n’est pas un identifiant MergeOne : laissez-la vide pour une création.`);
      return null;
    }
    return value.toLowerCase();
  }

  cents(key: Key): number | null {
    const parsed = parseWorkbookCents(this.raw(key));
    if (!parsed.ok) {
      this.errors.push(`« ${this.header(key)} » n’est pas un montant en euros à deux décimales au plus (ex. 1,90).`);
      return null;
    }
    if (parsed.value !== null && parsed.value < 0) {
      this.errors.push(`« ${this.header(key)} » ne peut pas être négatif.`);
      return null;
    }
    return parsed.value;
  }

  number(key: Key, decimals: number): number | null {
    const parsed = parseWorkbookNumber(this.raw(key), decimals);
    if (!parsed.ok) {
      this.errors.push(`« ${this.header(key)} » n’est pas un nombre à ${decimals} décimale${decimals > 1 ? "s" : ""} au plus.`);
      return null;
    }
    return parsed.value;
  }

  layingNumber(key: Key, decimals: number, below: number): number | null {
    const value = this.number(key, decimals);
    const raw = this.raw(key);
    if (value !== null && (value < 0 || value >= below)) {
      this.errors.push(`« ${this.header(key)} » doit être compris entre 0 inclus et ${below.toLocaleString("fr-FR")} exclu.`);
      return null;
    }
    if (value === 0 && typeof raw === "number" && raw !== 0) {
      this.errors.push(`« ${this.header(key)} » doit avoir au plus ${decimals} décimales.`);
      return null;
    }
    return value;
  }

  date(key: Key): string | null {
    const parsed = parseWorkbookDate(this.raw(key));
    if (!parsed.ok) {
      this.errors.push(`« ${this.header(key)} » n’est pas une date (JJ/MM/AAAA).`);
      return null;
    }
    return parsed.value;
  }

  yesNo(key: Key): boolean {
    const parsed = parseYesNo(this.raw(key));
    if (!parsed.ok) {
      this.errors.push(`« ${this.header(key)} » attend « oui » ou « non ».`);
      return false;
    }
    return parsed.value ?? false;
  }
}

type FieldDiff = { header: string; before: string; after: string };

function diffFields(fields: FieldDiff[]): MergeOneFieldChange[] {
  return fields
    .filter((field) => field.before !== field.after)
    .map((field) => ({ field: field.header, before: field.before, after: field.after }));
}

export function sheetPreview(sheet: MergeOneDataSheetKey, rows: MergeOnePreviewRow[], unchanged: number): MergeOneSheetPreview {
  const counts = { created: 0, updated: 0, unchanged, errors: 0 };
  for (const { status } of rows) {
    if (status === "create") counts.created += 1;
    if (status === "update") counts.updated += 1;
    if (status === "error") counts.errors += 1;
  }
  return { sheet, name: MERGEONE_SHEETS[sheet], counts, rows };
}

const header = <Key extends string>(columns: readonly MergeOneColumn<Key>[], key: Key) =>
  columns.find((column) => column.key === key)?.header ?? key;

// ---------------------------------------------------------------------------------------------------------------
// Articles.
// ---------------------------------------------------------------------------------------------------------------

const NOT_IN_COMPANY = "Cet ID MergeOne n’existe pas dans votre entreprise : rien n’est écrit pour cette ligne.";

/** `supply_type_id`: the article's family after the import, which a kit line linked to it takes. */
type ArticleOutcome = {
  id: string; reference: string | null; designation: string; unit_price_cents: number; unit: string;
  supply_type_id: string | null; inError: boolean;
};

function planArticles(
  rows: readonly MergeOneRawRow[],
  legacy: boolean,
  snapshot: PlanSnapshot,
  newId: () => string,
  out: CataloguePlan,
): MergeOneSheetPreview {
  const productsById = new Map(snapshot.products.map((product) => [product.id, product]));
  const productsByReference = new Map(snapshot.products.flatMap((product) =>
    product.reference ? [[normalizedReference(product.reference), product] as const] : []));
  const familiesByKey = new Map<string, { id: string; name: string } | null>();
  for (const family of snapshot.families) {
    const key = workbookKey(family.name);
    familiesByKey.set(key, familiesByKey.has(key) ? null : family);
  }
  const familyName = new Map(snapshot.families.map((family) => [family.id, family.name]));
  const roleNames = new Map(snapshot.laborRoles.map((role) => [role.id, role.name]));
  const activeRolesByName = new Map<string, string | null>();
  const ownActiveRolesByName = new Map<string, string | null>();
  for (const role of snapshot.laborRoles) {
    if (!role.is_active) continue;
    const key = workbookKey(role.name);
    activeRolesByName.set(key, activeRolesByName.has(key) ? null : role.id);
    if (role.own) ownActiveRolesByName.set(key, ownActiveRolesByName.has(key) ? null : role.id);
  }
  const columns = legacy ? LEGACY_ARTICLE_COLUMNS : ARTICLE_COLUMNS;
  const seenIds = new Map<string, number>();
  const seenReferences = new Map<string, number>();
  const previews: MergeOnePreviewRow[] = [];
  let unchanged = 0;

  for (const line of rows) {
    const read = new LineReader<ArticleColumnKey>(columns, line.cells);
    const id = read.id("id");
    // Required to create an article or to find one by it; an existing article without reference, found by its ID, keeps none.
    const reference = read.text("reference", 255);
    const designation = read.required("designation", 500);
    const familyText = read.text("family", 255);
    const productType = read.text("product_type", 255);
    const material = read.text("material", 255);
    const grade = read.text("grade", 255);
    const dimensions = read.text("dimensions", 255);
    const standard = read.text("standard", 255);
    const unit = read.required("unit", 50);
    const referencePrice = read.cents("reference_price");
    const archived = read.yesNo("archived");
    const errors = read.errors;
    const notes: string[] = [];
    const label = reference ?? designation ?? `Ligne ${line.row}`;

    let existing: PlanProduct | undefined;
    // Homonymous families: an existing article keeps its own family while the cell still names it.
    const ownFamily = id ? productsById.get(id)?.supply_type_id ?? null
      : reference ? productsByReference.get(normalizedReference(reference))?.supply_type_id ?? null : null;
    let familyId: string | null = null;
    if (familyText) {
      const family = familiesByKey.get(workbookKey(familyText));
      if (ownFamily && workbookKey(familyName.get(ownFamily) ?? "") === workbookKey(familyText)) familyId = ownFamily;
      else if (family === undefined) errors.push(`Famille inconnue : « ${familyText} ». Choisissez une valeur de l’onglet Listes.`);
      else if (family === null) errors.push(`Plusieurs familles s’appellent « ${familyText} ».`);
      else familyId = family.id;
    }

    if (id) {
      existing = productsById.get(id);
      if (!existing) errors.push(NOT_IN_COMPANY);
      else if (reference && normalizedReference(existing.reference ?? "") !== normalizedReference(reference)) {
        errors.push(`La référence d’un article existant ne se modifie pas par le classeur (enregistrée : « ${existing.reference ?? ""} »).`);
      }
      const earlier = seenIds.get(id);
      if (earlier !== undefined) errors.push(`Cet ID MergeOne figure déjà ligne ${earlier}.`);
      else seenIds.set(id, line.row);
    } else if (reference) {
      existing = productsByReference.get(normalizedReference(reference));
    }
    const keepsNoReference = Boolean(existing && !existing.reference?.trim());
    if (!reference && !keepsNoReference && cellText(read.raw("reference")).length <= 255) {
      errors.push(`« ${read.header("reference")} » est obligatoire.`);
    }
    if (reference) {
      const key = normalizedReference(reference);
      const earlier = seenReferences.get(key);
      if (earlier !== undefined) errors.push(`La référence « ${reference} » figure déjà ligne ${earlier}.`);
      else seenReferences.set(key, line.row);
    }

    const previousRoleId = existing?.labor_role_id ?? null;
    const previousRoleName = previousRoleId ? roleNames.get(previousRoleId) ?? HIDDEN_ARTICLE_LABOR_ROLE : "";
    const roleText = legacy ? null : read.text("labor_role", 255);
    let roleId: string | null = null;
    if (roleText) {
      const key = workbookKey(roleText);
      if (previousRoleId && key === workbookKey(previousRoleName)) {
        roleId = previousRoleId;
      } else {
        // The dropdown offers the member's roles. Prefer such a choice when a colleague's role shares the name.
        const role = ownActiveRolesByName.has(key) ? ownActiveRolesByName.get(key) : activeRolesByName.get(key);
        if (role === undefined) errors.push(`Rôle de main-d’œuvre inconnu ou inactif : « ${roleText} ». Choisissez un rôle actif dans l’onglet Listes.`);
        else if (role === null) errors.push(`Plusieurs rôles de main-d’œuvre s’appellent « ${roleText} ».`);
        else roleId = role;
      }
    }
    const laying = legacy ? null : {
      labor_hours_per_unit: read.layingNumber("labor_hours_per_unit", 4, 1e8),
      labor_role_id: roleId,
      default_k_fo: read.layingNumber("default_k_fo", 6, 1e9),
      default_k_mo: read.layingNumber("default_k_mo", 3, 1e9),
    };

    const resolvedId = existing?.id ?? (id && !errors.length ? id : null);
    const finish = (preview: Omit<MergeOnePreviewRow, "row" | "label" | "notes">, outcome?: ArticleOutcome) => {
      previews.push({ row: line.row, label, notes, ...preview });
      if (reference) {
        out.articleIdsByReference.set(normalizedReference(reference), outcome ?? {
          id: resolvedId ?? "", reference, designation: designation ?? "", unit_price_cents: 0, unit: unit ?? "",
          supply_type_id: null, inError: true,
        });
      }
    };

    if (errors.length > 0 || (!reference && !keepsNoReference) || !designation || !unit) {
      finish({ status: "error", changes: [], errors });
      continue;
    }

    if (!existing) {
      if (!snapshot.canAdd) {
        finish({ status: "error", changes: [], errors: ["Vous ne pouvez pas ajouter d’articles au catalogue."] });
        continue;
      }
      const createdId = newId();
      out.products.push({
        id: createdId, is_new: true, reference, designation, supply_type_id: familyId, product_type: productType,
        material, grade, dimensions, standard, unit, unit_price_cents: referencePrice ?? 0, is_active: !archived,
        ...laying,
      });
      finish({ status: "create", changes: [], errors: [] }, {
        id: createdId, reference, designation, unit_price_cents: referencePrice ?? 0, unit, supply_type_id: familyId, inError: false,
      });
      continue;
    }

    const changes = diffFields([
      { header: header(ARTICLE_COLUMNS, "designation"), before: existing.designation, after: designation },
      { header: header(ARTICLE_COLUMNS, "family"), before: existing.supply_type_id ? familyName.get(existing.supply_type_id) ?? "" : "", after: familyId ? familyName.get(familyId) ?? "" : "" },
      { header: header(ARTICLE_COLUMNS, "product_type"), before: existing.product_type ?? "", after: productType ?? "" },
      { header: header(ARTICLE_COLUMNS, "material"), before: existing.material ?? "", after: material ?? "" },
      { header: header(ARTICLE_COLUMNS, "grade"), before: existing.grade ?? "", after: grade ?? "" },
      { header: header(ARTICLE_COLUMNS, "dimensions"), before: existing.dimensions ?? "", after: dimensions ?? "" },
      { header: header(ARTICLE_COLUMNS, "standard"), before: existing.standard ?? "", after: standard ?? "" },
      { header: header(ARTICLE_COLUMNS, "unit"), before: existing.unit, after: unit },
      ...(laying ? [
        { header: read.header("labor_hours_per_unit"), before: displayQuantity(existing.labor_hours_per_unit), after: displayQuantity(laying.labor_hours_per_unit) },
        { header: read.header("labor_role"), before: previousRoleName, after: roleId === previousRoleId ? previousRoleName : roleId ? roleNames.get(roleId) ?? "" : "" },
        { header: read.header("default_k_fo"), before: displayQuantity(existing.default_k_fo), after: displayQuantity(laying.default_k_fo) },
        { header: read.header("default_k_mo"), before: displayQuantity(existing.default_k_mo), after: displayQuantity(laying.default_k_mo) },
      ] : []),
      { header: header(ARTICLE_COLUMNS, "archived"), before: displayYesNo(!existing.is_active), after: displayYesNo(archived) },
    ]);

    const storedPrice = existing.unit_price_cents === 0 && !existing.reference_price_validated ? null : existing.unit_price_cents;
    if (referencePrice !== null && referencePrice !== storedPrice) {
      notes.push(`Prix de référence non appliqué : ${displayCents(referencePrice)} dans le fichier, ${
        storedPrice === null ? "aucun" : displayCents(storedPrice)} enregistré. Le prix de référence se valide sur la fiche article.`);
    }

    const outcome = {
      id: existing.id, reference, designation, unit_price_cents: existing.unit_price_cents, unit: existing.unit,
      supply_type_id: familyId, inError: false,
    };
    if (changes.length === 0) {
      unchanged += 1;
      if (notes.length > 0) previews.push({ row: line.row, label, status: "unchanged", changes, errors: [], notes });
      if (reference) out.articleIdsByReference.set(normalizedReference(reference), outcome);
      continue;
    }

    const lineErrors: string[] = [];
    if (!existing.can_edit) lineErrors.push("Vous ne pouvez pas modifier cet article : il a été ajouté par un autre membre.");
    if (existing.unit !== unit && existing.reference_price_validated) {
      lineErrors.push("L’unité d’un article au prix de référence validé ne change pas par le classeur : changez-la sur la fiche article.");
    }
    if (existing.unit !== unit && existing.has_packagings) lineErrors.push(PRODUCT_UNIT_HAS_PACKAGINGS_MESSAGE);
    if (lineErrors.length > 0) {
      finish({ status: "error", changes, errors: lineErrors }, { ...outcome, inError: true });
      continue;
    }

    out.products.push({
      id: existing.id, is_new: false, expected_updated_at: existing.updated_at, reference: existing.reference ?? reference,
      designation, supply_type_id: familyId, product_type: productType, material, grade, dimensions, standard, unit,
      is_active: !archived,
      ...(laying && {
        labor_hours_per_unit: laying.labor_hours_per_unit,
        default_k_fo: laying.default_k_fo,
        default_k_mo: laying.default_k_mo,
        ...(roleId !== previousRoleId && { labor_role_id: roleId }),
      }),
    });
    finish({ status: "update", changes, errors: [] }, { ...outcome, unit });
  }

  return sheetPreview("articles", previews, unchanged);
}

// ---------------------------------------------------------------------------------------------------------------
// Tariffs.
// ---------------------------------------------------------------------------------------------------------------

const priceKey = (productId: string, supplierId: string, currency: string, validFrom: string, minQuantity: number) =>
  JSON.stringify([productId, supplierId, currency, validFrom, Number(minQuantity.toFixed(3))]);

const priceStartKey = (productId: string, supplierId: string, validFrom: string) =>
  JSON.stringify([productId, supplierId, validFrom]);

// A unique start identifies a tariff even when its terms are being edited.
// For shared starts the original currency and quantity must identify exactly one tariff.
function indexOriginalTariffs(prices: readonly PlanPrice[]) {
  const matches = new Map<string, PlanPrice | null>();
  for (const price of prices) {
    const start = priceStartKey(price.product_id, price.supplier_id, price.valid_from);
    const terms = priceKey(price.product_id, price.supplier_id, price.currency, price.valid_from, price.min_quantity);
    matches.set(start, matches.has(start) ? null : price);
    matches.set(terms, matches.has(terms) ? null : price);
  }
  return matches;
}

function planTariffs(
  rows: readonly MergeOneRawRow[],
  snapshot: PlanSnapshot,
  out: CataloguePlan,
): MergeOneSheetPreview {
  let originalTariffs: ReturnType<typeof indexOriginalTariffs> | undefined;
  const pricesById = new Map(snapshot.prices.map((price) => [price.id, price]));
  const productsByReference = new Map(snapshot.products.flatMap((product) =>
    product.reference ? [[normalizedReference(product.reference), product] as const] : []));
  const suppliersById = new Map(snapshot.suppliers.map((supplier) => [supplier.id, supplier]));
  const suppliersByKey = new Map<string, PlanSnapshot["suppliers"][number] | null>();
  for (const supplier of snapshot.suppliers) {
    const key = workbookKey(supplier.name);
    suppliersByKey.set(key, suppliersByKey.has(key) ? null : supplier);
  }
  const supplierItems = new Map(snapshot.supplierItems.map((item) => [JSON.stringify([item.product_id, item.supplier_id]), item]));
  // Every tariff's key after the import: an existing one keeps its key unless the file changes it.
  const keyOwners = new Map(snapshot.prices.map((price) => [
    priceKey(price.product_id, price.supplier_id, price.currency, price.valid_from, price.min_quantity), `id:${price.id}`,
  ]));
  const fileKeys = new Map<string, number>();
  const seenIds = new Map<string, number>();
  const skuByPair = new Map<string, string | null>();
  const previews: MergeOnePreviewRow[] = [];
  let unchanged = 0;

  for (const line of rows) {
    const read = new LineReader<TariffColumnKey>(TARIFF_COLUMNS, line.cells);
    const id = read.id("id");
    const supplierText = read.required("supplier", 255);
    // Optional for an existing tariff: an article without a reference is exported with this cell empty.
    const productReference = read.text("product_reference", 255);
    const sku = read.text("supplier_sku", 255);
    const unitPrice = read.cents("unit_price");
    const unit = read.required("unit", 50);
    const currencyText = read.text("currency", 10);
    const minQuantityRead = read.number("min_quantity", 3);
    const validFromRead = read.date("valid_from");
    const validToRead = read.date("valid_to");
    const notesText = read.text("notes", 2000);
    const archived = read.yesNo("archived");
    const errors = read.errors;
    const label = [supplierText, productReference, displayDate(validFromRead)].filter(Boolean).join(" · ") || `Ligne ${line.row}`;

    if (cellText(read.raw("unit_price")) === "" && unitPrice === null) errors.push(`« ${read.header("unit_price")} » est obligatoire.`);

    const currency = (currencyText ?? "EUR").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) errors.push(`« ${read.header("currency")} » attend un code à trois lettres (EUR).`);
    const minQuantity = minQuantityRead ?? 1;
    if (minQuantity <= 0 || minQuantity > 999_999_999) {
      errors.push(`« ${read.header("min_quantity")} » doit être supérieure à zéro.`);
    }

    let supplier: PlanSnapshot["suppliers"][number] | undefined;
    if (supplierText) {
      const found = suppliersByKey.get(workbookKey(supplierText));
      // Homonymous suppliers: a tariff named by its ID keeps its own supplier while the cell still names it.
      const own = id ? suppliersById.get(pricesById.get(id)?.supplier_id ?? "") : undefined;
      if (own && workbookKey(own.name) === workbookKey(supplierText)) supplier = own;
      else if (found === undefined) errors.push(`Fournisseur inconnu : « ${supplierText} ». Choisissez une valeur de l’onglet Listes.`);
      else if (found === null) errors.push(`Plusieurs fournisseurs s’appellent « ${supplierText} ».`);
      else supplier = found;
    }

    let productId: string | null = null;
    let productIsNew = false;
    if (productReference) {
      const key = normalizedReference(productReference);
      const inFile = out.articleIdsByReference.get(key);
      const stored = productsByReference.get(key);
      if (inFile?.inError) errors.push("L’article de cette ligne est en erreur dans l’onglet Articles.");
      else if (inFile) {
        productId = inFile.id;
        productIsNew = !stored;
      } else if (stored) productId = stored.id;
      else errors.push(`Article inconnu : « ${productReference} ». Ajoutez-le dans l’onglet Articles.`);
    }

    // Validity: the start defaults to today, the end to the latest day the rule allows.
    let validFrom = validFromRead;
    let validTo = validToRead;
    if (cellText(read.raw("valid_from")) === "" && validFrom === null) validFrom = snapshot.today;
    if (validFrom) {
      const maximum = maxPriceValidTo(validFrom);
      validTo = validTo ?? maximum;
      if (validTo < validFrom || validTo > maximum) errors.push(PRICE_VALIDITY_ERROR);
    }

    let existing: PlanPrice | undefined;
    if (id) {
      existing = pricesById.get(id);
      if (!existing) errors.push(NOT_IN_COMPANY);
      const earlier = seenIds.get(id);
      if (earlier !== undefined) errors.push(`Cet ID MergeOne figure déjà ligne ${earlier}.`);
      else seenIds.set(id, line.row);
    } else if (productId && supplier && validFrom && !productIsNew) {
      originalTariffs ??= indexOriginalTariffs(snapshot.prices);
      const byStart = originalTariffs.get(priceStartKey(productId, supplier.id, validFrom));
      if (byStart === null) {
        existing = originalTariffs.get(priceKey(productId, supplier.id, currency, validFrom, minQuantity)) ?? undefined;
        if (!existing) {
          errors.push("Plusieurs tarifs de ce fournisseur pour cet article commencent ce jour-là : renseignez l’ID MergeOne de celui à modifier.");
        }
      } else {
        existing = byStart;
      }
      if (existing) {
        const earlier = seenIds.get(existing.id);
        if (earlier !== undefined) errors.push(`Ce tarif figure déjà ligne ${earlier}.`);
        else seenIds.set(existing.id, line.row);
      }
    }
    // Without a reference, the tariff named by its ID keeps its article; a new tariff needs the reference to find one.
    if (!productReference && cellText(read.raw("product_reference")).length <= 255) {
      if (id && existing) productId = existing.product_id;
      else if (!id) errors.push(`« ${read.header("product_reference")} » est obligatoire.`);
    }

    const qualification = supplierOfferZeroPriceLabel(existing?.zero_price_kind);
    if (unitPrice === 0 && !qualification) {
      errors.push(`« ${read.header("unit_price")} » doit être supérieur à zéro pour un tarif sans qualification « Inclus » ou « Gratuit ».`);
    } else if (unitPrice !== null && unitPrice > 0 && qualification) {
      errors.push(`Le tarif « ${label} » est marqué « ${qualification} ». Modifiez le prix et sa qualification dans « Prix fournisseurs ».`);
    }
    if (existing && existing.estimate_units_per_purchase_unit !== null && unit && unit !== existing.unit) {
      errors.push(`Le tarif « ${label} » utilise une conversion par « ${existing.unit} ». Modifiez l’unité d’achat et sa conversion dans « Prix fournisseurs ».`);
    }
    if (existing && productId && supplier && (existing.product_id !== productId || existing.supplier_id !== supplier.id)) {
      errors.push("Le fournisseur et l’article d’un tarif existant ne se modifient pas : laissez l’ID vide pour créer un autre tarif.");
    }
    if (existing && sku) {
      const item = supplierItems.get(JSON.stringify([existing.product_id, existing.supplier_id]));
      // supplier_prices_page exports the tariff's nonblank SKU first, then its supplier item's SKU.
      const exportedSku = existing.supplier_sku?.trim() || item?.supplier_sku?.trim() || "";
      if (exportedSku.toLocaleLowerCase("fr-FR") !== sku.toLocaleLowerCase("fr-FR")) {
        errors.push(`La référence fournisseur d’un tarif existant ne se modifie pas par le classeur (enregistrée : « ${exportedSku} »).`);
      }
    }

    if (errors.length > 0 || !productId || !supplier || unitPrice === null || !unit || !validFrom || !validTo) {
      previews.push({ row: line.row, label, status: "error", changes: [], errors, notes: [] });
      continue;
    }

    const key = priceKey(productId, supplier.id, currency, validFrom, minQuantity);
    const owner = keyOwners.get(key);
    const self = existing ? `id:${existing.id}` : `row:${line.row}`;
    const fileEarlier = fileKeys.get(key);
    if ((owner && owner !== self) || fileEarlier !== undefined) {
      const where = fileEarlier !== undefined ? ` (ligne ${fileEarlier})` : "";
      previews.push({
        row: line.row, label, status: "error", changes: [], notes: [],
        errors: [`Un autre tarif porte déjà ce fournisseur, cet article, cette date de début, cette devise et cette quantité minimale${where}.`],
      });
      continue;
    }

    if (!existing) {
      const pair = JSON.stringify([productId, supplier.id]);
      const item = supplierItems.get(pair);
      const lineErrors: string[] = [];
      if (!snapshot.canAdd) lineErrors.push("Vous ne pouvez pas ajouter de tarifs au catalogue.");
      if (!supplier.is_active) lineErrors.push(`Le fournisseur « ${supplier.name} » est archivé : il ne reçoit plus de tarif.`);
      if (item?.reference_needs_review) lineErrors.push("La référence fournisseur attend une validation sur la fiche article.");
      const heldSku = item?.supplier_sku ?? skuByPair.get(pair) ?? null;
      if (heldSku && sku && heldSku.toLocaleLowerCase("fr-FR") !== sku.toLocaleLowerCase("fr-FR")) {
        lineErrors.push(`La référence fournisseur de cet article chez ce fournisseur est déjà « ${heldSku} ».`);
      }
      if (lineErrors.length > 0) {
        previews.push({ row: line.row, label, status: "error", changes: [], errors: lineErrors, notes: [] });
        continue;
      }
      if (!heldSku && sku) skuByPair.set(pair, sku);
      fileKeys.set(key, line.row);
      keyOwners.set(key, self);
      out.price_creates.push({
        product_id: productId, supplier_id: supplier.id, supplier_sku: sku, unit, unit_price_cents: unitPrice, currency,
        min_quantity: Number(minQuantity.toFixed(3)), valid_from: validFrom, valid_to: validTo, notes: notesText,
        is_active: !archived,
      });
      previews.push({ row: line.row, label, status: "create", changes: [], errors: [], notes: [] });
      continue;
    }

    fileKeys.set(key, line.row);
    const previousKey = priceKey(existing.product_id, existing.supplier_id, existing.currency, existing.valid_from, existing.min_quantity);
    if (previousKey !== key && keyOwners.get(previousKey) === self) keyOwners.delete(previousKey);
    keyOwners.set(key, self);

    const changes = diffFields([
      { header: read.header("unit_price"), before: displayCents(existing.unit_price_cents), after: displayCents(unitPrice) },
      { header: read.header("unit"), before: existing.unit, after: unit },
      { header: read.header("currency"), before: existing.currency, after: currency },
      { header: read.header("min_quantity"), before: displayQuantity(Number(existing.min_quantity)), after: displayQuantity(minQuantity) },
      { header: read.header("valid_from"), before: displayDate(existing.valid_from), after: displayDate(validFrom) },
      { header: read.header("valid_to"), before: displayDate(existing.valid_to), after: displayDate(validTo) },
      { header: read.header("notes"), before: existing.notes ?? "", after: notesText ?? "" },
      { header: read.header("archived"), before: displayYesNo(!existing.is_active), after: displayYesNo(archived) },
    ]);
    if (changes.length === 0) {
      unchanged += 1;
      continue;
    }
    if (!existing.can_edit) {
      previews.push({
        row: line.row, label, status: "error", changes, notes: [],
        errors: ["Vous ne pouvez pas modifier ce tarif : il a été ajouté par un autre membre."],
      });
      continue;
    }
    out.price_updates.push({
      id: existing.id, expected_updated_at: existing.updated_at, unit_price_cents: unitPrice, unit, currency,
      min_quantity: Number(minQuantity.toFixed(3)), valid_from: validFrom, valid_to: validTo, notes: notesText,
      is_active: !archived,
    });
    previews.push({ row: line.row, label, status: "update", changes, errors: [], notes: [] });
  }

  return sheetPreview("tariffs", previews, unchanged);
}

/**
 * Plans the Articles and Tarifs fournisseurs sheets of a file. `newId` gives the ID of each article created (the
 * server passes randomUUID; the payload is built again at import time, so the preview's IDs are not reused).
 */
export function planCatalogueSheets(input: CataloguePlanInput, snapshot: PlanSnapshot, newId: () => string): CataloguePlan {
  const plan: CataloguePlan = { sheets: [], products: [], price_creates: [], price_updates: [], articleIdsByReference: new Map() };
  if (input.articles) plan.sheets.push(planArticles(input.articles, input.legacyArticles ?? false, snapshot, newId, plan));
  if (input.tariffs) plan.sheets.push(planTariffs(input.tariffs, snapshot, plan));
  return plan;
}

/** The references (article sheet and tariff sheet) and IDs a file names: what the server loads into the snapshot. */
export function catalogueSheetsLookups(input: CataloguePlanInput) {
  const productIds = new Set<string>();
  const references = new Set<string>();
  const priceIds = new Set<string>();
  const idIndex = 0;
  for (const line of input.articles ?? []) {
    const id = cellText(line.cells[idIndex]);
    if (isWorkbookId(id)) productIds.add(id.toLowerCase());
    const reference = cellText(line.cells[ARTICLE_COLUMNS.findIndex((column) => column.key === "reference")]);
    if (reference) references.add(normalizedReference(reference));
  }
  const referenceIndex = TARIFF_COLUMNS.findIndex((column) => column.key === "product_reference");
  for (const line of input.tariffs ?? []) {
    const id = cellText(line.cells[idIndex]);
    if (isWorkbookId(id)) priceIds.add(id.toLowerCase());
    const reference = cellText(line.cells[referenceIndex]);
    if (reference) references.add(normalizedReference(reference));
  }
  return { productIds: [...productIds], references: [...references], priceIds: [...priceIds] };
}
