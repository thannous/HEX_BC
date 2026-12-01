import { z } from "zod";

import type { PurchaseOrderPricePer } from "@/lib/purchase-orders/line-kinds";

import type { MaterialRequestUsualPackaging } from "./usual-packaging";

/**
 * Material requests ("demandes de matériel", TI-690): what a field technician asks the office for, on a
 * scrap of paper, in a text message or over the phone, rewritten by the office into clean lines.
 * A request always ends in a purchase; there is no stock. This module is the contract shared by the
 * server, the API and the screen: record shapes, accepted inputs, and nothing that touches the network.
 */

export const MATERIAL_REQUEST_DELIVERY_PLACES = ["site", "office", "counter"] as const;
export type MaterialRequestDeliveryPlace = (typeof MATERIAL_REQUEST_DELIVERY_PLACES)[number];
export const MATERIAL_REQUEST_DELIVERY_PLACE_LABELS: Record<MaterialRequestDeliveryPlace, string> = {
  site: "Chantier",
  office: "Bureau",
  counter: "Retrait au comptoir",
};

/** A line is cost for the request's affaire, or general overhead (PPE, small tooling). */
export const MATERIAL_REQUEST_IMPUTATIONS = ["project", "overhead"] as const;
export type MaterialRequestImputation = (typeof MATERIAL_REQUEST_IMPUTATIONS)[number];
export const MATERIAL_REQUEST_IMPUTATION_LABELS: Record<MaterialRequestImputation, string> = {
  project: "Affaire",
  overhead: "Frais généraux",
};

export const MATERIAL_REQUEST_LINE_STATUSES = ["draft", "validated"] as const;
export type MaterialRequestLineStatus = (typeof MATERIAL_REQUEST_LINE_STATUSES)[number];

export const MATERIAL_REQUEST_FILE_ROTATIONS = [0, 90, 180, 270] as const;

export type MaterialRequestFileRotation = (typeof MATERIAL_REQUEST_FILE_ROTATIONS)[number];

/**
 * How a line was linked to its catalogue article (delivery 3, « le rapprochement »): one of the proposals
 * (by reference, by a usual name the office taught, by closeness), chosen by hand, or created from the line.
 * Null exactly when the line has no article.
 */
/** A link or unlink refused because the line changed since it was read: nothing was written. */
export const MATERIAL_REQUEST_LINE_CHANGED = "MATERIAL_REQUEST_LINE_CHANGED";

export const MATERIAL_REQUEST_PRODUCT_MATCHES = ["reference", "alias", "ranked", "manual", "created"] as const;
export type MaterialRequestProductMatch = (typeof MATERIAL_REQUEST_PRODUCT_MATCHES)[number];

export const MATERIAL_REQUEST_WORKBOOK_MIME_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const MATERIAL_REQUEST_ANALYZABLE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;
export const MATERIAL_REQUEST_FILE_MIME_TYPES = [...MATERIAL_REQUEST_ANALYZABLE_MIME_TYPES, MATERIAL_REQUEST_WORKBOOK_MIME_TYPE] as const;
export const MATERIAL_REQUEST_FILE_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "pdf", "xlsx"] as const;
/**
 * What the original pickers offer: the stored types, plus HEIC, which the screen converts to JPEG
 * before sending (the server and the bucket only ever receive the stored types).
 */
export const MATERIAL_REQUEST_PICKER_ACCEPT = [
  ...MATERIAL_REQUEST_FILE_MIME_TYPES,
  ".pdf",
  ".xlsx",
  "image/heic",
  "image/heif",
  ".heic",
  ".heif",
].join(",");

export function isMaterialRequestPdf(file: Pick<MaterialRequestFile, "mime_type">): boolean {
  return file.mime_type === "application/pdf";
}

export function isMaterialRequestWorkbook(file: Pick<MaterialRequestFile, "mime_type">): boolean {
  return file.mime_type === MATERIAL_REQUEST_WORKBOOK_MIME_TYPE;
}

export const MATERIAL_REQUEST_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const MATERIAL_REQUEST_MAX_FILES = 12;
export const MATERIAL_REQUEST_MAX_LINES = 300;
export const MATERIAL_REQUEST_SOURCE_TEXT_MAX = 20_000;
export const MATERIAL_REQUESTS_BUCKET = "material-requests";

