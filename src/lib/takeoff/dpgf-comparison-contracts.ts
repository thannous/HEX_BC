import { z } from "zod";
import { dpgfRowRetainedQuantity } from "@/lib/takeoff/dpgf-quantity-policy";

import {
  TAKEOFF_COMPARE_MAX_THRESHOLD,
  TAKEOFF_COMPARE_MIN_THRESHOLD,
  TAKEOFF_DPGF_COMPARE_MAX_PAGE_SIZE,
  TAKEOFF_DPGF_QUANTITY_BATCH_SIZE,
  TAKEOFF_DPGF_REVIEW_PAGES,
} from "@/lib/takeoff/limits";

const uuid = z.string().uuid();
const count = z.number().int().nonnegative().refine(Number.isSafeInteger);
const finite = z.number().finite();
const quantity = finite.nonnegative();
const score = finite.min(0).max(1);
const page = z.number().int().positive().nullable();
const timestamp = z.string().refine((value) => Number.isFinite(Date.parse(value)));
const nonempty = z.string().refine((value) => value.trim().length > 0);
const sameUuid = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
const unique = (ids: string[]) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length;

export const takeoffDpgfComparisonViewSchema = z.enum(["all", "exceptions_only"]);
export const takeoffDpgfComparisonEvidenceKindSchema = z.enum(["fact", "hypothesis", "inference"]);
export const takeoffDpgfComparisonEvidenceTypeSchema = z.enum(["dpgf", "takeoff", "plan_zone", "formula", "price_source", "comment"]);
export const takeoffDpgfReviewStatusSchema = z.enum(["reliable_match", "to_confirm", "significant_gap", "unlinked", "forced_manual"]);
export const takeoffDpgfReviewDecisionSchema = z.enum(["keep_dpgf", "keep_takeoff", "manual_fix", "out_of_scope"]);

export const takeoffDpgfComparisonDpgfLineSchema = z.object({
  estimate_item_id: uuid, title: z.string(), description: z.string().nullable(), quantity: quantity.nullable(),
  unit: z.string().nullable(), source_page: page, source_file_name: z.string().nullable(), position: count,
  /**
   * TI-696: metres per unit of the estimate line's own unit when it is a length (the factor the application rounds it
   * up with, once, on the sum), else null. Read from the line, not the DPGF source unit (`unit`), which may differ.
   */
  length_factor: z.number().positive().nullable().optional(),
});

export const takeoffDpgfComparisonTakeoffLineSchema = z.object({
  item_id: uuid, designation: z.string(), quantity, unit: z.string(), source_page: page,
  source_file_name: z.string().nullable(), confidence: score.nullable(), evidence: z.string().nullable(),
  /** An equipped area may have been identified by the rules through the matched price line. */
  equipped_surface: z.literal(true).optional(),
  metadata: z.record(z.string(), z.unknown()),
});

export const takeoffDpgfComparisonProofSchema = z.object({
  // Before evidence persistence, the comparison engine emits stable compound IDs.
  proof_id: nonempty, type: takeoffDpgfComparisonEvidenceTypeSchema, kind: takeoffDpgfComparisonEvidenceKindSchema,
  label: z.string(), source: z.string(), confidence_score: score.nullable(), note: z.string().nullable(),
});

export const takeoffDpgfReviewDecisionRecordSchema = z.object({
  id: uuid, tenant_id: uuid, version_id: uuid, takeoff_job_id: uuid, estimate_item_id: uuid,
  decision: takeoffDpgfReviewDecisionSchema, reason: z.string().nullable(), review_reference: nonempty,
  line_label: z.string(), line_position: count, source_file_name: z.string().nullable(), source_page: page,
  decided_at: timestamp, updated_at: timestamp, decided_by: uuid.nullable(),
  quantity_snapshot: z.record(z.string(), z.unknown()).nullable().optional(),
  source: z.enum(["current_version", "carried_over"]), carried_over_from_version_id: uuid.nullable(),
  carried_over_from_version_number: z.number().int().positive().nullable(),
}).superRefine((decision, context) => {
  if (decision.source === "current_version"
    ? decision.carried_over_from_version_id !== null || decision.carried_over_from_version_number !== null
    : decision.carried_over_from_version_id === null) {
    context.addIssue({ code: "custom", path: ["source"], message: "Provenance de décision incohérente." });
  }
});

export const takeoffDpgfComparisonUnusedTakeoffItemSchema = z.object({
  item_id: uuid, designation: z.string(), quantity, unit: z.string(), source_file_name: z.string().nullable(),
  source_page: page, confidence_score: score.nullable(), evidence: z.string().nullable(),
});

