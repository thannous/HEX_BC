import {
  badRequest,
  conflict,
  forbidden,
  mapSupabaseError,
  notFound,
  unprocessableEntity,
} from "@/lib/http/api-response";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import type { Database } from "@/types/database";

import { getCatalogueWriterClient } from "./access-server";
import { workbookReferenceKey } from "./costing-workbook";
import {
  CATALOGUE_IMPORT_UNDO_IN_PROGRESS, CATALOGUE_IMPORT_UNDO_IN_PROGRESS_MESSAGE, namedImportUndoInProgressMessage,
} from "./import-review-feedback";
import type { CreateProductInput, UpdateProductInput } from "./directory-schemas";
import {
  productReferenceTaken, proposeStoredProductReference, readProductReferenceNaming,
} from "./product-reference-naming-server";
import {
  PRODUCT_UNIT_HAS_PACKAGINGS,
  PRODUCT_UNIT_HAS_PACKAGINGS_MESSAGE,
  isProductUnitHeldByPackagings,
} from "./packagings";
import {
  PRODUCT_SUPPLY_TYPE_INVALID,
  PRODUCT_VALIDATION_INCOMPLETE,
  productValidationFieldsFromDetail,
  productValidationMessage,
} from "./product-validation";

type ProductInsert = Database["public"]["Tables"]["products"]["Insert"];
type ProductUpdate = Database["public"]["Tables"]["products"]["Update"];

export function compactRecord<T extends Record<string, unknown>>(payload: T): T {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined) continue;
    next[key] = value;
  }
  return next as T;
}

export const PRODUCT_WRITE_REFUSAL =
  "L'ajout et la modification d'articles sont réservés aux administrateurs et aux ingénieurs.";
export const SHARED_PRODUCT_REFUSAL =
  "Cet article fait partie de la base commune : vous modifiez seulement les articles que vous avez ajoutés. Un administrateur peut ouvrir la base commune aux ingénieurs.";

/**
 * TI-689: admins write every item; engineers add some and change the ones they added, or all of them when their
 * admin opened the shared base (RLS: "Catalogue editors can insert/update products"). A reference price still
 * changes only through its validation, an admin act.
 */
function getWriterClient() {
  return getCatalogueWriterClient(PRODUCT_WRITE_REFUSAL);
}

/** Refusal of the trigger protect_product_catalogue_validation (TI-689): a draft is validated by an admin. */
const PRODUCT_VALIDATION_ADMIN_ONLY = "PRODUCT_VALIDATION_ADMIN_ONLY";

/** A reference already held by another item of the tenant (unique index, case-insensitive). */
export const PRODUCT_REFERENCE_TAKEN =
  "Cette référence interne existe déjà. Choisissez une autre référence ou laissez le champ vide.";

export const WORKBOOK_SOURCE_REFERENCE_ADMIN_ONLY =
  "Seul un administrateur peut faire oublier le code d’import d’un article.";
export const WORKBOOK_SOURCE_REFERENCE_IS_REFERENCE =
  "Ce code est aussi la référence de l’article : l’oublier ne changerait rien.";

export const PRODUCT_REFERENCE_LOCKED = "PRODUCT_REFERENCE_LOCKED";
const PRODUCT_REFERENCE_LOCKED_MESSAGE =
  "La référence d’un article est figée après sa création : devis, demandes et commandes s’y rattachent. Un administrateur peut la corriger.";