export type MaterialRequestTechnician = {
  id: string;
  name: string;
  /** The site the technician is on at the moment; prefills the affaire of a new request. */
  current_project_id: string | null;
  is_active: boolean;
};

export type MaterialRequest = {
  id: string;
  project_id: string;
  technician_id: string | null;
  requested_on: string;
  needed_on: string | null;
  delivery_place: MaterialRequestDeliveryPlace | null;
  is_urgent: boolean;
  /** Presumed for every line that names no material. Never taken for granted: see material_confirmed. */
  presumed_material: string | null;
  material_confirmed: boolean;
  /** A supplier or brand written at the top of the sheet: a strong hint, to be confirmed. */
  presumed_supplier_id: string | null;
  supplier_confirmed: boolean;
  /** The pasted message, kept verbatim beside the lines. */
  source_text: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
};

export type MaterialRequestFile = {
  id: string;
  request_id: string;
  /**
   * Null for an original of the request (image or PDF); the quote it answers otherwise (TI-691, a PDF or an image,
   * listed with the quote and never among the originals).
   */
  quote_id: string | null;
  file_name: string;
  mime_type: string;
  byte_size: number;
  /** Display rotation chosen by the operator; the stored bytes are never rewritten. */
  rotation: MaterialRequestFileRotation;
  created_at: string;
};

export type MaterialRequestLine = {
  id: string;
  request_id: string;
  position: number;
  /** The technician's own words for this line, kept beside the rewritten columns. */
  original_text: string | null;
  quantity: number | null;
  /** The figure was overwritten or is hard to read on the original: a human must confirm it. */
  quantity_doubtful: boolean;
  unit: string | null;
  /** DN for piping, the useful size otherwise (M10, Ø 125, 110 x 60 mm). */
  dimension: string | null;
  /** The article has no meaningful size: silences the missing-dimension alert. */
  no_dimension: boolean;
  product_type: string | null;
  material: string | null;
  /** Precision or standard (EPDM, PN16, DIN...). */
  material_precision: string | null;
  /** A reference written by the technician. */
  reference: string | null;
  supplier_id: string | null;
  /** Free marker of the zone on site ("trémie", "R+3"). */
  zone: string | null;
  imputation: MaterialRequestImputation;
  overhead_category: string | null;
  /** The operator has looked at the possible duplicate and keeps this line. */
  duplicate_acknowledged: boolean;
  status: MaterialRequestLineStatus;
  validated_at: string | null;
  /** The catalogue article the office linked; its wording then fills the line's columns. */
  product_id: string | null;
  product_match: MaterialRequestProductMatch | null;
  /**
   * TI-691: the price excluding tax, in cents, for `price_per` units, of the quote retained for the line
   * (`price_quote_id`); null (and price_per 1) until a quote is retained, and written by that retaining only.
   * Purchasing information: a validated line stays validated. Once priced, the line's supplier is the quote's, and
   * what it orders (article, type, dimension, material, precision, reference, unit, quantity) no longer changes; it is
   * not deleted alone. There is no way back in this delivery.
   */
  unit_price_ht_cents: number | null;
  price_per: PurchaseOrderPricePer;
  price_quote_id: string | null;
};

/** What the screen shows of a catalogue article beside a line. */
export type MaterialRequestArticleSummary = {
  id: string;
  reference: string | null;
  designation: string;
  product_type: string | null;
  material: string | null;
  dimensions: string | null;
  unit: string | null;
  catalogue_status: "draft" | "validated";
  /** Created from a request line: the catalogue shows « Nouveau » until it is validated. */
  created_from_material_request: boolean;
  supply_type_name: string | null;
  /**
   * TI-690: the article's usual sale packaging (« Barre » of 6 ml), null when it has none. Proposes to round a line in
   * its unit up to whole packagings and fills a template's {conditionnement}; see usual-packaging.ts.
   */
  usual_packaging: MaterialRequestUsualPackaging | null;
};

/** A proposal: nothing is linked until the office chooses it. */
export type MaterialRequestArticleCandidate = {
  article: MaterialRequestArticleSummary;
  /** 0 to 100, for ordering only. */
  score: number;
  via: "reference" | "alias" | "ranked";
  reasons: string[];
  warnings: string[];
};