export const takeoffDpgfLineRiskSummarySchema = z.object({
  score: finite.min(0).max(100), severity: z.enum(["info", "warning", "critical"]),
  causes: z.array(z.string()), status: z.enum(["to_process", "assumed", "false_positive"]).nullable(),
});

/**
 * TI-682 D4: what the DPGF line holds of the other takeoffs applied to the version, by takeoff and page. `read_again`: on
 * a page this takeoff reads again (replaced, or kept with it, by that page's decision); `earlier_quantity` sums the
 * others, and `total_quantity` adds this takeoff's measure: the total the line will hold if the pages read again are
 * replaced. `double_counted`: lines of this takeoff the zone rules find drawn again in a line the target keeps.
 */
export const takeoffDpgfCompositionSchema = z.object({
  earlier: z.array(z.object({
    job_id: uuid, job_created_at: timestamp.nullable(), job_level: z.string().nullable(), quantity, read_again: z.boolean(),
    pages: z.array(z.object({ source_file_name: z.string().nullable(), source_page: page, quantity: quantity.nullable() })),
  })),
  earlier_quantity: quantity,
  /** What the printed surfaces of the parts it keeps protect, and their gap: with them, the quantity proposed. */
  earlier_protective: quantity,
  earlier_printed_gap: quantity,
  total_quantity: quantity,
  double_counted: z.array(z.object({ item_id: uuid, partner_item_id: uuid, partner_job_id: uuid, overlap_m: quantity })),
  /**
   * TI-696: on a row decided out of scope, what the line keeps of the other takeoffs while this one does not feed it (its
   * lines skipped, they read no page again); the fields above are what it would hold fed. Absent when both are the same.
   */
  unfed_quantity: quantity.optional(),
  unfed_protective: quantity.optional(),
});

export const takeoffDpgfComparisonRowSchema = z.object({
  line_id: uuid, line_label: z.string(), dpgf: takeoffDpgfComparisonDpgfLineSchema,
  linked_takeoff_items: z.array(takeoffDpgfComparisonTakeoffLineSchema), dpgf_quantity: quantity.nullable(),
  takeoff_quantity: quantity.nullable(), quantity_unit: z.string().nullable(), matching_score: score, confidence_score: score,
  review_status: takeoffDpgfReviewStatusSchema, proofs: z.array(takeoffDpgfComparisonProofSchema),
  suggested_decision: takeoffDpgfReviewDecisionSchema.nullable(), applied_decision: takeoffDpgfReviewDecisionRecordSchema.nullable(),
  delta_absolute: quantity.nullable(), delta_percent: quantity.nullable(), is_exception: z.boolean(), manual_link_count: count,
  matched_by: z.enum(["auto", "manual"]).nullable(), risk: takeoffDpgfLineRiskSummarySchema.nullable(),
  composition: takeoffDpgfCompositionSchema.nullable().optional(),
}).superRefine((row, context) => {
  if (!sameUuid(row.line_id, row.dpgf.estimate_item_id)) {
    context.addIssue({ code: "custom", path: ["dpgf", "estimate_item_id"], message: "Identité de ligne incohérente." });
  }
  if (!unique(row.linked_takeoff_items.map((item) => item.item_id)) || !unique(row.proofs.map((proof) => proof.proof_id))) {
    context.addIssue({ code: "custom", message: "Identifiants de liens ou preuves dupliqués." });
  }
  if (row.manual_link_count > 0
    ? row.matched_by !== "manual" || row.linked_takeoff_items.length === 0 || row.manual_link_count < row.linked_takeoff_items.length
    : row.matched_by !== (row.linked_takeoff_items.length > 0 ? "auto" : null)) {
    context.addIssue({ code: "custom", path: ["manual_link_count"], message: "Compteur de liens incohérent." });
  }
});

export const takeoffDpgfComparisonSummarySchema = z.object({
  reliable_matches: count, to_confirm: count, significant_gaps: count, forced_manual: count,
  lines_without_proof: count, unused_takeoff_items: count, total_lines: count,
}).superRefine((summary, context) => {
  if (summary.reliable_matches + summary.to_confirm + summary.significant_gaps + summary.forced_manual > summary.total_lines
    || summary.lines_without_proof > summary.total_lines) {
    context.addIssue({ code: "custom", message: "Compteurs de comparaison incohérents." });
  }
});

