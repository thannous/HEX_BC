import { revisionRequestSchema, revisionResponseSchema } from "@/lib/takeoff/contribution-revision-contracts";
import { redistributionRequestSchema, redistributionResponseSchema } from "@/lib/takeoff/item-redistribution-contracts";
import { takeoffReviewContextResponseSchema } from "@/lib/takeoff/review-context-contracts";
import { ESTIMATE_READINESS_CATEGORIES } from "@/lib/estimates/readiness";
import { GATING_LINES_HEADER } from "@/lib/estimates/send-gating-lines";
import { estimateSendBlockersSchema } from "@/lib/estimates/send-blocker-display";
import { estimateOfferChoiceInputSchema, estimateOfferChoiceReceiptSchema } from "@/lib/estimates/offer-choice";
import { selectedReferencePriceSchema } from "@/lib/estimates/reference-quantity";
import { estimateLinePriceSourcesSchema, kitPriceOptionsSchema } from "@/lib/estimates/kit-price-sources";
import {
  createDimensionVariantsSchema,
  dimensionVariantProposalSchema,
  dimensionVariantsCreationSchema,
} from "@/lib/estimates/assembly-dimension-variants-contract";
import { kitPriceChoicesSchema } from "@/lib/estimates/schemas";
import { estimateEmailReceiptSchema as sharedEstimateSendDataSchema } from "@/lib/email/send-estimate-contract";
import { pipeTraceCommandSchema, pipeTraceHistorySchema, pipeTraceValidationSchema } from "@/lib/takeoff/pipe-trace-contracts";
import { userCorrespondenceAnswerSchema, userCorrespondenceCommandSchema, userCorrespondenceListSchema } from "@/lib/takeoff/vectors/user-correspondence-contracts";
import { roomOutlineCommandSchema, roomOutlineResponseSchema } from "@/lib/takeoff/room-outline-contracts";
import { surfaceDeductionCommandSchema, surfaceDeductionResponseSchema } from "@/lib/takeoff/surface-deduction-contracts";
import { saveCalibrationCheckInputSchema, saveCalibrationCheckResultSchema } from "@/lib/takeoff/vectors/calibration-check";
import { pageSurfaceBasisResultSchema, savePageSurfaceBasisSchema } from "@/lib/takeoff/page-surface-basis";
import { takeoffVectorReadingResponseSchema } from "@/lib/takeoff/vectors/read-contracts";
import { takeoffLaunchPageContributionsRequestSchema, takeoffPageContributionsResponseSchema } from "@/lib/takeoff/page-contributions-contracts";
import { takeoffPageReplacementRequestSchema, takeoffPageReplacementResponseSchema } from "@/lib/takeoff/page-replacement-contracts";
import { takeoffSendDuplicatesRequestSchema, takeoffSendDuplicatesResponseSchema, takeoffSendPreviewRequestSchema, takeoffSendPreviewResponseSchema, takeoffSendRequestSchema, takeoffSendResponseSchema } from "@/lib/takeoff/send-contracts";
import {
  itemSendConfirmRequestSchema,
  itemSendConfirmResponseSchema,
  itemSendPreviewRequestSchema,
  itemSendPreviewResponseSchema,
} from "@/lib/takeoff/item-send-contracts";
import { takeoffJobPlanLocationsSchema, takeoffPlanFileLocationSchema, takeoffPlanLocationSaveSchema } from "@/lib/takeoff/plan-location-contracts";
import { takeoffJobListResponseSchema as sharedTakeoffJobListDataSchema } from "@/lib/takeoff/job-response-contracts";
import { JOB_REVIEW_MEDIA_TYPE, takeoffJobReviewPageSchema, takeoffJobDetailResponseSchema as sharedTakeoffJobDetailDataSchema } from "@/lib/takeoff/job-response-contracts";
import { takeoffJobActionResponseSchema as sharedTakeoffJobActionDataSchema } from "@/lib/takeoff/job-response-contracts";
import { takeoffApplyResponseSchema as sharedTakeoffJobApplyDataSchema } from "@/lib/takeoff/apply-response-contracts";
import { takeoffPreviewConversionResultSchema as sharedTakeoffPreviewConversionDataSchema } from "@/lib/takeoff/apply-response-contracts";
import { takeoffJobCompareResponseSchema as sharedTakeoffJobCompareDataSchema } from "@/lib/takeoff/compare-response-contracts";
import { takeoffRiskRadarResponseSchema as sharedTakeoffRiskRadarDataSchema } from "@/lib/takeoff/risk-response-contracts";
import { takeoffRiskSeveritySchema as sharedTakeoffRiskSeveritySchema } from "@/lib/takeoff/risk-response-contracts";
import { takeoffRiskStatusSchema as sharedTakeoffRiskStatusSchema } from "@/lib/takeoff/risk-response-contracts";
import { takeoffRiskScopeTypeSchema as sharedTakeoffRiskScopeTypeSchema } from "@/lib/takeoff/risk-response-contracts";
import { saveTakeoffDpgfManualLinkResponseSchema as sharedTakeoffDpgfManualLinkResponseDataSchema } from "@/lib/takeoff/review-response-contracts";
import { saveTakeoffReviewDecisionResponseSchema as sharedTakeoffDpgfReviewDecisionResponseDataSchema } from "@/lib/takeoff/review-response-contracts";
import { updateTakeoffRiskAlertStatusResponseSchema as sharedTakeoffRiskAlertStatusResponseDataSchema } from "@/lib/takeoff/risk-response-contracts";
import { estimateCreateResponseSchema, estimateStatusResponseSchema, estimateVersionIdResponseSchema, estimateVerifySealResponseSchema, estimateItemWriteResponseSchema, estimateBulkUpdateResponseSchema, estimateEventsResponseSchema, estimateSettingsResponseSchema, estimatePromoteVariantResponseSchema } from "@/lib/estimates/write-response-contracts";
import { DPGF_QUANTITIES_MEDIA_TYPE, takeoffDpgfQuantitiesResponseSchema,
  DPGF_REVIEW_MEDIA_TYPE, takeoffDpgfReviewResponseSchema,
  DPGF_SUMMARY_MEDIA_TYPE, takeoffDpgfComparisonResponseSchema, takeoffDpgfComparisonViewSchema,
  takeoffDpgfReviewDecisionSchema, takeoffDpgfSummaryResponseSchema } from "@/lib/takeoff/dpgf-comparison-contracts";
import { takeoffLineEvidencePanelResponseSchema } from "@/lib/takeoff/line-evidence-contracts";
import { TAKEOFF_RULE_IDS } from "@/lib/takeoff/rules/types";
import { estimateItemDeleteResponseSchema, estimateItemsMoveResponseSchema, estimateItemsReorderResponseSchema } from "@/lib/estimates/item-structure-contracts";
import {
  takeoffPriceSuggestionResponseSchema as takeoffPriceSuggestionResponseDataSchema,
  takeoffPriceSuggestionReviewResponseSchema as takeoffPriceSuggestionReviewResponseDataSchema,
} from "@/lib/takeoff/price-suggestion-contracts";
import {
  forcedItemSchema,
  forcedJustificationSchema,
  MAX_TAKEOFF_JOB_ITEMS_LIMIT,
  MAX_TAKEOFF_JOB_ITEMS_OFFSET,
  MAX_TAKEOFF_JOBS_LIST_LIMIT,
  requestTakeoffPriceSuggestionSchema as takeoffPriceSuggestionRequestSchema,
  reviewTakeoffPriceSuggestionSchema as takeoffPriceSuggestionReviewRequestSchema,
} from "@/lib/takeoff/schemas";
import { estimateEditorResponseSchema } from "@/lib/estimates/editor-read-contracts";
import { EDITOR_COLUMNS_MEDIA_TYPE, editorItemColumnsSchema } from "@/lib/estimates/editor-item-columns";
import {
  estimateBatchCommittedResultSchema as estimateBatchCommittedSchema, estimateBatchResultSchema,
} from "@/lib/estimates/batch-contracts";
import { z } from "zod";
import { materialRequestOperations } from "@/lib/openapi/registry-material-requests";
import { sourceCoverageOperations } from "@/lib/openapi/registry-source-coverage";
import { purchaseReceiptSchema, purchaseTransferSchema } from "@/lib/estimates/purchase-preparation-contracts";
import {
  sourceReferenceReadErrorResponseSchema,
  sourceReferenceReviewSchema,
  sourceReferencePreparationInputSchema,
  sourceReferencePreparationResultSchema,
  sourceReferenceConfirmationInputSchema,
  sourceReferenceConfirmationResultSchema,
  sourceReferenceErrorResponseSchema,
} from "@/lib/estimates/source-reference-contracts";

import {
  headerParameter,
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  responseHeader,
  schemaDefinition,
  successEnvelopeSchema,
  successResponseSchemaDefinition,
} from "@/lib/openapi/registry-helpers";

import type {
  OpenApiOperationDefinition,
  OpenApiResponseDefinition,
} from "@/lib/openapi/registry-helpers";

export type {
  OpenApiContentType,
  OpenApiHttpMethod,
  OpenApiOperationDefinition,
  OpenApiParameterDefinition,
  OpenApiRequestBodyDefinition,
  OpenApiResponseContentDefinition,
  OpenApiResponseDefinition,
  OpenApiResponseHeaderDefinition,
  OpenApiSchemaDefinition,
  OpenApiSchemaIO,
} from "@/lib/openapi/registry-helpers";

import {
  batchOperationsSchema,
  bulkUpdateEstimateItemsRequestSchema,
  assemblyReviewSchema,
  createEstimateAssemblySchema,
  createEstimateCategorySchema,
  createEstimateItemSchema,
  createEstimateSchema,
  createEstimateTemplateFromVersionSchema,
  createEstimateVariantSchema,
  createLaborRoleSchema,
  createSuggestionRuleSchema,
  deleteEstimateItemSchema,
  duplicateEstimateTemplateSchema,
  estimatePurchaseOrderDraftsCreateSchema,
  estimateSupplierComparisonsRequestSchema,
  instantiateEstimateFromTemplateSchema,
  listEstimateAssembliesQuerySchema,
  listEstimateTemplatesQuerySchema,
  moveEstimateItemSchema,
  patchEstimateStatusSchema,
  patchEstimateVersionSchema,
  promoteEstimateVariantSchema,
  purgeSuggestionLearningSchema,
  reviewSuggestionLearningSchema,
  reorderEstimateItemsSchema,
  sendEstimateSchema,
  suggestionLearningFieldSchema,
  suggestionRuleFeedbackSchema,
  trackSuggestionCorrectionsSchema,
  updateEstimateAssemblySchema,
  updateEstimateItemSchema,
  updateEstimateTemplateSchema,
  updateLaborRoleSchema,
  updateSuggestionRuleSchema,
} from "@/lib/estimates/schemas";
import {
  estimateDeltaExplanationQuerySchema,
  estimateExplanationDetailQueryParamSchema,
  estimateExplanationResponseSchema,
  priceExplanationGeneratedResponseSchema,
  priceExplanationGenerationSchema,
  priceExplanationReadResponseSchema,
  priceExplanationSettingsSchema,
} from "@/lib/estimates/explanation-schemas";
import { pricesActionSchema } from "@/lib/catalogue/schemas";
import { productReferenceNamingSchema } from "@/lib/catalogue/product-reference-naming";
import { referencePriceActionSchema, referencePriceHistorySchema, referencePriceResponseSchema } from "@/lib/catalogue/reference-price-schemas";
import {
  COSTING_WORKBOOK_FORMAT,
  COSTING_WORKBOOK_IMPORT_INCOMPLETE,
  COSTING_WORKBOOK_SUPPLY_TYPE_UNKNOWN,
  COSTING_WORKBOOK_MAX_ROWS,
  costingWorkbookArticlesSchema,
  costingWorkbookSupplierReferencesSchema,
  costingWorkbookSupplierReferenceReportSchema,
  type CostingWorkbookImportReport,
} from "@/lib/catalogue/costing-workbook-contract";
import { costingWorkbookKitsReportSchema, costingWorkbookKitsSchema } from "@/lib/catalogue/costing-workbook-kits-contract";
import { costingWorkbookPurchasesReportSchema, costingWorkbookPurchasesSchema } from "@/lib/catalogue/costing-workbook-purchases-contract";
import { estimateEmailIdempotencyKeyHeaderParameter, estimateStatusSchema } from "@/lib/openapi/estimate-email-contract";
import { estimateExportFormatQueryParameter, estimateExportModeQueryParameter } from "@/lib/openapi/estimate-export-contract";
import { estimateItemV3ResponseFields } from "@/lib/openapi/estimate-v3-contract";
import { TakeoffErrorCode } from "@/lib/takeoff/errors";

const uuidSchema = z.string().uuid("Identifiant invalide.");
const ifMatchHeaderSchema = z.string().trim().min(1, "Jeton de concurrence invalide.");
const forceQuerySchema = z.enum(["0", "1", "true", "false"]);
const dryRunQuerySchema = z.enum(["0", "1", "true", "false"]);
const suggestPricesQuerySchema = z
  .string()
  .trim()
  .min(2, "Le paramètre q doit contenir au moins 2 caractères.");
const changelogFormatQuerySchema = z.enum(["json", "pdf"]);
const pdfFormatQuerySchema = z.enum(["json"]);
const takeoffPlanSetsLimitQuerySchema = z.number().int().min(1).max(100);
const takeoffJobsLimitQuerySchema = z.number().int().min(1).max(MAX_TAKEOFF_JOBS_LIST_LIMIT);
const takeoffJobsOffsetQuerySchema = z.number().int().min(0).max(MAX_TAKEOFF_JOB_ITEMS_OFFSET);
const takeoffJobsPeriodQuerySchema = z.enum(["7d", "30d", "90d"]);
const takeoffJobItemsLimitQuerySchema = z.number().int().min(1).max(MAX_TAKEOFF_JOB_ITEMS_LIMIT);
const takeoffJobItemsOffsetQuerySchema = z.number().int().min(0).max(MAX_TAKEOFF_JOB_ITEMS_OFFSET);
const takeoffCompareThresholdQuerySchema = z.number().min(0.5).max(0.99);
const takeoffPlanFilesIncludeDownloadUrlQuerySchema = z.enum([
  "0",
  "1",
  "true",
  "false",
]);
const takeoffPlanFileContentTypeSchema = z.literal("application/pdf");
const maxTakeoffPlanFileSizeBytes = 50 * 1024 * 1024;
const takeoffLevelSchema = z.enum(["A", "B", "C"]);
const takeoffJobStatusSchema = z.enum([
  "pending",
  "processing",
  "completed",
  "failed",
  "canceled",
  "applied",
]);
const takeoffErrorCodeSchema = z.nativeEnum(TakeoffErrorCode);

export const apiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
});

export const apiFailureResponseSchema = z.object({
  ok: z.literal(false),
  error: apiErrorSchema,
});

export const takeoffApiErrorSchema = z.object({
  code: takeoffErrorCodeSchema,
  message: z.string(),
  details: z.unknown().optional(),
  retryable: z.boolean().optional(),
  jobId: z.string().optional(),
  level: takeoffLevelSchema.optional(),
});

export const apiTakeoffFailureResponseSchema = z.object({
  ok: z.literal(false),
  error: takeoffApiErrorSchema,
});

export const apiSuccessUnknownSchema = successEnvelopeSchema(z.unknown());

const outlierFlagSchema = z.enum(["price_outlier", "quantity_outlier"]);

const outlierStateSchema = z.object({
  dismissed_by_item_id: z.record(z.string(), z.array(outlierFlagSchema)),
});

const toggleOutlierDismissSchema = z.object({
  item_id: uuidSchema,
  flag_key: outlierFlagSchema,
  dismissed: z.boolean(),
});

export const apiOutlierStateResponseSchema = z.object({
  ok: z.literal(true),
  data: outlierStateSchema,
});

const pdfStatusSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("missing"),
  }),
  z.object({
    status: z.literal("processing"),
    last_error: z.string().optional(),
  }),
  z.object({
    status: z.literal("failed"),
    last_error: z.string().optional(),
  }),
  z.object({
    status: z.literal("ready"),
    download_url: z.string().url(),
    download_filename: z.string(),
    file_path: z.string(),
    sha256_hash: z.string().optional(),
    generated_at: z.string().optional(),
    file_size_bytes: z.number().int().min(0).optional(),
  }),
]);

export const apiPdfStatusResponseSchema = z.object({
  ok: z.literal(true),
  data: pdfStatusSchema,
});

const estimatePdfLayoutSchema = z.object({
  preset: z.enum(["client_detailed", "decision_summary", "fo_mo"]),
  detailLevel: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
    z.literal("lines"),
  ]),
  priceMode: z.enum(["total_only", "unit_and_total", "fo_mo_and_total"]),
  density: z.enum(["compact", "standard", "comfortable"]),
  showNumbering: z.boolean(),
  showSectionSubtotals: z.boolean(),
  conditionsPlacement: z.enum(["auto", "new_page"]),
  includeTerms: z.boolean(),
});

const estimatePdfLayoutConfigurationSchema = z.object({
  lineCount: z.number().int().min(0),
  sectionCountsByLevel: z.object({
    "1": z.number().int().min(0),
    "2": z.number().int().min(0),
    "3": z.number().int().min(0),
    "4": z.number().int().min(0),
  }),
  hasConditions: z.boolean(),
  terms: z.object({
    available: z.boolean(),
    policy: z.enum(["optional", "default", "required"]),
    title: z.string().nullable(),
    version: z.number().int().min(1).nullable(),
  }),
});

const insertAssemblyIntoVersionBodySchema = z.object({
  after_item_id: z.union([uuidSchema, z.null()]).optional(),
  price_choices: kitPriceChoicesSchema.optional(),
});

const estimateItemTypeSchema = z.enum(["section", "line"]);
const suggestionFeedbackSchema = z.enum(["accept", "reject"]);
const supplierAlternativeKindSchema = z.enum([
  "best_price",
  "most_recent",
  "preferred_supplier",
]);
const changelogCacheStatusSchema = z.enum(["hit", "miss", "stale"]);

const estimateItemSchema = z
  .object({
    selected_reference_price: selectedReferencePriceSchema.optional(),
    selected_supplier_details: z.object({
      price_id: uuidSchema,
      name: z.string().nullable(),
      reference: z.string().nullable(),
      valid_from: z.string().nullable().optional(),
      valid_to: z.string().nullable().optional(),
    }).nullable().optional(),
    id: uuidSchema,
    version_id: uuidSchema,
    parent_id: uuidSchema.nullable().optional(),
    item_type: estimateItemTypeSchema,
    position: z.number().int(),
    title: z.string(),
    description: z.string().nullable().optional(),
    quantity: z.number().nullable().optional(),
    unit_price_ht_cents: z.number().nullable().optional(),
    tax_rate_bp: z.number().int().nullable().optional(),
    k_fo: z.number().nullable().optional(),
    k_fo_manual: z.boolean().nullable().optional(),
    h_mo: z.number().nullable().optional(),
    h_mo_majoration: z.number().nullable().optional(),
    k_mo: z.number().nullable().optional(),
    h_mo_atelier: z.number().nullable().optional(),
    k_mo_atelier: z.number().nullable().optional(),
    labor_role_atelier_id: uuidSchema.nullable().optional(),
    h_mo_chantier: z.number().nullable().optional(),
    k_mo_chantier: z.number().nullable().optional(),
    labor_role_chantier_id: uuidSchema.nullable().optional(),
    pu_ht_cents: z.number().nullable().optional(),
    imposed_pu_ht_cents: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe("PU de vente HT imposé (centimes, moteur 3) : pu_ht_cents vaut ce PU ; null = PU calculé."),
    labor_role_id: uuidSchema.nullable().optional(),
    category_id: uuidSchema.nullable().optional(),
    supply_type_id: uuidSchema.nullable().optional(),
    selected_supplier_price_id: uuidSchema.nullable().optional(),
    source_provider: z.string().nullable().optional().describe(
      "Origine immédiate de la ligne, sous forme de texte libre. assembly_library désigne une ligne réutilisée depuis la bibliothèque d'ouvrages."
    ),
    source_metadata: z.unknown().optional().describe(
      "Provenance JSON. Pour assembly_library : kind=assembly_library et library_origin contenant assembly_id (ouvrage feuille), assembly_item_id et source_metadata (copie JSON exacte de l'item d'origine). Cette copie historique ne valide pas les quantités ni les exigences du devis actuel."
    ),
    line_total_ht_cents: z.number().nullable().optional(),
    line_tax_cents: z.number().nullable().optional(),
    line_total_ttc_cents: z.number().nullable().optional(),
    ...estimateItemV3ResponseFields,
  })
  .passthrough();

const estimateCategorySchema = z
  .object({
    id: uuidSchema,
    name: z.string(),
    color: z.string().nullable().optional(),
    position: z.number().int(),
  })
  .passthrough();

const supplyTypeSchema = z
  .object({
    id: uuidSchema,
    name: z.string(),
  })
  .passthrough();

const laborRoleSchema = z
  .object({
    id: uuidSchema,
    name: z.string(),
    hourly_rate_cents: z.number().int().optional(),
    is_active: z.boolean().optional(),
    position: z.number().int().optional(),
  })
  .passthrough();

const suggestionRuleSchema = z
  .object({
    id: uuidSchema,
    name: z.string(),
    match_type: z.string(),
    match_value: z.string(),
    unit: z.string().nullable().optional(),
    category_id: uuidSchema.nullable().optional(),
    k_fo: z.number().nullable().optional(),
    k_mo: z.number().nullable().optional(),
    labor_role_id: uuidSchema.nullable().optional(),
    position: z.number().int().optional(),
    is_active: z.boolean().optional(),
    usage_count: z.number().int().optional(),
    last_used_at: z.string().nullable().optional(),
  })
  .passthrough();

const suggestionLearningReviewStatusSchema = z.enum(["approved", "rejected"]);

const suggestionLearningProposalSchema = z.object({
  rule_id: uuidSchema,
  field_name: suggestionLearningFieldSchema,
  corrected_value: z.string().nullable(),
  correction_count: z.number().int(),
  first_seen_at: z.string(),
  last_seen_at: z.string(),
  review_status: suggestionLearningReviewStatusSchema.nullable(),
  decided_by: uuidSchema.nullable(),
  decided_at: z.string().nullable(),
  is_active: z.boolean(),
  sample_original_value: z.string().nullable(),
  sample_item_title: z.string().nullable(),
});

const suggestionLearningRuleBoostSchema = z.object({
  rule_id: uuidSchema,
  learning_boost: z.number(),
  overrides: z.object({
    description: z.string().nullable().optional(),
    category_id: uuidSchema.nullable().optional(),
    k_fo: z.number().nullable().optional(),
    k_mo: z.number().nullable().optional(),
    labor_role_id: uuidSchema.nullable().optional(),
    supply_type_id: uuidSchema.nullable().optional(),
  }),
  fields: z.array(suggestionLearningProposalSchema),
});

const suggestionLearningConfigSchema = z.object({
  enabled: z.boolean(),
  threshold: z.number().int(),
  retention_months: z.number().int(),
});

const suggestionLearningStateSchema = z.object({
  config: suggestionLearningConfigSchema,
  proposals: z.array(suggestionLearningProposalSchema),
  by_rule_id: z.record(z.string(), suggestionLearningRuleBoostSchema),
});

const suggestionLearningTrackResultSchema = suggestionLearningStateSchema.extend({
  tracked_count: z.number().int(),
});

const suggestionLearningPurgeResultSchema = suggestionLearningStateSchema.extend({
  deleted_count: z.number().int(),
  retention_months: z.number().int(),
});

const estimateListItemSchema = z.object({
  project_id: uuidSchema,
  project_name: z.string(),
  project_reference: z.string().nullable(),
  project_client_name: z.string().nullable(),
  version_id: uuidSchema,
  version_number: z.number().int(),
  status: estimateStatusSchema,
  title: z.string().nullable(),
  updated_at: z.string(),
  total_ht_cents: z.number().int(),
});

const estimateVersionTokenSchema = z.object({
  id: uuidSchema,
  updated_at: z.string(),
});

const supplierOfferZeroPriceKindSchema = z.enum(["included", "free"]).nullable().optional().describe(
  "A7 : marquage d'une offre à 0 € (« Inclus » ou « Gratuit ») ; une offre à 0 € non marquée ne chiffre rien."
);

// 2.9: purchase unit and conversion of an offer; a converted offer prices a line in metres per metre
// (adjusted_unit_price_cents) and a line written in bars per bar (adjusted_purchase_unit_price_cents).
const supplierOfferPurchaseUnitFields = {
  transport_mode: z.enum(["included", "excluded"]).nullable().optional().describe("Transport inclus, exclu ou non renseigné."),
  estimate_unit_code: z.string().nullable().optional().describe("2.9 : unité du devis servie par l'offre (code du référentiel)."),
  estimate_units_per_purchase_unit: z.union([z.number(), z.string()]).nullable().optional().describe(
    "2.9 : quantité de l'unité du devis par unité d'achat (par exemple 3 ml par barre)."),
  purchase_rounding: z.enum(["none", "ceil"]).nullable().optional().describe("2.9 : arrondi de la quantité d'achat."),
  adjusted_purchase_unit_price_cents: z.number().int().nullable().optional().describe(
    "2.9 : prix par unité d'achat, indice matière compris, pour une ligne écrite dans l'unité d'achat."),
};

const suggestedSupplierAlternativeSchema = z.object({
  kind: supplierAlternativeKindSchema,
  supplier_price_id: uuidSchema,
  supplier_id: uuidSchema,
  supplier_name: z.string(),
  unit_price_cents: z.number().int(),
  adjusted_unit_price_cents: z.number().int(),
  currency: z.string().nullable(),
  supplier_reference: z.string().nullable(),
  unit: z.string().nullable(),
  updated_at: z.string().nullable(),
  is_stale: z.boolean(),
  catalogue_url: z.string().nullable(),
  zero_price_kind: supplierOfferZeroPriceKindSchema,
  purchase_unit: z.string().nullable().optional().describe("2.9 : unité d'achat de l'offre."),
  ...supplierOfferPurchaseUnitFields,
});

const suggestedCataloguePriceSchema = z.object({
  price_source: z.enum(["supplier", "reference", "none"]),
  supplier_price_id: uuidSchema.nullable(),
  product_id: uuidSchema,
  product_designation: z.string(),
  product_reference: z.string().nullable(),
  product_supply_type_name: z.string().nullable().optional().describe("Famille de l'article : nom de son type de fourniture."),
  product_type: z.string().nullable(),
  product_material: z.string().nullable(),
  product_grade: z.string().nullable(),
  product_dimensions: z.string().nullable(),
  product_standard: z.string().nullable(),
  product_catalogue_status: z.enum(["draft", "validated"]).optional(),
  reference_quantity: z.number().positive().optional().describe("Volume de validation du prix de référence, dans l’unité de l’article."),
  supplier_id: uuidSchema.nullable(),
  supplier_name: z.string().nullable(),
  supplier_reference: z.string().nullable(),
  unit: z.string().nullable(),
  unit_price_cents: z.number().int(),
  adjusted_unit_price_cents: z.number().int(),
  currency: z.string().nullable(),
  updated_at: z.string().nullable(),
  is_stale: z.boolean(),
  stale_days: z.number().int(),
  relevance_score: z.number(),
  has_material_index_adjustment: z.boolean(),
  material_index_code: z.string().nullable(),
  material_index_value: z.number().nullable(),
  catalogue_url: z.string().nullable(),
  zero_price_kind: supplierOfferZeroPriceKindSchema,
  purchase_unit: z.string().nullable().optional().describe("2.9 : unité d'achat de l'offre."),
  ...supplierOfferPurchaseUnitFields,
  supplier_offer_count: z.number().int(),
  alternatives: z.array(suggestedSupplierAlternativeSchema),
});

const estimateSupplierComparisonAlternativeSchema = z.object({
  currency: z.string().nullable(),
  unit: z.string().nullable().optional(),
  min_quantity: z.number().nullable().optional(),
  valid_from: z.string().nullable().optional(),
  valid_to: z.string().nullable().optional(),
  is_active: z.boolean().optional(),
  is_withdrawn: z.boolean().optional().describe("Le fournisseur a été retiré de cet article."),
  unit_price_cents: z.number().int().nullable().optional().describe(
    "Prix brut de l'offre en centimes, lu avec ses conditions ; absent, l'offre n'est pas éligible."
  ),
  zero_price_kind: supplierOfferZeroPriceKindSchema,
  ...supplierOfferPurchaseUnitFields,
  kind: z.enum([
    "best_price",
    "most_recent",
    "preferred_supplier",
    "selected_current",
    "other",
  ]),
  supplier_price_id: uuidSchema,
  supplier_id: uuidSchema,
  supplier_name: z.string(),
  adjusted_unit_price_cents: z.number().int(),
  supplier_reference: z.string().nullable(),
  catalogue_url: z.string().nullable(),
  updated_at: z.string().nullable(),
  is_stale: z.boolean(),
  product_designation: z.string(),
  is_selected: z.boolean(),
});

const estimateSupplierComparisonSchema = z.object({
  item_id: uuidSchema,
  unit_price_ht_cents: z.number().int().nullable().optional().describe("Coût unitaire HT enregistré sur la ligne, en centimes."),
  versionUpdatedAt: z.string().optional().describe("Révision du devis relue après le calcul de la comparaison."),
  quantity: z.number().optional(),
  unit: z.string().nullable().optional(),
  selected_supplier_price_id: uuidSchema.nullable(),
  best_supplier_price_id: uuidSchema.nullable(),
  coverage_status: z.enum(["covered", "ambiguous", "no_price", "stale"]),
  risk_flags: z.array(
    z.enum([
      "multiple_alternatives",
      "selection_missing",
      "selected_stale",
      "selected_not_best_price",
    ])
  ),
  selected_alternative: estimateSupplierComparisonAlternativeSchema.nullable(),
  alternatives: z.array(estimateSupplierComparisonAlternativeSchema),
});

const estimateSupplierComparisonCoverageSummarySchema = z.object({
  total_items: z.number().int(),
  covered_items: z.number().int(),
  ambiguous_items: z.number().int(),
  no_price_items: z.number().int(),
  stale_items: z.number().int(),
});

const estimateSupplierPreselectionPatchSchema = z.object({
  unit_price_ht_cents: z.number().int(),
  selected_supplier_price_id: uuidSchema,
});