/** Answer of a link (chosen or created): the line as it now reads, its article and the usual name learned. */
export type MaterialRequestLineArticleResult = {
  line: MaterialRequestLine;
  article: MaterialRequestArticleSummary;
  /** The line's former type words, now a usual name of the article; null when nothing new was learned. */
  alias_learned: string | null;
};

export type MaterialRequestSummary = MaterialRequest & {
  technician_name: string | null;
  line_count: number;
  validated_line_count: number;
  file_count: number;
};

/**
 * A request in the list of its affaire (TI-691): with the lines no standing purchase order holds yet, so that a line
 * left behind once the orders are made is seen from the list.
 */
export type MaterialRequestListItem = MaterialRequestSummary & {
  /** Null when the orders of the request could not be read for the list: nothing is said rather than a guess. */
  to_order_line_count: number | null;
  /** At least one line is in a purchase order that stands. */
  has_orders: boolean;
};

/**
 * Answer of a change to a request's header. The material is optional (owner decision of 2026-11-27):
 * changing, clearing or un-confirming the presumed material returns no line to draft, so
 * reopened_line_ids is empty. It stays in the answer for the clients that read it.
 */
export type MaterialRequestUpdateResult = {
  request: MaterialRequest;
  reopened_line_ids: string[];
};

export type MaterialRequestDetail = {
  request: MaterialRequest;
  technician: MaterialRequestTechnician | null;
  files: MaterialRequestFile[];
  lines: MaterialRequestLine[];
  /** Every article linked to a line of the request, by id. */
  articles: Record<string, MaterialRequestArticleSummary>;
};

/*
 * Two types per accepted input. `...Input` is what a caller passes (z.input): a key left out is left
 * untouched. `...Data` is what the server holds after `.parse()` (z.output): text is trimmed, blank is
 * null, and a text key that was left out is present and undefined.
 */

const uuid = z.string().uuid("Identifiant invalide.");
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date invalide (AAAA-MM-JJ).");

/** Blank becomes null; an omitted key stays omitted, so a partial update leaves the column alone. */
function optionalText(max: number) {
  return z
    .union([z.string().max(max, `${max} caractères au plus.`), z.null()])
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined;
      if (value === null) return null;
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    });
}

/** The largest quantity a line holds. */
export const MATERIAL_REQUEST_QUANTITY_MAX = 1_000_000;