const comparisonFields = z.object({
  version_id: uuid, job_id: uuid, view: takeoffDpgfComparisonViewSchema,
  threshold: finite.min(TAKEOFF_COMPARE_MIN_THRESHOLD).max(TAKEOFF_COMPARE_MAX_THRESHOLD),
  summary: takeoffDpgfComparisonSummarySchema, rows: z.array(takeoffDpgfComparisonRowSchema),
  manual_link_candidates: z.array(takeoffDpgfComparisonUnusedTakeoffItemSchema),
  unused_takeoff_items: z.array(takeoffDpgfComparisonUnusedTakeoffItemSchema),
  pagination: z.object({
    page_size: z.number().int().min(1).max(TAKEOFF_DPGF_COMPARE_MAX_PAGE_SIZE),
    // Cursor contents belong to the producer; clients only preserve and compare them.
    next_cursor: nonempty.nullable(), total: count,
  }),
});

function validateComparisonPage(response: z.infer<typeof comparisonFields>, context: z.RefinementCtx) {
  const { rows, summary, pagination } = response;
  const candidateIds = new Set(response.manual_link_candidates.map((item) => item.item_id.toLowerCase()));
  const unusedIds = new Set(response.unused_takeoff_items.map((item) => item.item_id.toLowerCase()));
  if (!unique(rows.map((row) => row.line_id)) || candidateIds.size !== response.manual_link_candidates.length
    || unusedIds.size !== response.unused_takeoff_items.length) {
    context.addIssue({ code: "custom", message: "Identifiants de comparaison dupliqués." });
  }
  if (summary.unused_takeoff_items !== response.unused_takeoff_items.length
    || response.unused_takeoff_items.some((item) => !candidateIds.has(item.item_id.toLowerCase()))) {
    context.addIssue({ code: "custom", path: ["unused_takeoff_items"], message: "Candidats inutilisés incohérents." });
  }
  if (rows.length > pagination.page_size || rows.length > pagination.total || pagination.total > summary.total_lines
    || (response.view === "all" && pagination.total !== summary.total_lines)
    || (pagination.next_cursor !== null && (rows.length === 0 || rows.length >= pagination.total))) {
    context.addIssue({ code: "custom", path: ["pagination"], message: "Pagination de comparaison incohérente." });
  }
  rows.forEach((row, index) => {
    const decision = row.applied_decision;
    if (row.linked_takeoff_items.some((item) => !candidateIds.has(item.item_id.toLowerCase()) || unusedIds.has(item.item_id.toLowerCase()))) {
      context.addIssue({ code: "custom", path: ["rows", index, "linked_takeoff_items"], message: "Candidat lié incohérent." });
    }
    if (response.view === "exceptions_only" && !row.is_exception) {
      context.addIssue({ code: "custom", path: ["rows", index, "is_exception"], message: "Ligne hors de la vue demandée." });
    }
    // A carried decision may still identify its original version and original line,
    // or have been persisted on the new version while retaining that provenance.
    if (decision && (!sameUuid(decision.takeoff_job_id, response.job_id)
      || (decision.source === "current_version" && !sameUuid(decision.version_id, response.version_id))
      || (sameUuid(decision.version_id, response.version_id) && !sameUuid(decision.estimate_item_id, row.line_id)))) {
      context.addIssue({ code: "custom", path: ["rows", index, "applied_decision"], message: "Identité de décision incohérente." });
    }
  });
}

export const takeoffDpgfComparisonResponseSchema = comparisonFields.superRefine(validateComparisonPage);

export type TakeoffDpgfComparisonView = z.infer<typeof takeoffDpgfComparisonViewSchema>;
export type TakeoffDpgfComparisonEvidenceKind = z.infer<typeof takeoffDpgfComparisonEvidenceKindSchema>;
export type TakeoffDpgfComparisonEvidenceType = z.infer<typeof takeoffDpgfComparisonEvidenceTypeSchema>;
export type TakeoffDpgfReviewStatus = z.infer<typeof takeoffDpgfReviewStatusSchema>;
export type TakeoffDpgfReviewDecision = z.infer<typeof takeoffDpgfReviewDecisionSchema>;
export type TakeoffDpgfComparisonDpgfLine = z.infer<typeof takeoffDpgfComparisonDpgfLineSchema>;
export type TakeoffDpgfComparisonTakeoffLine = z.infer<typeof takeoffDpgfComparisonTakeoffLineSchema>;
export type TakeoffDpgfComparisonProof = z.infer<typeof takeoffDpgfComparisonProofSchema>;
export type TakeoffDpgfReviewDecisionRecord = z.infer<typeof takeoffDpgfReviewDecisionRecordSchema>;
export type TakeoffDpgfComparisonUnusedTakeoffItem = z.infer<typeof takeoffDpgfComparisonUnusedTakeoffItemSchema>;
export type TakeoffDpgfLineRiskSummary = z.infer<typeof takeoffDpgfLineRiskSummarySchema>;
export type TakeoffDpgfComparisonRow = z.infer<typeof takeoffDpgfComparisonRowSchema>;
export type TakeoffDpgfComparisonSummary = z.infer<typeof takeoffDpgfComparisonSummarySchema>;
export type TakeoffDpgfComparisonResponse = z.infer<typeof takeoffDpgfComparisonResponseSchema>;