const estimateSupplierPreselectionProposalSchema = z.object({
  item_id: uuidSchema,
  item_title: z.string(),
  item_unit: z.string().nullable().optional().describe("2.9 : unité de la ligne."),
  current_alternative: estimateSupplierComparisonAlternativeSchema.nullable(),
  proposed_alternative: estimateSupplierComparisonAlternativeSchema,
  patch: estimateSupplierPreselectionPatchSchema,
  reason: z.enum(["single_clear_option"]),
  explanation: z.string(),
  is_reversible: z.literal(true),
});

const estimateSupplierPreselectionExceptionSchema = z.object({
  item_id: uuidSchema,
  item_title: z.string(),
  item_unit: z.string().nullable().optional().describe("2.9 : unité de la ligne."),
  reason: z.enum(["divergence", "stale", "ambiguous", "no_price", "currency_mismatch"]),
  coverage_status: z.enum(["covered", "ambiguous", "no_price", "stale"]),
  risk_flags: z.array(
    z.enum([
      "multiple_alternatives",
      "selection_missing",
      "selected_stale",
      "selected_not_best_price",
    ])
  ),
  selected_alternative: estimateSupplierComparisonAlternativeSchema.nullable(),
  alternatives: z.array(estimateSupplierComparisonAlternativeSchema),
});

const estimateSupplierPreselectionSummarySchema = z.object({
  total_items: z.number().int(),
  proposed_items: z.number().int(),
  exception_items: z.number().int(),
  already_selected_items: z.number().int(),
  divergence_items: z.number().int(),
  currency_mismatch_items: z.number().int(),
  stale_items: z.number().int(),
  ambiguous_items: z.number().int(),
  no_price_items: z.number().int(),
});

const estimateSupplierPreselectionReviewSchema = z.object({
  summary: estimateSupplierPreselectionSummarySchema,
  proposals: z.array(estimateSupplierPreselectionProposalSchema),
  exceptions: z.array(estimateSupplierPreselectionExceptionSchema),
});

const estimatePurchaseOrderDraftBlockedReasonSchema = z.enum([
  "selection_missing",
  "stale",
  "ambiguous",
  "no_price",
  "missing_quantity",
  "invalid_quantity",
  "amount_out_of_range",
  "missing_unit_price",
  "supplier_offer_ineligible",
]);

const estimatePurchaseOrderDraftLineSchema = z.object({
  item_id: uuidSchema,
  item_title: z.string(),
  unit: z.string(),
  review_fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  quantity: z.number(),
  unit_price_ht_cents: z.number().int(),
  tax_rate_bp: z.number().int(),
  line_total_ht_cents: z.number().int(),
  line_tax_cents: z.number().int(),
  line_total_ttc_cents: z.number().int(),
  selected_supplier_price_id: uuidSchema,
  supplier_reference: z.string().nullable(),
  product_designation: z.string(),
  ordered_quantity: z.number().describe("2.9 : quantité commandée, dans l'unité d'achat d'une offre convertie (282 ml → 94 barres)."),
  ordered_unit: z.string().describe("2.9 : unité commandée."),
  ordered_unit_price_ht_cents: z.number().int().describe("2.9 : prix HT par unité commandée."),
});

const estimatePurchaseOrderDraftGroupSchema = z.object({
  group_key: z.string(),
  supplier_id: uuidSchema,
  supplier_name: z.string(),
  line_count: z.number().int(),
  total_ht_cents: z.number().int(),
  total_tax_cents: z.number().int(),
  total_ttc_cents: z.number().int(),
  lines: z.array(estimatePurchaseOrderDraftLineSchema),
});

const estimatePurchaseOrderDraftBlockedLineSchema = z.object({
  item_id: uuidSchema,
  item_title: z.string(),
  quantity: z.number().nullable(),
  unit_price_ht_cents: z.number().int().nullable(),
  tax_rate_bp: z.number().int().nullable(),
  selected_supplier_price_id: uuidSchema.nullable(),
  reason: estimatePurchaseOrderDraftBlockedReasonSchema,
  reason_detail: z.string().nullable().optional(),
  coverage_status: z.enum(["covered", "ambiguous", "no_price", "stale"]).nullable(),
  risk_flags: z.array(
    z.enum([
      "multiple_alternatives",
      "selection_missing",
      "selected_stale",
      "selected_not_best_price",
    ])
  ),
  selected_alternative: estimateSupplierComparisonAlternativeSchema.nullable(),
  alternatives: z.array(estimateSupplierComparisonAlternativeSchema),
});

const estimatePurchaseOrderDraftPreparationSummarySchema = z.object({
  total_supplier_lines: z.number().int(),
  draftable_lines: z.number().int(),
  blocked_lines: z.number().int(),
  transferred_lines: z.number().int(),
  supplier_groups: z.number().int(),
  selection_missing_lines: z.number().int(),
  stale_lines: z.number().int(),
  ambiguous_lines: z.number().int(),
  no_price_lines: z.number().int(),
  missing_quantity_lines: z.number().int(),
  invalid_quantity_lines: z.number().int(),
  missing_unit_price_lines: z.number().int(),
});

const estimateGatingFlagSchema = z.object({
  key: z.string(),
  category: z.enum(ESTIMATE_READINESS_CATEGORIES).optional(),
  severity: z.enum(["blocking", "warning"]),
  count: z.number().int(),
  item_ids: z.array(uuidSchema),
  label: z.string(),
  description: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

const estimateGatingSchema = z.object({
  draft: z.boolean(),
  versionUpdatedAt: z.string(),
  canSend: z.boolean(),
  blockingFlags: z.array(estimateGatingFlagSchema),
  warningFlags: z.array(estimateGatingFlagSchema),
  stalePriceDays: z.number().int(),
  checkedAt: z.string(),
});

const estimateChangelogFieldSchema = z.object({
  field: z.string(),
  label: z.string(),
  kind: z.string(),
  beforeValue: z.union([z.string(), z.number(), z.null()]),
  afterValue: z.union([z.string(), z.number(), z.null()]),
});

const estimateChangelogChangeSchema = z.object({
  key: z.string(),
  changeType: z.string(),
  entityType: z.string(),
  designation: z.string(),
  fields: z.array(estimateChangelogFieldSchema),
  deltaHtCents: z.number(),
  deltaTtcCents: z.number(),
});

const estimateChangelogSchema = z.object({
  sections: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      path: z.array(z.string()),
      changes: z.array(estimateChangelogChangeSchema),
      deltaHtCents: z.number(),
      deltaTtcCents: z.number(),
    })
  ),
  summary: z.object({
    addedCount: z.number().int(),
    removedCount: z.number().int(),
    modifiedCount: z.number().int(),
    totalChangeCount: z.number().int(),
    deltaHtCents: z.number(),
    deltaTtcCents: z.number(),
  }),
});

const estimateDraftLockOwnerSchema = z.object({
  id: uuidSchema,
  full_name: z.string().nullable(),
  work_email: z.string().nullable(),
});

const estimateDraftLockSchema = z.object({
  id: uuidSchema,
  version_id: uuidSchema,
  tenant_id: uuidSchema,
  user_id: uuidSchema,
  session_id: uuidSchema,
  locked_at: z.string(),
  expires_at: z.string(),
  is_current_user: z.boolean(),
  is_current_session: z.boolean(),
  is_expired: z.boolean(),
  owner: estimateDraftLockOwnerSchema.nullable(),
});

const estimateTemplateSummarySchema = z
  .object({
    id: uuidSchema,
    name: z.string(),
    description: z.string().nullable(),
    source_version_id: uuidSchema.nullable(),
    created_by: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
    item_count: z.number().int(),
  })
  .passthrough();

const estimateTemplateItemSchema = z
  .object({
    id: uuidSchema,
    template_id: uuidSchema,
    parent_id: uuidSchema.nullable(),
    item_type: estimateItemTypeSchema,
    position: z.number().int(),
    title: z.string(),
    description: z.string().nullable(),
    quantity: z.number().nullable(),
    unit_price_ht_cents: z.number().nullable(),
    tax_rate_bp: z.number().nullable(),
    k_fo: z.number().nullable(),
    k_fo_manual: z.boolean().nullable().optional(),
    kit_metier: z.boolean().optional(),
    h_mo: z.number().nullable(),
    h_mo_majoration: z.number().nullable(),
    k_mo: z.number().nullable(),
    h_mo_atelier: z.number().nullable(),
    k_mo_atelier: z.number().nullable(),
    labor_role_atelier_id: uuidSchema.nullable(),
    h_mo_chantier: z.number().nullable(),
    k_mo_chantier: z.number().nullable(),
    labor_role_chantier_id: uuidSchema.nullable(),
    pu_ht_cents: z.number().nullable(),
    labor_role_id: uuidSchema.nullable(),
    category_id: uuidSchema.nullable(),
    supply_type_id: uuidSchema.nullable(),
    line_total_ht_cents: z.number().nullable(),
    line_tax_cents: z.number().nullable(),
    line_total_ttc_cents: z.number().nullable(),
  })
  .passthrough();

const estimateTemplateDetailSchema = estimateTemplateSummarySchema.extend({
  items: z.array(estimateTemplateItemSchema),
});

const estimateAssemblySummarySchema = z
  .object({
    id: uuidSchema,
    name: z.string(),
    description: z.string().nullable(),
    reference_code: z.string().nullable(),
    unit: z.string().nullable(),
    pricing_source: z.string().nullable(),
    ds_cents: z.number().int(),
    indicative_target_price_cents: z.number().int(),
    avg_output_rate: z.number().nullable(),
    avg_time_hours: z.number().nullable(),
    source_metadata: z.record(z.string(), z.unknown()).nullable(),
    created_by: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
    item_count: z.number().int(),
    member_count: z.number().int(),
    review_state: z.enum(["legacy", "draft", "review", "validated"]),
    review_data: z.record(z.string(), z.unknown()),
    review_issues: z.array(z.string()).optional(),
    review_parents: z.array(z.string()).optional(),
    line_cost_cents: z.number().int().nullable().optional()
      .describe("Coût direct recalculé depuis les lignes et les sous-ouvrages. Il peut différer de ds_cents, le montant enregistré, pour un ouvrage historique ou après un changement de taux ; null : non calculable pour ce lecteur."),
    items_without_reference_price: z.number().int().nonnegative()
      .describe("Lignes directes sans prix de référence, chiffrées à 0 : liées à un article sans prix de référence, ou lignes libres à 0 laissées « à choisir » par une déclinaison de dimensions (source_metadata.article_to_choose)."),
  })
  .passthrough();

const estimateAssemblyItemSchema = z
  .object({
    id: uuidSchema,
    assembly_id: uuidSchema,
    title: z.string(),
    unit: z.string().nullable(),
    k_fo: z.number().nullable(),
    k_mo: z.number().nullable(),
    labor_role_id: uuidSchema.nullable(),
    supply_type_id: uuidSchema.nullable(),
    default_quantity: z.number().nullable(),
    h_mo: z.number().nonnegative(),
    position: z.number().int(),
    cost_type: z.enum(["material", "labor", "equipment", "subcontract"]),
    unit_cost_ht_cents: z.number().int(),
    loss_coeff_bp: z.number().int(),
    yield_value: z.number().nullable(),
    yield_unit: z.string().nullable(),
    source_metadata: z.record(z.string(), z.unknown()),
    product_id: uuidSchema.nullable()
      .describe("Article de la ligne (même entreprise). Une ligne liée est chiffrée au prix de référence courant de l’article ; null : ligne libre, coût saisi."),
    linked_article: z.object({
      id: uuidSchema,
      reference: z.string().nullable(),
      designation: z.string(),
      unit: z.string().nullable(),
      unit_price_cents: z.number().int(),
      has_reference_price: z.boolean(),
      reference_transport_mode: z.string().nullish(),
      is_active: z.boolean(),
    }).nullable().optional(),
  })
  .passthrough();

const estimateAssemblyMemberSchema = z
  .object({
    id: uuidSchema,
    parent_assembly_id: uuidSchema,
    child_assembly_id: uuidSchema,
    quantity: z.number().nonnegative(),
    position: z.number().int().positive(),
    child_assembly: z
      .object({
        id: uuidSchema,
        name: z.string(),
        reference_code: z.string().nullable(),
        unit: z.string().nullable(),
        ds_cents: z.number().int(),
        avg_time_hours: z.number().nullable(),
      })
      .nullable(),
  })
  .passthrough();

const estimateAssemblyDetailSchema = estimateAssemblySummarySchema.extend({
  items: z.array(estimateAssemblyItemSchema),
  members: z.array(estimateAssemblyMemberSchema),
});

const estimateListDataSchema = z.object({
  items: z.array(estimateListItemSchema),
});

const estimateCreatedDataSchema = estimateCreateResponseSchema;

const estimateVersionDataSchema = estimateStatusResponseSchema;

const estimateVersionDetailsDataSchema = estimateEditorResponseSchema;

const estimateVersionIdDataSchema = estimateVersionIdResponseSchema;

const estimateSendDataSchema = sharedEstimateSendDataSchema;

const deletedIdDataSchema = z.object({
  deleted_id: uuidSchema,
});

const estimateVerifySealDataSchema = estimateVerifySealResponseSchema;

const estimateItemsDataSchema = z.object({
  items: z.array(estimateItemSchema),
});

const estimateAssemblyInsertDataSchema = estimateItemsDataSchema.extend({
  version: estimateVersionTokenSchema,
  totals: z.object({
    total_ht_cents: z.number().int().nonnegative(),
    total_tax_cents: z.number().int().nonnegative(),
    total_ttc_cents: z.number().int().nonnegative(),
  }),
});

const estimateAssemblyPersistedInsertionFailureSchema = z.object({
  ok: z.literal(false),
  error: apiErrorSchema.extend({
    code: z.literal("ESTIMATE_ASSEMBLY_INSERT_PERSISTED"),
    details: z.object({
      versionId: uuidSchema,
      insertedItemIds: z.array(uuidSchema).min(1),
      insertionState: z.literal("persisted"),
      financialState: z.enum(["not_committed", "unknown"]),
      retryInsertionAllowed: z.literal(false),
    }),
  }),
});

const estimateItemDataSchema = estimateItemWriteResponseSchema;

const estimateItemCreatedDataSchema = estimateItemWriteResponseSchema;

const estimateItemsReorderDataSchema = estimateItemsReorderResponseSchema;
const estimateItemsMoveDataSchema = estimateItemsMoveResponseSchema;

const estimateItemsBulkDataSchema = estimateBulkUpdateResponseSchema;

const estimateSupplierComparisonsDataSchema = z.object({
  stale_price_days: z.number().int().min(1).max(3650).describe(
    "Seuil de fraîcheur configuré pour le tenant, en jours. Un prix est ancien au-delà de ce seuil."
  ),
  coverage_summary: estimateSupplierComparisonCoverageSummarySchema,
  comparisons: z.array(estimateSupplierComparisonSchema),
  bulk_preselection: estimateSupplierPreselectionReviewSchema,
});

const estimatePurchaseOrderDraftPreparationDataSchema = z.object({
  version_id: uuidSchema,
  stale_price_days: z.number().int(),
  summary: estimatePurchaseOrderDraftPreparationSummarySchema,
  groups: z.array(estimatePurchaseOrderDraftGroupSchema),
  blocked_lines: z.array(estimatePurchaseOrderDraftBlockedLineSchema),
  transferred_lines: z.array(purchaseTransferSchema),
});

const estimatePurchaseOrderDraftCreationDataSchema = purchaseReceiptSchema;

const estimateSuggestPricesDataSchema = z.object({
  query: z.string(),
  stale_price_days: z.number().int(),
  suggestions: z.array(suggestedCataloguePriceSchema),
});

const estimateCategoryDataSchema = z.object({
  category: estimateCategorySchema,
});

const estimateLaborRoleDataSchema = z.object({
  labor_role: laborRoleSchema,
});

const estimateSuggestionRuleDataSchema = z.object({
  suggestion_rule: suggestionRuleSchema,
});

const estimateSuggestionRuleFeedbackDataSchema = z.object({
  suggestion_rule: suggestionRuleSchema,
  feedback: suggestionFeedbackSchema,
});

const estimateSuggestionLearningStateDataSchema = suggestionLearningStateSchema;

const estimateSuggestionLearningTrackDataSchema = suggestionLearningTrackResultSchema;

const adminSuggestionLearningStateDataSchema = suggestionLearningStateSchema;

const adminSuggestionLearningPurgeDataSchema = suggestionLearningPurgeResultSchema;

const anomalyHistoryCurrentRowSchema = z.object({
  versionId: uuidSchema,
  versionLabel: z.string(),
  projectName: z.string(),
  ownerUserId: uuidSchema,
  ownerName: z.string(),
  flagKey: z.string(),
  flagLabel: z.string(),
  severity: z.enum(["blocking", "warning"]),
  itemCount: z.number(),
});
const anomalyHistoryTrendSchema = z.object({
  period: z.string(),
  opened: z.number(),
  resolved: z.number(),
});
const anomalyHistoryAvgResolutionSchema = z.object({
  flagKey: z.string(),
  flagLabel: z.string(),
  avgDays: z.number(),
});
const anomalyHistorySummarySchema = z.object({
  totalAnomalies: z.number(),
  blockingCount: z.number(),
  warningCount: z.number(),
  estimatesAffected: z.number(),
  estimatesTotal: z.number(),
});
const anomalyHistoryLegacyDataSchema = z.object({
  summary: anomalyHistorySummarySchema,
  currentAnomalies: z.array(anomalyHistoryCurrentRowSchema),
  trend: z.array(anomalyHistoryTrendSchema),
  avgResolution: z.array(anomalyHistoryAvgResolutionSchema),
});
const anomalyHistoryCurrentDataSchema = z.object({
  summary: anomalyHistorySummarySchema,
  currentAnomalies: z.array(anomalyHistoryCurrentRowSchema),
  ownerOptions: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
    })
  ),
  pagination: z.object({
    page: z.number().int().positive(),
    size: z.union([z.literal(25), z.literal(50), z.literal(100)]),
    totalItems: z.number().int().nonnegative(),
    totalPages: z.number().int().positive(),
  }),
});
const anomalyHistoryTrendDataSchema = z.object({
  trend: z.array(anomalyHistoryTrendSchema),
  avgResolution: z.array(anomalyHistoryAvgResolutionSchema),
});
const anomalyHistoryDataSchema = z.union([
  anomalyHistoryLegacyDataSchema,
  anomalyHistoryCurrentDataSchema,
  anomalyHistoryTrendDataSchema,
]);

const estimateEventsDataSchema = estimateEventsResponseSchema;

const estimateGatingDataSchema = z.object({
  gating: estimateGatingSchema,
});

const estimateLineSetSchema = z.string().regex(/^[a-f0-9]{64}$/);
const editorGatingFlags = z.array(z.union([
  estimateGatingFlagSchema,
  estimateGatingFlagSchema.omit({ item_ids: true }).extend({ lineMask: z.string().regex(/^[0-9a-f]+$/) }),
]));
const editorGatingDataSchema = z.object({
  lineSet: estimateLineSetSchema,
  byLine: estimateGatingSchema.extend({ blockingFlags: editorGatingFlags, warningFlags: editorGatingFlags }),
});

const estimateChangelogDataSchema = z.object({
  previousVersionId: uuidSchema,
  currentVersionId: uuidSchema,
  previousVersionLabel: z.string(),
  currentVersionLabel: z.string(),
  cacheStatus: changelogCacheStatusSchema,
  computedAt: z.string(),
  changelog: estimateChangelogSchema,
});

const estimateExplanationDataSchema = estimateExplanationResponseSchema;

const estimateDraftLockDataSchema = z.object({
  lock: estimateDraftLockSchema,
});

const estimateDraftLockReleaseDataSchema = z.object({
  released: z.boolean(),
  lock: estimateDraftLockSchema.nullable(),
});

const estimateTemplatesDataSchema = z.object({
  templates: z.array(estimateTemplateSummarySchema),
});

const estimateTemplateDataSchema = z.object({
  template: estimateTemplateSummarySchema,
});

const estimateTemplateDetailDataSchema = z.object({
  template: estimateTemplateDetailSchema,
});

const estimateInstantiateTemplateDataSchema = z.object({
  projectId: uuidSchema,
  versionId: uuidSchema,
  redirectTo: z.string(),
  // Sous-lot 2.10a (P-12, D-h) : version créée en moteur 3 seulement.
  converted_lines: z
    .array(z.object({ title: z.string(), template_hours: z.number(), converted_hours: z.number() }))
    .optional()
    .describe(
      "Moteur 3 : lignes dont les heures MO totales changent par la conversion h / Q au demi supérieur à 4 décimales (même rapport que l'insertion du modèle dans une v3). Absent hors moteur 3."
    ),
  dropped_settings: z
    .array(z.object({
      setting: z.enum(["margin_mode", "margin_multiplier", "global_coefficient", "discount_mode", "rounding_mode"]),
      label: z.string(),
    }))
    .optional()
    .describe(
      "Moteur 3 : réglages du modèle non repris par la v3 (marge par tranche ou ≠ 1, coefficient global ≠ 1, remise en cascade, arrondi au plus proche ou supérieur), avec leur libellé. Absent hors moteur 3."
    ),
});

const estimateAssembliesDataSchema = z.object({
  has_more: z.boolean().optional(),
  assemblies: z.array(estimateAssemblySummarySchema),
  labor_roles: z.array(laborRoleSchema),
  supply_types: z.array(supplyTypeSchema),
});

const estimateAssemblyDataSchema = z.object({
  assembly: estimateAssemblyDetailSchema,
});

const estimateBatchDataSchema = estimateBatchResultSchema;

const takeoffJobListDataSchema = sharedTakeoffJobListDataSchema;


const takeoffJobDetailDataSchema = sharedTakeoffJobDetailDataSchema;
const takeoffJobActionDataSchema = sharedTakeoffJobActionDataSchema;
const takeoffApplyStrategySchema = z.enum(["append", "replace", "merge"]);

const takeoffApplyOverrideRenameParamsSchema = z.object({
  designation: z.string().trim().min(1, "La designation est requise."),
});
const takeoffApplyOverrideSetPriceParamsSchema = z.object({
  unit_price_cents: z
    .number()
    .int("Le prix doit etre un entier.")
    .min(0, "Le prix doit etre positif."),
});
const takeoffApplyOverrideSetCategoryParamsSchema = z.object({
  category_id: uuidSchema,
});
const takeoffApplyOverrideApplyAssemblyParamsSchema = z.object({
  assembly_id: uuidSchema,
});
const takeoffApplyOverrideNoopParamsSchema = z.object({});
const takeoffApplyOverrideSchema = z.discriminatedUnion("action", [
  z.object({
    item_id: uuidSchema,
    action: z.literal("rename"),
    action_params: takeoffApplyOverrideRenameParamsSchema,
  }),
  z.object({
    item_id: uuidSchema,
    action: z.literal("set_price"),
    action_params: takeoffApplyOverrideSetPriceParamsSchema,
  }),
  z.object({
    item_id: uuidSchema,
    action: z.literal("set_category"),
    action_params: takeoffApplyOverrideSetCategoryParamsSchema,
  }),
  z.object({
    item_id: uuidSchema,
    action: z.literal("apply_assembly"),
    action_params: takeoffApplyOverrideApplyAssemblyParamsSchema,
  }),
  z.object({
    item_id: uuidSchema,
    action: z.literal("skip"),
    action_params: takeoffApplyOverrideNoopParamsSchema.optional(),
  }),
  z.object({
    item_id: uuidSchema,
    action: z.literal("none"),
    action_params: takeoffApplyOverrideNoopParamsSchema.optional(),
  }),
]);
const takeoffJobApplyRequestSchema = z
  .object({
    strategy: takeoffApplyStrategySchema,
    target_section_id: uuidSchema.nullable().optional(),
    overrides: z.array(takeoffApplyOverrideSchema).optional(),
    // TI-686 D10: an administrator's override names each blocked line with its coded reason (no cap on their number).
    override: z.boolean().optional(),
    forced_justifications: z.array(forcedJustificationSchema).min(1).optional(),
    forced_items: z.array(forcedItemSchema).min(1).optional(),
  })
  .strict();


const takeoffJobApplyDataSchema = sharedTakeoffJobApplyDataSchema;

const takeoffPreviewConversionDataSchema = sharedTakeoffPreviewConversionDataSchema;

const takeoffJobCompareDataSchema = sharedTakeoffJobCompareDataSchema;

const takeoffRiskSeveritySchema = sharedTakeoffRiskSeveritySchema;
const takeoffRiskStatusSchema = sharedTakeoffRiskStatusSchema;
const takeoffRiskScopeTypeSchema = sharedTakeoffRiskScopeTypeSchema;

const takeoffDpgfComparisonDataSchema = takeoffDpgfComparisonResponseSchema;
const takeoffRiskRadarDataSchema = sharedTakeoffRiskRadarDataSchema;

const takeoffLineEvidencePanelDataSchema = takeoffLineEvidencePanelResponseSchema;

const takeoffDpgfManualLinkRequestSchema = z.object({
  version_id: uuidSchema,
  estimate_item_id: uuidSchema,
  takeoff_item_ids: z.array(uuidSchema),
});
const takeoffDpgfManualLinkResponseDataSchema = sharedTakeoffDpgfManualLinkResponseDataSchema;
const takeoffDpgfReviewDecisionRequestSchema = z.object({
  version_id: uuidSchema,
  estimate_item_id: uuidSchema,
  decision: takeoffDpgfReviewDecisionSchema,
  reason: z.string().max(2000).nullable().optional(),
});
const takeoffDpgfReviewDecisionResponseDataSchema = sharedTakeoffDpgfReviewDecisionResponseDataSchema;
const takeoffRiskAlertStatusRequestSchema = z.object({
  version_id: uuidSchema,
  status: takeoffRiskStatusSchema,
  review_note: z.string().max(2000).nullable().optional(),
});
const takeoffRiskAlertStatusResponseDataSchema = sharedTakeoffRiskAlertStatusResponseDataSchema;
const takeoffMetricsKpisSchema = z.object({
  totalJobs: z.number().int().min(0),
  completedJobs: z.number().int().min(0),
  failedJobs: z.number().int().min(0),
  canceledJobs: z.number().int().min(0),
  appliedJobs: z.number().int().min(0),
  successRate: z.number().min(0),
  avgDurationMs: z.number().int().min(0),
  totalCostCents: z.number().int().min(0),
  avgCostCentsPerJob: z.number().int().min(0),
  avgConfidence: z.number().min(0).max(1),
  avgItemsPerJob: z.number().min(0),
});
const takeoffMetricsTrendPointSchema = z.object({
  key: z.string(),
  label: z.string(),
  createdCount: z.number().int().min(0),
  failedCount: z.number().int().min(0),
});
const takeoffMetricsCostByLevelSchema = z.object({
  level: z.string().min(1),
  totalCostCents: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  jobCount: z.number().int().min(0),
  failedCount: z.number().int().min(0),
  avgDurationMs: z.number().int().min(0),
  failureRate: z.number().min(0),
  avgItemsPerJob: z.number().min(0),
});
const takeoffMetricsTokenBreakdownSchema = z.object({
  inputTokens: z.number().int().min(0),
  reasoningTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
});
const takeoffMetricsErrorEntrySchema = z.object({
  errorCode: z.string(),
  count: z.number().int().min(0),
  lastOccurrence: z.string(),
});
const takeoffMetricsReliabilitySchema = z.object({
  timedOutCount: z.number().int().min(0),
  budgetExceededCount: z.number().int().min(0),
  totalRunMetrics: z.number().int().min(0),
  retriedJobs: z.number().int().min(0),
  retriedThenCompleted: z.number().int().min(0),
  retrySuccessRate: z.number().min(0),
});
const takeoffMetricsRecentJobSchema = z.object({
  id: uuidSchema,
  status: takeoffJobStatusSchema,
  level: takeoffLevelSchema,
  model: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  costCents: z.number().int().nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  errorCode: z.string().nullable(),
  createdAt: z.string(),
});
// TI-686 D10 (H19): per rule, the false positives declared at forcing over the applied lines it fails (n/N).
const takeoffRuleForcingRowSchema = z.object({
  rule: z.enum(TAKEOFF_RULE_IDS),
  label: z.string(),
  failedLines: z.number().int().min(0),
  forcedLines: z.number().int().min(0),
  falsePositiveLines: z.number().int().min(0),
  falsePositiveRate: z.number().min(0).max(100).nullable(),
  canBlock: z.boolean(),
});
const takeoffRuleForcingMetricsSchema = z.object({
  forcedLines: z.number().int().min(0),
  rows: z.array(takeoffRuleForcingRowSchema),
});
const takeoffMetricsDataSchema = z.object({
  generatedAt: z.string(),
  period: takeoffJobsPeriodQuerySchema,
  kpis: takeoffMetricsKpisSchema,
  trend: z.array(takeoffMetricsTrendPointSchema),
  costByLevel: z.array(takeoffMetricsCostByLevelSchema),
  tokenBreakdown: takeoffMetricsTokenBreakdownSchema,
  topErrors: z.array(takeoffMetricsErrorEntrySchema),
  reliability: takeoffMetricsReliabilitySchema,
  recentJobs: z.array(takeoffMetricsRecentJobSchema),
  ruleForcing: takeoffRuleForcingMetricsSchema,
});
const takeoffMappingRuleMatchTypeSchema = z.enum(["exact", "contains", "regex"]);
const takeoffMappingRuleRenameActionParamsSchema = z.object({
  designation: z.string().trim().min(1, "La designation est requise."),
});
const takeoffMappingRuleSetPriceActionParamsSchema = z.object({
  unit_price_cents: z
    .number()
    .int("Le prix doit etre un entier.")
    .min(0, "Le prix doit etre positif."),
});
const takeoffMappingRuleSetCategoryActionParamsSchema = z.object({
  category_id: uuidSchema,
});
const takeoffMappingRuleApplyAssemblyActionParamsSchema = z.object({
  assembly_id: uuidSchema,
});
const takeoffMappingRuleSkipActionParamsSchema = z.object({});
function validateTakeoffRegexPattern(
  input: { match_type: "exact" | "contains" | "regex"; match_pattern: string },
  ctx: z.RefinementCtx
) {
  if (input.match_type !== "regex") return;

  try {
    new RegExp(input.match_pattern);
  } catch {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "match_pattern doit etre une regex valide quand match_type=regex.",
      path: ["match_pattern"],
    });
  }
}