const quantity = z
  .union([
    z
      .number()
      .positive("La quantité doit être supérieure à zéro.")
      .max(MATERIAL_REQUEST_QUANTITY_MAX, "Quantité trop grande.")
      .refine((value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-6, {
        message: "Trois décimales au plus.",
      }),
    z.null(),
  ])
  .optional();

const requestFields = {
  technician_id: z.union([uuid, z.null()]).optional(),
  requested_on: dateOnly.optional(),
  needed_on: z.union([dateOnly, z.null()]).optional(),
  delivery_place: z.union([z.enum(MATERIAL_REQUEST_DELIVERY_PLACES), z.null()]).optional(),
  is_urgent: z.boolean().optional(),
  presumed_material: optionalText(120),
  material_confirmed: z.boolean().optional(),
  presumed_supplier_id: z.union([uuid, z.null()]).optional(),
  supplier_confirmed: z.boolean().optional(),
  source_text: optionalText(MATERIAL_REQUEST_SOURCE_TEXT_MAX),
  note: optionalText(2000),
};

export const createMaterialRequestSchema = z.object(requestFields).strict();
export type CreateMaterialRequestInput = z.input<typeof createMaterialRequestSchema>;
export type CreateMaterialRequestData = z.output<typeof createMaterialRequestSchema>;

/**
 * A confirmation is about the value its author saw. Sent with the value (`presumed_material` and
 * `material_confirmed: true` together), the server confirms that value and no other. Sent alone, it
 * confirms what is stored, unless the caller says which value it has on screen with `expected_...`:
 * the server then confirms only if that is still the one stored, and answers 409
 * MATERIAL_REQUEST_PRESUMPTION_CHANGED otherwise. Both `expected_...` keys are optional.
 */
export const MATERIAL_REQUEST_PRESUMPTION_CHANGED = "MATERIAL_REQUEST_PRESUMPTION_CHANGED";

export const updateMaterialRequestSchema = z
  .object({
    ...requestFields,
    expected_presumed_material: z.string().trim().min(1, "Matière attendue requise.").max(120).optional(),
    expected_presumed_supplier_id: uuid.optional(),
  })
  .strict()
  // What the caller expects is a condition, not a change: alone, it updates nothing.
  .refine(
    (payload) => Object.entries(payload).some(([key, value]) => value !== undefined && !key.startsWith("expected_")),
    { message: "Aucun champ à mettre à jour." },
  )
  .refine(
    (payload) =>
      payload.expected_presumed_material === undefined
      || (payload.material_confirmed === true && payload.presumed_material === undefined),
    { message: "expected_presumed_material accompagne une confirmation seule de la matière.", path: ["expected_presumed_material"] },
  )
  .refine(
    (payload) =>
      payload.expected_presumed_supplier_id === undefined
      || (payload.supplier_confirmed === true && payload.presumed_supplier_id === undefined),
    { message: "expected_presumed_supplier_id accompagne une confirmation seule du fournisseur.", path: ["expected_presumed_supplier_id"] },
  );
export type UpdateMaterialRequestInput = z.input<typeof updateMaterialRequestSchema>;
export type UpdateMaterialRequestData = z.output<typeof updateMaterialRequestSchema>;

/** The longest original text of a line. */
export const MATERIAL_REQUEST_ORIGINAL_TEXT_MAX = 500;

const lineFields = {
  original_text: optionalText(MATERIAL_REQUEST_ORIGINAL_TEXT_MAX),
  quantity,
  quantity_doubtful: z.boolean().optional(),
  unit: optionalText(20),
  dimension: optionalText(80),
  no_dimension: z.boolean().optional(),
  product_type: optionalText(200),
  material: optionalText(120),
  material_precision: optionalText(120),
  reference: optionalText(120),
  supplier_id: z.union([uuid, z.null()]).optional(),
  zone: optionalText(80),
  imputation: z.enum(MATERIAL_REQUEST_IMPUTATIONS).optional(),
  overhead_category: optionalText(80),
  duplicate_acknowledged: z.boolean().optional(),
};

export const materialRequestLineInputSchema = z.object(lineFields).strict();
export type MaterialRequestLineInput = z.input<typeof materialRequestLineInputSchema>;
export type MaterialRequestLineData = z.output<typeof materialRequestLineInputSchema>;

export const createMaterialRequestLinesSchema = z
  .object({ lines: z.array(materialRequestLineInputSchema).min(1).max(MATERIAL_REQUEST_MAX_LINES) })
  .strict();

/**
 * Splits the message again (TI-691): every line of the request, as the screen shows them, gives way to the lines
 * read again. Only drafts that no quote holds are replaced; the server refuses otherwise and writes nothing.
 */
export const replaceMaterialRequestLinesSchema = z
  .object({
    replaced_ids: z
      .array(uuid)
      .min(1)
      .max(MATERIAL_REQUEST_MAX_LINES)
      .refine((ids) => new Set(ids).size === ids.length, { message: "Une ligne n’est nommée qu’une fois." }),
    lines: z.array(materialRequestLineInputSchema).min(1).max(MATERIAL_REQUEST_MAX_LINES),
  })
  .strict();
export type ReplaceMaterialRequestLinesInput = z.input<typeof replaceMaterialRequestLinesSchema>;
export type ReplaceMaterialRequestLinesData = z.output<typeof replaceMaterialRequestLinesSchema>;
/** 409: the request's lines are no longer those the screen named. */
export const MATERIAL_REQUEST_LINES_CHANGED = "MATERIAL_REQUEST_LINES_CHANGED";
/** 409: a line to replace is validated, priced by a retained quote or asked in a quote. */
export const MATERIAL_REQUEST_LINES_KEPT = "MATERIAL_REQUEST_LINES_KEPT";

const seenText = z.union([z.string().max(500), z.null()]);

const duplicateIdentitySchema = z.object({
  product_type: seenText,
  dimension: seenText,
  material: seenText,
  zone: seenText,
  imputation: z.enum(MATERIAL_REQUEST_IMPUTATIONS),
}).strict();
export type MaterialRequestDuplicateIdentity = z.output<typeof duplicateIdentitySchema>;

export function duplicateIdentityOf(line: MaterialRequestDuplicateIdentity): MaterialRequestDuplicateIdentity {
  const { product_type, dimension, material, zone, imputation } = line;
  return { product_type, dimension, material, zone, imputation };
}

export const updateMaterialRequestLineSchema = materialRequestLineInputSchema
  .extend({ expected_duplicate: duplicateIdentitySchema.optional() })
  .refine(
    (payload) => Object.entries(payload).some(([key, value]) => key !== "expected_duplicate" && value !== undefined),
    { message: "Aucun champ à mettre à jour." },
  )
  .refine((payload) => payload.expected_duplicate === undefined || payload.duplicate_acknowledged === true, {
    message: "La description attendue accompagne l’acquittement du doublon.", path: ["expected_duplicate"],
  });
export type UpdateMaterialRequestLineInput = z.input<typeof updateMaterialRequestLineSchema>;
export type UpdateMaterialRequestLineData = z.output<typeof updateMaterialRequestLineSchema>;

/** What may be applied to a selection at once: often one material or one zone holds for a whole sheet. */
export const bulkUpdateMaterialRequestLinesSchema = z
  .object({
    ids: z.array(uuid).min(1).max(MATERIAL_REQUEST_MAX_LINES),
    patch: z
      .object({
        material: lineFields.material,
        material_precision: lineFields.material_precision,
        unit: lineFields.unit,
        supplier_id: lineFields.supplier_id,
        zone: lineFields.zone,
        imputation: lineFields.imputation,
        overhead_category: lineFields.overhead_category,
      })
      .strict()
      .refine((payload) => Object.values(payload).some((value) => value !== undefined), {
        message: "Aucun champ à appliquer.",
      }),
  })
  .strict();
export type BulkUpdateMaterialRequestLinesInput = z.input<typeof bulkUpdateMaterialRequestLinesSchema>;
export type BulkUpdateMaterialRequestLinesData = z.output<typeof bulkUpdateMaterialRequestLinesSchema>;

export const materialRequestLineIdsSchema = z
  .object({ ids: z.array(uuid).min(1).max(MATERIAL_REQUEST_MAX_LINES) })
  .strict();

/**
 * The columns the matcher reads, as the office saw them when it chose the article. The server links only
 * if the line still says this (409 MATERIAL_REQUEST_LINE_CHANGED otherwise): a proposal chosen on a line
 * another session has corrected since must not overwrite the correction. Optional for other callers; the
 * screen always sends it.
 */
export const materialRequestLineSeenSchema = z
  .object({
    reference: seenText,
    product_type: seenText,
    material: seenText,
    material_precision: seenText,
    dimension: seenText,
    unit: seenText,
    imputation: z.enum(MATERIAL_REQUEST_IMPUTATIONS),
  })
  .strict();
export type MaterialRequestLineSeen = z.output<typeof materialRequestLineSeenSchema>;

/**
 * Whether the link teaches the line's type words to the article as a usual name, for the whole tenant (TI-691):
 * only when the office checks it at the link. Absent means no, as for the bulk link.
 */
const learnAlias = z.boolean().optional();

export const linkMaterialRequestLineArticleSchema = z
  .object({
    product_id: uuid,
    via: z.enum(["reference", "alias", "ranked", "manual"]),
    expected_line: materialRequestLineSeenSchema.optional(),
    learn_alias: learnAlias,
  })
  .strict();
export type LinkMaterialRequestLineArticleInput = z.input<typeof linkMaterialRequestLineArticleSchema>;
export type LinkMaterialRequestLineArticleData = z.output<typeof linkMaterialRequestLineArticleSchema>;

function requiredText(max: number, message: string) {
  return z.string().trim().min(1, message).max(max, `${max} caractères au plus.`);
}

/**
 * Creates the article a line names and links it. The article is a draft of the catalogue, marked as
 * created from a request; its designation defaults to type, material and size.
 */
export const createMaterialRequestLineArticleSchema = z
  .object({
    designation: requiredText(500, "La désignation ne peut pas être vide.").optional(),
    product_type: requiredText(200, "Le type est requis."),
    material: requiredText(120, "La matière est requise."),
    dimensions: optionalText(120),
    unit: requiredText(20, "L’unité est requise."),
    supply_type_id: uuid,
    reference: optionalText(255),
    learn_alias: learnAlias,
  })
  .strict();
export type CreateMaterialRequestLineArticleInput = z.input<typeof createMaterialRequestLineArticleSchema>;
export type CreateMaterialRequestLineArticleData = z.output<typeof createMaterialRequestLineArticleSchema>;

/** A search by hand for one line: these words replace the line's type words, size and material stay. */
export const materialRequestLineCandidatesQuerySchema = z
  .object({ q: z.string().trim().min(1, "Recherche vide.").max(200, "200 caractères au plus.").optional() })
  .strict();

export const updateMaterialRequestFileSchema = z
  .object({ rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]) })
  .strict();