/** Refusals of the triggers that guard an item's catalogue status, as sentences. */
export function catalogueStatusError(error: { message: string; details?: string | null }) {
  if (error.message.includes(PRODUCT_VALIDATION_INCOMPLETE)) {
    const missing = productValidationFieldsFromDetail(error.details);
    return unprocessableEntity(
      productValidationMessage(missing),
      { missing },
      PRODUCT_VALIDATION_INCOMPLETE,
    );
  }
  if (error.message.includes(PRODUCT_VALIDATION_ADMIN_ONLY)) {
    return forbidden("La validation d’un article en brouillon est réservée aux administrateurs.");
  }
  if (error.message.includes(PRODUCT_SUPPLY_TYPE_INVALID)) {
    return badRequest("Cette famille n’existe pas dans votre référentiel.");
  }
  // The composite foreign key (labor_role_id, tenant_id): a role of another company, or one deleted meanwhile.
  if (error.message.includes("products_labor_role_tenant_fkey")) {
    return badRequest("Ce rôle de main-d’œuvre n’existe pas dans votre entreprise.");
  }
  // The database refuses a draft of an import whose undo has started and not ended, whatever the path (TI-711).
  if (error.message.includes(CATALOGUE_IMPORT_UNDO_IN_PROGRESS)) {
    return conflict(CATALOGUE_IMPORT_UNDO_IN_PROGRESS_MESSAGE, undefined, CATALOGUE_IMPORT_UNDO_IN_PROGRESS);
  }
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The database's refusal of a draft whose import is being undone names that import in its detail (TI-711): the
 * 409 then says which import, read in the active company. Without it (an unreadable or missing import), the
 * sentence of catalogueStatusError.
 */
export async function importUndoRefusal(
  { supabase, tenantId }: Pick<AuthenticatedTenantContext, "supabase" | "tenantId">,
  error: { message: string; details?: string | null },
) {
  if (!error.message.includes(CATALOGUE_IMPORT_UNDO_IN_PROGRESS)) return null;
  const batchId = error.details?.trim() ?? "";
  if (UUID.test(batchId)) {
    try {
      const { data } = await supabase.from("catalogue_import_batches").select("id, source_name, created_at")
        .eq("tenant_id", tenantId).eq("id", batchId).maybeSingle();
      if (data) {
        return conflict(namedImportUndoInProgressMessage(data), { import_batch_id: data.id }, CATALOGUE_IMPORT_UNDO_IN_PROGRESS);
      }
    } catch {
      // The generic sentence below.
    }
  }
  return conflict(CATALOGUE_IMPORT_UNDO_IN_PROGRESS_MESSAGE, undefined, CATALOGUE_IMPORT_UNDO_IN_PROGRESS);
}

export async function createProduct(input: CreateProductInput) {
  const { supabase, tenantId } = await getWriterClient();
  // A typed reference is kept as typed. A blank one takes the company's format when its administrator saved
  // one and the article states what the format needs; otherwise the database assigns the automatic number.
  const proposed = input.reference ? null : await proposeStoredProductReference(supabase, tenantId, input);
  const payload = compactRecord<ProductInsert>({
    reference: proposed ?? input.reference,
    designation: input.designation,
    product_type: input.product_type,
    material: input.material,
    grade: input.grade,
    dimensions: input.dimensions,
    standard: input.standard,
    unit: input.unit,
    unit_price_cents: input.unit_price_cents,
    is_active: input.is_active,
    supply_type_id: input.supply_type_id,
    labor_hours_per_unit: input.labor_hours_per_unit,
    labor_role_id: input.labor_role_id,
    default_k_fo: input.default_k_fo,
    default_k_mo: input.default_k_mo,
    catalogue_status: input.catalogue_status,
  });

  const { data, error } = await supabase
    .from("products")
    .insert(payload)
    .select("*")
    .single();

  if (error) {
    if (error.code === "23505") {
      throw await productReferenceTaken(supabase, tenantId, proposed ?? input.reference, PRODUCT_REFERENCE_TAKEN);
    }
    throw catalogueStatusError(error) ?? mapSupabaseError(error, "Impossible de créer le produit.");
  }

  return { item: data };
}

export async function suggestProductReference() {
  const { supabase, tenantId } = await getWriterClient();
  // A suggestion is provisional: when the naming cannot be read, the number alone is proposed.
  const [{ data, error }, naming] = await Promise.all([
    supabase.rpc("suggest_product_reference"),
    readProductReferenceNaming(supabase, tenantId).catch(() => null),
  ]);
  if (error) {
    throw mapSupabaseError(error, "Impossible de proposer une référence interne.");
  }
  if (typeof data !== "string" || !data.trim()) {
    throw badRequest("Aucune référence interne n’a pu être proposée.");
  }
  // The form builds the proposal of the company's format from what is typed; the number stays the fallback.
  return { reference: data, ...(naming?.saved && naming.naming.enabled ? { naming: naming.naming } : {}) };
}

export async function updateProduct(input: UpdateProductInput) {
  const writer = await getWriterClient();
  const { supabase, tenantId } = writer;
  // Every read and write names the active company: the policies let a member of several companies write an
  // article of another one where they hold a write role, while the role checked here is the active company's.
  const payload = compactRecord<ProductUpdate>({ ...input.item });

  if (Object.keys(payload).length === 0) {
    throw badRequest("Aucun champ de mise à jour fourni.");
  }

  // The workbook code an article was imported under makes every later import of that code fall on it. Only an
  // administrator forgets it, and only forgets it: the schema accepts nothing but null.
  if ("workbook_source_reference" in payload && !writer.isTenantAdmin) {
    throw forbidden(WORKBOOK_SOURCE_REFERENCE_ADMIN_ONLY);
  }

  // A reference identifies the article wherever it was used: once given it does not change with the rest of
  // the sheet. An administrator corrects a mistake. For anyone else an unchanged reference is not written again,
  // so a sheet saved late cannot undo a correction; a reference is given only to an article that still has none.
  let withoutReference: { held: string | null } | null = null;
  if (typeof payload.reference === "string" && !writer.isTenantAdmin) {
    const { data: current, error: readError } = await supabase
      .from("products").select("id, reference").eq("id", input.id).eq("tenant_id", tenantId).maybeSingle();
    if (readError) throw mapSupabaseError(readError, "Impossible de lire la référence de l’article.");
    // An article the caller does not read is not written either.
    if (!current) throw notFound("Produit introuvable.");
    const held = current.reference?.trim();
    if (held) {
      if (held !== payload.reference.trim()) {
        throw forbidden(PRODUCT_REFERENCE_LOCKED_MESSAGE, undefined, PRODUCT_REFERENCE_LOCKED);
      }
      delete payload.reference;
      if (Object.keys(payload).length === 0) throw badRequest("Aucun champ de mise à jour fourni.");
    } else {
      withoutReference = { held: current.reference };
    }
  }

  // An article imported from the costing workbook is recognised by the workbook's own code. The import keeps it
  // at creation; an article imported before that keeps here the reference it holds at its first change after
  // this code shipped: the workbook's code, unless the reference had already been changed before. Only an
  // administrator changes a reference an article holds, and a blank one changes nothing (the database keeps
  // the reference held).
  //
  // Forgetting the code changes something only when it is not the article's reference: every draft is created
  // with code = reference, and an article is matched by its reference anyway. Such a forget is refused, so that
  // the first-change rule above cannot write it back at the next rename either.
  const forgetting = "workbook_source_reference" in payload;
  if ((typeof payload.reference === "string" || forgetting) && writer.isTenantAdmin) {
    const { data: origin, error: originError } = await supabase.from("products")
      .select("id, reference, import_batch_id, workbook_source_reference").eq("id", input.id).eq("tenant_id", tenantId)
      .maybeSingle();
    if (originError) throw mapSupabaseError(originError, "Impossible de lire la référence de l’article.");
    if (forgetting) {
      if (!origin) throw notFound("Produit introuvable.");
      // The reference the article holds after this update: a blank one keeps the reference held.
      const reference = typeof payload.reference === "string" && payload.reference.trim() ? payload.reference : origin.reference;
      const code = origin.workbook_source_reference;
      // Case and spaces aside only: a list's importer reads « DB_<sheet>__A-12 » as another code than « A-12 », so
      // only that comparison never refuses a forget that would change something.
      if (code && reference && workbookReferenceKey(code, "list") === workbookReferenceKey(reference, "list")) {
        throw conflict(WORKBOOK_SOURCE_REFERENCE_IS_REFERENCE);
      }
    }
    const held = origin?.reference?.trim();
    if (
      typeof payload.reference === "string"
      && held && origin?.import_batch_id && !origin.workbook_source_reference && !forgetting
      && workbookReferenceKey(held) !== workbookReferenceKey(payload.reference)
    ) {
      payload.workbook_source_reference = held;
    }
  }

  const update = supabase.from("products").update(payload).eq("id", input.id).eq("tenant_id", tenantId);
  const guarded = !withoutReference ? update
    : withoutReference.held === null ? update.is("reference", null) : update.eq("reference", withoutReference.held);
  const { data, error } = await guarded.select("*").maybeSingle();

  if (error) {
    if (error.code === "23505") {
      throw await productReferenceTaken(
        supabase, writer.tenantId, payload.reference, "Cette référence interne existe déjà. Choisissez une autre référence.",
      );
    }
    if (isProductUnitHeldByPackagings(error)) {
      throw conflict(PRODUCT_UNIT_HAS_PACKAGINGS_MESSAGE, undefined, PRODUCT_UNIT_HAS_PACKAGINGS);
    }
    if (error.message.includes("REFERENCE_PRICE_VALIDATION_REQUIRED")) {
      throw conflict("Le prix de référence doit être validé depuis « Examiner le prix ». Une référence validée ne peut pas changer d’unité sans nouvelle validation.");
    }
    throw (await importUndoRefusal(writer, error))
      ?? catalogueStatusError(error) ?? mapSupabaseError(error, "Impossible de mettre à jour le produit.");
  }

  if (!data && withoutReference) {
    // The article received a reference between the read and the write: the one typed here is not applied.
    const { data: now } = await supabase.from("products").select("id, reference").eq("id", input.id).eq("tenant_id", tenantId)
      .maybeSingle();
    if (now?.reference?.trim()) {
      throw conflict(
        "Cet article vient de recevoir une référence. Rechargez sa fiche avant de l’enregistrer.", undefined, PRODUCT_REFERENCE_LOCKED,
      );
    }
  }

  if (!data) {
    // A write filtered by RLS affects zero rows without raising: an item that still reads is one the engineer
    // may not change.
    if (!writer.isTenantAdmin) {
      const { data: readable } = await supabase.from("products").select("id").eq("id", input.id).eq("tenant_id", tenantId)
      .maybeSingle();
      if (readable) throw forbidden(SHARED_PRODUCT_REFUSAL);
    }
    throw notFound("Produit introuvable.");
  }

  return { item: data };
}