const takeoffMappingRuleSchema = z
  .discriminatedUnion("action", [
    z.object({
      id: uuidSchema,
      tenant_id: uuidSchema,
      created_at: z.string(),
      updated_at: z.string(),
      created_by: uuidSchema.nullable(),
      name: z.string().trim().min(1),
      match_pattern: z.string().trim().min(1),
      match_type: takeoffMappingRuleMatchTypeSchema,
      action: z.literal("rename"),
      action_params: takeoffMappingRuleRenameActionParamsSchema,
      priority: z.number().int().min(0),
      is_active: z.boolean(),
    }),
    z.object({
      id: uuidSchema,
      tenant_id: uuidSchema,
      created_at: z.string(),
      updated_at: z.string(),
      created_by: uuidSchema.nullable(),
      name: z.string().trim().min(1),
      match_pattern: z.string().trim().min(1),
      match_type: takeoffMappingRuleMatchTypeSchema,
      action: z.literal("set_price"),
      action_params: takeoffMappingRuleSetPriceActionParamsSchema,
      priority: z.number().int().min(0),
      is_active: z.boolean(),
    }),
    z.object({
      id: uuidSchema,
      tenant_id: uuidSchema,
      created_at: z.string(),
      updated_at: z.string(),
      created_by: uuidSchema.nullable(),
      name: z.string().trim().min(1),
      match_pattern: z.string().trim().min(1),
      match_type: takeoffMappingRuleMatchTypeSchema,
      action: z.literal("set_category"),
      action_params: takeoffMappingRuleSetCategoryActionParamsSchema,
      priority: z.number().int().min(0),
      is_active: z.boolean(),
    }),
    z.object({
      id: uuidSchema,
      tenant_id: uuidSchema,
      created_at: z.string(),
      updated_at: z.string(),
      created_by: uuidSchema.nullable(),
      name: z.string().trim().min(1),
      match_pattern: z.string().trim().min(1),
      match_type: takeoffMappingRuleMatchTypeSchema,
      action: z.literal("apply_assembly"),
      action_params: takeoffMappingRuleApplyAssemblyActionParamsSchema,
      priority: z.number().int().min(0),
      is_active: z.boolean(),
    }),
    z.object({
      id: uuidSchema,
      tenant_id: uuidSchema,
      created_at: z.string(),
      updated_at: z.string(),
      created_by: uuidSchema.nullable(),
      name: z.string().trim().min(1),
      match_pattern: z.string().trim().min(1),
      match_type: takeoffMappingRuleMatchTypeSchema,
      action: z.literal("skip"),
      action_params: takeoffMappingRuleSkipActionParamsSchema,
      priority: z.number().int().min(0),
      is_active: z.boolean(),
    }),
  ])
  .superRefine((payload, ctx) => validateTakeoffRegexPattern(payload, ctx));
const takeoffMappingRulesDataSchema = z.object({
  mapping_rules: z.array(takeoffMappingRuleSchema),
});
const takeoffMappingRuleDataSchema = z.object({
  mapping_rule: takeoffMappingRuleSchema,
});
const takeoffMappingRuleCreateCommonShape = {
  name: z.string().trim().min(1, "Le nom est requis."),
  match_pattern: z.string().trim().min(1, "Le pattern est requis."),
  match_type: takeoffMappingRuleMatchTypeSchema,
  priority: z
    .number()
    .int("La priorite doit etre un entier.")
    .min(0, "La priorite doit etre positive.")
    .optional(),
  is_active: z.boolean().optional(),
};

const takeoffMappingRuleCreateSchema = z
  .discriminatedUnion("action", [
    z.object({
      ...takeoffMappingRuleCreateCommonShape,
      action: z.literal("rename"),
      action_params: takeoffMappingRuleRenameActionParamsSchema,
    }),
    z.object({
      ...takeoffMappingRuleCreateCommonShape,
      action: z.literal("set_price"),
      action_params: takeoffMappingRuleSetPriceActionParamsSchema,
    }),
    z.object({
      ...takeoffMappingRuleCreateCommonShape,
      action: z.literal("set_category"),
      action_params: takeoffMappingRuleSetCategoryActionParamsSchema,
    }),
    z.object({
      ...takeoffMappingRuleCreateCommonShape,
      action: z.literal("apply_assembly"),
      action_params: takeoffMappingRuleApplyAssemblyActionParamsSchema,
    }),
    z.object({
      ...takeoffMappingRuleCreateCommonShape,
      action: z.literal("skip"),
      action_params: takeoffMappingRuleSkipActionParamsSchema.optional(),
    }),
  ])
  .superRefine((payload, ctx) => validateTakeoffRegexPattern(payload, ctx));

const takeoffMappingRulePatchCommonShape = {
  name: z.string().trim().min(1, "Le nom est requis.").optional(),
  match_pattern: z.string().trim().min(1, "Le pattern est requis.").optional(),
  match_type: takeoffMappingRuleMatchTypeSchema.optional(),
  priority: z
    .number()
    .int("La priorite doit etre un entier.")
    .min(0, "La priorite doit etre positive.")
    .optional(),
  is_active: z.boolean().optional(),
};

const takeoffMappingRulePatchWithoutActionSchema = z
  .object({
    ...takeoffMappingRulePatchCommonShape,
  })
  .superRefine((payload, ctx) => {
    if (Object.keys(payload).length > 0) return;

    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Aucun champ de mise a jour fourni.",
      path: [],
    });
  });

const takeoffMappingRulePatchSchema = z
  .union([
    takeoffMappingRulePatchWithoutActionSchema,
    z.object({
      ...takeoffMappingRulePatchCommonShape,
      action: z.literal("rename"),
      action_params: takeoffMappingRuleRenameActionParamsSchema,
    }),
    z.object({
      ...takeoffMappingRulePatchCommonShape,
      action: z.literal("set_price"),
      action_params: takeoffMappingRuleSetPriceActionParamsSchema,
    }),
    z.object({
      ...takeoffMappingRulePatchCommonShape,
      action: z.literal("set_category"),
      action_params: takeoffMappingRuleSetCategoryActionParamsSchema,
    }),
    z.object({
      ...takeoffMappingRulePatchCommonShape,
      action: z.literal("apply_assembly"),
      action_params: takeoffMappingRuleApplyAssemblyActionParamsSchema,
    }),
    z.object({
      ...takeoffMappingRulePatchCommonShape,
      action: z.literal("skip"),
      action_params: takeoffMappingRuleSkipActionParamsSchema.optional(),
    }),
  ])
  .superRefine((payload, ctx) => {
    if (payload.match_type === "regex" && payload.match_pattern !== undefined) {
      validateTakeoffRegexPattern(
        {
          match_type: payload.match_type,
          match_pattern: payload.match_pattern,
        },
        ctx
      );
    }
  });
const takeoffMappingRuleDeleteDataSchema = z.object({
  deleted: z.literal(true),
  rule_id: uuidSchema,
});
const takeoffPlanSetSchema = z
  .object({
    id: uuidSchema,
    tenant_id: uuidSchema,
    estimate_version_id: uuidSchema,
    name: z.string(),
    description: z.string().nullable().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    created_by: uuidSchema.nullable().optional(),
    created_at: z.string(),
    updated_at: z.string(),
    file_count: z.number().int().min(0).optional(),
  })
  .passthrough();
const takeoffSignedUploadSchema = z
  .object({
    url: z.string().url(),
    method: z.literal("PUT"),
    path: z.string().trim().min(1),
    token: z.string().trim().min(1).optional(),
    expires_at: z.string().optional(),
    expires_in_seconds: z.number().int().positive().optional(),
    headers: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();
const takeoffPlanFileSchema = z
  .object({
    id: uuidSchema,
    tenant_id: uuidSchema,
    plan_set_id: uuidSchema,
    file_path: z.string(),
    file_name: z.string(),
    file_type: z.string(),
    file_size_bytes: z.number().int().min(0),
    page_count: z.number().int().positive().nullable().optional(),
    file_hash: z.string().nullable().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    created_by: uuidSchema.nullable().optional(),
    created_at: z.string(),
    updated_at: z.string(),
    download_url: z.string().url().nullable().optional(),
    download_url_expires_at: z.string().nullable().optional(),
  })
  .passthrough();
const takeoffCleanupIssueSchema = z.object({
  resource: z.enum(["metadata", "storage"]),
  file_id: uuidSchema.optional(),
  path: z.string().nullable().optional(),
  message: z.string(),
});
const takeoffCleanupStatusSchema = z.object({
  metadata_deleted: z.boolean(),
  storage_cleanup_attempted: z.boolean(),
  storage_deleted_count: z.number().int().min(0),
  storage_failed_count: z.number().int().min(0),
  errors: z.array(takeoffCleanupIssueSchema).optional(),
});
const takeoffPlanSetCreateSchema = z.object({
  estimate_version_id: uuidSchema,
  name: z.string().trim().min(1, "Le nom du set est requis.").max(255),
  description: z.string().trim().max(2000).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
const takeoffPlanFileCreateSchema = z.object({
  file_name: z.string().trim().min(1, "Le nom du fichier est requis.").max(255),
  file_type: takeoffPlanFileContentTypeSchema,
  file_size_bytes: z
    .number()
    .int("La taille du fichier doit etre un entier.")
    .positive("La taille du fichier doit etre positive.")
    .max(maxTakeoffPlanFileSizeBytes, "Le fichier depasse 50 Mo."),
  page_count: z.number().int().positive().optional(),
  file_hash: z.string().trim().min(1).max(255).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
const takeoffPlanSetsDataSchema = z.object({
  plan_sets: z.array(takeoffPlanSetSchema),
});
const takeoffPlanSetDataSchema = z.object({
  plan_set: takeoffPlanSetSchema,
});
const takeoffPlanSetDeleteDataSchema = z.object({
  deleted: z.literal(true),
  plan_set_id: uuidSchema,
  dossier_synchronized: z.boolean(),
  cleanup: takeoffCleanupStatusSchema,
});
const takeoffPlanFilesDataSchema = z.object({
  plan_files: z.array(takeoffPlanFileSchema),
});
const takeoffPlanFileDataSchema = z.object({
  plan_file: takeoffPlanFileSchema,
});
const takeoffPlanFileSignedUploadDataSchema = z.object({
  plan_file: takeoffPlanFileSchema,
  signed_upload: takeoffSignedUploadSchema,
});
const takeoffPlanFileDeleteDataSchema = z.object({
  deleted: z.literal(true),
  plan_set_id: uuidSchema,
  file_id: uuidSchema,
  dossier_synchronized: z.boolean(),
  cleanup: takeoffCleanupStatusSchema,
});

const apiEstimateListSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateListResponse",
  estimateListDataSchema
);
const apiEstimateCreatedSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateCreatedResponse",
  estimateCreatedDataSchema
);
const apiEstimateVersionSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateVersionResponse",
  estimateVersionDataSchema
);
const apiEstimateVersionDetailsSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateVersionDetailsResponse",
  estimateVersionDetailsDataSchema
);
const apiEstimateVersionIdSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateVersionIdResponse",
  estimateVersionIdDataSchema
);
const apiEstimateSendSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateSendResponse",
  estimateSendDataSchema
);
const apiDeletedIdSchemaDefinition = successResponseSchemaDefinition(
  "ApiDeletedIdResponse",
  deletedIdDataSchema
);
const apiEstimateItemDeletedSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateItemDeletedResponse",
  estimateItemDeleteResponseSchema
);
const apiEstimateVerifySealSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateVerifySealResponse",
  estimateVerifySealDataSchema
);
const apiEstimateItemsSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateItemsResponse",
  estimateItemsDataSchema
);
const apiKitPriceOptionsSchemaDefinition = successResponseSchemaDefinition(
  "ApiKitPriceOptionsResponse", kitPriceOptionsSchema
);
const apiEstimateLinePriceSourcesSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateLinePriceSourcesResponse", estimateLinePriceSourcesSchema
);
const apiDimensionVariantProposalSchemaDefinition = successResponseSchemaDefinition(
  "ApiDimensionVariantProposalResponse", dimensionVariantProposalSchema
);
const apiDimensionVariantsCreationSchemaDefinition = successResponseSchemaDefinition(
  "ApiDimensionVariantsCreationResponse", dimensionVariantsCreationSchema
);
const apiEstimateAssemblyInsertSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateAssemblyInsertResponse", estimateAssemblyInsertDataSchema
);
const apiEstimateAssemblyPersistedInsertionFailureSchemaDefinition = schemaDefinition(
  "ApiEstimateAssemblyInsertConflict",
  z.union([estimateAssemblyPersistedInsertionFailureSchema, apiFailureResponseSchema]), "output"
);
const apiEstimateItemSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateItemResponse",
  estimateItemDataSchema
);
const apiEstimateItemCreatedSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateItemCreatedResponse",
  estimateItemCreatedDataSchema
);
const apiEstimateItemsReorderSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateItemsReorderResponse",
  estimateItemsReorderDataSchema
);
const apiEstimateItemsMoveSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateItemsMoveResponse",
  estimateItemsMoveDataSchema
);
const apiEstimateItemsBulkSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateItemsBulkResponse",
  estimateItemsBulkDataSchema
);
const apiEstimateBatchSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateBatchResponse",
  estimateBatchDataSchema
);
const apiEstimateSupplierComparisonsSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateSupplierComparisonsResponse",
  estimateSupplierComparisonsDataSchema
);
const apiEstimatePurchaseOrderDraftPreparationSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimatePurchaseOrderDraftPreparationResponse",
  z.union([estimatePurchaseOrderDraftPreparationDataSchema, purchaseReceiptSchema, z.null()])
);
const apiEstimatePurchaseOrderDraftCreationSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimatePurchaseOrderDraftCreationResponse",
  estimatePurchaseOrderDraftCreationDataSchema
);
const apiSourceReferenceReviewSchemaDefinition = schemaDefinition(
  "ApiSourceReferenceReviewResponse",
  z.strictObject({ ok: z.literal(true), data: sourceReferenceReviewSchema }),
  "output"
);
const apiSourceReferenceReadErrorSchemaDefinition = schemaDefinition(
  "ApiSourceReferenceReviewError",
  sourceReferenceReadErrorResponseSchema,
  "output"
);
const takeoffVectorPlanETagSchema = z.string().regex(/^"[0-9a-f]{64}-[0-9a-f]{32}"$/u);
const takeoffVectorPlanCacheHeaders = [
  responseHeader({ name: "ETag", description: "SHA-256 attesté du plan et empreinte de la version de l'objet lu, entre guillemets ; "
    + "absent quand rien ne garantit la copie (repli sur la pièce du dossier, objet sans version).",
    schemaName: "TakeoffVectorPlanETagHeader", schema: takeoffVectorPlanETagSchema, required: false }),
  responseHeader({ name: "Cache-Control", description: "Copie privée du navigateur, revalidée à chaque usage ; sans étiquette, rien n'est gardé.",
    schemaName: "TakeoffVectorPlanCacheControlHeader", schema: z.enum(["private, no-cache", "private, no-store"]), required: true }),
];
const takeoffVectorPlanNotModifiedHeaders = [
  responseHeader({ name: "ETag", description: "Étiquette de la copie que le navigateur détient, toujours actuelle.",
    schemaName: "TakeoffVectorPlanNotModifiedETagHeader", schema: takeoffVectorPlanETagSchema, required: true }),
  responseHeader({ name: "Cache-Control", description: "Copie privée du navigateur, revalidée à chaque usage.",
    schemaName: "TakeoffVectorPlanNotModifiedCacheControlHeader", schema: z.literal("private, no-cache"), required: true }),
];
const sourceReferenceCacheControlHeader = responseHeader({
  name: "Cache-Control",
  description: "Lecture authentifiée sans cache, y compris sur erreur.",
  schemaName: "SourceReferenceCacheControlHeader",
  schema: z.literal("private, no-store"),
  required: true,
});
function sourceReferenceReadResponse(description: string, success = false) {
  return {
    ...jsonResponse(description, success ? apiSourceReferenceReviewSchemaDefinition : apiSourceReferenceReadErrorSchemaDefinition),
    headers: [sourceReferenceCacheControlHeader],
  };
}
const apiSourceReferenceErrorSchemaDefinition = schemaDefinition("ApiSourceReferenceError", sourceReferenceErrorResponseSchema, "output");
const apiSourceReferencePreparationSchemaDefinition = schemaDefinition("ApiSourceReferencePreparationResponse", z.strictObject({ ok: z.literal(true), data: sourceReferencePreparationResultSchema }), "output");
const apiSourceReferenceConfirmationSchemaDefinition = schemaDefinition("ApiSourceReferenceConfirmationResponse", z.strictObject({ ok: z.literal(true), data: sourceReferenceConfirmationResultSchema }), "output");
const sourceReferenceOriginParameter = headerParameter({
  name: "Origin", description: "Origine HTTP(S) identique à celle de la requête ; absente, null ou étrangère refusée avant authentification.",
  schemaName: "SourceReferenceOriginHeader", schema: z.string().url(), required: true,
});
function sourceReferenceWriteResponses(result: typeof apiSourceReferencePreparationSchemaDefinition): Record<string, OpenApiResponseDefinition> {
  const response = (description: string, success = false): OpenApiResponseDefinition => ({
    ...jsonResponse(description, success ? result : apiSourceReferenceErrorSchemaDefinition), headers: [sourceReferenceCacheControlHeader],
  });
  return {
    "200": response("Demande identique déjà reçue : résultat canonique rejoué, sans nouvelle activation.", true),
    "201": response("Nouvelle demande traitée et résultat canonique vérifié.", true),
    "400": response("SOURCE_REVIEW_INVALID_INPUT : JSON/UTF8 invalide, type autre que application/json, identité, champ ou paramètre inconnu."),
    "401": response("UNAUTHORIZED : session absente ou invalide."),
    "403": response("SOURCE_REVIEW_WRITE_FORBIDDEN : origine refusée ou rôle sans droit d'écriture."),
    "404": response("SOURCE_REVIEW_ACCESS_DENIED : ressource inaccessible sans divulgation d'existence."),
    "409": response("SOURCE_REVIEW_STALE, BUSY, COPY_NOT_VERIFIED, REFERENCE_UNCHANGED, IDEMPOTENCY_CONFLICT, SOURCE_UNAVAILABLE ou REVISION_OVERFLOW : relire ou reprendre la même intention selon le cas."),
    "413": response("SOURCE_REVIEW_PAYLOAD_TOO_LARGE : corps dépassant 8192 octets effectifs, indépendamment de Content-Length."),
    "422": response("SOURCE_REVIEW_INVALID_SOURCE ou PDF_LIMIT_EXCEEDED : original non admissible, PDF invalide/chiffré, plus de 50 Mio ou 200 pages."),
    "500": response("INTERNAL_ERROR : résultat incohérent ou erreur inattendue sans détail interne."),
    "503": response("SOURCE_REVIEW_TEMPORARILY_UNAVAILABLE : interruption, délai ou dépendance indisponible ; résultat potentiellement déjà enregistré, reprendre la même clé."),
  };
}
const apiEstimateSuggestPricesSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateSuggestPricesResponse",
  estimateSuggestPricesDataSchema
);
const apiEstimateCategorySchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateCategoryResponse",
  estimateCategoryDataSchema
);
const apiEstimateLaborRoleSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateLaborRoleResponse",
  estimateLaborRoleDataSchema
);
const apiEstimateSuggestionRuleSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateSuggestionRuleResponse",
  estimateSuggestionRuleDataSchema
);
const apiEstimateSuggestionRuleFeedbackSchemaDefinition =
  successResponseSchemaDefinition(
    "ApiEstimateSuggestionRuleFeedbackResponse",
    estimateSuggestionRuleFeedbackDataSchema
  );
const apiEstimateSuggestionLearningStateSchemaDefinition =
  successResponseSchemaDefinition(
    "ApiEstimateSuggestionLearningStateResponse",
    estimateSuggestionLearningStateDataSchema
  );
const apiEstimateSuggestionLearningTrackSchemaDefinition =
  successResponseSchemaDefinition(
    "ApiEstimateSuggestionLearningTrackResponse",
    estimateSuggestionLearningTrackDataSchema
  );
const apiAdminSuggestionLearningStateSchemaDefinition =
  successResponseSchemaDefinition(
    "ApiAdminSuggestionLearningStateResponse",
    adminSuggestionLearningStateDataSchema
  );
const apiAdminSuggestionLearningPurgeSchemaDefinition =
  successResponseSchemaDefinition(
    "ApiAdminSuggestionLearningPurgeResponse",
    adminSuggestionLearningPurgeDataSchema
  );
const apiAdminAnomalyHistorySchemaDefinition =
  successResponseSchemaDefinition(
    "ApiAdminAnomalyHistoryResponse",
    anomalyHistoryDataSchema
  );
const apiEstimateEventsSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateEventsResponse",
  estimateEventsDataSchema
);
const apiEstimateGatingSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateGatingResponse",
  z.union([estimateGatingDataSchema, estimateSendBlockersSchema, editorGatingDataSchema])
);
const apiEstimateChangelogSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateChangelogResponse",
  estimateChangelogDataSchema
);
const apiEstimateExplanationSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateExplanationResponse",
  estimateExplanationDataSchema
);
const apiEstimateDraftLockSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateDraftLockResponse",
  estimateDraftLockDataSchema
);
const apiEstimateDraftLockReleaseSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateDraftLockReleaseResponse",
  estimateDraftLockReleaseDataSchema
);
const apiEstimateTemplatesSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateTemplatesResponse",
  estimateTemplatesDataSchema
);
const apiEstimateTemplateSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateTemplateResponse",
  estimateTemplateDataSchema
);
const apiEstimateTemplateDetailSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateTemplateDetailResponse",
  estimateTemplateDetailDataSchema
);
const apiEstimateInstantiateTemplateSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateInstantiateTemplateResponse",
  estimateInstantiateTemplateDataSchema
);
const apiEstimateAssembliesSchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateAssembliesResponse",
  estimateAssembliesDataSchema
);
const apiEstimateAssemblySchemaDefinition = successResponseSchemaDefinition(
  "ApiEstimateAssemblyResponse",
  estimateAssemblyDataSchema
);
const apiTakeoffJobListSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffJobListResponse",
  takeoffJobListDataSchema
);
const apiTakeoffJobDetailSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffJobDetailResponse",
  takeoffJobDetailDataSchema
);
const apiTakeoffJobActionSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffJobActionResponse",
  takeoffJobActionDataSchema
);
const apiTakeoffJobApplySchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffJobApplyResponse",
  takeoffJobApplyDataSchema
);
const apiTakeoffPreviewConversionSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffPreviewConversionResponse",
  takeoffPreviewConversionDataSchema
);
const apiTakeoffReviewContextSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffReviewContextResponse",
  takeoffReviewContextResponseSchema
);
const apiTakeoffPageContributionsSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffPageContributionsResponse",
  takeoffPageContributionsResponseSchema
);
const apiTakeoffPageReplacementSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffPageReplacementResponse",
  takeoffPageReplacementResponseSchema
);
const apiTakeoffSendPreviewSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffSendPreviewResponse",
  takeoffSendPreviewResponseSchema
);
const takeoffSendPreviewBody = jsonBody({
  name: "TakeoffSendPreviewRequest",
  description: "Destination et section choisies pour l'aperçu ; absentes, celles que l'aperçu propose.",
  schema: takeoffSendPreviewRequestSchema,
});
const takeoffSendDuplicatesBody = jsonBody({
  name: "TakeoffSendDuplicatesRequest",
  description: "Les choix de l'apercu affiche et son empreinte.",
  schema: takeoffSendDuplicatesRequestSchema,
});
const apiTakeoffSendDuplicatesSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffSendDuplicatesResponse",
  takeoffSendDuplicatesResponseSchema
);
const apiTakeoffItemSendPreviewSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffItemSendPreviewResponse",
  itemSendPreviewResponseSchema
);
const takeoffItemSendPreviewBody = jsonBody({
  name: "TakeoffItemSendPreviewRequest",
  description: "Destination, decoupage (ensemble, par niveau, par batiment), choix explicites du membre, chacun par la cle du point a "
    + "trancher que l'apercu a donnee, et decisions des pages deja au devis ; absents, ceux que l'apercu propose.",
  schema: itemSendPreviewRequestSchema,
});
const apiTakeoffItemSendConfirmSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffItemSendConfirmResponse",
  itemSendConfirmResponseSchema
);
const takeoffItemSendConfirmBody = jsonBody({
  name: "TakeoffItemSendConfirmRequest",
  description: "La demande de l'apercu telle que le membre l'a confirmee, avec sa cle d'intention (request_id) et l'empreinte du plan "
    + "montre (plan_digest). Aucune quantite, part, page, reglage ni prix : seulement des choix parmi ceux que l'apercu a offerts.",
  schema: itemSendConfirmRequestSchema,
});
const apiTakeoffSendSchemaDefinition = successResponseSchemaDefinition("ApiTakeoffSendResponse", takeoffSendResponseSchema);
const takeoffSendBody = jsonBody({
  name: "TakeoffSendRequest",
  description: "Confirmation de l'envoi : identifiant de la commande, empreinte de l'aperçu, destination, section et décisions.",
  schema: takeoffSendRequestSchema,
});
const takeoffPageReplacementBody = jsonBody({
  name: "TakeoffPageReplacementRequest",
  description: "Strategie, section cible et ajustements de mapping de l'assistant d'application.",
  schema: takeoffPageReplacementRequestSchema,
});
const takeoffLaunchPageContributionsBody = jsonBody({
  name: "TakeoffLaunchPageContributionsRequest",
  description: "Version cible et plans actifs du lancement (identifiant de fichier, empreinte, reference du plan, nom, pages choisies).",
  schema: takeoffLaunchPageContributionsRequestSchema,
});
const apiTakeoffPlanFileLocationSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffPlanFileLocationResponse",
  takeoffPlanFileLocationSchema
);
const apiTakeoffJobPlanLocationsSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffJobPlanLocationsResponse",
  takeoffJobPlanLocationsSchema
);
const takeoffPlanLocationSaveBody = jsonBody({
  name: "TakeoffPlanLocationSaveRequest",
  description: "Pour le batiment et le niveau de cette version du plan, le choix de l'operateur (suivre la lecture du plan, une valeur, ou a preciser), l'empreinte lue a l'affichage, la generation de la correction vue (0 avant la premiere) et, pour une valeur reprise d'une version precedente, cette correction a la generation proposee et les champs repris.",
  schema: takeoffPlanLocationSaveSchema,
});
const apiTakeoffVectorReadingSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffVectorReadingResponse",
  takeoffVectorReadingResponseSchema
);
const apiTakeoffRoomOutlineSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffRoomOutlineResponse", roomOutlineResponseSchema
);
const apiTakeoffSurfaceDeductionSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffSurfaceDeductionResponse", surfaceDeductionResponseSchema
);
const apiTakeoffJobCompareSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffJobCompareResponse",
  takeoffJobCompareDataSchema
);
const apiTakeoffDpgfComparisonSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffDpgfComparisonResponse",
  takeoffDpgfComparisonDataSchema
);
const apiTakeoffLineEvidencePanelSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffLineEvidencePanelResponse",
  takeoffLineEvidencePanelDataSchema
);
const apiTakeoffPriceSuggestionSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffPriceSuggestionResponse",
  takeoffPriceSuggestionResponseDataSchema
);
const apiTakeoffDpgfManualLinkSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffDpgfManualLinkResponse",
  takeoffDpgfManualLinkResponseDataSchema
);
const apiTakeoffReviewDecisionSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffReviewDecisionResponse",
  takeoffDpgfReviewDecisionResponseDataSchema
);
const apiTakeoffRiskRadarSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffRiskRadarResponse",
  takeoffRiskRadarDataSchema
);
const apiTakeoffRiskAlertStatusSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffRiskAlertStatusResponse",
  takeoffRiskAlertStatusResponseDataSchema
);
const apiTakeoffPriceSuggestionReviewSchemaDefinition =
  successResponseSchemaDefinition(
    "ApiTakeoffPriceSuggestionReviewResponse",
    takeoffPriceSuggestionReviewResponseDataSchema
  );
const apiTakeoffMetricsStatsSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffMetricsStatsResponse",
  takeoffMetricsDataSchema
);
const apiTakeoffMappingRulesSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffMappingRulesResponse",
  takeoffMappingRulesDataSchema
);
const apiTakeoffMappingRuleSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffMappingRuleResponse",
  takeoffMappingRuleDataSchema
);
const apiTakeoffMappingRuleDeleteSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffMappingRuleDeleteResponse",
  takeoffMappingRuleDeleteDataSchema
);
const apiTakeoffPlanSetsSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffPlanSetsResponse",
  takeoffPlanSetsDataSchema
);
const apiTakeoffPlanSetSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffPlanSetResponse",
  takeoffPlanSetDataSchema
);
const apiTakeoffPlanSetDeleteSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffPlanSetDeleteResponse",
  takeoffPlanSetDeleteDataSchema
);
const apiTakeoffPlanFilesSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffPlanFilesResponse",
  takeoffPlanFilesDataSchema
);
const apiTakeoffPlanFileSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffPlanFileResponse",
  takeoffPlanFileDataSchema
);
const apiTakeoffPlanFileSignedUploadSchemaDefinition =
  successResponseSchemaDefinition(
    "ApiTakeoffPlanFileSignedUploadResponse",
    takeoffPlanFileSignedUploadDataSchema
  );
const apiTakeoffPlanFileDeleteSchemaDefinition = successResponseSchemaDefinition(
  "ApiTakeoffPlanFileDeleteResponse",
  takeoffPlanFileDeleteDataSchema
);
const takeoffApiErrorSchemaDefinition = schemaDefinition(
  "TakeoffApiError",
  takeoffApiErrorSchema,
  "output"
);
const apiTakeoffFailureResponseSchemaDefinition = schemaDefinition(
  "ApiTakeoffFailureResponse",
  apiTakeoffFailureResponseSchema,
  "output"
);

export const openApiSharedSchemaDefinitions = {
  apiError: schemaDefinition("ApiError", apiErrorSchema, "output"),
  apiFailureResponse: schemaDefinition(
    "ApiFailureResponse",
    apiFailureResponseSchema,
    "output"
  ),
  apiSuccessUnknown: schemaDefinition(
    "ApiSuccessUnknown",
    apiSuccessUnknownSchema,
    "output"
  ),
  apiOutlierStateResponse: schemaDefinition(
    "ApiOutlierStateResponse",
    apiOutlierStateResponseSchema,
    "output"
  ),
  apiPdfStatusResponse: schemaDefinition(
    "ApiPdfStatusResponse",
    apiPdfStatusResponseSchema,
    "output"
  ),
  takeoffApiError: takeoffApiErrorSchemaDefinition,
  apiTakeoffFailureResponse: apiTakeoffFailureResponseSchemaDefinition,
};

const versionIdPathParameter = pathParameter({
  name: "versionId",
  description: "Identifiant UUID de la version de chiffrage.",
  schemaName: "VersionIdPathParameter",
  schema: uuidSchema,
});