/**
 * Originals go from the browser straight to storage: the application never carries the bytes (a request
 * body is capped well below one phone photo by the proxy and by the host).
 *  1. prepare: the server checks what is declared, records the rows (not visible yet) and answers one
 *     signed upload per file;
 *  2. the browser sends each file with `uploadToSignedUrl(path, token, file)` on MATERIAL_REQUESTS_BUCKET;
 *  3. complete: the server checks what was really stored and only then makes the files visible.
 */
export const prepareMaterialRequestFilesSchema = z
  .object({
    /**
     * TI-691: the files answer this quote of the request (requested or received): a PDF or images, at most
     * MATERIAL_REQUEST_QUOTE_MAX_FILES per quote (quote-contracts.ts). Left out: originals of the request, images only.
     */
    quote_id: uuid.optional(),
    files: z
      .array(
        z
          .object({
            name: z.string().min(1, "Nom de fichier requis.").max(255, "255 caractères au plus."),
            mime_type: z.string().max(120),
            byte_size: z.number().int().positive("Le fichier est vide."),
          })
          .strict(),
      )
      .min(1)
      .max(MATERIAL_REQUEST_MAX_FILES),
  })
  .strict();
export type PrepareMaterialRequestFilesInput = z.input<typeof prepareMaterialRequestFilesSchema>;