export const DPGF_REVIEW_MEDIA_TYPE = "application/vnd.mergeone.dpgf-review+json";

// The full review consumes consecutive 200-line pages. Keep the candidates once
// and each page's own summary and cursor, with the same checks as a single GET.
const reviewSection = comparisonFields.pick({ rows: true, summary: true, pagination: true }).strict();
export const takeoffDpgfReviewResponseSchema = comparisonFields.omit({
  rows: true, summary: true, pagination: true,
}).extend({
  projection: z.literal("review"),
  pages: z.array(reviewSection).min(1).max(TAKEOFF_DPGF_REVIEW_PAGES),
}).strict().superRefine(({ pages, ...shared }, context) => {
  if (!pages.length) return;
  const cursors = new Set<string>();
  const ids = new Set<string>();
  for (const [index, section] of pages.entries()) {
    validateComparisonPage({ ...shared, ...section }, context);
    const { page_size, total, next_cursor } = section.pagination;
    if (page_size !== TAKEOFF_DPGF_COMPARE_MAX_PAGE_SIZE || total !== pages[0].pagination.total ||
        (next_cursor === null ? index < pages.length - 1 : section.rows.length !== page_size || cursors.has(next_cursor))) {
      context.addIssue({ code: "custom", message: "Suite de pages DPGF incohérente." });
    }
    if (next_cursor !== null) cursors.add(next_cursor);
    for (const row of section.rows) {
      const id = row.line_id.toLowerCase();
      if (ids.has(id)) context.addIssue({ code: "custom", message: "Ligne DPGF répétée." });
      ids.add(id);
    }
  }
  if (ids.size > pages[0].pagination.total) context.addIssue({ code: "custom", message: "Nombre de lignes DPGF incohérent." });
});

type ReviewIdentity = {
  jobId: string; versionId: string; view?: TakeoffDpgfComparisonView; cursor?: string | null;
};

export function validateDpgfReview(payload: unknown, identity: ReviewIdentity) {
  const result = takeoffDpgfReviewResponseSchema.safeParse(payload);
  if (!result.success || !sameUuid(result.data.job_id, identity.jobId) ||
      !sameUuid(result.data.version_id, identity.versionId) || result.data.view !== (identity.view ?? "all") ||
      (identity.cursor != null && result.data.pages.some(page => page.pagination.next_cursor === identity.cursor))) {
    throw new Error("La suite de pages DPGF est invalide. Rechargez la comparaison.");
  }
  return result.data;
}

export function parseTakeoffDpgfReviewResponse(payload: unknown, identity: ReviewIdentity): TakeoffDpgfComparisonResponse {
  if (!payload || typeof payload !== "object" || !("projection" in payload)) {
    return parseTakeoffDpgfComparisonResponse(payload, identity);
  }
  const { pages, job_id, version_id, view, threshold, manual_link_candidates, unused_takeoff_items } =
    validateDpgfReview(payload, identity);
  return { job_id, version_id, view, threshold, manual_link_candidates, unused_takeoff_items,
    ...pages[pages.length - 1], rows: pages.flatMap(page => page.rows) };
}

export const DPGF_QUANTITIES_MEDIA_TYPE = "application/vnd.mergeone.dpgf-quantities+json";

const quantityPagination = takeoffDpgfComparisonResponseSchema.shape.pagination.extend({
  page_size: z.number().int().min(1).max(TAKEOFF_DPGF_QUANTITY_BATCH_SIZE),
}).strict();

// Reuse all row, proof and cross-reference checks once for the complete batch.
const quantitySourceSchema = takeoffDpgfComparisonResponseSchema.safeExtend({
  view: z.literal("all"),
  pagination: quantityPagination,
});