const roleIdPathParameter = pathParameter({
  name: "roleId",
  description: "Identifiant UUID du role de main d'oeuvre.",
  schemaName: "RoleIdPathParameter",
  schema: uuidSchema,
});

const ruleIdPathParameter = pathParameter({
  name: "ruleId",
  description: "Identifiant UUID de la regle de suggestion.",
  schemaName: "RuleIdPathParameter",
  schema: uuidSchema,
});
const estimateLineIdPathParameter = pathParameter({
  name: "lineId",
  description: "Identifiant UUID de la ligne du devis.",
  schemaName: "EstimateLineIdPathParameter",
  schema: uuidSchema,
});
const estimateItemIdPathParameter = pathParameter({
  name: "itemId",
  description: "Identifiant UUID d'une ligne de la version.",
  schemaName: "EstimateItemIdPathParameter",
  schema: uuidSchema,
});
const takeoffRuleIdPathParameter = pathParameter({
  name: "ruleId",
  description: "Identifiant UUID de la regle de mapping Takeoff.",
  schemaName: "TakeoffRuleIdPathParameter",
  schema: uuidSchema,
});
const takeoffPlanSetIdPathParameter = pathParameter({
  name: "setId",
  description: "Identifiant UUID du set de plans.",
  schemaName: "TakeoffPlanSetIdPathParameter",
  schema: uuidSchema,
});
const takeoffPlanFileIdPathParameter = pathParameter({
  name: "fileId",
  description: "Identifiant UUID du plan dans le set.",
  schemaName: "TakeoffPlanFileIdPathParameter",
  schema: uuidSchema,
});
const takeoffJobIdPathParameter = pathParameter({
  name: "jobId",
  description: "Identifiant UUID du job takeoff.",
  schemaName: "TakeoffJobIdPathParameter",
  schema: uuidSchema,
});
const takeoffLineIdPathParameter = pathParameter({
  name: "lineId",
  description: "Identifiant UUID de la ligne DPGF cible.",
  schemaName: "TakeoffLineIdPathParameter",
  schema: uuidSchema,
});
const takeoffPriceSuggestionIdPathParameter = pathParameter({
  name: "suggestionId",
  description: "Identifiant UUID du snapshot de suggestion de prix.",
  schemaName: "TakeoffPriceSuggestionIdPathParameter",
  schema: uuidSchema,
});
const takeoffRiskAlertIdPathParameter = pathParameter({
  name: "alertId",
  description: "Identifiant UUID de l'alerte de risque.",
  schemaName: "TakeoffRiskAlertIdPathParameter",
  schema: uuidSchema,
});

const templateIdPathParameter = pathParameter({
  name: "templateId",
  description: "Identifiant UUID du template de chiffrage.",
  schemaName: "TemplateIdPathParameter",
  schema: uuidSchema,
});

const assemblyIdPathParameter = pathParameter({
  name: "assemblyId",
  description: "Identifiant UUID de l'ouvrage.",
  schemaName: "AssemblyIdPathParameter",
  schema: uuidSchema,
});

const ifMatchHeaderOptionalParameter = headerParameter({
  name: "if-match",
  description:
    "Jeton de concurrence optimistic lock (updated_at), prioritaire sur le body.",
  schemaName: "IfMatchHeaderParameter",
  schema: ifMatchHeaderSchema,
  required: false,
});

const ifMatchHeaderRequiredParameter = headerParameter({
  name: "if-match",
  description: "Jeton de concurrence obligatoire (updated_at).",
  schemaName: "IfMatchRequiredHeaderParameter",
  schema: ifMatchHeaderSchema,
  required: true,
});
const takeoffPlanSetEstimateVersionIdQueryParameter = queryParameter({
  name: "estimate_version_id",
  description: "Filtrer les sets de plans par version de chiffrage.",
  schemaName: "TakeoffPlanSetEstimateVersionIdQueryParameter",
  schema: uuidSchema,
  required: false,
});
const takeoffPlanSetLimitQueryParameter = queryParameter({
  name: "limit",
  description: "Nombre maximal de sets retournes (<= 100).",
  schemaName: "TakeoffPlanSetLimitQueryParameter",
  schema: takeoffPlanSetsLimitQuerySchema,
  required: false,
});
const takeoffPlanFileIncludeDownloadUrlQueryParameter = queryParameter({
  name: "include_download_url",
  description: "Quand true, ajoute une URL signee de consultation.",
  schemaName: "TakeoffPlanFileIncludeDownloadUrlQueryParameter",
  schema: takeoffPlanFilesIncludeDownloadUrlQuerySchema,
  required: false,
});
const takeoffJobEstimateVersionIdQueryParameter = queryParameter({
  name: "estimate_version_id",
  description: "Filtrer les jobs takeoff par version de chiffrage.",
  schemaName: "TakeoffJobEstimateVersionIdQueryParameter",
  schema: uuidSchema,
  required: false,
});
const takeoffJobStatusQueryParameter = queryParameter({
  name: "status",
  description: "Filtrer les jobs takeoff par statut.",
  schemaName: "TakeoffJobStatusQueryParameter",
  schema: takeoffJobStatusSchema,
  required: false,
});
const takeoffJobLevelQueryParameter = queryParameter({
  name: "level",
  description: "Filtrer les jobs takeoff par niveau A/B/C.",
  schemaName: "TakeoffJobLevelQueryParameter",
  schema: takeoffLevelSchema,
  required: false,
});
const takeoffJobsPeriodQueryParameter = queryParameter({
  name: "period",
  description: "Filtrer les jobs takeoff sur une periode relative (7d, 30d, 90d).",
  schemaName: "TakeoffJobsPeriodQueryParameter",
  schema: takeoffJobsPeriodQuerySchema,
  required: false,
});
const takeoffJobsLimitQueryParameter = queryParameter({
  name: "limit",
  description: "Nombre maximal de jobs retournes (<= 100).",
  schemaName: "TakeoffJobsLimitQueryParameter",
  schema: takeoffJobsLimitQuerySchema,
  required: false,
});
const takeoffJobsOffsetQueryParameter = queryParameter({
  name: "offset",
  description: "Position de depart pour la pagination des jobs.",
  schemaName: "TakeoffJobsOffsetQueryParameter",
  schema: takeoffJobsOffsetQuerySchema,
  required: false,
});
const takeoffJobItemsLimitQueryParameter = queryParameter({
  name: "items_limit",
  description: "Nombre maximal d'items du job retournes (<= 200).",
  schemaName: "TakeoffJobItemsLimitQueryParameter",
  schema: takeoffJobItemsLimitQuerySchema,
  required: false,
});
const takeoffJobItemsOffsetQueryParameter = queryParameter({
  name: "items_offset",
  description: "Position de depart pour la pagination des items d'un job.",
  schemaName: "TakeoffJobItemsOffsetQueryParameter",
  schema: takeoffJobItemsOffsetQuerySchema,
  required: false,
});
const takeoffCompareWithQueryParameter = queryParameter({
  name: "with",
  description: "Identifiant UUID de l'autre job takeoff a comparer.",
  schemaName: "TakeoffCompareWithQueryParameter",
  schema: uuidSchema,
  required: true,
});
const takeoffCompareThresholdQueryParameter = queryParameter({
  name: "threshold",
  description: "Seuil fuzzy de matching (entre 0.5 et 0.99, defaut 0.8).",
  schemaName: "TakeoffCompareThresholdQueryParameter",
  schema: takeoffCompareThresholdQuerySchema,
  required: false,
});
const takeoffDpgfCompareVersionIdQueryParameter = queryParameter({
  name: "version_id",
  description: "Version de chiffrage cible pour comparer les lignes DPGF au job takeoff.",
  schemaName: "TakeoffDpgfCompareVersionIdQueryParameter",
  schema: uuidSchema,
  required: true,
});
const takeoffPageContributionsVersionIdQueryParameter = queryParameter({
  name: "version_id",
  description: "Version de chiffrage revue : celle du metre, ou une copie dans laquelle il a ete repris. 404 si elle est illisible ou si le metre n'en fait pas partie.",
  schemaName: "TakeoffPageContributionsVersionIdQueryParameter",
  schema: uuidSchema,
  required: true,
});
const takeoffPriceSuggestionEstimateItemIdQueryParameter = queryParameter({
  name: "estimate_item_id",
  description: "Identifiant UUID de la ligne DPGF cible pour la suggestion de prix.",
  schemaName: "TakeoffPriceSuggestionEstimateItemIdQueryParameter",
  schema: uuidSchema,
  required: true,
});
const takeoffDpgfCompareCursorQueryParameter = queryParameter({
  name: "cursor",
  description: "Curseur opaque de pagination pour la comparaison DPGF.",
  schemaName: "TakeoffDpgfCompareCursorQueryParameter",
  schema: z.string().max(512),
  required: false,
});
const takeoffDpgfComparePageSizeQueryParameter = queryParameter({
  name: "page_size",
  description: "Nombre maximal de lignes de comparaison retournees (<= 200).",
  schemaName: "TakeoffDpgfComparePageSizeQueryParameter",
  schema: z.number().int().min(1).max(200),
  required: false,
});
const takeoffDpgfCompareViewQueryParameter = queryParameter({
  name: "view",
  description:
    "Filtre serveur de vue DPGF: toutes les lignes ou uniquement les exceptions.",
  schemaName: "TakeoffDpgfCompareViewQueryParameter",
  schema: takeoffDpgfComparisonViewSchema,
  required: false,
});
const takeoffRiskSeverityQueryParameter = queryParameter({
  name: "severity",
  description: "Filtre optionnel sur la severite du signal de risque.",
  schemaName: "TakeoffRiskSeverityQueryParameter",
  schema: takeoffRiskSeveritySchema,
  required: false,
});
const takeoffRiskStatusQueryParameter = queryParameter({
  name: "status",
  description: "Filtre optionnel sur le statut de revue du signal de risque.",
  schemaName: "TakeoffRiskStatusQueryParameter",
  schema: takeoffRiskStatusSchema,
  required: false,
});
const takeoffRiskScopeQueryParameter = queryParameter({
  name: "scope",
  description: "Filtre optionnel sur le scope du signal de risque.",
  schemaName: "TakeoffRiskScopeQueryParameter",
  schema: takeoffRiskScopeTypeSchema,
  required: false,
});
const takeoffRiskLotIdQueryParameter = queryParameter({
  name: "lot_id",
  description: "Filtre optionnel sur le lot associe a l'alerte.",
  schemaName: "TakeoffRiskLotIdQueryParameter",
  schema: uuidSchema,
  required: false,
});

const templatesSearchQueryParameter = queryParameter({
  name: "search",
  description: "Recherche textuelle sur le nom du template.",
  schemaName: "TemplatesSearchQueryParameter",
  schema: listEstimateTemplatesQuerySchema.shape.search,
  required: false,
});

const templatesLimitQueryParameter = queryParameter({
  name: "limit",
  description: "Nombre maximal de resultats (<= 100).",
  schemaName: "TemplatesLimitQueryParameter",
  schema: listEstimateTemplatesQuerySchema.shape.limit,
  required: false,
});

const templatesOrderQueryParameter = queryParameter({
  name: "order",
  description: "Ordre de tri des templates.",
  schemaName: "TemplatesOrderQueryParameter",
  schema: listEstimateTemplatesQuerySchema.shape.order,
  required: false,
});

const assembliesSearchQueryParameter = queryParameter({
  name: "search",
  description: "Recherche textuelle sur le nom de l'ouvrage.",
  schemaName: "AssembliesSearchQueryParameter",
  schema: listEstimateAssembliesQuerySchema.shape.search,
  required: false,
});

const assembliesLimitQueryParameter = queryParameter({
  name: "limit",
  description: "Nombre maximal de resultats (<= 100).",
  schemaName: "AssembliesLimitQueryParameter",
  schema: listEstimateAssembliesQuerySchema.shape.limit,
  required: false,
});

const assembliesOrderQueryParameter = queryParameter({
  name: "order",
  description: "Ordre de tri des ouvrages.",
  schemaName: "AssembliesOrderQueryParameter",
  schema: listEstimateAssembliesQuerySchema.shape.order,
  required: false,
});

const suggestPricesQueryParameter = queryParameter({
  name: "q",
  description: "Texte de recherche pour la suggestion de prix catalogue.",
  schemaName: "SuggestPricesQueryParameter",
  schema: suggestPricesQuerySchema,
  required: true,
});

const suggestPricesIncludeDraftsQueryParameter = queryParameter({
  name: "include_drafts",
  description:
    "Recherche volontaire : inclut les articles brouillons, signales par product_catalogue_status. Absent, seuls les articles valides sont suggeres.",
  schemaName: "SuggestPricesIncludeDraftsQueryParameter",
  schema: z.enum(["1", "true", "0", "false"]),
  required: false,
});

const changelogCompareQueryParameter = queryParameter({
  name: "compare",
  description: "UUID de la version à comparer. Par défaut, la version précédente accessible au membre dans la même affaire.",
  schemaName: "ChangelogCompareQueryParameter",
  schema: uuidSchema,
  required: false,
});

const changelogFormatQueryParameter = queryParameter({
  name: "format",
  description: "Format de rendu du changelog (json ou pdf).",
  schemaName: "ChangelogFormatQueryParameter",
  schema: changelogFormatQuerySchema,
  required: false,
});
const estimateExplanationDetailQueryParameter = queryParameter({
  name: "detail",
  description: "Quand 1, retourne aussi le detail narratif complet.",
  schemaName: "EstimateExplanationDetailQueryParameter",
  schema: estimateExplanationDetailQueryParamSchema,
  required: false,
});
const priceExplanationOriginHeader = headerParameter({
  name: "Origin",
  description: "Origine HTTP(S) de l’application.",
  schemaName: "PriceExplanationOriginHeader",
  schema: z.string().url(),
  required: true,
});
const estimateExplanationCompareVersionQueryParameter = queryParameter({
  name: "compare_version_id",
  description: "UUID de la version de comparaison pour expliquer le delta.",
  schemaName: "EstimateExplanationCompareVersionQueryParameter",
  schema: estimateDeltaExplanationQuerySchema.shape.compare_version_id,
  required: true,
});

const estimateDraftLockSessionHeaderParameter = headerParameter({
  name: "x-estimate-draft-lock-session-id",
  description:
    "Identifiant UUID stable de la page d'edition qui acquiert et utilise le verrou.",
  schemaName: "EstimateDraftLockSessionHeaderParameter",
  schema: uuidSchema,
  required: true,
});

const lockForceQueryParameter = queryParameter({
  name: "force",
  description: "Forcer l'operation de verrouillage/deverrouillage.",
  schemaName: "LockForceQueryParameter",
  schema: forceQuerySchema,
  required: false,
});

const batchDryRunQueryParameter = queryParameter({
  name: "dry_run",
  description: "Quand true, valide le lot sans écriture et renvoie ses montants avant et après.",
  schemaName: "BatchDryRunQueryParameter",
  schema: dryRunQuerySchema,
  required: false,
});

const pdfForceQueryParameter = queryParameter({
  name: "force",
  description: "Forcer une regeneration du PDF.",
  schemaName: "PdfForceQueryParameter",
  schema: forceQuerySchema,
  required: false,
});

const pdfFormatQueryParameter = queryParameter({
  name: "format",
  description: "Quand `json`, retourne le statut JSON au lieu d'une redirection.",
  schemaName: "PdfFormatQueryParameter",
  schema: pdfFormatQuerySchema,
  required: false,
});

const anomalyHistoryViewQueryParameter = queryParameter({
  name: "view",
  description:
    "Vue retournee : etat courant pagine, tendance, ou reponse historique complete.",
  schemaName: "AnomalyHistoryViewQueryParameter",
  schema: z.enum(["all", "current", "trend"]),
});
const anomalyHistoryFormatQueryParameter = queryParameter({
  name: "format",
  description: "Format JSON ou export CSV complet des anomalies filtrees.",
  schemaName: "AnomalyHistoryFormatQueryParameter",
  schema: z.enum(["json", "csv"]),
});
const anomalyHistoryPageQueryParameter = queryParameter({
  name: "page",
  description: "Page de la vue courante, a partir de 1.",
  schemaName: "AnomalyHistoryPageQueryParameter",
  schema: z.string().regex(/^[1-9]\d*$/u),
});
const anomalyHistorySizeQueryParameter = queryParameter({
  name: "size",
  description: "Nombre d'anomalies par page (25, 50 ou 100).",
  schemaName: "AnomalyHistorySizeQueryParameter",
  schema: z.enum(["25", "50", "100"]),
});
const anomalyHistorySearchQueryParameter = queryParameter({
  name: "search",
  description: "Recherche par projet ou version.",
  schemaName: "AnomalyHistorySearchQueryParameter",
  schema: z.string().trim().max(200),
});
const anomalyHistoryOwnerQueryParameter = queryParameter({
  name: "owner_user_id",
  description: "Identifiant du chiffreur.",
  schemaName: "AnomalyHistoryOwnerQueryParameter",
  schema: uuidSchema,
});
const anomalyHistoryFlagTypesQueryParameter = queryParameter({
  name: "flag_types",
  description: "Types d'anomalies separes par des virgules.",
  schemaName: "AnomalyHistoryFlagTypesQueryParameter",
  schema: z.string().trim().max(1000),
});
const anomalyHistoryDateFromQueryParameter = queryParameter({
  name: "date_from",
  description: "Debut de la periode de tendance (AAAA-MM-JJ).",
  schemaName: "AnomalyHistoryDateFromQueryParameter",
  schema: z.string().date(),
});
const anomalyHistoryDateToQueryParameter = queryParameter({
  name: "date_to",
  description: "Fin de la periode de tendance (AAAA-MM-JJ).",
  schemaName: "AnomalyHistoryDateToQueryParameter",
  schema: z.string().date(),
});

const assemblyPriceOptionsVersionIdQueryParameter = queryParameter({
  name: "versionId",
  description: "UUID de la version brouillon qui recevra les ouvrages.",
  schemaName: "AssemblyPriceOptionsVersionIdQueryParameter",
  schema: uuidSchema,
  required: true,
});

const assemblyPriceOptionsAssemblyIdsQueryParameter = queryParameter({
  name: "assemblyIds",
  description: "UUID des ouvrages à insérer (1 à 20), séparés par des virgules.",
  schemaName: "AssemblyPriceOptionsAssemblyIdsQueryParameter",
  schema: z.string().min(1),
  required: true,
});

const insertAssemblyVersionIdQueryParameter = queryParameter({
  name: "versionId",
  description: "UUID de la version recevant l'insertion de l'ouvrage.",
  schemaName: "InsertAssemblyVersionIdQueryParameter",
  schema: uuidSchema,
  required: true,
});

const pdfRedirectLocationHeader = responseHeader({
  name: "Location",
  description: "URL signee de telechargement du PDF genere.",
  schemaName: "PdfRedirectLocationHeader",
  schema: z.string().url(),
  required: true,
});

const exportContentDispositionHeader = responseHeader({
  name: "Content-Disposition",
  description: "Nom du fichier exporte.",
  schemaName: "ExportContentDispositionHeader",
  schema: z.string().min(1),
  required: true,
});

const exportProgressHeader = responseHeader({
  name: "X-Export-Progress",
  description: "Progression de l'export (0-100).",
  schemaName: "ExportProgressHeader",
  schema: z.string().regex(/^[0-9]{1,3}$/),
  required: false,
});

const createEstimateBody = jsonBody({
  name: "CreateEstimateRequest",
  description: "Payload de creation d'un chiffrage.",
  schema: createEstimateSchema,
});

const supplierPricesActionBody = jsonBody({
  name: "SupplierPricesActionBody",
  description:
    "Cree un article, un fournisseur, leur fiche unique et un tarif de facon atomique, ou modifie une ressource existante. La validite est limitee a six mois calendaires depuis valid_from ; une fin absente a la creation est calculee automatiquement.",
  schema: pricesActionSchema,
});

const patchEstimateVersionBody = jsonBody({
  name: "PatchEstimateVersionRequest",
  description: "Champs de mise a jour de la version de chiffrage.",
  schema: patchEstimateVersionSchema,
});

const patchEstimateStatusBody = jsonBody({
  name: "PatchEstimateStatusRequest",
  description: "Nouveau statut cible pour la version.",
  schema: patchEstimateStatusSchema,
});

const sendEstimateBody = jsonBody({
  name: "SendEstimateRequest",
  description: "Payload d'envoi d'email de devis (to/cc/subject/message).",
  schema: sendEstimateSchema,
});

const createVariantBody = jsonBody({
  name: "CreateEstimateVariantRequest",
  description: "Payload optionnel de creation de variante.",
  schema: createEstimateVariantSchema,
  required: false,
});

const promoteVariantBody = jsonBody({
  name: "PromoteEstimateVariantRequest",
  description: "Payload optionnel de promotion d'une variante.",
  schema: promoteEstimateVariantSchema,
  required: false,
});

const createEstimateItemBody = jsonBody({
  name: "CreateEstimateItemRequest",
  description: "Creation d'un item (section ou ligne).",
  schema: createEstimateItemSchema,
});

const estimateOfferChoiceBody = jsonBody({
  name: "EstimateLineOfferChoiceRequest",
  description: "Choix écrit dans l'offre d'une ligne (TI-682) : réserve d'une ligne « Non chiffrée » (base, motif et précision "
    + "internes) ou quantité provisionnelle d'une ligne chiffrée sur hypothèse du métré (base et précision internes, ce sur "
    + "quoi la quantité est établie et ce qui la confirmera, imprimés dans la phrase des précisions).",
  schema: estimateOfferChoiceInputSchema,
});

const updateEstimateItemBody = jsonBody({
  name: "UpdateEstimateItemRequest",
  description: "Mise a jour partielle d'un item.",
  schema: updateEstimateItemSchema,
});

const deleteEstimateItemBody = jsonBody({
  name: "DeleteEstimateItemRequest",
  description: "Suppression d'un item via son UUID.",
  schema: deleteEstimateItemSchema,
});

const reorderEstimateItemsBody = jsonBody({
  name: "ReorderEstimateItemsRequest",
  description: "Nouvel ordre des items sous un parent.",
  schema: reorderEstimateItemsSchema,
});

const moveEstimateItemBody = jsonBody({
  name: "MoveEstimateItemRequest",
  description:
    "Deplace un item vers un autre parent avec nouvel ordre source/cible.",
  schema: moveEstimateItemSchema,
});

const bulkUpdateEstimateItemsBody = jsonBody({
  name: "BulkUpdateEstimateItemsRequest",
  description: "Mise a jour en lot des items.",
  schema: bulkUpdateEstimateItemsRequestSchema,
});

const batchOperationsBody = jsonBody({
  name: "BatchEstimateOperationsRequest",
  description:
    "Opérations ordonnées et token de concurrence. operation_key UUID obligatoire pour toute écriture ; les anciens clients sans clé sont refusés avant effet avec ESTIMATE_BATCH_OPERATION_KEY_REQUIRED (recharger le client). Clé facultative pour dry_run. Limite HTTP configurable : 100 par défaut, plafond de 1000 opérations ; demande JSON de 1 Mio au plus. Aucun découpage automatique ni troncature.",
  schema: batchOperationsSchema,
});

const supplierComparisonsBody = jsonBody({
  name: "EstimateSupplierComparisonsRequest",
  description: "Liste des lignes a comparer par fournisseur.",
  schema: estimateSupplierComparisonsRequestSchema,
});

const createEstimatePurchaseOrderDraftsBody = jsonBody({
  name: "EstimatePurchaseOrderDraftsRequest",
  description:
    "Creation explicite de brouillons de commandes depuis les choix fournisseur deja retenus.",
  schema: estimatePurchaseOrderDraftsCreateSchema,
});

const createCategoryBody = jsonBody({
  name: "CreateEstimateCategoryRequest",
  description: "Creation d'une categorie de ligne.",
  schema: createEstimateCategorySchema,
});

const createLaborRoleBody = jsonBody({
  name: "CreateLaborRoleRequest",
  description: "Creation d'un role de main d'oeuvre.",
  schema: createLaborRoleSchema,
});

const updateLaborRoleBody = jsonBody({
  name: "UpdateLaborRoleRequest",
  description: "Mise a jour d'un role de main d'oeuvre.",
  schema: updateLaborRoleSchema,
});

const createSuggestionRuleBody = jsonBody({
  name: "CreateSuggestionRuleRequest",
  description: "Creation d'une regle de suggestion.",
  schema: createSuggestionRuleSchema,
});

const updateSuggestionRuleBody = jsonBody({
  name: "UpdateSuggestionRuleRequest",
  description: "Mise a jour d'une regle de suggestion.",
  schema: updateSuggestionRuleSchema,
});

const suggestionRuleFeedbackBody = jsonBody({
  name: "SuggestionRuleFeedbackRequest",
  description: "Feedback utilisateur sur une suggestion appliquee.",
  schema: suggestionRuleFeedbackSchema,
});

const trackSuggestionCorrectionsBody = jsonBody({
  name: "TrackSuggestionCorrectionsRequest",
  description: "Corrections appliquees pour alimenter le learning de suggestion.",
  schema: trackSuggestionCorrectionsSchema,
});

const reviewSuggestionLearningBody = jsonBody({
  name: "ReviewSuggestionLearningRequest",
  description: "Action admin de validation, rejet ou reset d'une correction apprise.",
  schema: reviewSuggestionLearningSchema,
});

const purgeSuggestionLearningBody = jsonBody({
  name: "PurgeSuggestionLearningRequest",
  description: "Purge de l'historique de corrections selon la retention cible.",
  schema: purgeSuggestionLearningSchema,
});

const outlierToggleBody = jsonBody({
  name: "ToggleOutlierDismissRequest",
  description: "Activation/desactivation du dismissal d'un outlier.",
  schema: toggleOutlierDismissSchema,
});

const createTemplateFromVersionBody = jsonBody({
  name: "CreateEstimateTemplateFromVersionRequest",
  description: "Creation d'un template a partir d'une version existante.",
  schema: createEstimateTemplateFromVersionSchema,
});

const updateTemplateBody = jsonBody({
  name: "UpdateEstimateTemplateRequest",
  description: "Mise a jour d'un template existant.",
  schema: updateEstimateTemplateSchema,
});

const instantiateTemplateBody = jsonBody({
  name: "InstantiateEstimateFromTemplateRequest",
  description: "Creation d'un chiffrage depuis un template.",
  schema: instantiateEstimateFromTemplateSchema,
});

const duplicateTemplateBody = jsonBody({
  name: "DuplicateEstimateTemplateRequest",
  description: "Payload optionnel de duplication de template.",
  schema: duplicateEstimateTemplateSchema,
  required: false,
});

const createAssemblyBody = jsonBody({
  name: "CreateEstimateAssemblyRequest",
  description: "Creation d'un ouvrage compose de lignes et de sous-ouvrages.",
  schema: createEstimateAssemblySchema,
});

const updateAssemblyBody = jsonBody({
  name: "UpdateEstimateAssemblyRequest",
  description: "Mise a jour d'un ouvrage.",
  schema: updateEstimateAssemblySchema,
});

const createDimensionVariantsBody = jsonBody({
  name: "CreateDimensionVariantsRequest",
  description: "Kits à créer depuis un kit modèle, un par dimension : nom, et pour chaque ligne du modèle l'article retenu et la quantité.",
  schema: createDimensionVariantsSchema,
});

const insertAssemblyBody = jsonBody({
  name: "InsertAssemblyIntoVersionBodyRequest",
  description: "Position optionnelle d'insertion de l'ouvrage.",
  schema: insertAssemblyIntoVersionBodySchema,
  required: false,
});
const generateEstimatePdfBody = jsonBody({
  name: "GenerateEstimatePdfRequest",
  description: "Options de mise en page appliquees a la generation du devis PDF.",
  schema: z.object({ layout: estimatePdfLayoutSchema.optional() }),
  required: false,
});
const applyTakeoffJobBody = jsonBody({
  name: "ApplyTakeoffJobRequest",
  description:
    "Payload d'application Takeoff (strategie et section cible optionnelle). Forcage administrateur : override=true avec, "
    + "pour chaque ligne bloquee, un motif code (forced_items) et l'indice de sa justification (forced_justifications, "
    + "10 a 500 caracteres, chacune enregistree une fois).",
  schema: takeoffJobApplyRequestSchema,
});
const previewTakeoffConversionBody = jsonBody({
  name: "PreviewTakeoffConversionRequest",
  description:
    "Payload de simulation de conversion mapping (meme contrat que l'apply final).",
  schema: takeoffJobApplyRequestSchema,
});
const createTakeoffMappingRuleBody = jsonBody({
  name: "CreateTakeoffMappingRuleRequest",
  description: "Creation d'une regle de mapping Takeoff.",
  schema: takeoffMappingRuleCreateSchema,
});
const patchTakeoffMappingRuleBody = jsonBody({
  name: "PatchTakeoffMappingRuleRequest",
  description: "Mise a jour partielle d'une regle de mapping Takeoff.",
  schema: takeoffMappingRulePatchSchema,
});
const createTakeoffPlanSetBody = jsonBody({
  name: "CreateTakeoffPlanSetRequest",
  description: "Creation d'un set de plans rattache a une version de chiffrage.",
  schema: takeoffPlanSetCreateSchema,
});
const createTakeoffPlanFileBody = jsonBody({
  name: "CreateTakeoffPlanFileRequest",
  description:
    "Creation des metadonnees d'un PDF et generation d'un upload signe court terme.",
  schema: takeoffPlanFileCreateSchema,
});
const putTakeoffDpgfManualLinkBody = jsonBody({
  name: "PutTakeoffDpgfManualLinkRequest",
  description:
    "Creation, remplacement ou suppression de liens manuels entre une ligne DPGF et un ou plusieurs items takeoff.",
  schema: takeoffDpgfManualLinkRequestSchema,
});
const patchTakeoffReviewDecisionBody = jsonBody({
  name: "PatchTakeoffReviewDecisionRequest",
  description:
    "Decision humaine explicite appliquee a une ligne DPGF avec justification optionnelle.",
  schema: takeoffDpgfReviewDecisionRequestSchema,
});
const postTakeoffPriceSuggestionBody = jsonBody({
  name: "PostTakeoffPriceSuggestionRequest",
  description:
    "Demande ou recalcule un snapshot serveur de suggestion de prix explicable pour une ligne DPGF.",
  schema: takeoffPriceSuggestionRequestSchema,
});
const patchTakeoffPriceSuggestionReviewBody = jsonBody({
  name: "PatchTakeoffPriceSuggestionReviewRequest",
  description:
    "Validation humaine explicite d'une suggestion de prix, avec action choisie et note obligatoire.",
  schema: takeoffPriceSuggestionReviewRequestSchema,
});
const patchTakeoffRiskAlertStatusBody = jsonBody({
  name: "PatchTakeoffRiskAlertStatusRequest",
  description:
    "Changement explicite du statut d'une alerte de risque, avec note humaine obligatoire pour assumed / false_positive.",
  schema: takeoffRiskAlertStatusRequestSchema,
});