export type MaterialRequestFileUploads = {
  uploads: Array<{
    file: Pick<MaterialRequestFile, "id" | "file_name" | "mime_type" | "byte_size">;
    /** Object path in MATERIAL_REQUESTS_BUCKET, to pass to `uploadToSignedUrl` with the token. */
    path: string;
    token: string;
  }>;
};

export const completeMaterialRequestFilesSchema = z
  .object({ ids: z.array(uuid).min(1).max(MATERIAL_REQUEST_MAX_FILES) })
  .strict();
export type CompleteMaterialRequestFilesInput = z.input<typeof completeMaterialRequestFilesSchema>;

/** Error code of `complete` when what was stored is not what was declared: the whole batch is discarded. */
export const MATERIAL_REQUEST_FILE_REJECTED = "MATERIAL_REQUEST_FILE_REJECTED";
export const MATERIAL_REQUEST_FILE_REJECTION_REASONS = ["missing", "size", "type"] as const;
export type MaterialRequestFileRejection = {
  id: string;
  /** missing: no bytes were stored; size: not the declared size; type: not the declared type (image or PDF). */
  reason: (typeof MATERIAL_REQUEST_FILE_REJECTION_REASONS)[number];
};

const technicianName = z
  .string()
  .trim()
  .min(1, "Le nom du technicien est requis.")
  .max(120, "120 caractères au plus.");

export const createMaterialRequestTechnicianSchema = z
  .object({ name: technicianName, current_project_id: z.union([uuid, z.null()]).optional() })
  .strict();

export const updateMaterialRequestTechnicianSchema = z
  .object({
    name: technicianName.optional(),
    current_project_id: z.union([uuid, z.null()]).optional(),
    is_active: z.boolean().optional(),
  })
  .strict()
  .refine((payload) => Object.values(payload).some((value) => value !== undefined), {
    message: "Aucun champ à mettre à jour.",
  });