export const takeoffDpgfQuantitiesResponseSchema = z.object({
  projection: z.literal("quantities"),
  job_id: uuid,
  version_id: uuid,
  view: z.literal("all"),
  rows: z.array(z.object({ line_id: uuid, retained_quantity: quantity.nullable() }).strict()),
  pagination: quantityPagination,
}).strict().superRefine(({ rows, pagination }, context) => {
  if (rows.length > pagination.page_size || rows.length > pagination.total ||
      (pagination.next_cursor !== null && (!rows.length || rows.length >= pagination.total)) ||
      !unique(rows.map(row => row.line_id))) {
    context.addIssue({ code: "custom", message: "Page de quantités incohérente." });
  }
});

// Keep one entry per line so pagination, omissions and duplicates remain checkable.
// The quote quantity itself comes from the current editor, including unsaved edits.
export function projectDpgfQuantities(page: TakeoffDpgfComparisonResponse) {
  return {
    projection: "quantities" as const, job_id: page.job_id, version_id: page.version_id, view: page.view,
    pagination: page.pagination,
    rows: page.rows.map(row => ({
      line_id: row.line_id,
      retained_quantity: !row.linked_takeoff_items.length || row.applied_decision?.decision === "out_of_scope"
        ? null : dpgfRowRetainedQuantity(row),
    })),
  };
}

export function parseTakeoffDpgfQuantitiesResponse(payload: unknown, identity: {
  jobId: string; versionId: string; cursor?: string;
}) {
  const page = payload && typeof payload === "object" && "projection" in payload ? payload :
    projectDpgfQuantities(parseTakeoffDpgfComparisonResponse(payload, identity));
  const result = takeoffDpgfQuantitiesResponseSchema.safeParse(page);
  if (!result.success || !sameUuid(result.data.job_id, identity.jobId) ||
      !sameUuid(result.data.version_id, identity.versionId) ||
      (identity.cursor !== undefined && result.data.pagination.next_cursor === identity.cursor)) {
    throw new Error("Les quantités de la comparaison DPGF sont invalides. Rechargez la comparaison.");
  }
  return result.data;
}

export const DPGF_SUMMARY_MEDIA_TYPE = "application/vnd.mergeone.dpgf-summary+json";

export const takeoffDpgfSummaryResponseSchema = z.object({
  projection: z.literal("summary"),
  job_id: uuid,
  version_id: uuid,
  view: takeoffDpgfComparisonViewSchema,
  summary: takeoffDpgfComparisonSummarySchema,
}).strict();

export function projectDpgfSummary({ job_id, version_id, view, summary }: TakeoffDpgfComparisonResponse) {
  return { projection: "summary" as const, job_id, version_id, view, summary };
}

/** A server that predates the compact representation still sends the full
 * page. Validate that whole contract before projecting it locally. */
export function parseTakeoffDpgfSummaryResponse(payload: unknown, identity: {
  jobId: string; versionId: string; view: TakeoffDpgfComparisonView;
}) {
  if (!payload || typeof payload !== "object" || !("projection" in payload))
    return projectDpgfSummary(parseTakeoffDpgfComparisonResponse(payload, identity));
  const result = takeoffDpgfSummaryResponseSchema.safeParse(payload);
  if (!result.success || !sameUuid(result.data.job_id, identity.jobId) ||
      !sameUuid(result.data.version_id, identity.versionId) || result.data.view !== identity.view) {
    throw new Error("Le résumé de comparaison DPGF est invalide. Rechargez la comparaison avant toute nouvelle action.");
  }
  return result.data;
}

export function parseTakeoffDpgfComparisonResponse(payload: unknown, identity: {
  jobId: string; versionId: string; view?: TakeoffDpgfComparisonView; cursor?: string | null;
}, source: "page" | "quantity_batch" = "page"): TakeoffDpgfComparisonResponse {
  const schema = source === "quantity_batch" ? quantitySourceSchema : takeoffDpgfComparisonResponseSchema;
  const result = schema.safeParse(payload);
  if (!result.success || !sameUuid(result.data.job_id, identity.jobId) || !sameUuid(result.data.version_id, identity.versionId)
    || result.data.view !== (identity.view ?? "all")
    || (identity.cursor != null && result.data.pagination.next_cursor === identity.cursor)) {
    // Do not leak a ZodError to the HTTP request-error handler (which maps it to 400).
    throw new Error("La réponse de comparaison DPGF est invalide. Rechargez la comparaison avant toute nouvelle action.");
  }
  return result.data;
}