const mappingRulesErrorResponses: Record<string, OpenApiResponseDefinition> = {
  "400": jsonResponse(
    "Requete invalide ou payload non conforme.",
    openApiSharedSchemaDefinitions.apiFailureResponse
  ),
  "401": jsonResponse(
    "Authentification requise.",
    openApiSharedSchemaDefinitions.apiFailureResponse
  ),
  "403": jsonResponse(
    "Acces interdit.",
    openApiSharedSchemaDefinitions.apiFailureResponse
  ),
  "404": jsonResponse(
    "Ressource introuvable.",
    openApiSharedSchemaDefinitions.apiFailureResponse
  ),
  "409": jsonResponse(
    "Conflit metier ou de concurrence.",
    openApiSharedSchemaDefinitions.apiFailureResponse
  ),
  "422": jsonResponse(
    "Validation metier echouee.",
    openApiSharedSchemaDefinitions.apiFailureResponse
  ),
  "500": jsonResponse(
    "Erreur interne serveur.",
    openApiSharedSchemaDefinitions.apiFailureResponse
  ),
};
const takeoffPlanErrorResponses: Record<string, OpenApiResponseDefinition> = {
  "400": jsonResponse(
    "Requete invalide ou payload non conforme.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
  "401": jsonResponse(
    "Authentification requise.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
  "403": jsonResponse(
    "Acces interdit.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
  "404": jsonResponse(
    "Set de plans ou fichier introuvable.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
  "409": jsonResponse(
    "Conflit metier ou de concurrence.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
  "422": jsonResponse(
    "Validation metier echouee.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
  "500": jsonResponse(
    "Erreur interne serveur.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
};
const takeoffPlanUploadErrorResponses: Record<string, OpenApiResponseDefinition> = {
  ...takeoffPlanErrorResponses,
  "413": jsonResponse(
    "Fichier trop volumineux (maximum 50 Mo).",
    apiTakeoffFailureResponseSchemaDefinition
  ),
};
const takeoffJobsErrorResponses: Record<string, OpenApiResponseDefinition> = {
  "400": jsonResponse(
    "Requete invalide ou payload non conforme.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
  "401": jsonResponse(
    "Authentification requise.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
  "403": jsonResponse(
    "Acces interdit.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
  "404": jsonResponse(
    "Job takeoff introuvable.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
  "409": jsonResponse(
    "Conflit metier ou de concurrence.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
  "422": jsonResponse(
    "Validation metier echouee.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
  "500": jsonResponse(
    "Erreur interne serveur.",
    apiTakeoffFailureResponseSchemaDefinition
  ),
};

const apiOutlierStateSchemaDefinition =
  openApiSharedSchemaDefinitions.apiOutlierStateResponse;
const apiPdfStatusSchemaDefinition = openApiSharedSchemaDefinitions.apiPdfStatusResponse;
const apiEstimatePdfLayoutConfigurationSchemaDefinition = schemaDefinition(
  "ApiEstimatePdfLayoutConfigurationResponse",
  successEnvelopeSchema(estimatePdfLayoutConfigurationSchema),
  "output"
);

// TI-690: restates the contract type; the annotation fails to compile if they drift.
const costingWorkbookImportReportSchema: z.ZodType<CostingWorkbookImportReport> = z.object({
  confirmed: z.boolean(),
  articles: z.number().int().min(0),
  new_articles: z.number().int().min(0),
  import_batch_id: z.uuid().nullable().optional(),
  review_tenant_id: z.uuid().optional(),
  proposed_articles: z.array(z.object({ row: z.number().int().positive(), without_supply_type: z.boolean() })).optional(),
  supply_types: z.array(z.object({ id: z.string(), code: z.string(), name: z.string() })).optional(),
  catalogue_differences: z.array(z.object({
    row: z.number().int().positive(), product_id: z.string(), unit_price_cents: z.number().int(),
    unit: z.string().nullable(), is_active: z.boolean(),
  })).optional(),
  catalogue_matches: z.array(z.object({
    row: z.number().int().positive(), product_id: z.string(), matched_by: z.literal("imported_code"),
    reference: z.string().nullable(), designation: z.string(),
  })).optional(),
  already_in_catalogue: z.number().int().min(0),
  without_supply_type: z.number().int().min(0),
  supplier_references_not_imported: z.number().int().min(0),
  issues: z.array(z.object({ row: z.number().int().positive(), reference: z.string().nullable(), message: z.string() })),
  issue_count: z.number().int().min(0),
  sections: z.number().int().min(0),
});

export const openApiOperationsRegistry: OpenApiOperationDefinition[] = [
  ...sourceCoverageOperations,
  ...materialRequestOperations,
  {
    method: "get",
    path: "/api/products/reference-suggestion",
    summary: "Proposer une référence interne d’article",
    description: "Suggestion provisoire réservée aux administrateurs et aux ingénieurs, qui ajoutent des articles. L’insertion attribue la référence définitive si le champ est vide, sans réserver la suggestion ni modifier un article existant. « naming » est la nomenclature enregistrée et activée par l’entreprise, absente sinon ou quand elle ne peut pas être lue : le formulaire en tire la référence d’un article d’après ses caractéristiques, et « reference », le numéro automatique, reste la valeur de repli.",
    tags: ["Catalogue"],
    responses: {
      "200": jsonResponse("Référence proposée.", schemaDefinition(
        "ProductReferenceSuggestionResponse",
        successEnvelopeSchema(z.object({ reference: z.string().min(1), naming: productReferenceNamingSchema.optional() })), "output"
      )),
      "401": jsonResponse("Authentification requise.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "403": jsonResponse("Administrateur ou ingénieur requis.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "500": jsonResponse("Suggestion indisponible.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "get",
    path: "/api/catalogue/reference-price",
    summary: "Proposer un prix de référence comparable",
    description: "Moyenne des dernières offres valables en euros, une par fournisseur, pour la quantité et l’unité de référence. Le filtre de transport est facultatif. Alerte si (max-min)/min > 15 %, sans exclusion liée à cet écart. Lecture seule.",
    tags: ["Catalogue"],
    parameters: [
      queryParameter({ name: "product_id", description: "Article à examiner.", schemaName: "ReferencePriceProductId", schema: uuidSchema, required: true }),
      queryParameter({ name: "quantity", description: "Quantité de référence, sinon celle du produit.", schemaName: "ReferencePriceQuantity", schema: z.number().positive().max(999999999.999), required: false }),
      queryParameter({ name: "transport_mode", description: "Filtre facultatif. Omettre pour reprendre la référence validée ou choisir any pour inclure aussi les offres sans précision.", schemaName: "ReferencePriceTransport", schema: z.enum(["included", "excluded", "any"]), required: false }),
    ],
    responses: {
      "200": jsonResponse("Proposition, exclusions et dernière validation.", successResponseSchemaDefinition("ApiReferencePriceProposal", referencePriceResponseSchema)),
      "400": jsonResponse("Paramètres invalides.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "401": jsonResponse("Authentification requise.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "404": jsonResponse("Article introuvable dans le tenant actif.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "503": jsonResponse("Migration de référence non activée.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "post",
    path: "/api/catalogue/reference-price",
    summary: "Valider ou retirer une référence, ou préciser le transport d’une offre",
    description: "Réservé aux administrateurs du tenant actif. La validation vérifie l’empreinte de la proposition et conserve auteur, date et sources. Un transport omis reprend le filtre enregistré. La valeur nulle valide une proposition sans filtre. Un prix manuel exige une justification. Le retrait vérifie la version affichée et journalise le passage à un prix manquant. Les coûts des devis existants sont conservés.",
    tags: ["Catalogue"],
    requestBody: jsonBody({ name: "ReferencePriceAction", description: "Validation, retrait explicite ou condition de transport.", schema: referencePriceActionSchema }),
    responses: {
      "200": jsonResponse("Décision enregistrée."),
      "400": jsonResponse("Requête invalide.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "401": jsonResponse("Authentification requise.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "403": jsonResponse("Responsable autorisé requis.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "404": jsonResponse("Article introuvable dans le tenant actif.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "409": jsonResponse("La proposition, l’offre ou la référence a changé.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "503": jsonResponse("Migration de référence non activée.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "get",
    path: "/api/catalogue/reference-price/history",
    summary: "Consulter l’historique des prix de référence d’un article",
    description: "Validations et retraits de l’entreprise active, les plus récents en premier. Dix événements par page.",
    tags: ["Catalogue"],
    parameters: [
      queryParameter({ name: "product_id", description: "Article à examiner.", schemaName: "ReferencePriceProductId", schema: uuidSchema, required: true }),
      queryParameter({ name: "page", description: "Page des événements, à partir de 1.", schemaName: "ReferencePriceHistoryPage", schema: z.number().int().min(1).max(10000000), required: false }),
    ],
    responses: {
      "200": jsonResponse("Historique des décisions.", successResponseSchemaDefinition("ApiReferencePriceHistory", referencePriceHistorySchema)),
      "400": jsonResponse("Paramètres invalides.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "401": jsonResponse("Authentification requise.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "404": jsonResponse("Article introuvable dans le tenant actif.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "503": jsonResponse("Migration de référence non activée.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "post",
    path: "/api/catalogue/workbook-import",
    summary: "Importer un classeur d’articles en articles brouillons",
    description: `Lit les lignes d’un onglet d’articles (telles que SheetJS les lit, ${COSTING_WORKBOOK_MAX_ROWS} au plus, corps de 4 Mio au plus) : l’onglet All_data du classeur de chiffrage, ou toute liste d’articles. Seules les colonnes « ID » (référence) et « Caractéristique » (désignation) sont requises, sous ces noms, dans une des dix premières lignes ; les autres colonnes lues sont facultatives (« Unité », « PR. FO » pour le prix, « Type FO » pour la famille, « F1_nom » et « F1_ref » pour un fournisseur…). L’écran d’import renomme lui-même les en-têtes usuels d’une liste (« Référence », « Désignation », « Prix HT »…) avant l’envoi ; un autre client envoie les noms attendus. Un onglet qui nomme une colonne « Type_ligne » est lu comme le classeur de chiffrage : seules ses lignes « Art » sont des articles, un code de type de fourniture est inféré de la famille et du libellé, et le préfixe « DB_<onglet>__ » d’un import antérieur est ignoré quand les références sont comparées ; un onglet qui nomme trois au moins de « Fiabilité (/10) », « F1_URL », « F2_nom », « F2_ref », « F2_URL », « F3_nom », « F3_ref », « F3_URL » sans nommer « Type_ligne » est refusé (422) plutôt que lu comme une liste ; layout=costing, que l’écran envoie quand l’onglet a la forme du classeur (onglet All_data, ou deux en-têtes propres au classeur), fait aussi refuser (422, ${COSTING_WORKBOOK_FORMAT}) des lignes sans « Type_ligne » ; layout=list ou absent laisse les lignes seules décider, comme avant ce champ. Sans cette colonne, toute ligne qui a une référence ou une désignation est un article, aucun type de fourniture n’est inféré et les références sont comparées telles qu’écrites ; une colonne nommée par son propre nom et aussi par un en-tête usuel (« ID » et « Référence ») n’est pas lue, et l’onglet est refusé si c’est la référence ou la désignation. Crée en brouillon les seuls articles dont la référence manque au catalogue de l’entreprise active (un article importé puis renommé reste reconnu par sa référence d’origine) ; un article présent n’est jamais modifié. Chaque brouillon porte le prix lu dans « PR. FO » (unit_price_cents, arrondi au centime) ; ses valeurs de pose lues dans « h MO » (heures par unité, quatre décimales), « K FO » et « K MO », vides si la cellule l’est (une valeur illisible est signalée et laissée vide), et le rôle de main-d’œuvre du membre (actif, de l’entreprise active) dont le nom ou l’abréviation est le « Type MO » de la ligne (un type qui n’en désigne pas un seul est signalé et laissé vide) ; son type de fourniture peut être choisi par ligne (supply_type_rows), par famille de l’onglet (supply_type_families), ou par code inféré (supply_types), dans cet ordre. Par défaut, il reçoit le type de l’entreprise qui porte le code inféré, ou aucun quand rien n’est inféré. L’aperçu donne les types de fourniture de l’entreprise, les articles déjà présents dont le prix de référence ou l’unité diffère du classeur (catalogue_differences), et les lignes d’articles déjà présents reconnues par le code sous lequel l’article a été importé, et non par sa référence, qui a changé depuis (catalogue_matches, avec l’article de l’entreprise active qu’elles désignent), sans les modifier. Les références fournisseur des nouveaux articles sont comptées. La reprise des références a sa propre action. confirm=false : aperçu, rien n’est écrit. À la confirmation, expected_tenant_id reprend le review_tenant_id de l’aperçu : s’il diffère de l’entreprise active, rien n’est écrit (409). selected_rows limite le lot aux lignes Excel sélectionnées et requiert expected_tenant_id. Une ligne de la sélection devenue indisponible refuse le lot avant toute écriture. Réservé à qui ajoute des articles (administrateurs, ingénieurs). Écrit par lots de 500, sans transaction d’ensemble : un lot refusé n’écrit rien et arrête l’import ; quand des lots précédents ont créé des brouillons, la réponse porte le statut du lot refusé (400, 403 ou 409), le code ${COSTING_WORKBOOK_IMPORT_INCOMPLETE} et details.report (ce qui a été créé). Relancer le même classeur crée le reste.`,
    tags: ["Catalogue"],
    requestBody: jsonBody({ name: "CostingWorkbookImport", description: "Lignes de l’onglet lu, confirmation et types de fourniture choisis à l’écran.", schema: costingWorkbookArticlesSchema }),
    responses: {
      "200": jsonResponse("Rapport de l’aperçu ou de l’import.", successResponseSchemaDefinition("ApiCostingWorkbookImportReport", costingWorkbookImportReportSchema)),
      "400": jsonResponse(`Corps invalide, ou lot de brouillons refusé par la base (${COSTING_WORKBOOK_IMPORT_INCOMPLETE} et details.report quand des lots précédents ont créé des brouillons).`, openApiSharedSchemaDefinitions.apiFailureResponse),
      "401": jsonResponse("Authentification requise.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "403": jsonResponse(`Administrateur ou ingénieur requis, entreprise active différente de celle de l’import, ou bloc refusé par les droits du catalogue (${COSTING_WORKBOOK_IMPORT_INCOMPLETE} et details.report quand des blocs précédents ont créé des brouillons).`, openApiSharedSchemaDefinitions.apiFailureResponse),
      "409": jsonResponse(`Un article du classeur a été ajouté entre-temps, l’annulation de cet import a commencé, l’entreprise prévue a changé ou ne correspond pas au lot d’import, ou un calcul de devis est en cours (${COSTING_WORKBOOK_IMPORT_INCOMPLETE} et details.report quand des blocs précédents ont créé des brouillons).`, openApiSharedSchemaDefinitions.apiFailureResponse),
      "413": jsonResponse("Corps de plus de 4 Mio.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "422": jsonResponse(`Onglet sans colonne de référence ou de désignation, dont plusieurs en-têtes peuvent l’être, ou de la forme du classeur de chiffrage sans « Type_ligne » (${COSTING_WORKBOOK_FORMAT}), ou type de fourniture choisi absent de l’entreprise (${COSTING_WORKBOOK_SUPPLY_TYPE_UNKNOWN}).`, openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "post",
    path: "/api/catalogue/workbook-import/supplier-references",
    summary: "Reprendre les références fournisseur d’un classeur d’articles",
    description: "Aperçu en lecture seule avec confirm=false. La confirmation exige l’empreinte de cet aperçu. La reprise rattache les références aux articles actifs modifiables et aux fournisseurs actifs identifiés sans ambiguïté dans l’entreprise sélectionnée. Le lot crée des liaisons inactives, à vérifier. L’aperçu donne une cellule source par référence proposée ; après confirmation, la même liste est celle des références importées. Le rapport donne les lignes à examiner et leur motif, avec ce que le catalogue détient (code déjà enregistré, fiches homonymes), dont les sources de prix écartées des références à reprendre et les références d’articles que l’import des brouillons du même onglet crée (article_to_create). Chaque référence proposée dit comment son article a été reconnu (matched_by : par sa référence, ou par le code sous lequel il a été importé) et donne sa désignation. layout se lit comme pour l’import des brouillons. Si plusieurs adresses produit accompagnent le même code, la référence est importée sans lien et le rapport signale product_url_omitted. Si un nom est associé à un fournisseur archivé, le rapport indique le fournisseur et le droit de retirer cette association dans archived_supplier_alias. Les liaisons existantes et les prix sont conservés.",
    tags: ["Catalogue"],
    requestBody: jsonBody({ name: "CostingWorkbookSupplierReferences", description: "Lignes de l’onglet lu (les mêmes que pour l’import des brouillons) et empreinte de l’aperçu à la confirmation.", schema: costingWorkbookSupplierReferencesSchema }),
    responses: {
      "200": jsonResponse("Rapport de la reprise.", successResponseSchemaDefinition("ApiCostingWorkbookSupplierReferenceReport", costingWorkbookSupplierReferenceReportSchema)),
      "400": jsonResponse("Corps invalide ou empreinte manquante.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "401": jsonResponse("Authentification requise.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "403": jsonResponse("Administrateur ou ingénieur requis.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "409": jsonResponse("Aperçu périmé. Actualisez-le avant de confirmer.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "413": jsonResponse("Corps de plus de 4 Mio.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "422": jsonResponse(`Onglet d’une autre forme que celle du classeur de chiffrage, ou annoncé de cette forme (layout=costing) sans « Type_ligne » (${COSTING_WORKBOOK_FORMAT}).`, openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "post",
    path: "/api/catalogue/workbook-import/kits",
    summary: "Importer les kits d’un classeur de chiffrage comme ouvrages",
    description: "Lit les onglets « Kits » et « Kits_Lignes » du classeur de chiffrage, tels que SheetJS les lit (cellules brutes), et propose un ouvrage par kit dans la bibliothèque de l’entreprise active. Un ouvrage créé est un brouillon (review_state draft) : il entre dans un devis une fois validé. Un kit dont un ouvrage de l’entreprise porte déjà le code (reference_code) est laissé tel quel (already_in_library) ; un nom déjà pris reçoit le code du kit en suffixe (renamed). Chaque ligne garde la désignation, la quantité, K FO, K MO et les heures du kit pour sa quantité (h MO du classeur par unité × quantité). Une ligne dont le code du classeur désigne un seul article actif de l’entreprise (référence ou code d’import) est liée à cet article (product_id) : elle est chiffrée à son prix de référence courant, qu’elle suit dans la bibliothèque ; le PR FO du classeur (arrondi au centime, demi vers le haut) reste dans source_metadata (workbook_unit_cost_cents), et l’aperçu compte les lignes où il diffère du prix de référence (linked_price_differs) et les articles sans prix de référence (linked_without_reference_price). Un composant que le catalogue n’a pas est gardé sans article, au PR FO du classeur, et listé (unresolved_components). Le type de main-d’œuvre est rattaché au rôle de l’utilisateur qui porte son nom ou son abréviation, ou au rôle choisi (labor_roles) ; la famille (Type FO) au type d’approvisionnement de même code. Les lignes dont les heures pour la quantité ne tiennent pas en trois décimales sont listées (hours_inexact) : arrondies, elles gardent les heures par unité du classeur (source_metadata.hours_per_unit), qu'un devis au moteur 3 reprend. confirm=false : aperçu, rien n’est écrit. La confirmation exige l’empreinte de l’aperçu et crée les ouvrages un par un (replace_estimate_assembly_contents pour les lignes) ; un ouvrage dont les lignes sont refusées est retiré et listé. Réservé aux administrateurs et aux chiffreurs.",
    tags: ["Catalogue"],
    requestBody: jsonBody({ name: "CostingWorkbookKits", description: "Lignes des onglets « Kits » et « Kits_Lignes », rôles choisis par type de main-d’œuvre, et empreinte de l’aperçu à la confirmation.", schema: costingWorkbookKitsSchema }),
    responses: {
      "200": jsonResponse("Rapport de l’aperçu ou de la création des ouvrages.", successResponseSchemaDefinition("ApiCostingWorkbookKitsReport", costingWorkbookKitsReportSchema)),
      "400": jsonResponse("Corps invalide ou empreinte manquante.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "401": jsonResponse("Authentification requise.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "403": jsonResponse("Administrateur ou chiffreur requis.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "409": jsonResponse("Aperçu périmé : bibliothèque d’ouvrages ou catalogue modifiés depuis. Actualisez l’aperçu avant de confirmer.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "413": jsonResponse("Corps de plus de 4 Mio.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "post",
    path: "/api/catalogue/workbook-import/supplier-prices",
    summary: "Importer les prix fournisseur datés d’un classeur de chiffrage",
    description: "Lit les onglets « Achats » (prix actuel et deux anciens prix, chacun avec sa date et son document) et « Fournisseurs » (prix relevé et prix précédent, datés) du classeur de chiffrage, tels que SheetJS les lit (cellules brutes : une date est son numéro de série Excel, lu en jours sans fuseau horaire ; date1904 pour un classeur qui compte depuis 1904). Un prix est rattaché à l’article actif de l’entreprise active dont le code du classeur (« ID (nous) ») est la référence ou le code d’import, ou, sans ID, à l’unique article dont le catalogue connaît déjà la référence chez ce fournisseur. Le fournisseur est trouvé par son nom ou par un nom associé (supplier_aliases) ; un libellé qui ne désigne pas de fournisseur (numéro, estimation interne, devis nommé) est listé à part. Un prix plus fin que le centime est arrondi au centime le plus proche (demi vers le haut) et le rapport le dit (rounded_from). Un prix déjà présent pour la même date, le même fournisseur et la quantité 1 est conservé (already_registered) ; un prix en double dans le classeur garde le premier. Chaque prix non importé est listé avec son motif. confirm=false : aperçu, rien n’est écrit. La confirmation exige l’empreinte de l’aperçu et écrit dans une transaction (apply_product_price_template) la référence fournisseur de l’article et un tarif par date (valid_from = date du classeur), avec en note le classeur, l’onglet, la ligne et le document. Réservé à qui ajoute des articles (administrateurs, ingénieurs).",
    tags: ["Catalogue"],
    requestBody: jsonBody({ name: "CostingWorkbookPurchases", description: "Lignes des onglets « Achats » et « Fournisseurs », et empreinte de l’aperçu à la confirmation.", schema: costingWorkbookPurchasesSchema }),
    responses: {
      "200": jsonResponse("Rapport de l’aperçu ou de l’import des prix.", successResponseSchemaDefinition("ApiCostingWorkbookPurchasesReport", costingWorkbookPurchasesReportSchema)),
      "400": jsonResponse("Corps invalide, onglets absents ou empreinte manquante.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "401": jsonResponse("Authentification requise.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "403": jsonResponse("Administrateur ou ingénieur requis.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "409": jsonResponse("Aperçu périmé, catalogue modifié depuis, ou autre import de tarifs en cours. Actualisez l’aperçu avant de confirmer.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "413": jsonResponse("Corps de plus de 4 Mio.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "post",
    path: "/api/prices",
    summary: "Gerer les prix fournisseurs",
    description:
      "Cree atomiquement un article et/ou un fournisseur inconnus, leur fiche fournisseur unique et un tarif. Permet aussi de modifier un tarif ou sa fiche fournisseur par des actions distinctes. La reference laissee vide d'un nouvel article suit la regle de POST /api/products : format de la nomenclature enregistree et activee par l'entreprise quand l'article indique ce que ce format demande, sinon numero automatique ; une reference deja prise repond 409 PRODUCT_REFERENCE_TAKEN avec l'article qui la porte quand il est lisible.",
    tags: ["Catalogue"],
    requestBody: supplierPricesActionBody,
    responses: {
      "200": jsonResponse("Ressource mise a jour avec succes."),
      "201": jsonResponse("Tarif fournisseur cree avec succes."),
      "400": jsonResponse(
        "Requete invalide ou payload non conforme.",
        openApiSharedSchemaDefinitions.apiFailureResponse
      ),
      "401": jsonResponse(
        "Authentification requise.",
        openApiSharedSchemaDefinitions.apiFailureResponse
      ),
      "403": jsonResponse(
        "Acces interdit.",
        openApiSharedSchemaDefinitions.apiFailureResponse
      ),
      "404": jsonResponse(
        "Ressource introuvable, notamment si la fiche article-fournisseur à modifier a disparu.",
        openApiSharedSchemaDefinitions.apiFailureResponse
      ),
      "409": jsonResponse(
        "Conflit de reference ou d'URL avec la fiche fournisseur existante.",
        openApiSharedSchemaDefinitions.apiFailureResponse
      ),
      "500": jsonResponse(
        "Erreur interne serveur.",
        openApiSharedSchemaDefinitions.apiFailureResponse
      ),
    },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs",
    summary: "Lister les jobs Takeoff",
    description:
      "Retourne les jobs takeoff du tenant courant avec filtres, compteurs par statut et pagination. Les filtres d’affaire et de version peuvent être combinés.",
    tags: ["Takeoff"],
    parameters: [
      queryParameter({ name: "project_id", description: "Filtrer les métrés par affaire.", schemaName: "TakeoffJobProjectIdQueryParameter", schema: uuidSchema, required: false }),
      takeoffJobEstimateVersionIdQueryParameter,
      takeoffJobStatusQueryParameter,
      takeoffJobLevelQueryParameter,
      takeoffJobsPeriodQueryParameter,
      takeoffJobsLimitQueryParameter,
      takeoffJobsOffsetQueryParameter,
    ],
    responses: {
      "200": jsonResponse(
        "Jobs takeoff retournes.",
        apiTakeoffJobListSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/stats",
    summary: "Consulter les metriques agregees des jobs Takeoff",
    description:
      "Retourne les KPI admin de consommation et fiabilite des jobs Takeoff avec filtres de periode et niveau.",
    tags: ["Takeoff"],
    parameters: [takeoffJobsPeriodQueryParameter, takeoffJobLevelQueryParameter],
    responses: {
      "200": jsonResponse(
        "Metriques takeoff retournees.",
        apiTakeoffMetricsStatsSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}",
    summary: "Recuperer le detail d'un job Takeoff",
    description:
      "Retourne le job, son resultat d'extraction et ses items avec pagination explicite.",
    tags: ["Takeoff"],
    parameters: [
      takeoffJobIdPathParameter,
      takeoffJobItemsLimitQueryParameter,
      takeoffJobItemsOffsetQueryParameter,
    ],
    responses: {
      "200": {
        description: "Détail complet par défaut. Envoyer le type de revue seul dans Accept pour obtenir les lignes à jour par groupes de une à cinq pages consécutives de la taille demandée. Reprendre après la dernière ligne reçue. Le premier groupe contient le métré, les avertissements, les tableaux, la confiance et les métadonnées du résultat disponible. Les groupes suivants contiennent l’identifiant du métré et les pages de lignes.",
        contents: [
          { contentType: "application/json", schema: apiTakeoffJobDetailSchemaDefinition },
          { contentType: JOB_REVIEW_MEDIA_TYPE, schema: successResponseSchemaDefinition("ApiTakeoffJobReviewPage", takeoffJobReviewPageSchema) },
        ],
      },
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}/review-context",
    summary: "Recommandations financieres du controle cible",
    description: "Montants commerciaux du devis et du lot, avec impacts estimes des ecarts ; les montants inconnus restent explicites. Avertissements non bloquants. item_pricing (TI-701) : chaque ligne de metre retenue rattachee a une ligne de devis, au prix unitaire de celle-ci (null hors statut chiffre) et avec son lot ; la revue ciblee en tire ses filtres « Gros montants » et « Non chiffre ». Version scellee : listes vides.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    responses: {
      "200": jsonResponse("Contexte du controle cible.", apiTakeoffReviewContextSchemaDefinition),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}/page-contributions",
    summary: "Pages du metre deja au devis par un autre metre",
    description:
      "Lecture seule (TI-682) : pour chaque page de plan que ce metre lit et que la version de devis revue porte deja par un autre metre, ce metre anterieur et le nombre de lignes qu'il y a apportees ; les lignes sans plan ni page sont comptees, non comparees. Avertissement, aucune decision.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter, takeoffPageContributionsVersionIdQueryParameter],
    responses: {
      "200": jsonResponse("Pages deja au devis.", apiTakeoffPageContributionsSchemaDefinition),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/page-replacement",
    summary: "Proposition de remplacement des pages deja au devis",
    description:
      "Lecture seule (TI-682, lot D) : pour chaque page de ce metre que sa propre version de devis porte deja par un autre metre, les lignes du devis anterieures (quantite mesuree, quantite modifiee a la main), les lignes du nouveau metre et les paires proposees (meme designation et meme unite, meme reseau, designation proche). Les lignes que le plan de mapping ignore ou integre a un ouvrage sont ecartees. Les decisions sont envoyees avec l'application (page_decisions) et revalidees par la base. TI-723 : sur une version DPGF, dpgf_merge_refusals nomme chaque ligne que « Fusionner » enverrait sur une ligne DPGF hors du rapprochement, que la base refuse (TAKEOFF_DPGF_QUANTITY_MAPPING_CONFLICT).",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: takeoffPageReplacementBody,
    responses: {
      "200": jsonResponse("Proposition par page.", apiTakeoffPageReplacementSchemaDefinition),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/send-to-estimate/preview",
    summary: "Apercu de l'envoi d'un metre d'affaire au tableau de chiffrage",
    description:
      "Lecture seule (lot 2, M2) : destination proposee (premier brouillon a creer, brouillon de l'affaire, copie d'une version emise), section, lignes envoyees, lignes deja au devis qui recoivent une part, regles sans effet sur les prix, reserves, controles evalues pour cette destination (doublons et couverture entre metres, plus differes) et pages deja au devis. L'empreinte est renvoyee a la confirmation. N'ecrit rien : ni devis, ni version, ni section, ni quantite.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: takeoffSendPreviewBody,
    responses: {
      "200": jsonResponse("Apercu de l'envoi.", apiTakeoffSendPreviewSchemaDefinition),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/send-to-estimate/duplicates",
    summary: "Compter une seule fois les longueurs dessinees sur deux feuilles",
    description:
      "Recalcule l'apercu de l'envoi, le refuse (409) si son empreinte differe de celle affichee, puis reduit ou ecarte dans le metre, ensemble ou pas du tout, les lignes en double certain que l'apercu montre (public.settle_takeoff_duplicates_for_review). N'ecrit rien dans un devis. Chaque ligne garde son motif et peut etre retablie avant l'envoi.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: takeoffSendDuplicatesBody,
    responses: {
      "200": jsonResponse("Lignes comptees une seule fois.", apiTakeoffSendDuplicatesSchemaDefinition),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/item-send/preview",
    summary: "Apercu de l'envoi par poste des reponses d'un plan",
    description:
      "Lecture seule (lot 4) : pour l'analyse d'un plan lue contre la liste des postes, ce que deviendrait le devis : premier brouillon a creer, sections (lot puis famille de la liste, compartiment du decoupage), lignes creees ou alimentees (ligne du DPGF a sa place, ligne d'un envoi anterieur du meme poste), quantites avant et apres, reference, saisie, mesure et quantite retenue, lignes non envoyees et leur motif, points a trancher et leurs choix, lectures non additionnees, apports de page et regles sans effet sur les prix. Le comptage vérifié porte la révision des repères. Un total vérifié précédent est montré avec la quantité qui le remplace ou le motif qui le protège. Avec review_measures, les rapprochements individuels à confirmer dans le devis apparaissent dans measure_reviews et entrent dans l’empreinte du plan. Avec vertical_parts, les parts verticales actives des postes du plan apparaissent dans vertical_parts : elles ne partent avec aucun plan et n’entrent ni dans le plan d’écriture ni dans son empreinte. Moteur 3 seul. N'ecrit rien. Tant que les reponses par poste ne sont pas enregistrees, repond 409.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: takeoffItemSendPreviewBody,
    responses: {
      "200": jsonResponse("Apercu de l'envoi par poste.", apiTakeoffItemSendPreviewSchemaDefinition),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/item-send/revision",
    summary: "Corriger un apport déjà envoyé au devis",
    description: "Lit les apports par version, prépare les corrections de repères, de saisie ou de source et confirme leur différence dans le brouillon réservé. Une confirmation identique retrouve son reçu après émission. Un aperçu périmé répond 409.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: jsonBody({ name: "TakeoffContributionRevisionRequest", description: "Action du membre sur le reçu du devis.", schema: revisionRequestSchema }),
    responses: {
      "200": jsonResponse("Apports, aperçu ou reçu de correction.", successResponseSchemaDefinition("ApiTakeoffContributionRevisionResponse", revisionResponseSchema)),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/item-send/redistribution",
    summary: "Redistribuer les apports confirmés d’un poste du devis",
    description: "Liste les destinations et postes de l’affaire, prévisualise leur découpage ou confirme l’aperçu sous le bail du membre.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: jsonBody({ name: "TakeoffRedistributionRequest", description: "Action et sélection du membre.", schema: redistributionRequestSchema }),
    responses: {
      "200": jsonResponse("Sélection, aperçu ou reçu.", successResponseSchemaDefinition("ApiTakeoffRedistributionResponse", redistributionResponseSchema)),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/item-send/confirm",
    summary: "Confirmer l'envoi par poste des reponses d'un plan",
    description:
      "Lot 4 : recalcule le plan d'ecriture depuis les faits enregistres et les choix du membre, comme l'apercu, le refuse (409) si son empreinte differe de celle confirmee, puis l'ecrivain du serveur (public.send_takeoff_item_plan, role de service, membre authentifie en parametre) relit chaque droit apres ses attentes et ecrit en une transaction : premier brouillon (cree comme « Creer un devis »), sections, lignes creees ou alimentees, parts par poste, pages et recu. Une meme cle d'intention renvoie son recu ; un autre plan sous la meme cle est un conflit (409). Lorsque le nouvel aperçu contient des rapprochements individuels, le membre les vérifie et transmet measure_reviews_checked avec review_measures et l’empreinte affichée. Une révision de repères différente expire l’aperçu, même à quantité égale. Le code TAKEOFF_ITEM_SEND_VERIFIED_TOTAL_INDIVISIBLE (409) protège un total vérifié si le nouvel envoi le laisserait coexister avec une autre quantité du même plan. Chaque refus dit au membre pourquoi ; rien n'est ecrit.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: takeoffItemSendConfirmBody,
    responses: {
      "200": jsonResponse("Recu de l'envoi par poste.", apiTakeoffItemSendConfirmSchemaDefinition),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/send-to-estimate",
    summary: "Envoyer un metre d'affaire au tableau de chiffrage",
    description:
      "Lot 2, M2 : recalcule l'apercu, le refuse (409) si son empreinte differe de celle confirmee, puis cree le premier brouillon ou la copie, rattache le metre, ecrit ses controles pour cette destination, applique les lignes et enregistre un recu, dans une seule transaction (public.send_takeoff_job). Le rejeu d'une meme commande (request_id) renvoie son recu sans rien ecrire de nouveau.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: takeoffSendBody,
    responses: {
      "200": jsonResponse("Recu de l'envoi.", apiTakeoffSendSchemaDefinition),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/page-contributions",
    summary: "Pages des plans d'un lancement deja au devis",
    description:
      "Lecture seule (TI-682), avant un lancement : les pages des plans choisis que la version cible porte deja par un metre, avec ce metre et son nombre de lignes. N'ecrit rien.",
    tags: ["Takeoff"],
    requestBody: takeoffLaunchPageContributionsBody,
    responses: {
      "200": jsonResponse("Pages deja au devis.", apiTakeoffPageContributionsSchemaDefinition),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}/vector-pages",
    summary: "Recuperer la lecture vectorielle d'un job Takeoff",
    description:
      "Retourne les pages lues dans les vecteurs du plan (echelle, groupes, detection, surfaces imprimees) et la geometrie de leurs items mesures, en metres ; pour un PDF televerse directement (pages sans plan_file_id), son URL signee (10 min).",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Lecture vectorielle du job takeoff retournee.",
        apiTakeoffVectorReadingSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
      "413": jsonResponse(
        "Lecture vectorielle trop volumineuse pour etre affichee (pages, geometries ou segments).",
        apiTakeoffFailureResponseSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/surface-deductions",
    summary: "Proposer, corriger ou retirer une zone de déduction",
    description: "La surface et la page proviennent de la lecture vectorielle. Une écriture exige la feuille retenue, une échelle utilisable pour la surface, la révision des déductions et une clé de geste.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: jsonBody({
      name: "TakeoffSurfaceDeductionCommand",
      description: "Point à examiner ou correction d'un contour, en mètres depuis le coin supérieur gauche de la feuille.",
      schema: surfaceDeductionCommandSchema,
    }),
    responses: {
      "200": jsonResponse("Contour proposé ou rapport recalculé.", apiTakeoffSurfaceDeductionSchemaDefinition),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/room-outlines",
    summary: "Proposer, valider, modifier ou retirer un contour de pièce sur une feuille",
    description: "La feuille provient de la lecture vectorielle. Une proposition, unitaire ou par lot sur toute la feuille, ne modifie rien ; la validation exige la feuille retenue, une échelle utilisable, une désignation et une clé de geste. La modification et le retrait d’une pièce enregistrée exigent sa clé de geste et son horodatage `updated_at` tel que lu ; un retrait exclut la ligne avec un motif et conserve son tracé.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: jsonBody({
      name: "TakeoffRoomOutlineCommand",
      description: "Point à examiner, polygone proposé, détection par lot, contour de pièce validé, modification ou retrait d’une pièce enregistrée ; coordonnées en mètres depuis le coin supérieur gauche.",
      schema: roomOutlineCommandSchema,
    }),
    responses: {
      "200": jsonResponse("Contour proposé avec surface et chevauchements, pièces proposées par lot, pièce enregistrée, modifiée ou retirée.", apiTakeoffRoomOutlineSchemaDefinition),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}/vector-pages/{pageId}/pipe-traces",
    summary: "Relire les parcours validés sur une feuille",
    description: "Relit les preuves conservées sur la révision mesurée avec les droits de la feuille.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter, pathParameter({ name: "pageId", description: "Identifiant de la feuille lue.",
      schemaName: "TakeoffVectorPageIdPathParameter", schema: uuidSchema }), queryParameter({name:"after", description:"Dernier reçu de la page précédente.",schemaName:"TakeoffPipeTraceCursor",schema:uuidSchema})],
    responses: { "200": jsonResponse("Preuve du parcours sur la feuille.", successResponseSchemaDefinition("ApiTakeoffPipeTraceHistory", pipeTraceHistorySchema)), ...takeoffJobsErrorResponses },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/vector-pages/{pageId}/pipe-traces",
    summary: "Valider le parcours d’une conduite",
    description: "Reconstitue le parcours sur les axes attestés et conserve la preuve de la validation.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter, pathParameter({ name: "pageId", description: "Identifiant de la feuille lue.",
      schemaName: "TakeoffVectorPageIdPathParameter", schema: uuidSchema })],
    requestBody: jsonBody({ name: "TakeoffPipeTraceCommand", description: "Départ, choix aux bifurcations et révision contrôlée.", schema: pipeTraceCommandSchema }),
    responses: { "200": jsonResponse("Preuve du parcours sur la feuille.", successResponseSchemaDefinition("ApiTakeoffPipeTraceValidation", pipeTraceValidationSchema)), ...takeoffJobsErrorResponses },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}/vector-pages/{pageId}/correspondences",
    summary: "Relire les couleurs associées à un réseau sur une page",
    description: "Liste les associations en cours de la page, couleur et réseau, saisies par les membres de l’entreprise active.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter, pathParameter({ name: "pageId", description: "Identifiant de la feuille lue.",
      schemaName: "TakeoffVectorPageIdPathParameter", schema: uuidSchema })],
    responses: { "200": jsonResponse("Associations en cours sur la page.", successResponseSchemaDefinition("ApiTakeoffVectorCorrespondences", userCorrespondenceListSchema)), ...takeoffJobsErrorResponses },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/vector-pages/{pageId}/correspondences",
    summary: "Associer une couleur du plan à un réseau",
    description: "Relit la page avec la couleur touchée associée au réseau et donne la longueur mesurée (preview), l’enregistre si la longueur n’a pas changé (save) ou retire une association (remove). La longueur ne va au devis que par la saisie confirmée du membre.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter, pathParameter({ name: "pageId", description: "Identifiant de la feuille lue.",
      schemaName: "TakeoffVectorPageIdPathParameter", schema: uuidSchema })],
    requestBody: jsonBody({ name: "TakeoffVectorCorrespondenceCommand", description: "Aperçu, enregistrement ou retrait d’une association.", schema: userCorrespondenceCommandSchema }),
    responses: { "200": jsonResponse("Aperçu, refus motivé, association enregistrée ou retirée.", successResponseSchemaDefinition("ApiTakeoffVectorCorrespondenceAnswer", userCorrespondenceAnswerSchema)), ...takeoffJobsErrorResponses },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/vector-pages/{pageId}/calibration-check",
    summary: "Contrôler la calibration avec une seconde cote",
    description: "Enregistre un contrôle de la révision lue. Une contradiction rouvre les mesures concernées sans changer leur quantité.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter, pathParameter({ name: "pageId", description: "Identifiant de la feuille lue.",
      schemaName: "TakeoffVectorPageIdPathParameter", schema: uuidSchema })],
    requestBody: jsonBody({ name: "TakeoffCalibrationCheckRequest", description: "Deux cotes distinctes sur la feuille et empreinte de son PDF.",
      schema: saveCalibrationCheckInputSchema }),
    responses: {
      "200": jsonResponse("Contrôle enregistré et nombre de mesures rouvertes.",
        successResponseSchemaDefinition("ApiTakeoffCalibrationCheckResponse", saveCalibrationCheckResultSchema)),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/vector-pages/{pageId}/surface-basis",
    summary: "Déclarer la base des surfaces imprimées d’une feuille",
    description: "Enregistre la source, contrôle la révision et recalcule les comparaisons concernées. Une déclaration nulle retire la base de la feuille.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter, pathParameter({ name: "pageId", description: "Identifiant de la feuille lue.",
      schemaName: "TakeoffVectorPageIdPathParameter", schema: uuidSchema })],
    requestBody: jsonBody({ name: "TakeoffPageSurfaceBasisRequest", description: "Révision lue et déclaration fondée sur une source.",
      schema: savePageSurfaceBasisSchema }),
    responses: { "200": jsonResponse("État enregistré et nombre de lignes rouvertes.",
      successResponseSchemaDefinition("ApiTakeoffPageSurfaceBasisResponse", pageSurfaceBasisResultSchema)), ...takeoffJobsErrorResponses },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}/vector-plans/{fileId}",
    summary: "Lire le PDF attesté par un métré sans devis",
    description: "Renvoie le PDF complet si le métré est lisible, si sa préparation atteste le plan et si les octets actuels correspondent au SHA-256 attesté. L'ETag joint le SHA-256 attesté à la version de l'objet stocké : le navigateur garde le PDF et le redemande à chaque usage ; une copie à jour reçoit 304 sans nouveau téléchargement, une fois les droits recontrôlés et l'objet trouvé inchangé. Un objet remplacé ou supprimé répond comme une première lecture ; un membre sans accès reçoit le même refus qu'en l'absence d'en-tête conditionnel. Le repli sur la pièce du dossier (projectId, decisionId) ne garde rien : ni ETag ni 304. Pas de réponse partielle : Accept-Ranges: none.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter, takeoffPlanFileIdPathParameter, headerParameter({
      name: "If-None-Match", description: "ETag d'une copie déjà reçue (forme faible et liste acceptées ; « * » ne vaut pas copie).",
      schemaName: "TakeoffVectorPlanIfNoneMatchHeader", schema: z.string(),
    })],
    responses: {
      "200": { description: "Octets PDF vérifiés.", contents: [{ contentType: "application/pdf" }], headers: takeoffVectorPlanCacheHeaders },
      "304": { description: "La copie du navigateur porte le SHA-256 attesté et la version actuelle de l'objet, vérifiée par la lecture qui l'a envoyée : rien n'est renvoyé.",
        headers: takeoffVectorPlanNotModifiedHeaders },
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}/plan-locations",
    summary: "Batiment et niveau des plans lus par un metre",
    description:
      "Lecture seule (lot 3) : pour chaque plan que la preparation du metre atteste, la version lue (source et SHA-256), la lecture du cartouche de ces octets s'ils sont encore ceux du plan, la correction d'un operateur pour cette version et, sinon, celle d'une version precedente comme proposition a verifier ; la copie actuelle quand le dossier a remplace celle lue. Descriptif : ni la revue des lignes ni l'envoi ne l'utilisent encore.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    responses: {
      "200": jsonResponse("Localisation des plans du metre.", apiTakeoffJobPlanLocationsSchemaDefinition),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}/compare",
    summary: "Comparer deux jobs Takeoff",
    description:
      "Compare le job courant avec un autre job du meme document et retourne les deltas (ajoutes, supprimes, modifies, inchanges).",
    tags: ["Takeoff"],
    parameters: [
      takeoffJobIdPathParameter,
      takeoffCompareWithQueryParameter,
      takeoffCompareThresholdQueryParameter,
    ],
    responses: {
      "200": jsonResponse(
        "Comparaison des jobs takeoff retournee.",
        apiTakeoffJobCompareSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}/dpgf-compare",
    summary: "Comparer un job Takeoff au DPGF de la version",
    description:
      "Retourne la comparaison entre les lignes DPGF d'une version et les items extraits du job takeoff, avec preuves, confiance, decisions humaines et pagination cursor.",
    tags: ["Takeoff"],
    parameters: [
      takeoffJobIdPathParameter,
      takeoffDpgfCompareVersionIdQueryParameter,
      takeoffDpgfCompareCursorQueryParameter,
      takeoffDpgfComparePageSizeQueryParameter,
      takeoffDpgfCompareViewQueryParameter,
      queryParameter({
        name: "mode",
        description: "Le mode lecture calcule le rapprochement sans synchroniser les preuves de ligne.",
        schemaName: "TakeoffDpgfCompareModeQueryParameter",
        schema: z.literal("lecture"),
        required: false,
      }),
      takeoffCompareThresholdQueryParameter,
    ],
    responses: {
      "200": {
        description: "Comparaison complète par défaut. Envoyer le type de résumé seul dans Accept pour les compteurs, ou le type de quantités seul avec mode=lecture et view=all pour les quantités à comparer au devis. Sans page_size, la représentation des quantités regroupe jusqu’à 2 000 lignes par réponse. Avec page_size, elle respecte la limite demandée de 1 à 200 lignes. Une ligne non liée, hors périmètre ou sans quantité retenue calculable renvoie null. Une ligne liée peut conserver les apports antérieurs en l’absence de nouvelle mesure. Chaque page reste validée. Le mode lecture ne synchronise aucune preuve. Avec page_size=200 et sans mode, le type de revue seul dans Accept regroupe jusqu’à cinq pages de détail avec les mêmes candidats. Seule la page demandée peut synchroniser ses preuves. Les pages supplémentaires ne sont incluses que si les preuves sont à jour et la réponse regroupée tient dans 3 Mio avant compression. La première page conserve sa taille habituelle. Reprendre au next_cursor de la dernière page tant qu’il est renseigné. Dans les autres cas, la demande de revue renvoie une page complète ordinaire.",
        contents: [
          { contentType: "application/json", schema: apiTakeoffDpgfComparisonSchemaDefinition },
          { contentType: DPGF_REVIEW_MEDIA_TYPE,
            schema: successResponseSchemaDefinition("ApiTakeoffDpgfReviewResponse", takeoffDpgfReviewResponseSchema) },
          { contentType: DPGF_QUANTITIES_MEDIA_TYPE,
            schema: successResponseSchemaDefinition("ApiTakeoffDpgfQuantitiesResponse", takeoffDpgfQuantitiesResponseSchema) },
          { contentType: DPGF_SUMMARY_MEDIA_TYPE,
            schema: successResponseSchemaDefinition("ApiTakeoffDpgfSummaryResponse", takeoffDpgfSummaryResponseSchema) },
        ],
      },
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}/lines/{lineId}/evidence",
    summary: "Charger le panneau preuves d'une ligne DPGF",
    description:
      "Retourne les preuves actives et l'historique remplace/invalide d'une ligne DPGF pour une version et un job takeoff donnes.",
    tags: ["Takeoff"],
    parameters: [
      takeoffJobIdPathParameter,
      takeoffLineIdPathParameter,
      takeoffDpgfCompareVersionIdQueryParameter,
    ],
    responses: {
      "200": jsonResponse(
        "Panneau preuves de la ligne retourne.",
        apiTakeoffLineEvidencePanelSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}/price-suggestions",
    summary: "Charger le snapshot actif de suggestion de prix d'une ligne",
    description:
      "Retourne le snapshot actif de fourchette de prix, ses sources, sa confiance et son statut de revue pour une ligne DPGF donnee.",
    tags: ["Takeoff"],
    parameters: [
      takeoffJobIdPathParameter,
      takeoffDpgfCompareVersionIdQueryParameter,
      takeoffPriceSuggestionEstimateItemIdQueryParameter,
    ],
    responses: {
      "200": jsonResponse(
        "Suggestion de prix active retournee.",
        apiTakeoffPriceSuggestionSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/price-suggestions",
    summary: "Calculer et persister un snapshot de suggestion de prix",
    description:
      "Calcule cote serveur une fourchette de prix explicable a partir des sources disponibles, persiste le snapshot courant et ne modifie jamais la ligne de devis.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: postTakeoffPriceSuggestionBody,
    responses: {
      "200": jsonResponse(
        "Suggestion de prix calculee et persistee.",
        apiTakeoffPriceSuggestionSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "patch",
    path: "/api/takeoff/jobs/{jobId}/price-suggestions/{suggestionId}",
    summary: "Enregistrer la revue humaine d'une suggestion de prix",
    description:
      "Applique explicitement une borne, conserve le prix courant ou rejette la suggestion. Une note humaine explicite est obligatoire et aucune application n'est silencieuse.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter, takeoffPriceSuggestionIdPathParameter],
    requestBody: patchTakeoffPriceSuggestionReviewBody,
    responses: {
      "200": jsonResponse(
        "Revue de suggestion de prix enregistree.",
        apiTakeoffPriceSuggestionReviewSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "patch",
    path: "/api/takeoff/jobs/{jobId}/dpgf-link",
    summary: "Enregistrer un lien manuel DPGF",
    description:
      "Cree, remplace ou supprime un ensemble de liens manuels entre une ligne DPGF de la version et des items takeoff du job.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: putTakeoffDpgfManualLinkBody,
    responses: {
      "200": jsonResponse(
        "Lien manuel DPGF enregistre.",
        apiTakeoffDpgfManualLinkSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "patch",
    path: "/api/takeoff/jobs/{jobId}/review-decision",
    summary: "Enregistrer une decision humaine de revue DPGF",
    description:
      "Persiste une decision humaine explicite sur une ligne DPGF, avec provenance et justification optionnelle.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: patchTakeoffReviewDecisionBody,
    responses: {
      "200": jsonResponse(
        "Decision de revue DPGF enregistree.",
        apiTakeoffReviewDecisionSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/jobs/{jobId}/risk-radar",
    summary: "Charger le radar canonique de risque takeoff",
    description:
      "Retourne les scores affaire / lots et la file priorisee des signaux de risque explicables pour une version et un job takeoff donnes.",
    tags: ["Takeoff"],
    parameters: [
      takeoffJobIdPathParameter,
      takeoffDpgfCompareVersionIdQueryParameter,
      takeoffRiskSeverityQueryParameter,
      takeoffRiskStatusQueryParameter,
      takeoffRiskScopeQueryParameter,
      takeoffRiskLotIdQueryParameter,
    ],
    responses: {
      "200": jsonResponse(
        "Radar de risque retourne.",
        apiTakeoffRiskRadarSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "patch",
    path: "/api/takeoff/jobs/{jobId}/risk-alerts/{alertId}",
    summary: "Mettre a jour le statut explicite d'une alerte de risque",
    description:
      "Passe une alerte de risque en to_process, assumed ou false_positive. assumed / false_positive exigent une note humaine explicite.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter, takeoffRiskAlertIdPathParameter],
    requestBody: patchTakeoffRiskAlertStatusBody,
    responses: {
      "200": jsonResponse(
        "Statut de l'alerte de risque mis a jour.",
        apiTakeoffRiskAlertStatusSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/cancel",
    summary: "Annuler un job Takeoff",
    description:
      "Annule un job en cours (pending ou processing) et le bascule en statut canceled.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Job takeoff annule.",
        apiTakeoffJobActionSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/apply",
    summary: "Appliquer un job Takeoff",
    description:
      "Applique les items d'un job completed vers le chiffrage cible avec une strategie et une section optionnelle. La page doit posseder le verrou du brouillon cible et transmettre son identifiant de session. Sur un brouillon en moteur de calcul 3, l'unite de chaque item inclus passe par le referentiel des unites : une unite inconnue refuse toute l'application (422 VALIDATION_ERROR, details.guard v3_unit_unresolved, items nommes dans details.items). TI-682 lot D : une page de plan qu'un autre metre a deja apportee au devis n'entre que par une decision (page_decisions : remplacer sa mesure ligne a ligne, ou garder les deux avec un motif) ; sans elle, 422 details.guard page_already_applied ; une decision invalide, 422 page_decision ; une decision perimee, 409 page_decision. TI-726 : « replace » vide la section cible, sous-sections comprises ; une section qui contient une ligne DPGF est refusee (422 details.guard dpgf_quantities, details.reason replace_deletes_dpgf_lines, lignes DPGF nommees dans details.dpgf_lines, leur nombre dans details.dpgf_line_count) : utiliser « merge ».",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter, estimateDraftLockSessionHeaderParameter],
    requestBody: applyTakeoffJobBody,
    responses: {
      "200": jsonResponse(
        "Job takeoff applique.",
        apiTakeoffJobApplySchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/jobs/{jobId}/preview-conversion",
    summary: "Simuler la conversion mapping d'un job Takeoff",
    description:
      "Calcule les transformations mapping (avant/apres) sans persister, avec support des overrides par item.",
    tags: ["Takeoff"],
    parameters: [takeoffJobIdPathParameter],
    requestBody: previewTakeoffConversionBody,
    responses: {
      "200": jsonResponse(
        "Preview de conversion retournee.",
        apiTakeoffPreviewConversionSchemaDefinition
      ),
      ...takeoffJobsErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/mapping-rules",
    summary: "Lister les regles de mapping Takeoff",
    description:
      "Retourne les regles de mapping du tenant courant, triees par priorite puis date de creation.",
    tags: ["Takeoff"],
    responses: {
      "200": jsonResponse(
        "Regles de mapping retournees.",
        apiTakeoffMappingRulesSchemaDefinition
      ),
      ...mappingRulesErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/mapping-rules",
    summary: "Creer une regle de mapping Takeoff",
    description:
      "Cree une regle de mapping pour enrichir automatiquement les items extraits.",
    tags: ["Takeoff"],
    requestBody: createTakeoffMappingRuleBody,
    responses: {
      "201": jsonResponse(
        "Regle de mapping creee.",
        apiTakeoffMappingRuleSchemaDefinition
      ),
      ...mappingRulesErrorResponses,
    },
  },
  {
    method: "patch",
    path: "/api/takeoff/mapping-rules/{ruleId}",
    summary: "Modifier une regle de mapping Takeoff",
    description: "Met a jour une regle de mapping existante.",
    tags: ["Takeoff"],
    parameters: [takeoffRuleIdPathParameter],
    requestBody: patchTakeoffMappingRuleBody,
    responses: {
      "200": jsonResponse(
        "Regle de mapping mise a jour.",
        apiTakeoffMappingRuleSchemaDefinition
      ),
      ...mappingRulesErrorResponses,
    },
  },
  {
    method: "delete",
    path: "/api/takeoff/mapping-rules/{ruleId}",
    summary: "Supprimer une regle de mapping Takeoff",
    description: "Supprime une regle de mapping existante.",
    tags: ["Takeoff"],
    parameters: [takeoffRuleIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Regle de mapping supprimee.",
        apiTakeoffMappingRuleDeleteSchemaDefinition
      ),
      ...mappingRulesErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/plan-sets",
    summary: "Lister les sets de plans Takeoff",
    description:
      "Retourne les sets de plans du tenant courant, avec filtres optionnels par version.",
    tags: ["Takeoff"],
    parameters: [
      takeoffPlanSetEstimateVersionIdQueryParameter,
      takeoffPlanSetLimitQueryParameter,
      queryParameter({ name: "project_id", description: "Filtrer les jeux par affaire.", schemaName: "TakeoffPlanSetProjectIdQueryParameter", schema: uuidSchema, required: false }),
      queryParameter({ name: "import_default_only", description: "Sélectionner le jeu d’import de l’affaire sans limite de pagination.", schemaName: "TakeoffPlanSetImportDefaultQueryParameter", schema: z.boolean(), required: false }),
    ],
    responses: {
      "200": jsonResponse(
        "Sets de plans retournes.",
        apiTakeoffPlanSetsSchemaDefinition
      ),
      ...takeoffPlanErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/plan-sets",
    summary: "Creer un set de plans Takeoff",
    description:
      "Cree un set de plans pour une version de chiffrage accessible au tenant courant.",
    tags: ["Takeoff"],
    requestBody: createTakeoffPlanSetBody,
    responses: {
      "201": jsonResponse(
        "Set de plans cree avec succes.",
        apiTakeoffPlanSetSchemaDefinition
      ),
      ...takeoffPlanErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/plan-sets/{setId}",
    summary: "Recuperer un set de plans Takeoff",
    description: "Retourne le detail d'un set de plans et ses metadonnees.",
    tags: ["Takeoff"],
    parameters: [takeoffPlanSetIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Set de plans retourne.",
        apiTakeoffPlanSetSchemaDefinition
      ),
      ...takeoffPlanErrorResponses,
    },
  },
  {
    method: "delete",
    path: "/api/takeoff/plan-sets/{setId}",
    summary: "Supprimer un set de plans Takeoff",
    description:
      "Supprime le set de plans, ses metadonnees et declenche le cleanup storage associe.",
    tags: ["Takeoff"],
    parameters: [takeoffPlanSetIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Set de plans supprime.",
        apiTakeoffPlanSetDeleteSchemaDefinition
      ),
      ...takeoffPlanErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/plan-sets/{setId}/files",
    summary: "Lister les plans d'un set",
    description:
      "Retourne les fichiers PDF attaches au set, avec URL signee optionnelle de consultation.",
    tags: ["Takeoff"],
    parameters: [
      takeoffPlanSetIdPathParameter,
      takeoffPlanFileIncludeDownloadUrlQueryParameter,
    ],
    responses: {
      "200": jsonResponse(
        "Fichiers du set retournes.",
        apiTakeoffPlanFilesSchemaDefinition
      ),
      ...takeoffPlanErrorResponses,
    },
  },
  {
    method: "post",
    path: "/api/takeoff/plan-sets/{setId}/files",
    summary: "Creer un plan dans un set",
    description:
      "Cree les metadonnees d'un PDF et retourne les informations d'upload signe (path `{tenant_id}/{set_id}/{file_id}/{filename}`).",
    tags: ["Takeoff"],
    parameters: [takeoffPlanSetIdPathParameter],
    requestBody: createTakeoffPlanFileBody,
    responses: {
      "201": jsonResponse(
        "Plan cree avec upload signe.",
        apiTakeoffPlanFileSignedUploadSchemaDefinition
      ),
      ...takeoffPlanUploadErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/plan-sets/{setId}/files/{fileId}",
    summary: "Recuperer un plan d'un set",
    description:
      "Retourne les metadonnees d'un fichier PDF et, optionnellement, son URL signee de consultation.",
    tags: ["Takeoff"],
    parameters: [
      takeoffPlanSetIdPathParameter,
      takeoffPlanFileIdPathParameter,
      takeoffPlanFileIncludeDownloadUrlQueryParameter,
    ],
    responses: {
      "200": jsonResponse(
        "Plan retourne.",
        apiTakeoffPlanFileSchemaDefinition
      ),
      ...takeoffPlanErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/takeoff/plan-sets/{setId}/files/{fileId}/location",
    summary: "Lire le batiment et le niveau d'un plan",
    description:
      "Lit les octets actuels du plan (SHA-256), le cartouche de ses premieres pages et son nom, et renvoie pour chaque champ la valeur proposee avec sa source (cartouche et pages, nom du fichier), inconnue ou multiple ; la correction d'un operateur pour cette version ; la correction d'une version precedente comme proposition a verifier. N'ecrit rien.",
    tags: ["Takeoff"],
    parameters: [takeoffPlanSetIdPathParameter, takeoffPlanFileIdPathParameter],
    responses: {
      "200": jsonResponse("Localisation de la version actuelle du plan.", apiTakeoffPlanFileLocationSchemaDefinition),
      ...takeoffPlanErrorResponses,
    },
  },
  {
    method: "put",
    path: "/api/takeoff/plan-sets/{setId}/files/{fileId}/location",
    summary: "Corriger le batiment et le niveau d'un plan",
    description:
      "Operateur de l'affaire seulement. Le serveur relit les octets du plan, atteste leur empreinte et la version precedente proposee, puis enregistre la localisation sur cette attestation ; 409 si le contenu a change depuis l'affichage, si un autre membre a enregistre une generation plus recente, si la correction reprise a change ou si la copie du dossier a ete remplacee (la copie actuelle est alors nommee dans details.replacement). N'ecrit ni le plan, ni la preparation, ni un metre, ni un devis.",
    tags: ["Takeoff"],
    parameters: [takeoffPlanSetIdPathParameter, takeoffPlanFileIdPathParameter],
    requestBody: takeoffPlanLocationSaveBody,
    responses: {
      "200": jsonResponse("Localisation enregistree.", apiTakeoffPlanFileLocationSchemaDefinition),
      ...takeoffPlanErrorResponses,
    },
  },
  {
    method: "delete",
    path: "/api/takeoff/plan-sets/{setId}/files/{fileId}",
    summary: "Supprimer un plan d'un set",
    description:
      "Supprime les metadonnees du plan et execute le cleanup storage associe.",
    tags: ["Takeoff"],
    parameters: [takeoffPlanSetIdPathParameter, takeoffPlanFileIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Plan supprime.",
        apiTakeoffPlanFileDeleteSchemaDefinition
      ),
      ...takeoffPlanErrorResponses,
    },
  },
  {
    method: "get",
    path: "/api/estimates",
    summary: "Lister les chiffrages",
    description: "Retourne les derniers chiffrages accessibles a l'utilisateur.",
    tags: ["Estimates"],
    responses: {
      "200": jsonResponse(
        "Liste des chiffrages retournee.",
        apiEstimateListSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates",
    summary: "Creer un chiffrage",
    description: "Cree un projet + une version initiale de chiffrage.",
    tags: ["Estimates"],
    requestBody: createEstimateBody,
    responses: {
      "201": jsonResponse(
        "Chiffrage cree avec succes.",
        apiEstimateCreatedSchemaDefinition
      ),
      "400": jsonResponse(
        "Requete invalide ou payload non conforme. ESTIMATE_SECTION_DEPTH_TOO_SHALLOW : version.max_section_depth fourni plus faible que la profondeur des sections importees (creation_mode=linked_dpgf_source) ; omis, il reprend celui de la derniere version de l'affaire, releve au besoin des sections importees ; rien n'est cree. creation_mode=linked_dpgf_source en moteur 3 (sous-lot 2.10a) : lignes normalisees pour le moteur 3 (unite du referentiel, PU aux coefficients de vente fournis, sinon ceux de la politique) ; une colonne d'heures par ligne demande l'apercu de l'import de l'affaire, comme les heures par unite ; rien n'est cree.",
        openApiSharedSchemaDefinitions.apiFailureResponse
      ),
      "409": jsonResponse(
        "CONTEXT_CHANGED : un calcul du tenant detient son verrou pendant la creation des roles MO par defaut manquants, ou version.expected_calc_engine_version manque ou differe de 3 ; rien n'est cree.",
        openApiSharedSchemaDefinitions.apiFailureResponse
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}",
    summary: "Recuperer une version",
    description: "Retourne toutes les lignes de la version autorisée. Refuse VERSION_CONFLICT si la version change pendant la lecture, sans adopter son nouveau token.",
    tags: ["Estimate Versions"],
    parameters: [versionIdPathParameter],
    responses: {
      "200": {
        description: "Lignes complètes par défaut. L’éditeur peut accepter aussi le format columns-v1. Chaque champ de items.fields est une valeur commune ou un tableau de items.count valeurs dans l’ordre des lignes. Lorsqu’un champ figure dans items.dictionaries, son tableau dans items.fields contient les indices du dictionnaire correspondant à partir de zéro. Les petites listes et les listes hétérogènes restent en JSON ordinaire.",
        contents: [
          { contentType: "application/json", schema: apiEstimateVersionDetailsSchemaDefinition },
          { contentType: EDITOR_COLUMNS_MEDIA_TYPE, schema: successResponseSchemaDefinition(
            "ApiEstimateEditorColumnsResponse",
            z.object({ ...estimateEditorResponseSchema.shape, items: editorItemColumnsSchema }).passthrough()
          ) },
        ],
      },
      "409": jsonResponse(
        "VERSION_CONFLICT : la version a changé pendant la lecture ; rechargez le chiffrage.",
        openApiSharedSchemaDefinitions.apiFailureResponse
      ),
    },
  },
  {
    method: "patch",
    path: "/api/estimates/{versionId}",
    summary: "Modifier une version",
    description:
      "Enregistre les réglages, toutes les projections de lignes et le pied dans une transaction. Les montants sont recalculés côté serveur. Exige le timestamp et expected_content_revision de l'intention initiale, avec le bail actif de cette page ; ne rebase pas un conflit.",
    tags: ["Estimate Versions"],
    parameters: [versionIdPathParameter, ifMatchHeaderRequiredParameter, estimateDraftLockSessionHeaderParameter],
    requestBody: patchEstimateVersionBody,
    responses: {
      "200": jsonResponse(
        "Version et toutes les lignes confirmées après sauvegarde atomique.",
        successResponseSchemaDefinition("ApiEstimateSettingsResponse", estimateSettingsResponseSchema)
      ),
      "409": jsonResponse("VERSION_CONFLICT, LOCK_REQUIRED ou CONTEXT_CHANGED : aucun réglage ni montant enregistré.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "patch",
    path: "/api/estimates/{versionId}/status",
    summary: "Changer le statut d'une version",
    description: "Met a jour le statut metier avec le jeton If-Match original et exact. La transition brouillon vers envoyé exige un bail actif de cette page, renouvelé pendant la préparation du document. Les transitions ultérieures préservent le PDF et le sceau émis et ne demandent aucun nouveau bail.",
    tags: ["Estimate Versions"],
    parameters: [versionIdPathParameter, ifMatchHeaderRequiredParameter, { ...estimateDraftLockSessionHeaderParameter, required: false }],
    requestBody: patchEstimateStatusBody,
    responses: {
      "200": jsonResponse(
        "Statut de version mis a jour.",
        apiEstimateVersionSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/send",
    summary: "Envoyer une version par email",
    description:
      "Envoie le devis avec son PDF et son message figés. Un nouvel envoi de brouillon, ou la reprise d'une préparation échouée sans document figé, exige l'horodatage If-Match original et exact ainsi qu'un bail actif de cette page. Un brouillon périmé ou sans ce bail est refusé avant réservation. Les reprises d'une enveloppe figée et les renvois d'une offre émise conservent leur contrat initial sans demander un nouveau bail de brouillon.",
    tags: ["Estimate Versions"],
    parameters: [
      versionIdPathParameter,
      estimateEmailIdempotencyKeyHeaderParameter,
      { ...ifMatchHeaderRequiredParameter, required: false },
      { ...estimateDraftLockSessionHeaderParameter, required: false },
    ],
    requestBody: sendEstimateBody,
    responses: {
      "200": jsonResponse(
        "Email du devis envoye avec succes.",
        apiEstimateSendSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/duplicate",
    summary: "Dupliquer une version",
    description: "Cree une nouvelle version a partir d'une version existante.",
    tags: ["Estimate Versions"],
    parameters: [versionIdPathParameter],
    responses: {
      "201": jsonResponse(
        "Version dupliquee avec succes.",
        apiEstimateVersionIdSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/verify",
    summary: "Verifier l'integrite",
    description: "Verifie le sceau d'integrite de la version.",
    tags: ["Estimate Versions"],
    parameters: [versionIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Resultat de verification retourne.",
        apiEstimateVerifySealSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/variants",
    summary: "Créer une variante",
    description: "Cree une variante de la version en cours.",
    tags: ["Estimate Versions"],
    parameters: [versionIdPathParameter],
    requestBody: createVariantBody,
    responses: {
      "201": jsonResponse(
        "Variante creee avec succes.",
        apiEstimateVersionIdSchemaDefinition
      ),
    },
  },
  {
    method: "patch",
    path: "/api/estimates/{versionId}/variants",
    summary: "Promouvoir une variante",
    description: "Promeut une variante comme version active.",
    tags: ["Estimate Versions"],
    parameters: [versionIdPathParameter],
    requestBody: promoteVariantBody,
    responses: {
      "200": jsonResponse(
        "Variante promue avec succes.",
        successResponseSchemaDefinition("ApiEstimatePromoteVariantResponse", estimatePromoteVariantResponseSchema)
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/items",
    summary: "Lister les items",
    description: "Retourne toutes les sections et lignes de la version autorisée. Refuse VERSION_CONFLICT si la version change pendant la lecture.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter],
    responses: {
      "200": jsonResponse("Items retournes.", apiEstimateItemsSchemaDefinition),
      "409": jsonResponse(
        "VERSION_CONFLICT : la version a changé pendant la lecture ; rechargez le chiffrage.",
        openApiSharedSchemaDefinitions.apiFailureResponse
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/items",
    summary: "Ajouter un item",
    description: "Ajoute une section ou une ligne et enregistre atomiquement les totaux recalcules du brouillon. Un changement concurrent du devis ou de son contexte de calcul provoque un conflit sans creation partielle.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter, ifMatchHeaderOptionalParameter],
    requestBody: createEstimateItemBody,
    responses: {
      "201": jsonResponse(
        "Item cree avec succes.",
        apiEstimateItemCreatedSchemaDefinition
      ),
    },
  },
  {
    method: "patch",
    path: "/api/estimates/{versionId}/items",
    summary: "Modifier un item",
    description: "Met a jour une ligne ou section existante. Moteur 1 : une conversion ligne <-> section, et toute modification de ligne d'un brouillon a marge par tranches, passent par l'ecrivain de lot : l'element, les lignes dont le montant change et les totaux sont ecrits dans une seule transaction, et un refus n'ecrit rien. Moteur 3 (2.8b) : la conversion ligne <-> section (item_type) est refusee, 409 ESTIMATE_V3_ITEM_CONVERSION_UNAVAILABLE, rien n'est ecrit ; elle passe par POST /api/estimates/{versionId}/batch, qui supprime l'element puis le recree a la meme place dans un seul lot (lot 3.2).",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter, ifMatchHeaderOptionalParameter],
    requestBody: updateEstimateItemBody,
    responses: {
      "200": jsonResponse("Item mis a jour.", apiEstimateItemSchemaDefinition),
    },
  },
  {
    method: "delete",
    path: "/api/estimates/{versionId}/items",
    summary: "Supprimer un item",
    description:
      "Supprime une ligne ou section de la version. Moteur 3 : 409 ESTIMATE_ENGINE_UNAVAILABLE, la suppression passe par le lot (op delete), qui recalcule les montants stockés.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter, ifMatchHeaderOptionalParameter],
    requestBody: deleteEstimateItemBody,
    responses: {
      "200": jsonResponse("Item supprime.", apiEstimateItemDeletedSchemaDefinition),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/items/{itemId}/offer-choice",
    summary: "Lire le point de départ d'une quantité provisionnelle",
    description: "TI-682 : ce sur quoi la quantité d'une ligne est établie, d'après la note saisie sur les lignes de métré dont elle vient (dans l'ordre de son marqueur, sur une ligne, 160 caractères au plus) ; null sans marqueur ni note. Lecture seule, avec les droits du lecteur.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter, estimateItemIdPathParameter],
    responses: {
      "200": jsonResponse("Point de départ de « Établie sur ».",
        successResponseSchemaDefinition("ApiEstimateLineOfferChoiceSuggestionResponse",
          z.strictObject({ established_on: z.string().nullable() }))),
      "404": jsonResponse("Version ou ligne introuvable.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/items/{itemId}/price-sources",
    summary: "Sources de prix d'une ligne d'ouvrage",
    description: "Pour une ligne insérée depuis un ouvrage de la bibliothèque et liée à un article : le prix de référence de l'article, les tarifs fournisseurs que la ligne peut prendre aujourd'hui (mêmes règles qu'à l'insertion : actifs, devise du devis, unité de la ligne, « À jour » ou « À surveiller » selon public.supplier_offer_validity_state) et l'état du tarif qu'elle porte, même expiré. Le devis ne change jamais tout seul : le choix s'applique par la mise à jour de la ligne. Lecture limitée à l'entreprise active ; 400 ESTIMATE_LINE_PRICE_SOURCES_INVALID pour une ligne sans article ou hors ouvrage.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter, estimateItemIdPathParameter],
    responses: {
      "200": jsonResponse("Prix de référence, tarifs valables et tarif actuel de la ligne.", apiEstimateLinePriceSourcesSchemaDefinition),
      "404": jsonResponse("Version ou ligne introuvable.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "put",
    path: "/api/estimates/{versionId}/items/{itemId}/offer-choice",
    summary: "Déclarer la réserve écrite ou la quantité provisionnelle d'une ligne",
    description: "TI-682 : un administrateur du tenant déclare qu'une ligne « Non chiffrée » d'une v3 brouillon part non chiffrée, avec ce qui fonde la réserve (enregistré, non vérifié). Le client lit « Non chiffrée » et le texte « Précisions et limites de prestation », que l'envoi exige non vide ; base, motif et précision restent internes. Exige le jeton de version et le bail de cette page ; le lot et l'API de données n'écrivent jamais cette réserve, qu'un changement de statut efface et qu'une duplication ne recopie pas. TI-682, lot C, PR 5 : une quantité provisionnelle (kind provisional_quantity) se déclare de même sur une ligne chiffrée dont la quantité repose sur une hypothèse du métré ; ses deux textes sont réduits à une ligne ; l'envoi exige ensuite que la phrase composée d'après la ligne actuelle figure dans les précisions.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter, estimateItemIdPathParameter, ifMatchHeaderRequiredParameter, estimateDraftLockSessionHeaderParameter],
    requestBody: estimateOfferChoiceBody,
    responses: {
      "200": jsonResponse("Réserve enregistrée : la ligne et le nouveau jeton de version.",
        successResponseSchemaDefinition("ApiEstimateLineOfferChoiceResponse", estimateOfferChoiceReceiptSchema)),
      "400": jsonResponse("Réserve invalide, version d'un autre moteur que le 3, ou jeton manquant.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "403": jsonResponse("ESTIMATE_OFFER_CHOICE_FORBIDDEN (pas administrateur) ou READ_ONLY (version envoyée).", openApiSharedSchemaDefinitions.apiFailureResponse),
      "404": jsonResponse("Version ou ligne introuvable.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "409": jsonResponse("VERSION_CONFLICT, LOCK_REQUIRED, ESTIMATE_OFFER_CHOICE_STATUS_MISMATCH (une réserve sur une ligne qui n'est pas « Non chiffrée », une quantité provisionnelle sur une ligne qui n'est pas chiffrée) ou ESTIMATE_OFFER_CHOICE_HYPOTHESIS_REQUIRED (la quantité de la ligne ne repose sur aucune hypothèse du métré).", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "delete",
    path: "/api/estimates/{versionId}/items/{itemId}/offer-choice",
    summary: "Retirer la réserve écrite ou la quantité provisionnelle d'une ligne",
    description: "TI-682 : un administrateur du tenant retire le choix d'une ligne d'une v3 brouillon ; une ligne réservée redevient « Non chiffrée » à classer, une ligne provisionnelle redevient une hypothèse signalée à l'émetteur. Mêmes contrôles que la déclaration.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter, estimateItemIdPathParameter, ifMatchHeaderRequiredParameter, estimateDraftLockSessionHeaderParameter],
    responses: {
      "200": jsonResponse("Réserve retirée : la ligne et le nouveau jeton de version.",
        successResponseSchemaDefinition("ApiEstimateLineOfferChoiceWithdrawnResponse", estimateOfferChoiceReceiptSchema)),
      "403": jsonResponse("ESTIMATE_OFFER_CHOICE_FORBIDDEN ou READ_ONLY.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "409": jsonResponse("VERSION_CONFLICT ou LOCK_REQUIRED.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/items/move",
    summary: "Deplacer un item",
    description:
      "Deplace un item d'un parent source vers un parent cible avec reordonnancement atomique.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter, ifMatchHeaderOptionalParameter],
    requestBody: moveEstimateItemBody,
    responses: {
      "200": jsonResponse(
        "Item deplace avec succes.",
        apiEstimateItemsMoveSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/items/reorder",
    summary: "Reordonner les items",
    description: "Reordonne les items d'un meme parent dans la version.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter, ifMatchHeaderOptionalParameter],
    requestBody: reorderEstimateItemsBody,
    responses: {
      "200": jsonResponse(
        "Ordre des items mis a jour.",
        apiEstimateItemsReorderSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/items/bulk",
    summary: "Mise a jour bulk d'items",
    description: "Applique un lot de modifications sur plusieurs lignes.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter, ifMatchHeaderOptionalParameter],
    requestBody: bulkUpdateEstimateItemsBody,
    responses: {
      "200": jsonResponse(
        "Mise a jour bulk appliquee.",
        apiEstimateItemsBulkSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/batch",
    summary: "Executer un batch d'operations",
    description:
      "Applique create/update/delete/reorder, allocations, totaux, audit et reçu dans une transaction unique. Une mise à jour assembly_quantity sur un ouvrage multiplie ses composants dans ce même commit ; la quantité d’un sous-ouvrage est relative au parent. Un refus métier confirmé retourne committed:false sans effet, avec rolled_back:true pour les opérations précédentes. If-Match prime sur concurrency_token ; query dry_run prime sur le corps. Une simulation ou une nouvelle écriture exige un brouillon, un bail de page actif et le token exact. " +
      "Une simulation réussie retourne committed:false, dry_run:true par opération et preview sans écriture ni réservation. Elle part de l’état enregistré : les modifications locales de l’éditeur sont prises en compte après leur enregistrement. before_basis=computed signifie que tous les montants avant proviennent du calcul moteur de départ. before_basis=stored indique un état de départ que le moteur ne peut pas calculer : tous les montants avant sont alors lus en base, avec omission du déboursé sec avant. " +
      "Les montants sont en centimes HT : prix de vente unitaire (pu_ht_cents), total de ligne (line_total_ht_cents), déboursé sec lorsqu’il est disponible (cost_ht_cents) et total HT de la version (preview.total_ht_cents). Au moteur 3, le total de ligne est net de la remise et de l’arrondi commercial alloués. La grille du moteur 3 affiche le brut. Une ligne existante est identifiée par item_id ; une création par create_index (indice d’opération à partir de zéro, before:null). Une ligne supprimée, y compris par cascade, a after:null. Une ligne créée puis supprimée a les deux états à null. " +
      "Les lignes créées ou modifiées figurent une fois dans l’ordre de leur première prise en compte, suivies des lignes uniquement supprimées dans l’ordre de parcours des suppressions. Les sections et les lignes affectées uniquement par un réordonnancement ou une réallocation sont exclues. Une remise ou un arrondi peut déplacer un centime vers une ligne exclue : l’écart du total HT peut donc différer de la somme des écarts des lignes montrées. Les prix fournisseurs, taux horaires et autres références peuvent évoluer indépendamment du jeton de concurrence ; le montant d’une écriture ultérieure peut alors différer. Une simulation refusée ne contient pas preview. " +
      "Même acteur/clé/contenu/token original : reçu historique, avant CAS et sans ancien bail requis, sous droits writer actuels. version/totals/results sont ceux du commit ; current_version décrit l'état actuel. Un reçu est limité à 2 Mio : au-delà, 413 ESTIMATE_BATCH_RECEIPT_TOO_LARGE, aucune écriture. Une issue transport inconnue ne retourne jamais committed:false : conserver la demande et sa clé pour vérifier ou reprendre explicitement. Un collage composé de plusieurs batchs peut rester partiellement enregistré. Une création ou modification supprimée ensuite par cascade dans le même lot retourne item:null, deleted_in_batch:true et deleted_item_id ; elle ne représente pas une ligne encore persistée.",
    tags: ["Estimate Items"],
    parameters: [
      versionIdPathParameter,
      ifMatchHeaderOptionalParameter,
      batchDryRunQueryParameter,
      { ...estimateDraftLockSessionHeaderParameter, required: false },
    ],
    requestBody: batchOperationsBody,
    responses: {
      "200": jsonResponse(
        "Résultat commis, refus confirmé ou simulation avec montants.",
        apiEstimateBatchSchemaDefinition
      ),
      "413": jsonResponse("Demande trop volumineuse ; aucune écriture.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "503": jsonResponse("BATCH_OUTCOME_UNKNOWN : résultat à rapprocher, conserver clé/corps/token original.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/batch/receipts/{operationKey}",
    summary: "Retrouver le reçu d'une opération groupée",
    description: "Lecture sans mutation réservée à l'acteur du reçu sous son accès actuel à la version. Aucun bail ni statut draft requis. Un acteur devenu lecteur peut retrouver son reçu ; un autre acteur reçoit null, une version hors périmètre est refusée. Retourne le résultat historique et current_version distinct. null signifie seulement qu'aucun reçu visible n'est présent à cette lecture ; une demande encore en vol peut arriver ensuite. Ne pas créer une nouvelle clé pour la remplacer.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter, pathParameter({
      name: "operationKey", description: "Clé UUID de la demande originale.",
      schemaName: "EstimateBatchOperationKeyPathParameter", schema: uuidSchema,
    })],
    responses: {
      "200": jsonResponse("Reçu historique et version actuelle, ou null.",
        successResponseSchemaDefinition("ApiEstimateBatchReceiptResponse", estimateBatchCommittedSchema.nullable())),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/export",
    summary: "Exporter un devis en streaming",
    description:
      "Genere un fichier XLSX en streaming pour telechargement direct, ou le CSV de l'editeur d'une version du moteur de calcul 3 (format=csv), ecrit depuis son document.",
    tags: ["Estimate Output"],
    parameters: [
      versionIdPathParameter,
      estimateExportFormatQueryParameter,
      estimateExportModeQueryParameter,
    ],
    responses: {
      "200": {
        description: "Flux binaire XLSX, ou CSV (separateur point-virgule, BOM UTF-8) d'une v3, retourne.",
        headers: [exportContentDispositionHeader, exportProgressHeader],
        contents: [
          {
            contentType:
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          },
          { contentType: "text/csv" },
        ],
      },
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/supplier-comparisons",
    summary: "Comparer les fournisseurs",
    description: "Retourne des comparatifs de prix fournisseurs par item.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter],
    requestBody: supplierComparisonsBody,
    responses: {
      "200": jsonResponse(
        "Comparatifs fournisseurs retournes.",
        apiEstimateSupplierComparisonsSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/source-review",
    omitDefaultErrorResponses: true,
    summary: "Lire la revue de référence documentaire",
    description:
      "Retourne la référence active, une copie sélectionnée, l'historique et un reçu indépendant de la pagination. Lecture seule avec le tenant actif et les droits propriétaire/admin/director ; aucune revue n'est créée. UUID normalisés en minuscules. Paramètres inconnus ou dupliqués refusés. Révision initiale 0 et état vide uniquement après une lecture RPC valide ; aucune erreur n'est convertie en absence. Aucune URL Storage ni détail SQL exposé.",
    tags: ["Estimate Versions"],
    parameters: [
      versionIdPathParameter,
      queryParameter({ name: "copyId", description: "Copie de cette revue à consulter dans selectedCopy.", schemaName: "SourceReferenceCopyIdQuery", schema: uuidSchema }),
      queryParameter({ name: "cursor", description: "Révision exclusive entière, de 1 à 9007199254740991 ; chiffres décimaux uniquement.", schemaName: "SourceReferenceCursorQuery", schema: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }),
      queryParameter({ name: "limit", description: "Taille de page entière de 1 à 100, 20 par défaut ; chiffres décimaux uniquement.", schemaName: "SourceReferenceLimitQuery", schema: z.number().int().min(1).max(100).default(20) }),
      queryParameter({ name: "confirmationKey", description: "Clé du reçu recherché séparément de selectedCopy et de la page d'historique.", schemaName: "SourceReferenceConfirmationKeyQuery", schema: uuidSchema }),
    ],
    responses: {
      "200": sourceReferenceReadResponse("Revue autorisée, éventuellement initiale, retournée sans mutation.", true),
      "400": sourceReferenceReadResponse("SOURCE_REVIEW_INVALID_INPUT : identité, paramètre inconnu/dupliqué ou pagination invalide."),
      "401": sourceReferenceReadResponse("UNAUTHORIZED : session absente ou invalide."),
      "404": sourceReferenceReadResponse("SOURCE_REVIEW_ACCESS_DENIED : ressource inaccessible, sans révéler son existence."),
      "500": sourceReferenceReadResponse("INTERNAL_ERROR : contrat RPC incohérent ou erreur inattendue."),
      "503": sourceReferenceReadResponse("SOURCE_REVIEW_TEMPORARILY_UNAVAILABLE : lecture temporairement impossible."),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/source-review/copies",
    omitDefaultErrorResponses: true,
    summary: "Conserver et vérifier une copie CCTP",
    description: "Réserve une intention idempotente dans la revue, lit l'original avec les droits utilisateur, inspecte le PDF en worker puis crée une copie privée sans remplacement. Les octets conservés sont relus et vérifiés avant l'attestation. Aucun changement de référence active. Corps JSON strict de 8192 octets au plus, UUID normalisés, aucun paramètre de requête. Budget serveur absolu de 60 secondes. Une réponse perdue se reprend avec la même preparationKey, documentId et expectedRevision ; une copie vérifiée absente n'est jamais recréée. Accès admin/engineer autorisé par les règles métier et tenant actif.",
    tags: ["Estimate Versions"],
    parameters: [versionIdPathParameter, sourceReferenceOriginParameter],
    requestBody: jsonBody({ name: "SourceReferencePreparationInput", description: "Intention stable de conservation de la pièce CCTP.", schema: sourceReferencePreparationInputSchema, required: true }),
    responses: sourceReferenceWriteResponses(apiSourceReferencePreparationSchemaDefinition),
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/source-review/copies/{copyId}/content",
    omitDefaultErrorResponses: true,
    summary: "Lire les octets vérifiés de la copie privée",
    description: "Lit une copie vérifiée autorisée, réinspecte son PDF et compare SHA-256, taille et pages avant émission. Aucun repli sur l'original ni URL signée. Budget serveur absolu de 30 secondes. Aucun paramètre de requête ; Range et les en-têtes conditionnels n'entraînent jamais de réponse partielle ou 304 : le PDF complet vérifié est renvoyé avec 200 et Accept-Ranges: none. Les droits de lecture sont recontrôlés après le transfert.",
    tags: ["Estimate Versions"],
    parameters: [versionIdPathParameter, pathParameter({ name: "copyId", description: "Copie vérifiée de cette revue.", schemaName: "SourceReferenceCopyIdPath", schema: uuidSchema })],
    responses: {
      "200": {
        description: "Octets PDF complets conformes à la copie conservée.",
        contents: [{ contentType: "application/pdf" }],
        headers: [
          sourceReferenceCacheControlHeader,
          responseHeader({ name: "Content-Length", description: "Nombre exact d'octets émis, lorsqu'il est transmis : Next.js 16.4.5 le retire des réponses des route handlers (vercel/next.js#101120). La taille et le SHA-256 du corps restent la preuve.", schemaName: "SourceReferenceContentLengthHeader", schema: z.string().regex(/^[0-9]+$/), required: false }),
          responseHeader({ name: "X-Source-Reference-Sha256", description: "SHA-256 des octets vérifiés, en hexadécimal minuscule.", schemaName: "SourceReferenceHashHeader", schema: z.string().regex(/^[0-9a-f]{64}$/), required: true }),
          responseHeader({ name: "Content-Disposition", description: "Disposition inline avec filename ASCII borné et filename* RFC5987 encodé, sans caractères de contrôle.", schemaName: "SourceReferenceDispositionHeader", schema: z.string(), required: true }),
          responseHeader({ name: "X-Content-Type-Options", description: "Empêche l'interprétation sous un autre type.", schemaName: "SourceReferenceNosniffHeader", schema: z.literal("nosniff"), required: true }),
          responseHeader({ name: "Accept-Ranges", description: "Lecture intégrale uniquement.", schemaName: "SourceReferenceRangesHeader", schema: z.literal("none"), required: true }),
        ],
      },
      ...Object.fromEntries(Object.entries(sourceReferenceWriteResponses(apiSourceReferencePreparationSchemaDefinition)).filter(([status]) => ["400", "401", "404", "409", "500", "503"].includes(status))),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/source-review/reference",
    omitDefaultErrorResponses: true,
    summary: "Confirmer humainement la référence CCTP",
    description: "Recherche d'abord le reçu exact par idempotencyKey indépendamment de la pagination. Une demande identique rejoue son activation historique et l'état courant sans réactiver une ancienne copie, même si ses octets sont devenus indisponibles. Une nouvelle activation exige une copie vérifiée, un hash relu et une révision attendue, puis une vérification physique des octets avant la transaction SQL revalidant acteur, tenant, droits et identité Storage. Motif normalisé trim de 1 à 1000 caractères Unicode, hash et UUID minuscules. Corps JSON strict de 8192 octets au plus ; aucun paramètre de requête. Budget serveur absolu de 30 secondes. Même clé avec un autre contenu : conflit.",
    tags: ["Estimate Versions"],
    parameters: [versionIdPathParameter, sourceReferenceOriginParameter],
    requestBody: jsonBody({ name: "SourceReferenceConfirmationInput", description: "Décision humaine sur la copie et la révision effectivement relues.", schema: sourceReferenceConfirmationInputSchema, required: true }),
    responses: sourceReferenceWriteResponses(apiSourceReferenceConfirmationSchemaDefinition),
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/purchase-order-drafts",
    summary: "Preparer des brouillons de commandes",
    description:
      "Retourne la préparation, les empreintes à relire et les transferts existants. Avec idempotency_key, recherche uniquement le reçu de cette validation (ou null), sans créer de commande.",
    tags: ["Estimate Output"],
    parameters: [versionIdPathParameter, queryParameter({
      name: "idempotency_key",
      description: "Clé UUID de la validation dont le reçu doit être retrouvé.",
      schemaName: "PurchaseReceiptIdempotencyKey",
      schema: uuidSchema,
      required: false,
    })],
    responses: {
      "200": jsonResponse(
        "Preparation des brouillons de commandes retournee.",
        apiEstimatePurchaseOrderDraftPreparationSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/purchase-order-drafts",
    summary: "Creer des brouillons de commandes",
    description:
      "Crée atomiquement les brouillons relus. Même clé et même contenu : reçu initial (200). Données modifiées, transfert existant ou clé réutilisée avec un autre contenu : conflit (409). Aucun fournisseur n'est contacté.",
    tags: ["Estimate Output"],
    parameters: [versionIdPathParameter],
    requestBody: createEstimatePurchaseOrderDraftsBody,
    responses: {
      "200": jsonResponse(
        "Reçu initial retrouvé ; aucune nouvelle commande créée.",
        apiEstimatePurchaseOrderDraftCreationSchemaDefinition
      ),
      "201": jsonResponse(
        "Brouillons de commandes crees.",
        apiEstimatePurchaseOrderDraftCreationSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/suggest-prices",
    summary: "Suggérer des prix",
    description: "Interroge le catalogue pour suggerer des prix par recherche.",
    tags: ["Estimate Items"],
    parameters: [
      versionIdPathParameter,
      suggestPricesQueryParameter,
      suggestPricesIncludeDraftsQueryParameter,
    ],
    responses: {
      "200": jsonResponse(
        "Suggestions de prix retournees.",
        apiEstimateSuggestPricesSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/categories",
    summary: "Creer une categorie",
    description: "Ajoute une categorie de classement des lignes.",
    tags: ["Estimate Items"],
    parameters: [versionIdPathParameter],
    requestBody: createCategoryBody,
    responses: {
      "201": jsonResponse(
        "Categorie creee avec succes.",
        apiEstimateCategorySchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/labor-roles",
    summary: "Creer un role de MO",
    description: "Ajoute un role de main d'oeuvre sur la version.",
    tags: ["Estimate Rules"],
    parameters: [versionIdPathParameter],
    requestBody: createLaborRoleBody,
    responses: {
      "201": jsonResponse(
        "Role de main d'oeuvre cree.",
        apiEstimateLaborRoleSchemaDefinition
      ),
    },
  },
  {
    method: "patch",
    path: "/api/estimates/{versionId}/labor-roles/{roleId}",
    summary: "Modifier un role de MO",
    description: "Met a jour un role de main d'oeuvre existant.",
    tags: ["Estimate Rules"],
    parameters: [versionIdPathParameter, roleIdPathParameter],
    requestBody: updateLaborRoleBody,
    responses: {
      "200": jsonResponse(
        "Role de main d'oeuvre mis a jour.",
        apiEstimateLaborRoleSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/suggestion-rules",
    summary: "Creer une regle de suggestion",
    description: "Ajoute une regle de suggestion pour les lignes du devis.",
    tags: ["Estimate Rules"],
    parameters: [versionIdPathParameter],
    requestBody: createSuggestionRuleBody,
    responses: {
      "201": jsonResponse(
        "Regle de suggestion creee.",
        apiEstimateSuggestionRuleSchemaDefinition
      ),
    },
  },
  {
    method: "patch",
    path: "/api/estimates/{versionId}/suggestion-rules/{ruleId}",
    summary: "Modifier une regle de suggestion",
    description: "Met a jour une regle de suggestion existante.",
    tags: ["Estimate Rules"],
    parameters: [versionIdPathParameter, ruleIdPathParameter],
    requestBody: updateSuggestionRuleBody,
    responses: {
      "200": jsonResponse(
        "Regle de suggestion mise a jour.",
        apiEstimateSuggestionRuleSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/suggestion-rules/{ruleId}/feedback",
    summary: "Enregistrer un feedback",
    description: "Enregistre un feedback d'acceptation/rejet sur une suggestion.",
    tags: ["Estimate Rules"],
    parameters: [versionIdPathParameter, ruleIdPathParameter],
    requestBody: suggestionRuleFeedbackBody,
    responses: {
      "200": jsonResponse(
        "Feedback de suggestion enregistre.",
        apiEstimateSuggestionRuleFeedbackSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/suggestion-learning",
    summary: "Lire l'etat du suggestion learning",
    description:
      "Retourne la configuration learning et les propositions apprises pour la version.",
    tags: ["Estimate Rules"],
    parameters: [versionIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Etat du suggestion learning retourne.",
        apiEstimateSuggestionLearningStateSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/suggestion-learning",
    summary: "Enregistrer des corrections learning",
    description:
      "Enregistre les corrections appliquees sur les suggestions d'une version brouillon.",
    tags: ["Estimate Rules"],
    parameters: [versionIdPathParameter],
    requestBody: trackSuggestionCorrectionsBody,
    responses: {
      "200": jsonResponse(
        "Corrections learning enregistrees.",
        apiEstimateSuggestionLearningTrackSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/events",
    summary: "Lister les evenements",
    description: "Retourne l'historique des evenements de version.",
    tags: ["Estimate Diagnostics"],
    parameters: [versionIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Evenements de version retournes.",
        apiEstimateEventsSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/gating",
    summary: "Vérifier les conditions d’envoi",
    description:
      "Retourne les prérequis d’envoi. Sur la page d’un brouillon, la vue blockers limite chaque alerte aux trois premières lignes à corriger et au nombre restant, dans l’ordre du devis. " +
      "Hors de cette vue, si l’empreinte correspond, byLine peut remplacer les listes item_ids par lineMask. Chaque chiffre hexadécimal couvre quatre lignes triées, du bit faible au bit fort. Sans correspondance, gating reste complet.",
    tags: ["Estimate Diagnostics"],
    parameters: [versionIdPathParameter,
      queryParameter({ name: "view", description: "Alertes bloquantes du brouillon pour le panneau d’envoi.", schemaName: "EstimateGatingView", schema: z.literal("blockers"), required: false }),
      headerParameter({
        name: GATING_LINES_HEADER, schemaName: "EstimateLineSet", schema: estimateLineSetSchema, required: false,
        description: "SHA-256 hexadécimal minuscule de JSON.stringify([versionId, ids]) encodé en UTF-8. Les ids sont les UUID des lignes confirmées hors sections, triés dans l’ordre lexicographique.",
      }),
    ],
    responses: {
      "200": jsonResponse(
        "Conditions d’envoi du devis.",
        apiEstimateGatingSchemaDefinition
      ),
      "409": jsonResponse("Le devis a changé pendant le contrôle du brouillon.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/outliers",
    summary: "Lister les outliers dismiss",
    description:
      "Retourne les outliers marques comme dismiss par item de la version.",
    tags: ["Estimate Diagnostics"],
    parameters: [versionIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Etat des outliers retourne.",
        apiOutlierStateSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/outliers",
    summary: "Basculer un outlier dismiss",
    description: "Accepte ou reactive un outlier detecte sur un item.",
    tags: ["Estimate Diagnostics"],
    parameters: [versionIdPathParameter],
    requestBody: outlierToggleBody,
    responses: {
      "200": jsonResponse(
        "Etat des outliers mis a jour.",
        apiOutlierStateSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/changelog",
    summary: "Comparer deux versions",
    description:
      "Retourne le changelog JSON ou un rendu PDF entre deux versions d'un meme projet.",
    tags: ["Estimate Diagnostics"],
    parameters: [
      versionIdPathParameter,
      changelogCompareQueryParameter,
      changelogFormatQueryParameter,
    ],
    responses: {
      "200": {
        description: "Changelog calcule avec succes (JSON ou PDF).",
        contents: [
          {
            contentType: "application/json",
            schema: apiEstimateChangelogSchemaDefinition,
          },
          {
            contentType: "application/pdf",
          },
        ],
      },
      "404": jsonResponse("Version introuvable ou aucune version précédente accessible dans cette affaire.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/lines/{lineId}/explanation",
    summary: "Lire l’explication du prix d’une ligne",
    description:
      "Retourne l’explication encore valide et les réglages locaux de l’utilisateur. Une explication absente ou obsolète est signalée avec un contenu nul. Aucun provider d’IA n’est appelé.",
    tags: ["Estimate Diagnostics"],
    parameters: [
      versionIdPathParameter,
      estimateLineIdPathParameter,
      estimateExplanationDetailQueryParameter,
    ],
    responses: {
      "200": jsonResponse(
        "État de l’explication et réglages disponibles.",
        successResponseSchemaDefinition("ApiPriceExplanationReadResponse", priceExplanationReadResponseSchema)
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/lines/{lineId}/explanation",
    summary: "Générer une explication de prix",
    description:
      "Génère ou remplace l’explication pour la révision affichée, avec la source, le modèle et le niveau d’effort explicitement choisis. La clé API OpenAI utilise le plafond de question courte du profil (5 € par défaut, convertis et affichés en USD avant envoi).",
    tags: ["Estimate Diagnostics"],
    parameters: [versionIdPathParameter, estimateLineIdPathParameter, estimateExplanationDetailQueryParameter, priceExplanationOriginHeader],
    requestBody: jsonBody({
      name: "PriceExplanationGeneration", description: "Révision et réglages de la demande.",
      schema: priceExplanationGenerationSchema,
    }),
    responses: {
      "200": jsonResponse(
        "Explication enregistrée avec les réglages utilisés.",
        successResponseSchemaDefinition("ApiPriceExplanationGeneratedResponse", priceExplanationGeneratedResponseSchema)
      ),
      "409": jsonResponse("Révision, accès IA ou plafond incompatible avec la demande.", openApiSharedSchemaDefinitions.apiFailureResponse),
      "422": jsonResponse("Explication inexploitable.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/lines/{lineId}/explanation/options",
    summary: "Actualiser les modèles du forfait ChatGPT",
    description: "Recharge la liste des modèles du forfait ChatGPT connecté pour l’auteur de la demande. Cette action ne génère aucune explication.",
    tags: ["Estimate Diagnostics"],
    parameters: [versionIdPathParameter, estimateLineIdPathParameter, priceExplanationOriginHeader],
    responses: {
      "200": jsonResponse(
        "Réglages disponibles pour cette explication.",
        successResponseSchemaDefinition("ApiPriceExplanationSettingsResponse", priceExplanationSettingsSchema)
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/delta-explanation",
    summary: "Expliquer le delta entre deux versions",
    description:
      "Retourne un snapshot explicable en lecture seule pour le delta entre la version courante et une version de comparaison.",
    tags: ["Estimate Diagnostics"],
    parameters: [
      versionIdPathParameter,
      estimateExplanationCompareVersionQueryParameter,
      estimateExplanationDetailQueryParameter,
    ],
    responses: {
      "200": jsonResponse(
        "Explication de delta calculee avec succes.",
        apiEstimateExplanationSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/lock",
    summary: "Acquerir un verrou",
    description: "Acquiert le verrou d'edition d'une version brouillon.",
    tags: ["Estimate Locks"],
    parameters: [
      versionIdPathParameter,
      estimateDraftLockSessionHeaderParameter,
    ],
    responses: {
      "201": jsonResponse("Verrou acquis.", apiEstimateDraftLockSchemaDefinition),
      "409": jsonResponse("Bail détenu par une autre session, ou identité retirée (DRAFT_LOCK_SESSION_RETIRED). Dans ce dernier cas, redemander avec une nouvelle identité.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "patch",
    path: "/api/estimates/{versionId}/lock",
    summary: "Renouveler un verrou",
    description: "Renouvelle le verrou d'edition sur la version brouillon.",
    tags: ["Estimate Locks"],
    parameters: [
      versionIdPathParameter,
      estimateDraftLockSessionHeaderParameter,
      lockForceQueryParameter,
    ],
    responses: {
      "200": jsonResponse("Verrou renouvele.", apiEstimateDraftLockSchemaDefinition),
      "409": jsonResponse("Bail détenu par une autre session, ou identité retirée pendant une reprise forcée (DRAFT_LOCK_SESSION_RETIRED).", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "delete",
    path: "/api/estimates/{versionId}/lock",
    summary: "Relacher un verrou",
    description: "Relache le verrou d'edition sur la version brouillon.",
    tags: ["Estimate Locks"],
    parameters: [
      versionIdPathParameter,
      estimateDraftLockSessionHeaderParameter,
      headerParameter({
        name: "x-estimate-retire-draft-lock-session",
        description: "Avec la valeur 1, annule aussi les acquisitions en cours de cette page pour cette version et ce membre. Ignoré pour un déverrouillage forcé.",
        schemaName: "RetireEstimateDraftLockSessionHeader",
        schema: z.literal("1"),
        required: false,
      }),
      lockForceQueryParameter,
    ],
    responses: {
      "200": jsonResponse(
        "Verrou relache.",
        apiEstimateDraftLockReleaseSchemaDefinition
      ),
      "409": jsonResponse("Un autre détenteur conserve son bail. Si le retrait a été demandé, il est enregistré pour la session appelante.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "post",
    path: "/api/estimates/{versionId}/pdf",
    summary: "Declencher la generation PDF",
    description:
      "Prépare le calcul du brouillon sous le verrou de cette page, puis déclenche la génération PDF. Retourne `ready` ou `processing`; une simple lecture du PDF déjà prêt ne requiert pas de verrou.",
    tags: ["Estimate PDF"],
    parameters: [versionIdPathParameter, pdfForceQueryParameter, { ...estimateDraftLockSessionHeaderParameter, required: false }],
    requestBody: generateEstimatePdfBody,
    responses: {
      "200": jsonResponse(
        "Statut PDF retourne (deja pret).",
        apiPdfStatusSchemaDefinition
      ),
      "202": jsonResponse(
        "Generation PDF en cours.",
        apiPdfStatusSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/pdf/layout",
    summary: "Recuperer les options de mise en page du devis",
    description:
      "Retourne la structure du devis et la politique CGV du locataire pour alimenter l'apercu avant generation.",
    tags: ["Estimate PDF"],
    parameters: [versionIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Configuration de mise en page retournee.",
        apiEstimatePdfLayoutConfigurationSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/{versionId}/pdf",
    summary: "Recuperer un PDF ou son statut",
    description:
      "Retourne le statut JSON (`format=json`) ou redirige vers le PDF signe.",
    tags: ["Estimate PDF"],
    parameters: [versionIdPathParameter, pdfFormatQueryParameter],
    responses: {
      "200": jsonResponse(
        "Statut PDF JSON retourne.",
        apiPdfStatusSchemaDefinition
      ),
      "202": jsonResponse(
        "Generation PDF encore en cours.",
        apiPdfStatusSchemaDefinition
      ),
      "307": {
        description: "Redirection vers le fichier PDF signe.",
        headers: [pdfRedirectLocationHeader],
      },
    },
  },
  {
    method: "get",
    path: "/api/estimates/templates",
    summary: "Lister les templates",
    description: "Retourne la liste des templates de chiffrage.",
    tags: ["Estimate Templates"],
    parameters: [
      templatesSearchQueryParameter,
      templatesLimitQueryParameter,
      templatesOrderQueryParameter,
    ],
    responses: {
      "200": jsonResponse("Templates retournes.", apiEstimateTemplatesSchemaDefinition),
    },
  },
  {
    method: "post",
    path: "/api/estimates/templates",
    summary: "Creer un template depuis une version",
    description: "Cree un template de chiffrage a partir d'une version source.",
    tags: ["Estimate Templates"],
    requestBody: createTemplateFromVersionBody,
    responses: {
      "201": jsonResponse(
        "Template cree avec succes.",
        apiEstimateTemplateSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/templates/{templateId}",
    summary: "Recuperer un template",
    description: "Retourne le detail d'un template.",
    tags: ["Estimate Templates"],
    parameters: [templateIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Template retourne.",
        apiEstimateTemplateDetailSchemaDefinition
      ),
    },
  },
  {
    method: "patch",
    path: "/api/estimates/templates/{templateId}",
    summary: "Modifier un template",
    description: "Met a jour le nom et/ou la description d'un template.",
    tags: ["Estimate Templates"],
    parameters: [templateIdPathParameter],
    requestBody: updateTemplateBody,
    responses: {
      "200": jsonResponse(
        "Template mis a jour.",
        apiEstimateTemplateSchemaDefinition
      ),
    },
  },
  {
    method: "delete",
    path: "/api/estimates/templates/{templateId}",
    summary: "Supprimer un template",
    description: "Supprime un template existant.",
    tags: ["Estimate Templates"],
    parameters: [templateIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Template supprime.",
        apiDeletedIdSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/templates/{templateId}/instantiate",
    summary: "Instancier un template",
    description:
      "Cree un nouveau chiffrage depuis un template existant, dans le moteur 3 (expected_calc_engine_version = 3) : lignes converties comme a l'insertion du modele dans une v3 (heures par unite du modele issu d'une v3, sinon h / Q ; unite du modele, sinon du referentiel), coefficients du modele issu d'une v3, sinon ceux de la politique ; reglages non representables non repris et listes (dropped_settings).",
    tags: ["Estimate Templates"],
    parameters: [templateIdPathParameter],
    requestBody: instantiateTemplateBody,
    responses: {
      "201": jsonResponse(
        "Chiffrage instancie depuis le template.",
        apiEstimateInstantiateTemplateSchemaDefinition
      ),
      "400": jsonResponse(
        "Requete invalide. Moteur 3 : ESTIMATE_V3_TEMPLATE_HOURS_WITHOUT_QUANTITY (ligne du modele avec des heures sans quantite, nommee), ESTIMATE_TEMPLATE_LABOR_ROLE_REQUIRED (role MO du modele hors des roles du proprietaire) ; rien n'est cree.",
        openApiSharedSchemaDefinitions.apiFailureResponse
      ),
      "409": jsonResponse(
        "CONTEXT_CHANGED : expected_calc_engine_version manque ou differe de 3 ; rien n'est cree.",
        openApiSharedSchemaDefinitions.apiFailureResponse
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/templates/{templateId}/duplicate",
    summary: "Dupliquer un template",
    description: "Duplique un template en optionnellement renommant la copie.",
    tags: ["Estimate Templates"],
    parameters: [templateIdPathParameter],
    requestBody: duplicateTemplateBody,
    responses: {
      "201": jsonResponse(
        "Template duplique avec succes.",
        apiEstimateTemplateSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/assemblies",
    summary: "Lister les ouvrages",
    description: "Retourne la liste des ouvrages reutilisables.",
    tags: ["Estimate Assemblies"],
    parameters: [
      assembliesSearchQueryParameter,
      assembliesLimitQueryParameter,
      assembliesOrderQueryParameter,
      queryParameter({
        name: "browse", schemaName: "AssemblyBrowseQueryParameter", required: false,
        description: "JSON pour scope=library et order=recent. Mode de recherche mode (name, code ou all), offset, filtres de colonnes combinés (name, code, unit, description, states, checks, score, note, min et max en euros, content, from inclus et until exclu en UTC).",
        schema: z.string().max(3000),
      }),
      queryParameter({
        name: "scope", description: "Par défaut, seuls les ouvrages utilisables en devis sont proposés. library inclut les brouillons.",
        schemaName: "AssemblyScopeQueryParameter", schema: listEstimateAssembliesQuerySchema.shape.scope, required: false,
      }),
    ],
    responses: {
      "200": jsonResponse(
        "Ouvrages retournes.",
        apiEstimateAssembliesSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/assemblies",
    summary: "Creer un ouvrage",
    description: "Crée un ouvrage en brouillon, hors devis jusqu’à sa validation.",
    tags: ["Estimate Assemblies"],
    requestBody: createAssemblyBody,
    responses: {
      "201": jsonResponse(
        "Ouvrage cree avec succes.",
        apiEstimateAssemblySchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/estimates/assemblies/review",
    summary: "Contrôler un ouvrage ou valider une série",
    description: "Enregistre les contrôles d’un brouillon ou valide une sélection complète et inchangée en une transaction.",
    tags: ["Estimate Assemblies"],
    requestBody: jsonBody({ name: "ReviewEstimateAssembliesRequest", description: "Versions et contrôles.", schema: assemblyReviewSchema }),
    responses: {
      "200": jsonResponse("Contrôles enregistrés.", successResponseSchemaDefinition("ApiAssemblyReviewResponse", z.object({ count: z.number().int() }))),
      "409": jsonResponse("Sélection périmée ou incomplète.", openApiSharedSchemaDefinitions.apiFailureResponse),
    },
  },
  {
    method: "get",
    path: "/api/estimates/assemblies/{assemblyId}",
    summary: "Recuperer un ouvrage",
    description: "Retourne le detail complet d'un ouvrage.",
    tags: ["Estimate Assemblies"],
    parameters: [assemblyIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Ouvrage retourne.",
        apiEstimateAssemblySchemaDefinition
      ),
    },
  },
  {
    method: "patch",
    path: "/api/estimates/assemblies/{assemblyId}",
    summary: "Modifier un ouvrage",
    description: "Met a jour le nom, la description et/ou les lignes d'un ouvrage.",
    tags: ["Estimate Assemblies"],
    parameters: [assemblyIdPathParameter],
    requestBody: updateAssemblyBody,
    responses: {
      "200": jsonResponse(
        "Ouvrage mis a jour.",
        apiEstimateAssemblySchemaDefinition
      ),
    },
  },
  {
    method: "delete",
    path: "/api/estimates/assemblies/{assemblyId}",
    summary: "Supprimer un ouvrage",
    description: "Supprime un ouvrage existant.",
    tags: ["Estimate Assemblies"],
    parameters: [assemblyIdPathParameter],
    responses: {
      "200": jsonResponse(
        "Ouvrage supprime.",
        apiDeletedIdSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/estimates/assemblies/price-options",
    summary: "Prix des articles des ouvrages à insérer",
    description:
      "Liste, pour chaque ouvrage demandé (et ses sous-ouvrages), les lignes liées à un article avec le prix de référence de l'article et les tarifs fournisseurs que la ligne peut prendre aujourd'hui : actifs, dans la devise du devis et l'unité de la ligne (directement ou par la conversion de l'unité d'achat), « À jour » ou « À surveiller » selon public.supplier_offer_validity_state. Les tarifs expirés ou à venir ne sont jamais proposés. Lecture limitée à l'entreprise active.",
    tags: ["Estimate Assemblies"],
    parameters: [assemblyPriceOptionsVersionIdQueryParameter, assemblyPriceOptionsAssemblyIdsQueryParameter],
    responses: {
      "200": jsonResponse("Lignes d'articles et tarifs valables.", apiKitPriceOptionsSchemaDefinition),
    },
  },
  {
    method: "get",
    path: "/api/estimates/assemblies/{assemblyId}/dimension-variants",
    summary: "Proposer la déclinaison d'un kit sur d'autres dimensions",
    description:
      "Lit le kit modèle et propose ses déclinaisons, sans rien écrire. La dimension du modèle est la plus fréquente parmi les articles de ses lignes (première partie de products.dimensions), une égalité étant tranchée par la seule de ces dimensions que son nom écrit ; sinon, ou sans article dimensionné, unavailable_reason l'explique. Le frère d'un article dans une autre dimension est cherché parmi les articles actifs et validés de l'entreprise active, dans la même unité : d'abord ceux dont le code d'origine (workbook_source_reference, forme « radical.dimension », le suffixe ayant les chiffres de la dimension de l'article) a le même radical, sinon ceux de même matériau, renseigné des deux côtés, et de même désignation une fois la dimension retirée. Les dimensions proposées sont celles où une ligne liée à un article de la dimension du modèle a un frère. Pour chaque ligne et dimension : found (un seul frère), to_choose (aucun ou plusieurs, jamais deviné ; aussi une ligne libre laissée « à choisir » par une déclinaison précédente), other_dimension (article du modèle dans une autre dimension que le kit, gardé par défaut et à vérifier, jamais remplacé automatiquement) ou same (ligne sans article, ou article sans dimension, reprise telle quelle). members liste les sous-ouvrages, repris tels quels. Le nom proposé remplace la dimension du modèle dans son nom (sinon « nom – dimension ») ; name_taken signale un nom déjà pris. Réservé aux administrateurs et aux chiffreurs.",
    tags: ["Estimate Assemblies"],
    parameters: [assemblyIdPathParameter],
    responses: {
      "200": jsonResponse("Proposition de déclinaison.", apiDimensionVariantProposalSchemaDefinition),
    },
  },
  {
    method: "post",
    path: "/api/estimates/assemblies/{assemblyId}/dimension-variants",
    summary: "Créer les kits déclinés d'un kit modèle",
    description:
      "Crée un ouvrage indépendant par kit demandé, un à un, comme la création d'ouvrage (replace_estimate_assembly_contents) : unité, description et sous-ouvrages du modèle, sans son code. Les dimensions proposées sont recalculées : une dimension hors de cette liste, celle du modèle ou deux fois la même donne 400 et rien n'est créé. Chaque article envoyé est relu dans l'entreprise active ; un article autre que celui de la ligne du modèle doit être actif et validé, sinon 400 et rien n'est créé. Une ligne liée à un autre article prend sa désignation, son unité, son prix de référence et ses valeurs de pose quand il les porte (heures = heures par unité × quantité, au millième ; rôle seulement s'il est un rôle de l'utilisateur), sinon celles de la ligne modèle (heures du modèle rapportées à la quantité). Une ligne liée du modèle envoyée sans article, ou une ligne libre « à choisir » du modèle, devient une ligne libre à 0 € « titre – dimension », marquée source_metadata.article_to_choose et comptée sans prix de référence. Une ligne dont les heures sont arrondies au millième garde ses heures par unité (source_metadata.hours_per_unit), qu'un devis au moteur 3 reprend ; rounded_hours liste, par kit créé, les lignes à quantité nulle dont le temps de pose total est de 0 h et les heures par unité sont conservées. Chaque kit porte seulement l'étiquette source_metadata.dimension_family { key, dimension }, key étant celle du modèle ou son identifiant ; le modèle la reçoit à la première création s'il n'en a pas (relu juste avant l'écriture ; un échec est journalisé, les kits restent créés). Un nom déjà pris ou une écriture refusée est rapporté dans not_created, les autres kits restent créés. Réservé aux administrateurs et aux chiffreurs.",
    tags: ["Estimate Assemblies"],
    parameters: [assemblyIdPathParameter],
    requestBody: createDimensionVariantsBody,
    responses: {
      "200": jsonResponse("Kits créés et kits non créés.", apiDimensionVariantsCreationSchemaDefinition),
    },
  },
  {
    method: "post",
    path: "/api/estimates/assemblies/{assemblyId}/insert",
    summary: "Inserer un ouvrage dans une version",
    description:
      "Insere un ouvrage dans une version cible, optionnellement apres un item, puis confirme toutes les lignes financières et le pied avec le moteur du devis, sous contrôle de version, session et contexte de calcul. Un succès 200 comprend les items insérés, le jeton et les totaux relus après cette finalisation. La matérialisation et la finalisation restent deux transactions : ESTIMATE_ASSEMBLY_INSERT_PERSISTED signale une insertion présente dont la finalisation est refusée ou inconnue ; relire sans rejouer l'insertion. Chaque ligne copiée porte source_provider=assembly_library et une enveloppe source_metadata avec kind=assembly_library et library_origin : assembly_id de la feuille, assembly_item_id et copie JSON exacte de source_metadata de l'item. La copie conserve l'origine historique sans créer de nouvelle application IA ni couverture CCTP. price_choices (facultatif) : les lignes liées à un article qui prennent un tarif fournisseur au lieu du prix de référence, un par ligne ; chaque tarif doit être de l'article de la ligne, de l'entreprise active et valable le jour de l'insertion, sinon 400 KIT_PRICE_CHOICE_INVALID et rien n'est inséré. La ligne enregistre le tarif (selected_supplier_price_id) et, en moteur 3, son origine « supplier ».",
    tags: ["Estimate Assemblies"],
    parameters: [assemblyIdPathParameter, insertAssemblyVersionIdQueryParameter],
    requestBody: insertAssemblyBody,
    responses: {
      "200": jsonResponse(
        "Ouvrage insere et totaux confirmés dans la version.",
        apiEstimateAssemblyInsertSchemaDefinition
      ),
      "409": jsonResponse(
        "Conflit de verrou/version, ou ESTIMATE_ASSEMBLY_INSERT_PERSISTED : insertion déjà persistée, finalisation refusée ou inconnue. Relire les items autorisés sans réinsérer l'ouvrage.",
        apiEstimateAssemblyPersistedInsertionFailureSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/admin/suggestion-learning",
    summary: "Lister suggestion learning tenant",
    description:
      "Retourne les suggestions apprises du tenant (incluant inactives) pour l'administration.",
    tags: ["Administration"],
    responses: {
      "200": jsonResponse(
        "Etat admin suggestion learning retourne.",
        apiAdminSuggestionLearningStateSchemaDefinition
      ),
    },
  },
  {
    method: "patch",
    path: "/api/admin/suggestion-learning",
    summary: "Revoir une suggestion apprise",
    description:
      "Valide, rejette ou reset une suggestion apprise sur une combinaison regle/champ/valeur.",
    tags: ["Administration"],
    requestBody: reviewSuggestionLearningBody,
    responses: {
      "200": jsonResponse(
        "Etat admin suggestion learning mis a jour.",
        apiAdminSuggestionLearningStateSchemaDefinition
      ),
    },
  },
  {
    method: "post",
    path: "/api/admin/suggestion-learning/purge",
    summary: "Purger l'historique learning",
    description:
      "Supprime les corrections historiques selon la retention puis retourne l'etat rafraichi.",
    tags: ["Administration"],
    requestBody: purgeSuggestionLearningBody,
    responses: {
      "200": jsonResponse(
        "Historique learning purge avec succes.",
        apiAdminSuggestionLearningPurgeSchemaDefinition
      ),
    },
  },
  {
    method: "get",
    path: "/api/admin/anomaly-history",
    summary: "Historique des anomalies qualite",
    description:
      "Retourne l'etat courant pagine, les tendances ou la reponse historique complete. L'export CSV contient toujours toutes les anomalies filtrees.",
    tags: ["Administration"],
    parameters: [
      anomalyHistoryViewQueryParameter,
      anomalyHistoryFormatQueryParameter,
      anomalyHistoryPageQueryParameter,
      anomalyHistorySizeQueryParameter,
      anomalyHistorySearchQueryParameter,
      anomalyHistoryOwnerQueryParameter,
      anomalyHistoryFlagTypesQueryParameter,
      anomalyHistoryDateFromQueryParameter,
      anomalyHistoryDateToQueryParameter,
    ],
    responses: {
      "200": {
        description: "Historique anomalies retourne ou exporte.",
        contents: [
          {
            contentType: "application/json",
            schema: apiAdminAnomalyHistorySchemaDefinition,
          },
          {
            contentType: "text/csv",
          },
        ],
      },
    },
  },
];
