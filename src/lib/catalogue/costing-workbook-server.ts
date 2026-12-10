import "server-only";

import { getAuthenticatedTenantContext, type AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { canAddToCatalogue } from "@/lib/catalogue/access";
import {
  CostingWorkbookFormatError,
  costingWorkbookUnitDeduced as unitDeduced,
  readCostingWorkbookRows,
  workbookReferenceKey,
  type CostingWorkbookArticle,
  type CostingWorkbookIssue,
  type CostingWorkbookLayout,
  type CostingWorkbookReadResult,
} from "@/lib/catalogue/costing-workbook";
import {
  COSTING_WORKBOOK_FORMAT,
  COSTING_WORKBOOK_IMPORT_INCOMPLETE,
  COSTING_WORKBOOK_REPORTED_ISSUES,
  COSTING_WORKBOOK_SUPPLY_TYPE_UNKNOWN,
  type CostingWorkbookArticlesInput,
  type CostingWorkbookImportIncompleteDetails,
  type CostingWorkbookImportInput,
  type CostingWorkbookImportReport,
} from "@/lib/catalogue/costing-workbook-contract";
import { matchWorkbookLaborRole } from "@/lib/catalogue/costing-workbook-kits";
import { PRODUCT_WRITE_REFUSAL } from "@/lib/catalogue/product-writes";
import {
  ApiError,
  conflict,
  forbidden,
  mapSupabaseError,
  unprocessableEntity,
  type SupabaseErrorLike,
} from "@/lib/http/api-response";
import { readAllRows } from "@/lib/supabase/read-all";
import type { Database } from "@/types/database";

/**
 * A sheet of articles becomes catalogue drafts (TI-690, lot 1): the office's costing workbook, or any list of
 * articles. Only articles the catalogue does not hold yet are created, as drafts the office then checks and
 * validates one by one in the catalogue:
 *  - an article whose reference the company already holds (any status, active or archived, and for the costing
 *    workbook under an earlier import's « DB_<sheet>__ » prefix: workbookReferenceKey) is skipped and never
 *    modified, so running the same workbook again creates nothing. A draft keeps the workbook's own code
 *    (workbook_source_reference), so the article is still recognised once the office gave it another reference;
 *  - its supply type is the one the office chose in the screen for its rows or its family, else, for the costing
 *    workbook, the one chosen for the code the reader proposes or the company's own with that code, else none
 *    (counted). A list's article has the family the office matched its family text to, or none: supply types
 *    carry the estimate's FO provision and are never created here;
 *  - the draft import only counts supplier references. Supplier references have their own confirmed import;
 *    supplier prices are undated and never written by either action;
 *  - a draft keeps the article's laying values the workbook gives (h MO per unit, K FO, K MO), and its « Type MO »
 *    becomes the labour role it names among the member's active roles of the company, as for the workbook's kits
 *    (matchWorkbookLaborRole); a code that names none, or several, leaves the draft without role and is said in the
 *    report's issues. An article the catalogue already holds is not changed, its laying values neither.
 * Whoever may add articles to the catalogue imports (TI-689); the drafts are written with their own client, so
 * the catalogue policies have the last word. Every read is scoped to the active company: a member of two
 * companies must not see the other's references or supply types.
 */

type ProductInsert = Database["public"]["Tables"]["products"]["Insert"];
type Report = CostingWorkbookImportReport;

/** Drafts per statement: each insert stays far from the API roles' 8 s statement timeout. */
const WRITE_CHUNK = 500;

const REFERENCE_ADDED_MEANWHILE =
  "Un article de ce classeur vient d’être ajouté au catalogue : relancez l’import, il ignore les articles déjà présents.";

type PlannedDraft = { article: CostingWorkbookArticle; supplyTypeId: string | null; laborRoleId: string | null };

const IMPORT_NOT_STARTED = "L’import n’a pas pu être ouvert. Réessayez dans un instant.";
const IMPORT_TENANT_REFUSAL = "Vérifiez l’entreprise sélectionnée et vos droits, puis relancez l’import du classeur.";
const IMPORT_UNDO_STARTED = "L’import s’est arrêté car son annulation est en cours ou terminée. Terminez toute annulation en cours avant de relancer l’import du classeur.";

type CatalogueArticle = {
  id: string; reference: string | null; designation: string; unit_price_cents: number; unit: string | null; is_active: boolean;
};
/** Which article speaks for a workbook code several hold: an active one first, then the one whose reference it is. */
type RankedArticle = CatalogueArticle & { rank: number; matchedBy: MatchedBy };
type SupplyType = { id: string; code: string; name: string };
type LaborRole = { id: string; name: string };
type Difference = NonNullable<Report["catalogue_differences"]>[number];
type Match = NonNullable<Report["catalogue_matches"]>[number];
type MatchedBy = "reference" | "imported_code";

type Plan = {
  read: CostingWorkbookReadResult; drafts: PlannedDraft[]; supplyTypes: SupplyType[]; differences: Difference[]; matches: Match[];
  /** The reading's issues and those of the plan (a « Type MO » that names no single role), in sheet order. */
  issues: CostingWorkbookIssue[];
};

type Company = {
  /** By compared workbook code (workbookCodesOfProduct); the first article read when several rank the same. */
  articles: ReadonlyMap<string, CatalogueArticle & { matchedBy: MatchedBy }>;
  supplyTypes: SupplyType[];
  /** The member's active labour roles in the company, read only when a new article names a « Type MO ». */
  laborRoles: LaborRole[];
};

const UNKNOWN_SUPPLY_TYPE = "Une famille choisie n’existe plus dans l’entreprise. Actualisez l’aperçu, puis choisissez-la à nouveau.";

/** `layout`: the shape the screen read from the file. « costing » makes « Type_ligne » required; « list » or none changes nothing. */
export function readCostingWorkbookImportSheet(
  rows: CostingWorkbookImportInput["rows"],
  layout?: CostingWorkbookImportInput["layout"],
): CostingWorkbookReadResult {
  try {
    return readCostingWorkbookRows(rows, { costingShape: layout === "costing" });
  } catch (error) {
    if (error instanceof CostingWorkbookFormatError) {
      throw unprocessableEntity(error.message, undefined, COSTING_WORKBOOK_FORMAT);
    }
    throw error;
  }
}

/** Articles the workbook can name: by their reference, or by the code they were imported under. */
export const WORKBOOK_NAMED_PRODUCTS = "reference.not.is.null,workbook_source_reference.not.is.null";

/**
 * The workbook codes a catalogue article answers to, as the reader compares them: its reference, then the code
 * it was imported under (workbook_source_reference) when the office changed its reference since. Both imports
 * of the workbook (drafts, supplier references) look an article up with these.
 */
export function workbookCodesOfProduct(
  product: { reference: string | null; workbook_source_reference: string | null },
  layout: CostingWorkbookLayout,
): string[] {
  const codes = [product.reference, product.workbook_source_reference]
    .map((code) => (code ? workbookReferenceKey(code, layout) : "")).filter(Boolean);
  return [...new Set(codes)];
}

/**
 * `layout` is the sheet's: it says how its references and the catalogue's are compared. `laborTypes`: some article
 * names a « Type MO »; the member's roles are then read, as the ouvrage editor and the kits import read them.
 */
async function readCompany(
  { supabase, tenantId, userId }: AuthenticatedTenantContext, layout: CostingWorkbookLayout, laborTypes: boolean,
): Promise<Company> {
  const [products, supplyTypes, laborRoles] = await Promise.all([
    readAllRows(() => supabase.from("products")
      .select("id, reference, workbook_source_reference, designation, unit_price_cents, unit, is_active", { count: "exact" })
      .eq("tenant_id", tenantId).or(WORKBOOK_NAMED_PRODUCTS), { concurrency: 4 }),
    readAllRows(() => supabase.from("supply_types").select("id, code, name", { count: "exact" }).eq("tenant_id", tenantId)),
    laborTypes
      ? readAllRows(() => supabase.from("labor_roles").select("id, name, position", { count: "exact" })
        .eq("tenant_id", tenantId).eq("user_id", userId).eq("is_active", true))
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (products.error) throw mapSupabaseError(products.error, "Impossible de lire les articles du catalogue.");
  if (supplyTypes.error) throw mapSupabaseError(supplyTypes.error, "Impossible de lire les familles.");
  if (laborRoles.error) throw mapSupabaseError(laborRoles.error, "Impossible de lire les rôles de main-d’œuvre.");
  const articles = new Map<string, RankedArticle>();
  for (const product of products.data ?? []) {
    const own = product.reference ? workbookReferenceKey(product.reference, layout) : "";
    for (const key of workbookCodesOfProduct(product, layout)) {
      // An active article speaks for a code before an archived twin; then the article whose reference it is
      // before one that was only imported under it.
      const rank = (product.is_active ? 2 : 0) + (key === own ? 1 : 0);
      const known = articles.get(key);
      if (!known || known.rank < rank) {
        articles.set(key, {
          id: product.id, reference: product.reference, designation: product.designation,
          unit_price_cents: product.unit_price_cents, unit: product.unit, is_active: product.is_active, rank,
          matchedBy: key === own ? "reference" : "imported_code",
        });
      }
    }
  }
  return {
    articles,
    supplyTypes: [...(supplyTypes.data ?? [])].sort((left, right) => left.name.localeCompare(right.name, "fr")),
    laborRoles: [...(laborRoles.data ?? [])].sort((left, right) => left.position - right.position)
      .map(({ id, name }) => ({ id, name })),
  };
}

const unitKey = (unit: string | null) => (unit ?? "").trim().toLocaleLowerCase("fr-FR");

function planImport(
  read: CostingWorkbookReadResult,
  company: Company,
  { supply_types: chosen, supply_type_families: families = [], supply_type_rows: chosenRows = [] }: Pick<CostingWorkbookArticlesInput, "supply_types" | "supply_type_families" | "supply_type_rows">,
): Plan {
  const known = new Set(company.supplyTypes.map((supplyType) => supplyType.id));
  if ([...Object.values(chosen ?? {}), ...families.map((choice) => choice.supply_type_id), ...chosenRows.map((choice) => choice.supply_type_id)].some((id) => !known.has(id))) {
    throw unprocessableEntity(UNKNOWN_SUPPLY_TYPE, undefined, COSTING_WORKBOOK_SUPPLY_TYPE_UNKNOWN);
  }
  const ofFamily = new Map(families.map((choice) => [choice.family_code, choice.supply_type_id]));
  const ofRow = new Map(chosenRows.map((choice) => [choice.row, choice.supply_type_id]));
  const ownByCode = new Map(company.supplyTypes.map((supplyType) => [supplyType.code, supplyType.id]));
  const drafts: PlannedDraft[] = [];
  const differences: Difference[] = [];
  const matches: Match[] = [];
  const laborIssues: CostingWorkbookIssue[] = [];
  const roleOfType = new Map<string, string | null>();
  for (const article of read.articles) {
    const existing = company.articles.get(workbookReferenceKey(article.reference, read.layout));
    if (!existing) {
      // A list's article has no code proposed by the reader: only the office's own choices give it a family.
      const kind = article.supply_type_code;
      let laborRoleId: string | null = null;
      if (article.labor_type) {
        const key = article.labor_type.toLocaleLowerCase("fr-FR");
        if (!roleOfType.has(key)) roleOfType.set(key, matchWorkbookLaborRole(article.labor_type, company.laborRoles)?.id ?? null);
        laborRoleId = roleOfType.get(key) ?? null;
        if (!laborRoleId) {
          laborIssues.push({
            row: article.row, reference: article.reference,
            message: `Type MO « ${article.labor_type} » ne désigne pas un seul de vos rôles de main-d’œuvre : article importé sans rôle.`,
          });
        }
      }
      drafts.push({
        article,
        supplyTypeId: ofRow.get(article.row)
          ?? (article.family_code ? ofFamily.get(article.family_code) : undefined)
          ?? (kind ? chosen?.[kind] ?? ownByCode.get(kind) : undefined) ?? null,
        laborRoleId,
      });
      continue;
    }
    // A row recognised by the code an article was imported under, not by its reference: the office gave that
    // article another reference since. Only these are listed (a re-run of the whole workbook matches thousands of
    // rows by their reference, which the counts already say).
    if (existing.matchedBy === "imported_code") {
      matches.push({
        row: article.row, product_id: existing.id, matched_by: "imported_code",
        reference: existing.reference, designation: existing.designation,
      });
    }
    // An empty workbook price says nothing about the catalogue's; a defaulted unit neither, nor one read in the
    // designation: the row gives no unit, and a guess never stands against the article's own.
    const priceDiffers = article.unit_price_cents > 0 && article.unit_price_cents !== existing.unit_price_cents;
    const unitDiffers = !unitDeduced(article) && unitKey(article.unit) !== unitKey(existing.unit);
    if (priceDiffers || unitDiffers) {
      differences.push({
        row: article.row, product_id: existing.id, unit_price_cents: existing.unit_price_cents, unit: existing.unit,
        is_active: existing.is_active,
      });
    }
  }
  // In sheet order; a row's reading issues before its labour role's (a stable sort).
  const issues = [...read.issues, ...laborIssues].sort((left, right) => left.row - right.row);
  return { read, drafts, supplyTypes: company.supplyTypes, differences, matches, issues };
}

function reportOf(plan: Plan, confirmed: boolean, drafts: readonly PlannedDraft[], batchId: string | null = null): Report {
  return {
    confirmed,
    ...(confirmed ? { import_batch_id: drafts.length > 0 ? batchId : null } : {}),
    articles: plan.read.articles.length,
    new_articles: drafts.length,
    ...(!confirmed ? {
      proposed_articles: drafts.map(({ article, supplyTypeId }) => ({
        row: article.row,
        without_supply_type: supplyTypeId === null,
      })),
      supply_types: plan.supplyTypes,
      catalogue_differences: plan.differences,
      catalogue_matches: plan.matches,
    } : {}),
    already_in_catalogue: plan.read.articles.length - plan.drafts.length,
    without_supply_type: drafts.filter((draft) => draft.supplyTypeId === null).length,
    supplier_references_not_imported: drafts.reduce((sum, draft) => sum + draft.article.supplier_references.length, 0),
    issues: plan.issues.slice(0, COSTING_WORKBOOK_REPORTED_ISSUES),
    issue_count: plan.issues.length,
    sections: plan.read.sections,
  };
}

function productRow({ article, supplyTypeId, laborRoleId }: PlannedDraft, tenantId: string, batchId: string): ProductInsert {
  return {
    tenant_id: tenantId,
    import_batch_id: batchId,
    reference: article.reference,
    // The workbook's own code: the article stays recognised when its reference changes.
    workbook_source_reference: article.reference,
    designation: article.designation,
    product_type: article.product_type,
    material: article.material,
    grade: article.grade,
    dimensions: article.dimensions,
    standard: article.standard,
    unit: article.unit,
    unit_price_cents: article.unit_price_cents,
    reliability_score: article.reliability_score,
    supply_type_id: supplyTypeId,
    labor_hours_per_unit: article.labor_hours_per_unit,
    labor_role_id: laborRoleId,
    default_k_fo: article.k_fo,
    default_k_mo: article.k_mo,
    catalogue_status: "draft",
    is_active: true,
  };
}

/**
 * Not one transaction (Supabase REST): drafts are written in chunks of WRITE_CHUNK, one statement each. A refused
 * chunk writes nothing and stops the import; the chunks before it stand, and the error says how many drafts they
 * created. Running the same workbook again completes the rest, since it skips what exists.
 *
 * Every draft carries the import it comes from (TI-711): the office validates the drafts of an import together,
 * or undoes the import while its drafts are untouched.
 */
async function writeDrafts(
  { supabase, tenantId }: AuthenticatedTenantContext,
  plan: Plan,
  drafts: readonly PlannedDraft[],
  sourceName: string | undefined,
): Promise<Report> {
  const created: PlannedDraft[] = [];
  if (drafts.length === 0) return reportOf(plan, true, created);

  const batch = await supabase.rpc("start_workbook_article_import", { p_tenant_id: tenantId, p_source_name: sourceName ?? null });
  if (batch.error?.code === "42501") {
    throw forbidden(`L’import n’a pas pu être ouvert dans l’entreprise prévue. ${IMPORT_TENANT_REFUSAL}`);
  }
  if (batch.error || !batch.data) throw mapSupabaseError(batch.error ?? { code: "XX000", message: IMPORT_NOT_STARTED }, IMPORT_NOT_STARTED);
  const batchId = batch.data;

  const stopped = (error: SupabaseErrorLike) => {
    let batchFailure: string | null = null;
    if (error.code === "23514" && error.message === "PRODUCT_IMPORT_BATCH_INVALID") {
      batchFailure = IMPORT_UNDO_STARTED;
    } else if (error.code === "23503" && error.message.includes('"products_import_batch_fkey"')) {
      batchFailure = `L’import s’est arrêté car le lot et les articles ne sont pas rattachés à la même entreprise. ${IMPORT_TENANT_REFUSAL}`;
    } else if (error.code === "23503" && error.message.includes('"products_labor_role_tenant_fkey"')) {
      // A labour role read for the plan was deleted before its chunk was written.
      batchFailure = "L’import s’est arrêté car un rôle de main-d’œuvre a changé entre-temps. Relancez l’import.";
    } else if (error.code === "42501" && error.message === "Tenant access denied.") {
      batchFailure = `L’import s’est arrêté car l’entreprise prévue n’est plus accessible. ${IMPORT_TENANT_REFUSAL}`;
    }
    const mapped = batchFailure ? conflict(batchFailure) : error.code === "42501"
      ? forbidden(PRODUCT_WRITE_REFUSAL)
      // A reference of the chunk was added between the read and the write: the whole statement failed.
      : error.code === "23505" ? conflict(REFERENCE_ADDED_MEANWHILE) : mapSupabaseError(error, "Impossible de créer les articles du classeur.");
    if (created.length === 0) return mapped;
    const count = (value: number) => value.toLocaleString("fr-FR");
    const details: CostingWorkbookImportIncompleteDetails = { report: reportOf(plan, true, created, batchId) };
    return new ApiError({
      status: mapped.status,
      code: COSTING_WORKBOOK_IMPORT_INCOMPLETE,
      message: batchFailure ?? (`L’import s’est arrêté : ${count(created.length)} brouillons créés sur ${count(drafts.length)}. `
        + "Relancez l’import du même classeur : il ne crée que les articles qui manquent encore au catalogue."),
      details,
    });
  };

  for (let start = 0; start < drafts.length; start += WRITE_CHUNK) {
    const chunk = drafts.slice(start, start + WRITE_CHUNK);
    const { error } = await supabase.from("products").insert(chunk.map((draft) => productRow(draft, tenantId, batchId)));
    if (error) throw stopped(error);
    created.push(...chunk);
  }
  return reportOf(plan, true, created, batchId);
}

export async function importCostingWorkbook(input: CostingWorkbookArticlesInput): Promise<Report> {
  const context = await getAuthenticatedTenantContext();
  if (!canAddToCatalogue(context.tenantRole)) throw forbidden(PRODUCT_WRITE_REFUSAL);

  // A confirmation is written in the company it was previewed in. A selection must name it; the whole import
  // names it too, except from a page opened before it did.
  if (input.confirm && (input.selected_rows || input.expected_tenant_id) && context.tenantId !== input.expected_tenant_id) {
    throw conflict("L’entreprise active a changé depuis l’aperçu. Actualisez le classeur avant de confirmer.");
  }

  // The sheet first: a sheet of another shape is refused without reading the catalogue.
  const read = readCostingWorkbookImportSheet(input.rows, input.layout);
  const plan = planImport(read, await readCompany(context, read.layout, read.articles.some((article) => article.labor_type)), input);
  if (!input.confirm) return { ...reportOf(plan, false, plan.drafts), review_tenant_id: context.tenantId };
  const selected = input.selected_rows ? new Set(input.selected_rows) : null;
  const drafts = selected ? plan.drafts.filter(({ article }) => selected.has(article.row)) : plan.drafts;
  if (selected && drafts.length !== selected.size) {
    throw conflict("La sélection a changé depuis l’aperçu. Actualisez le classeur avant de confirmer.");
  }
  return writeDrafts(context, plan, drafts, input.source_name);
}
