import { OFFER_LIMITS_MAX_LENGTH, OFFER_TEXT_MAX_LENGTH, splitBasis } from "./offer-basis";
import { z } from "zod";
import { chatGptReasoningEffortSchema } from "@/lib/ai/chatgpt-model-preferences";
import { foPriceOriginSchema } from "@/lib/estimates/fo-price-origin";
import { SUPPORTED_ESTIMATE_CURRENCIES } from "@/lib/money";
import { ESTIMATE_LINE_NATURES } from "@/lib/estimates/line-nature";
import {
  MAX_SECTION_DEPTH,
  MIN_SECTION_DEPTH,
} from "@/lib/estimates/hierarchy";
import {
  expectedCalcEngineVersionSchema,
  v3LineItemFields,
  v3SaleCoefficientFields,
  v3VersionSettingsFields,
} from "@/lib/estimates/v3-schemas";
import { rejectEmptyUpdatePayload } from "@/lib/http/request";

const UUID_ERROR_MESSAGE = "Identifiant invalide.";
const AID_TOO_LONG_ERROR_MESSAGE = "AID trop long.";

export const DEFAULT_ESTIMATE_ITEM_AID_REGEX_PATTERN =
  "^[A-Z]{2,4}\\.[A-Z]{2,4}\\.\\d{2,4}$";
export const ESTIMATE_ITEM_AID_REGEX_FEATURE_FLAG_KEY = "ESTIMATE_ITEM_AID_REGEX";
const DEFAULT_ESTIMATE_ITEM_AID_REGEX = new RegExp(
  DEFAULT_ESTIMATE_ITEM_AID_REGEX_PATTERN
);

function isValidDateOnly(value: string) {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === value;
}

const requiredTextSchema = z
  .string()
  .trim()
  .min(1, "Champ obligatoire.")
  .max(500, "Texte trop long.");

export function normalizeEstimateItemAid(
  value: string | null | undefined
): string | null {
  if (value === null || value === undefined) return null;
  const normalized = value.trim().toUpperCase();
  return normalized.length > 0 ? normalized : null;
}

export function parseEstimateItemAidRegexPattern(pattern: string | null | undefined) {
  const normalized = pattern?.trim();
  if (!normalized) {
    return DEFAULT_ESTIMATE_ITEM_AID_REGEX;
  }

  try {
    const parsed = new RegExp(normalized);
    const flags = parsed.flags.replaceAll("g", "");
    return new RegExp(parsed.source, flags);
  } catch {
    return DEFAULT_ESTIMATE_ITEM_AID_REGEX;
  }
}

const optionalNullableTextSchema = z
  .union([z.string(), z.null()])
  .transform((value) => {
    if (value === null) return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  });
const optionalNullableExclusionsSchema = z
  .union([z.string().max(OFFER_TEXT_MAX_LENGTH).refine(
    text => splitBasis(text).limits.length <= OFFER_LIMITS_MAX_LENGTH, "Exclusions trop longues.",
  ), z.null()])
  .transform((value) => {
    if (value === null) return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  });


const optionalAidSchema = z
  .union([z.string().max(64, AID_TOO_LONG_ERROR_MESSAGE), z.null()])
  .transform((value) => normalizeEstimateItemAid(value));

const nonNegativeNumberSchema = z
  .number()
  .finite("Nombre invalide.")
  .min(0, "Doit être >= 0.");

const nullableNonNegativeNumberSchema = z.union([
  nonNegativeNumberSchema,
  z.null(),
]);

const nonNegativeIntegerSchema = z
  .number()
  .int("Entier attendu.")
  .min(0, "Doit être >= 0.");

const positiveIntegerSchema = z
  .number()
  .int("Entier attendu.")
  .min(1, "Doit être >= 1.");
const sectionDepthSchema = z
  .number()
  .int("Entier attendu.")
  .min(MIN_SECTION_DEPTH, `Doit être >= ${MIN_SECTION_DEPTH}.`)
  .max(MAX_SECTION_DEPTH, `Doit être <= ${MAX_SECTION_DEPTH}.`);

const uuidSchema = z.string().uuid(UUID_ERROR_MESSAGE);
const nullableUuidSchema = z.union([uuidSchema, z.null()]);

const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date invalide (YYYY-MM-DD).")
  .refine(isValidDateOnly, "Date invalide.");

const taxRateBpSchema = z
  .number()
  .int("Entier attendu.")
  .min(0, "Doit être >= 0.")
  .max(10000, "Doit être <= 10000.");

const basisPointsSchema = z
  .number()
  .int("Entier attendu.")
  .min(0, "Doit être >= 0.");
const discountStepBpSchema = basisPointsSchema.max(10000, "Doit être <= 10000.");
const discountStepsSchema = z.array(discountStepBpSchema);
const globalCoefficientSchema = z
  .number()
  .finite("Nombre invalide.")
  .min(0, "Doit être >= 0.");

const updatedAtTokenSchema = z
  .string()
  .trim()
  .min(1, "updated_at invalide.");

const templateNameSchema = z
  .string()
  .trim()
  .min(1, "Nom du template obligatoire.")
  .max(160, "Nom du template trop long.");
const assemblyNameSchema = z
  .string()
  .trim()
  .min(1, "Nom de l'ouvrage obligatoire.")
  .max(160, "Nom de l'ouvrage trop long.");

export const estimateStatusSchema = z.enum([
  "draft",
  "sent",
  "accepted",
  "archived",
]);

export const estimateRoundingModeSchema = z.enum([
  "none",
  "nearest",
  "up",
  "down",
]);

export const estimateMarginModeSchema = z.enum(["fixed", "tiered"]);
export const estimateDiscountModeSchema = z.enum(["simple", "cascade"]);
/**
 * EST-E27 — role contractuel sur le devis. `subcontractor` declenche
 * l'autoliquidation de la TVA (art. 283, 2 nonies du CGI). Les valeurs
 * refletent la contrainte CHECK de la colonne.
 */
export const estimateContractorRoleSchema = z.enum(["principal", "subcontractor"]);
export const createEstimateCreationModeSchema = z.enum([
  "blank",
  "linked_dpgf_source",
]);
export const estimateCurrencySchema = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toUpperCase() : value),
  z.enum(SUPPORTED_ESTIMATE_CURRENCIES)
);

export const estimateItemTypeSchema = z.enum(["section", "line"]);

const createEstimateVersionSchema = z
  .object({
    title: optionalNullableTextSchema.optional(),
    date_devis: dateOnlySchema.optional(),
    validite_jours: positiveIntegerSchema.optional(),
    margin_multiplier: nonNegativeNumberSchema.optional(),
    margin_mode: estimateMarginModeSchema.optional(),
    currency: estimateCurrencySchema.optional(),
    margin_bp: basisPointsSchema.optional(),
    discount_bp: basisPointsSchema.optional(),
    discount_amount_cents: z.number().int().min(0).max(2147483647).nullable().optional(),
    discount_mode: estimateDiscountModeSchema.optional(),
    discount_steps: discountStepsSchema.optional(),
    global_coefficient: globalCoefficientSchema.optional(),
    tax_rate_bp: taxRateBpSchema.optional(),
    contractor_role: estimateContractorRoleSchema.optional(),
    rounding_mode: estimateRoundingModeSchema.optional(),
    rounding_step_cents: positiveIntegerSchema.optional(),
    // Revue Codex de la PR #33 (F4) : sans défaut injecté ; omise, la profondeur vient de la dernière version
    // de l'affaire, ou du défaut de la création canonique (DEFAULT_VERSION_SETTINGS) pour une affaire neuve.
    max_section_depth: sectionDepthSchema.optional(),
    expected_calc_engine_version: expectedCalcEngineVersionSchema.optional(),
    ...v3SaleCoefficientFields,
  })
  .superRefine((payload, ctx) => {
    const mode = payload.discount_mode ?? "simple";
    const steps = payload.discount_steps ?? [];

    if (mode === "simple" && steps.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "discount_steps doit être vide en mode simple.",
        path: ["discount_steps"],
      });
    }
    if (payload.discount_amount_cents != null && mode !== "simple") {
      ctx.addIssue({ code: z.ZodIssueCode.custom,
        message: "Une remise fixe requiert le mode simple.", path: ["discount_amount_cents"] });
    }
  });

const createEstimateProjectSchema = z.object({
  name: requiredTextSchema,
  reference: optionalNullableTextSchema.optional(),
  client_name: optionalNullableTextSchema.optional(),
  notes: optionalNullableTextSchema.optional(),
});

const createEstimateSelectorSchema = z.union([
  z.object({
    project_id: uuidSchema,
  }),
  z.object({
    project: createEstimateProjectSchema,
  }),
]);

const createEstimatePayloadSchema = z
  .object({
    project_id: uuidSchema.optional(),
    project: createEstimateProjectSchema.optional(),
    version: createEstimateVersionSchema.optional(),
    creation_mode: createEstimateCreationModeSchema.optional(),
  })
  .superRefine((payload, ctx) => {
    if (payload.project_id || payload.project) {
      if (
        payload.creation_mode === "linked_dpgf_source" &&
        !payload.project_id
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "creation_mode=linked_dpgf_source requiert project_id.",
          path: ["project_id"],
        });
      }

      return;
    }

    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "project ou project_id est requis.",
      path: ["project"],
    });
  });

export const createEstimateSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    const rawCreationMode = record.creation_mode ?? record.creationMode;
    const creationMode =
      rawCreationMode === "linkedDpgfSource"
        ? "linked_dpgf_source"
        : rawCreationMode;

    return {
      project_id: record.project_id ?? record.projectId,
      project: record.project,
      version: record.version,
      creation_mode: creationMode,
    };
  },
  createEstimatePayloadSchema.and(createEstimateSelectorSchema)
);

export const patchEstimateVersionSchema = z
  .object({
    expected_content_revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    title: optionalNullableTextSchema.optional(),
    date_devis: dateOnlySchema.optional(),
    exclusions: optionalNullableExclusionsSchema.optional(),
    validite_jours: positiveIntegerSchema.optional(),
    margin_multiplier: nonNegativeNumberSchema.optional(),
    margin_mode: estimateMarginModeSchema.optional(),
    currency: estimateCurrencySchema.optional(),
    margin_bp: basisPointsSchema.optional(),
    discount_bp: basisPointsSchema.optional(),
    discount_amount_cents: z.number().int().min(0).max(2147483647).nullable().optional(),
    discount_mode: estimateDiscountModeSchema.optional(),
    discount_steps: discountStepsSchema.optional(),
    global_coefficient: globalCoefficientSchema.optional(),
    tax_rate_bp: taxRateBpSchema.optional(),
    /**
     * EST-E27 — regime de TVA. Sans cette entree, Zod supprimerait
     * silencieusement le champ du payload : le chiffreur choisirait
     * « sous-traitance », la sauvegarde partirait sans erreur, et le regime
     * serait revenu a « principal » au rechargement. C'est exactement le
     * mecanisme qui a fait perdre la MO eclatee pendant 41 commits.
     */
    contractor_role: estimateContractorRoleSchema.optional(),
    rounding_mode: estimateRoundingModeSchema.optional(),
    rounding_step_cents: positiveIntegerSchema.optional(),
    max_section_depth: sectionDepthSchema.optional(),
    ...v3VersionSettingsFields,
    total_ht_cents: nonNegativeIntegerSchema.optional(),
    total_tax_cents: nonNegativeIntegerSchema.optional(),
    total_ttc_cents: nonNegativeIntegerSchema.optional(),
    updated_at: updatedAtTokenSchema.optional(),
  })
  .superRefine((payload, ctx) => {
    const hasUpdatableField = Object.keys(payload).some(
      (key) => key !== "updated_at" && key !== "expected_content_revision"
    );
    if (!hasUpdatableField) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Aucun champ à mettre à jour.",
        path: [],
      });
      return;
    }

    if (
      payload.discount_mode === "simple" &&
      Array.isArray(payload.discount_steps) &&
      payload.discount_steps.length > 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "discount_steps doit être vide en mode simple.",
        path: ["discount_steps"],
      });
    }
    if (payload.discount_amount_cents != null && payload.discount_mode === "cascade") {
      ctx.addIssue({ code: z.ZodIssueCode.custom,
        message: "Une remise fixe requiert le mode simple.", path: ["discount_amount_cents"] });
    }
  });

export const patchEstimateStatusSchema = z.object({
  status: estimateStatusSchema,
  updated_at: updatedAtTokenSchema.optional(),
  force: z.boolean().optional(),
});

export const sendEstimateSchema = z.object({
  to: z.string().trim().min(1, "Destinataire obligatoire.").email("Adresse email invalide."),
  cc: z.array(z.string().trim().email("Adresse CC invalide.")).optional(),
  subject: z.string().trim().min(1, "Objet obligatoire.").max(500, "Objet trop long."),
  message: z.string().trim().min(1, "Message obligatoire.").max(5000, "Message trop long."),
});

export const estimatePdfLayoutSchema = z.object({
  preset: z.enum(["client_detailed", "decision_summary", "fo_mo"]),
  detailLevel: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal("lines")]),
  priceMode: z.enum(["total_only", "unit_and_total", "fo_mo_and_total"]),
  density: z.enum(["compact", "standard", "comfortable"]),
  showNumbering: z.boolean(),
  showSectionSubtotals: z.boolean(),
  conditionsPlacement: z.enum(["auto", "new_page"]),
  includeTerms: z.boolean(),
});

const emptyPayloadSchema = z.object({}).strict();

function normalizeOptionalEmptyPayload(value: unknown) {
  if (value === undefined || value === null || value === "") {
    return {};
  }

  return value;
}

export const createEstimateVariantSchema = z.preprocess(
  normalizeOptionalEmptyPayload,
  emptyPayloadSchema
);

export const promoteEstimateVariantSchema = z.preprocess(
  normalizeOptionalEmptyPayload,
  emptyPayloadSchema
);

const createSectionItemSchema = z.object({
  item_type: z.literal("section"),
  parent_id: nullableUuidSchema.optional(),
  position: positiveIntegerSchema.optional(),
  title: requiredTextSchema.optional(),
  aid: optionalAidSchema.optional(),
  source_provider: optionalNullableTextSchema.optional(),
  source_job_id: nullableUuidSchema.optional(),
  source_file_name: optionalNullableTextSchema.optional(),
  source_page: z.union([positiveIntegerSchema, z.null()]).optional(),
});

/**
 * Colonnes de main-d'oeuvre eclatee (EST-031, flag `EST_031_LABOR_SPLIT`).
 *
 * Declarees UNE SEULE FOIS et partagees entre creation et mise a jour : les
 * deux blocs avaient divergé, et c'est ce qui a permis de fermer le chemin
 * d'ecriture des deux cotes sans que rien ne le signale.
 *
 * `null` est une valeur significative (effacer une ventilation), pas une
 * absence : la grille ecrit `h_mo_atelier: null` pour une ligne sans
 * ventilation, cf. `readLaborSplitFields` (editor-items.ts).
 */
const laborSplitItemFields = {
  h_mo_atelier: nullableNonNegativeNumberSchema.optional(),
  k_mo_atelier: nullableNonNegativeNumberSchema.optional(),
  labor_role_atelier_id: nullableUuidSchema.optional(),
  h_mo_chantier: nullableNonNegativeNumberSchema.optional(),
  k_mo_chantier: nullableNonNegativeNumberSchema.optional(),
  labor_role_chantier_id: nullableUuidSchema.optional(),
} as const;

const createLineItemSchema = z.object({
  item_type: z.literal("line"),
  line_nature: z.enum(ESTIMATE_LINE_NATURES).optional(),
  parent_id: nullableUuidSchema.optional(),
  position: positiveIntegerSchema.optional(),
  title: requiredTextSchema.optional(),
  aid: optionalAidSchema.optional(),
  description: optionalNullableTextSchema.optional(),
  quantity: nonNegativeNumberSchema.optional(),
  unit_price_ht_cents: nonNegativeIntegerSchema.optional(),
  tax_rate_bp: taxRateBpSchema.optional(),
  k_fo: nonNegativeNumberSchema.optional(),
  k_fo_manual: z.boolean().optional(),
  h_mo: nonNegativeNumberSchema.optional(),
  h_mo_majoration: nonNegativeNumberSchema.optional(),
  k_mo: nonNegativeNumberSchema.optional(),
  ...laborSplitItemFields,
  ...v3LineItemFields,
  labor_role_id: nullableUuidSchema.optional(),
  category_id: nullableUuidSchema.optional(),
  supply_type_id: nullableUuidSchema.optional(),
  product_id: nullableUuidSchema.optional(),
  selected_supplier_price_id: nullableUuidSchema.optional(),
  fo_price_origin: foPriceOriginSchema.nullable().optional(),
  source_provider: optionalNullableTextSchema.optional(),
  source_job_id: nullableUuidSchema.optional(),
  source_file_name: optionalNullableTextSchema.optional(),
  source_page: z.union([positiveIntegerSchema, z.null()]).optional(),
});

export const createEstimateItemSchema = z.discriminatedUnion("item_type", [createSectionItemSchema, createLineItemSchema]);

const updateEstimateItemFields = {
  line_nature: z.enum(ESTIMATE_LINE_NATURES).optional(),
  parent_id: nullableUuidSchema.optional(),
  position: positiveIntegerSchema.optional(),
  title: requiredTextSchema.optional(),
  aid: optionalAidSchema.optional(),
  description: optionalNullableTextSchema.optional(),
  quantity: nonNegativeNumberSchema.optional(),
  unit_price_ht_cents: nonNegativeIntegerSchema.optional(),
  tax_rate_bp: taxRateBpSchema.optional(),
  k_fo: nonNegativeNumberSchema.optional(),
  k_fo_manual: z.boolean().optional(),
  h_mo: nonNegativeNumberSchema.optional(),
  h_mo_majoration: nonNegativeNumberSchema.optional(),
  k_mo: nonNegativeNumberSchema.optional(),
  ...laborSplitItemFields,
  ...v3LineItemFields,
  pu_ht_cents: nonNegativeIntegerSchema.optional(),
  line_total_ht_cents: nonNegativeIntegerSchema.optional(),
  line_tax_cents: nonNegativeIntegerSchema.optional(),
  line_total_ttc_cents: nonNegativeIntegerSchema.optional(),
  labor_role_id: nullableUuidSchema.optional(),
  category_id: nullableUuidSchema.optional(),
  supply_type_id: nullableUuidSchema.optional(),
  product_id: nullableUuidSchema.optional(),
  selected_supplier_price_id: nullableUuidSchema.optional(),
  fo_price_origin: foPriceOriginSchema.nullable().optional(),
} as const;

const updateEstimateItemDataSchema = z
  .object({
    ...updateEstimateItemFields,
    assembly_quantity: z.number().finite().min(0).max(999999999.999).optional(),
    // Engine 1 only: a line becomes an empty section, or a section without children a line, in the same transaction.
    item_type: estimateItemTypeSchema.optional(),
  })
  .superRefine(rejectEmptyUpdatePayload);

export const updateEstimateItemSchema = z
  .object({
    id: uuidSchema,
    ...updateEstimateItemFields,
    item_type: estimateItemTypeSchema.optional(),
  })
  .superRefine((payload, ctx) => {
    if (Object.keys(payload).length > 1) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Aucun champ de mise à jour fourni.",
      path: [],
    });
  });

const bulkUpdateEstimateItemSchema = z
  .object({
    id: uuidSchema,
    ...updateEstimateItemFields,
  })
  .superRefine((payload, ctx) => {
    if (Object.keys(payload).length > 1) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Aucun champ de mise à jour fourni.",
      path: [],
    });
  });

export const bulkUpdateEstimateItemsSchema = z
  .array(bulkUpdateEstimateItemSchema)
  .superRefine((payload, ctx) => {
    const ids = new Set<string>();

    payload.forEach((entry, index) => {
      if (!ids.has(entry.id)) {
        ids.add(entry.id);
        return;
      }

      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "updates doit contenir des identifiants uniques.",
        path: [index, "id"],
      });
    });
  });

export const bulkUpdateEstimateVersionPatchSchema = z
  .object({
    total_ht_cents: nonNegativeIntegerSchema.optional(),
    total_tax_cents: nonNegativeIntegerSchema.optional(),
    total_ttc_cents: nonNegativeIntegerSchema.optional(),
  })
  .superRefine((payload, ctx) => {
    if (Object.keys(payload).length > 0) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "version_patch ne peut pas être vide.",
      path: [],
    });
  });

export const bulkUpdateEstimateItemsRequestSchema = z.preprocess(
  (value) => {
    if (Array.isArray(value)) {
      return {
        updates: value,
      };
    }

    return value;
  },
  z
    .object({
      updated_at: updatedAtTokenSchema.optional(),
      updates: bulkUpdateEstimateItemsSchema,
      version_patch: bulkUpdateEstimateVersionPatchSchema.optional(),
    })
    .superRefine((payload, ctx) => {
      if (payload.updates.length > 0 || payload.version_patch) return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "updates ne peut pas être vide.",
        path: ["updates"],
      });
    })
);

export const deleteEstimateItemSchema = z.object({
  id: uuidSchema,
});

export const reorderEstimateItemsSchema = z
  .object({
    parent_id: nullableUuidSchema.optional(),
    ordered_ids: z.array(uuidSchema).min(1, "ordered_ids ne peut pas être vide."),
  })
  .superRefine((payload, ctx) => {
    const set = new Set(payload.ordered_ids);
    if (set.size === payload.ordered_ids.length) return;

    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "ordered_ids doit contenir des identifiants uniques.",
      path: ["ordered_ids"],
    });
  });

export const moveEstimateItemSchema = z
  .object({
    item_id: uuidSchema,
    from_parent_id: nullableUuidSchema,
    to_parent_id: nullableUuidSchema,
    ordered_source_ids: z.array(uuidSchema),
    ordered_target_ids: z
      .array(uuidSchema)
      .min(1, "ordered_target_ids ne peut pas être vide."),
  })
  .superRefine((payload, ctx) => {
    const sourceSet = new Set(payload.ordered_source_ids);
    if (sourceSet.size !== payload.ordered_source_ids.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "ordered_source_ids doit contenir des identifiants uniques.",
        path: ["ordered_source_ids"],
      });
    }

    const targetSet = new Set(payload.ordered_target_ids);
    if (targetSet.size !== payload.ordered_target_ids.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "ordered_target_ids doit contenir des identifiants uniques.",
        path: ["ordered_target_ids"],
      });
    }

    if (payload.ordered_source_ids.includes(payload.item_id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "ordered_source_ids ne doit pas contenir item_id.",
        path: ["ordered_source_ids"],
      });
    }

    if (!payload.ordered_target_ids.includes(payload.item_id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "ordered_target_ids doit contenir item_id.",
        path: ["ordered_target_ids"],
      });
    }

    if (payload.from_parent_id === payload.to_parent_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "from_parent_id et to_parent_id doivent être différents pour un move inter-parent.",
        path: ["to_parent_id"],
      });
    }

    if (payload.ordered_source_ids.some((id) => targetSet.has(id))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "ordered_source_ids et ordered_target_ids ne doivent pas se chevaucher.",
        path: ["ordered_target_ids"],
      });
    }
  });

export const batchCreateEstimateOperationSchema = z.object({
  op: z.literal("create"),
  data: createEstimateItemSchema,
});

export const batchUpdateEstimateOperationSchema = z.object({
  op: z.literal("update"),
  id: uuidSchema,
  data: updateEstimateItemDataSchema,
});

export const batchDeleteEstimateOperationSchema = z.object({
  op: z.literal("delete"),
  id: uuidSchema,
  undo_creation_operation_key: uuidSchema.optional(),
  // The byte limit of the batch bounds this map. One section can contain more than 1,000 restored lines.
  undo_creation_proofs: z.record(uuidSchema, uuidSchema).optional(),
});

export const batchReorderEstimateOperationSchema = z.object({
  op: z.literal("reorder"),
  data: reorderEstimateItemsSchema,
});

export const batchOperationSchema = z.discriminatedUnion("op", [
  batchCreateEstimateOperationSchema,
  batchUpdateEstimateOperationSchema,
  batchDeleteEstimateOperationSchema,
  batchReorderEstimateOperationSchema,
]);

export const batchOperationsSchema = z.object({
  concurrency_token: updatedAtTokenSchema.optional(),
  operation_key: uuidSchema.optional(),
  dry_run: z.boolean().optional().describe("Simule sans écriture et retourne les montants avant et après. Le paramètre de requête prime."),
  operations: z
    .array(batchOperationSchema)
    .min(1, "operations ne peut pas être vide.")
    .max(1000, "operations ne peut pas contenir plus de 1000 opérations."),
});

export const estimateSupplierComparisonsRequestSchema = z
  .preprocess(
    (value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        return value;
      }

      const record = value as Record<string, unknown>;
      return {
        item_ids: record.item_ids ?? record.itemIds,
        all_items: record.all_items ?? record.allItems,
      };
    },
    z.object({
      item_ids: z
        .array(uuidSchema)
        .optional()
        .default([]),
      all_items: z.boolean().optional().default(false),
    })
  )
  .transform((payload) => ({
    item_ids: payload.all_items
      ? null
      : Array.from(new Set(payload.item_ids)),
    all_items: payload.all_items,
  }))
  .superRefine((payload, ctx) => {
    if (payload.all_items) {
      if (payload.item_ids === null) return;
      if (payload.item_ids.length === 0) return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "all_items ne peut pas être combine avec item_ids.",
        path: ["all_items"],
      });
      return;
    }

    if (payload.item_ids === null || payload.item_ids.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "item_ids ne peut pas être vide.",
        path: ["item_ids"],
      });
      return;
    }

    if (payload.item_ids.length <= 200) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "item_ids ne peut pas contenir plus de 200 identifiants.",
      path: ["item_ids"],
    });
  });

export const estimatePurchaseOrderDraftGroupSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      supplier_id: record.supplier_id ?? record.supplierId,
      delivery_site_id: record.delivery_site_id ?? record.deliverySiteId,
      delivery_site_updated_at: record.delivery_site_updated_at ?? record.deliverySiteUpdatedAt,
      item_ids: record.item_ids ?? record.itemIds,
      expected_delivery_date:
        record.expected_delivery_date ?? record.expectedDeliveryDate,
      notes: record.notes,
    };
  },
  z.object({
    supplier_id: uuidSchema,
    delivery_site_id: uuidSchema,
    delivery_site_updated_at: z.string().datetime({ offset: true }),
    item_ids: z.array(uuidSchema).min(1, "Au moins une ligne est requise."),
    expected_delivery_date: z
      .preprocess((value) => {
        if (typeof value !== "string") {
          return value;
        }

        const trimmed = value.trim();
        if (!trimmed) {
          return null;
        }

        if (trimmed.toUpperCase() === "TBD") {
          return "TBD";
        }

        return trimmed;
      }, z.union([dateOnlySchema, z.literal("TBD"), z.null()]))
      .optional(),
    notes: optionalNullableTextSchema.optional(),
  })
).transform((group) => ({
  supplier_id: group.supplier_id,
  delivery_site_id: group.delivery_site_id,
  delivery_site_updated_at: group.delivery_site_updated_at,
  item_ids: group.item_ids,
  expected_delivery_date: group.expected_delivery_date ?? null,
  notes: group.notes ?? null,
}));

export const estimatePurchaseOrderDraftsCreateSchema = z
  .preprocess((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      idempotency_key: record.idempotency_key ?? record.idempotencyKey,
      reviewed_lines: record.reviewed_lines ?? record.reviewedLines,
      groups: record.groups,
    };
  }, z.object({
    idempotency_key: uuidSchema,
    reviewed_lines: z.array(z.object({
      item_id: uuidSchema,
      review_fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    })).min(1).max(10000),
    groups: z
      .array(estimatePurchaseOrderDraftGroupSchema)
      .min(1, "Au moins un groupe fournisseur est requis.")
      .max(50, "Trop de groupes dans une seule requête."),
  }))
  .superRefine((payload, ctx) => {
    const requestedItemIds = new Set<string>();

    payload.groups.forEach((group, groupIndex) => {
      if (group.item_ids.length > 200) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "item_ids ne peut pas contenir plus de 200 identifiants.",
          path: ["groups", groupIndex, "item_ids"],
        });
      }

      group.item_ids.forEach((itemId, itemIndex) => {
        if (!requestedItemIds.has(itemId)) {
          requestedItemIds.add(itemId);
          return;
        }

        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Une ligne ne peut être commandee qu'une seule fois par requête.",
          path: ["groups", groupIndex, "item_ids", itemIndex],
        });
      });
    });
    const reviewedIds = new Set(payload.reviewed_lines.map((line) => line.item_id));
    if (reviewedIds.size !== payload.reviewed_lines.length ||
        reviewedIds.size !== requestedItemIds.size ||
        [...requestedItemIds].some((id) => !reviewedIds.has(id))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "La revue doit contenir exactement les lignes sélectionnées, sans doublon.",
        path: ["reviewed_lines"],
      });
    }
  });


export const createEstimateCategorySchema = z.object({
  name: requiredTextSchema,
  color: optionalNullableTextSchema.optional(),
  position: nonNegativeIntegerSchema.optional(),
});

export const createLaborRoleSchema = z.object({
  name: requiredTextSchema,
  hourly_rate_cents: nonNegativeIntegerSchema.optional(),
  is_active: z.boolean().optional(),
  position: nonNegativeIntegerSchema.optional(),
});

export const updateLaborRoleSchema = z
  .object({
    name: requiredTextSchema.optional(),
    hourly_rate_cents: nonNegativeIntegerSchema.optional(),
    is_active: z.boolean().optional(),
    position: nonNegativeIntegerSchema.optional(),
  })
  .superRefine(rejectEmptyUpdatePayload);

const marginTierMultiplierSchema = z
  .number()
  .finite("Nombre invalide.")
  .min(0, "Doit être >= 0.")
  .max(100, "Doit être <= 100.");

export const createMarginTierSchema = z.object({
  threshold_cents: nonNegativeIntegerSchema,
  multiplier: marginTierMultiplierSchema,
  position: nonNegativeIntegerSchema.optional(),
});

export const updateMarginTierSchema = z
  .object({
    threshold_cents: nonNegativeIntegerSchema.optional(),
    multiplier: marginTierMultiplierSchema.optional(),
    position: nonNegativeIntegerSchema.optional(),
  })
  .superRefine(rejectEmptyUpdatePayload);

export const createSuggestionRuleSchema = z.object({
  name: requiredTextSchema,
  match_type: z.literal("keyword").optional(),
  match_value: requiredTextSchema,
  unit: optionalNullableTextSchema.optional(),
  category_id: nullableUuidSchema.optional(),
  k_fo: nullableNonNegativeNumberSchema.optional(),
  apply_kfo_manually: z.boolean().optional(),
  k_mo: nullableNonNegativeNumberSchema.optional(),
  labor_role_id: nullableUuidSchema.optional(),
  position: nonNegativeIntegerSchema.optional(),
  is_active: z.boolean().optional(),
});

export const updateSuggestionRuleSchema = z
  .object({
    name: requiredTextSchema.optional(),
    match_type: z.literal("keyword").optional(),
    match_value: requiredTextSchema.optional(),
    unit: optionalNullableTextSchema.optional(),
    category_id: nullableUuidSchema.optional(),
    k_fo: nullableNonNegativeNumberSchema.optional(),
    apply_kfo_manually: z.boolean().optional(),
    k_mo: nullableNonNegativeNumberSchema.optional(),
    labor_role_id: nullableUuidSchema.optional(),
    position: nonNegativeIntegerSchema.optional(),
    is_active: z.boolean().optional(),
  })
  .superRefine(rejectEmptyUpdatePayload);

export const suggestionRuleFeedbackValueSchema = z.enum(["accept", "reject"]);

export const suggestionRuleFeedbackSchema = z.object({
  feedback: suggestionRuleFeedbackValueSchema,
  count: positiveIntegerSchema.optional(),
});

export const suggestionLearningFieldSchema = z.enum([
  "description",
  "category_id",
  "k_fo",
  "k_mo",
  "labor_role_id",
  "supply_type_id",
]);

export const trackSuggestionCorrectionsSchema = z.object({
  corrections: z
    .array(
      z.object({
        rule_id: uuidSchema,
        field_name: suggestionLearningFieldSchema,
        original_value: optionalNullableTextSchema.optional(),
        corrected_value: optionalNullableTextSchema.optional(),
        item_title: optionalNullableTextSchema
          .default("")
          .transform((value) => value ?? ""),
      })
    )
    .min(1, "Au moins une correction est requise.")
    .max(50, "Trop de corrections dans une seule requête."),
});

export const reviewSuggestionLearningSchema = z.object({
  rule_id: uuidSchema,
  field_name: suggestionLearningFieldSchema,
  corrected_value: optionalNullableTextSchema.optional(),
  action: z.enum(["approve", "reject", "reset"]),
});

export const purgeSuggestionLearningSchema = z.object({
  retention_months: positiveIntegerSchema.max(120, "Doit être <= 120.").optional(),
});

export const createEstimateTemplateFromVersionSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      source_version_id: record.source_version_id ?? record.sourceVersionId,
      name: record.name,
      description: record.description,
    };
  },
  z.object({
    source_version_id: uuidSchema,
    name: templateNameSchema,
    description: optionalNullableTextSchema.optional(),
  })
);

export const updateEstimateTemplateSchema = z
  .object({
    name: templateNameSchema.optional(),
    description: optionalNullableTextSchema.optional(),
  })
  .superRefine(rejectEmptyUpdatePayload);

export const listEstimateTemplatesQuerySchema = z.object({
  search: optionalNullableTextSchema.optional(),
  limit: positiveIntegerSchema.max(100, "Doit être <= 100.").optional().default(10),
  order: z.enum(["recent", "oldest"]).optional().default("recent"),
});

export const instantiateEstimateFromTemplateSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      project_id: record.project_id ?? record.projectId,
      project_name: record.project_name ?? record.projectName,
      version_title: record.version_title ?? record.versionTitle,
      date_devis: record.date_devis ?? record.dateDevis,
      validite_jours: record.validite_jours ?? record.validiteJours,
      project_notes: record.project_notes ?? record.projectNotes,
      expected_calc_engine_version: record.expected_calc_engine_version ?? record.expectedCalcEngineVersion,
    };
  },
  z
    .object({
      project_id: uuidSchema.optional(),
      project_name: optionalNullableTextSchema.optional(),
      version_title: optionalNullableTextSchema.optional(),
      date_devis: dateOnlySchema.optional(),
      validite_jours: positiveIntegerSchema.optional(),
      project_notes: optionalNullableTextSchema.optional(),
      // Sous-lot 2.10a (D3) : comme `version.expected_calc_engine_version` de la création.
      expected_calc_engine_version: expectedCalcEngineVersionSchema.optional(),
    })
    .superRefine((payload, ctx) => {
      if (payload.project_id || payload.project_name) {
        return;
      }

      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "project_name ou project_id est requis.",
        path: ["project_name"],
      });
    })
    .and(
      z.union([
        z.object({
          project_id: uuidSchema,
        }),
        z.object({
          project_name: z.string().trim().min(1, "Champ obligatoire."),
        }),
      ])
    )
);

export const duplicateEstimateTemplateSchema = z.object({
  name: templateNameSchema.optional(),
});

export const duplicateEstimateSectionSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null || value === "") {
      return {};
    }

    if (typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      target_version_id:
        record.target_version_id ?? record.targetVersionId ?? null,
    };
  },
  z.object({
    target_version_id: nullableUuidSchema.optional(),
  })
);

export const importEstimateSectionsModeSchema = z.enum(["merge", "append"]);

const importEstimateSectionIdsSchema = z
  .array(uuidSchema)
  .min(1, "section_ids ne peut pas être vide.")
  .max(100, "section_ids ne peut pas contenir plus de 100 sections.")
  .superRefine((sectionIds, ctx) => {
    const uniqueIds = new Set<string>();

    sectionIds.forEach((sectionId, index) => {
      if (!uniqueIds.has(sectionId)) {
        uniqueIds.add(sectionId);
        return;
      }

      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "section_ids doit contenir des identifiants uniques.",
        path: [index],
      });
    });
  });

export const importEstimateSectionsSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      source_version_id:
        record.source_version_id ?? record.sourceVersionId,
      section_ids: record.section_ids ?? record.sectionIds,
      mode: record.mode,
    };
  },
  z.object({
    source_version_id: uuidSchema,
    section_ids: importEstimateSectionIdsSchema,
    mode: importEstimateSectionsModeSchema.optional().default("append"),
  })
);

export const estimateStructureDraftStrategySchema = z.enum(["hybrid"]);
export const estimateStructureDraftSourceKindSchema = z.enum([
  "linked_dpgf",
  "primary_cctp",
  "historical_versions",
  "template_library",
  "assembly_library",
  "project_notes",
  "confirmed_brief",
]);
export const estimateStructureDraftNodeActionSchema = z.enum([
  "create",
  "merge",
  "skip",
]);
export const estimateStructureDraftApplyModeSchema = z.enum([
  "create_empty",
  "merge_existing",
]);
export const versionZeroDraftStatusSchema = z.enum([
  "ia_a_revoir",
  "ready_for_version",
  "materialized",
  "discarded",
  "superseded",
]);
export const versionZeroLotStatusSchema = z.enum([
  "generated",
  "partial",
  "missing",
]);
export const versionZeroLineReviewStatusSchema = z.enum([
  "pending",
  "accepted",
  "edited",
  "rejected",
]);

const estimateDraftModelSettings = {
  model: z.string().trim().min(1).max(200),
  effort: chatGptReasoningEffortSchema.nullable(),
};

export const estimateDraftAiRequestSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("chatgpt_plan"), expectedConnectionId: z.uuid().optional(), ...estimateDraftModelSettings }),
  z.object({
    source: z.literal("personal_api_key"),
    ...estimateDraftModelSettings,
    expectedConnectionId: z.string().min(1).max(200),
  }),
  z.object({ source: z.literal("fallback") }),
]);
export type EstimateDraftAiRequest = z.infer<typeof estimateDraftAiRequestSchema>;

export const ESTIMATE_DRAFT_AI_CHOICE_REQUIRED = {
  code: "ESTIMATE_DRAFT_AI_CHOICE_REQUIRED",
  message: "Rechargez la page pour choisir votre source IA avant de générer.",
} as const;

export const generateEstimateStructureDraftSchema = z.object({
  strategy: estimateStructureDraftStrategySchema.optional().default("hybrid"),
  ai: estimateDraftAiRequestSchema,
});

const estimateStructureDraftNodeIdsSchema = z
  .array(uuidSchema)
  .min(1, "selected_root_node_ids ne peut pas être vide.")
  .max(200, "selected_root_node_ids ne peut pas contenir plus de 200 noeuds.")
  .superRefine((nodeIds, ctx) => {
    const uniqueIds = new Set<string>();

    nodeIds.forEach((nodeId, index) => {
      if (!uniqueIds.has(nodeId)) {
        uniqueIds.add(nodeId);
        return;
      }

      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "selected_root_node_ids doit contenir des identifiants uniques.",
        path: [index],
      });
    });
  });

const estimateStructureDraftOverrideSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      node_id: record.node_id ?? record.nodeId,
      action: record.action,
      rename_to: record.rename_to ?? record.renameTo,
      merge_into_item_id:
        record.merge_into_item_id ?? record.mergeIntoItemId ?? null,
    };
  },
  z.object({
    node_id: uuidSchema,
    action: estimateStructureDraftNodeActionSchema,
    rename_to: optionalNullableTextSchema.optional(),
    merge_into_item_id: nullableUuidSchema.optional(),
  })
);

export const applyEstimateStructureDraftSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      mode: record.mode,
      selected_root_node_ids:
        record.selected_root_node_ids ?? record.selectedRootNodeIds,
      overrides: record.overrides,
    };
  },
  z.object({
    mode: estimateStructureDraftApplyModeSchema,
    selected_root_node_ids: estimateStructureDraftNodeIdsSchema,
    overrides: z.array(estimateStructureDraftOverrideSchema).max(500).optional().default([]),
  })
);

const versionZeroSelectedLotsSchema = z
  .array(z.string().trim().min(1, "Lot invalide.").max(160, "Lot trop long."))
  .max(50, "selected_lots ne peut pas contenir plus de 50 lots.")
  .superRefine((lots, ctx) => {
    const seen = new Set<string>();

    lots.forEach((lot, index) => {
      const normalized = lot.trim().toLowerCase();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        return;
      }

      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "selected_lots doit contenir des valeurs uniques.",
        path: [index],
      });
    });
  });

export const generateVersionZeroDraftSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null || value === "") {
      return {};
    }

    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      brief_id: record.brief_id ?? record.briefId ?? null,
      selected_lots: record.selected_lots ?? record.selectedLots ?? [],
      ai: record.ai,
    };
  },
  z.object({
    brief_id: nullableUuidSchema.optional(),
    selected_lots: versionZeroSelectedLotsSchema.optional().default([]),
    ai: estimateDraftAiRequestSchema,
  })
);

export const reviewVersionZeroLineSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      review_status: record.review_status ?? record.reviewStatus,
      edited_values: record.edited_values ?? record.editedValues ?? null,
    };
  },
  z.object({
    review_status: versionZeroLineReviewStatusSchema.refine(
      (status) => status !== "pending",
      "Le statut pending ne peut pas être appliqué manuellement."
    ),
    edited_values: z
      .preprocess(
        (value) => {
          if (value === undefined || value === null || value === "") {
            return undefined;
          }
          if (!value || typeof value !== "object" || Array.isArray(value)) {
            return value;
          }

          const record = value as Record<string, unknown>;
          return {
            title: record.title,
            description: record.description,
            quantity: record.quantity,
            unit: record.unit,
          };
        },
        z
          .object({
            title: optionalNullableTextSchema.optional(),
            description: optionalNullableTextSchema.optional(),
            quantity: z.union([nonNegativeNumberSchema, z.null()]).optional(),
            unit: optionalNullableTextSchema.optional(),
          })
          .optional()
      )
      .optional(),
  })
).superRefine((payload, ctx) => {
  if (payload.review_status === "edited" && !payload.edited_values) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "edited_values est requis quand review_status vaut edited.",
      path: ["edited_values"],
    });
  }
});

export const importLinkedDpgfSourceSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null || value === "") {
      return {};
    }

    if (typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      section_title: record.section_title ?? record.sectionTitle,
    };
  },
  z.object({
    section_title: optionalNullableTextSchema.optional(),
  })
);

export const listEstimateImportSourcesQuerySchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      exclude_version_id:
        record.exclude_version_id ?? record.excludeVersionId ?? null,
    };
  },
  z.object({
    exclude_version_id: nullableUuidSchema.optional(),
  })
);

const estimateAssemblyItemSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      title: record.title,
      unit: record.unit,
      k_fo: record.k_fo ?? record.kFo,
      k_mo: record.k_mo ?? record.kMo,
      labor_role_id: record.labor_role_id ?? record.laborRoleId,
      supply_type_id: record.supply_type_id ?? record.supplyTypeId,
      default_quantity: record.default_quantity ?? record.defaultQuantity,
      h_mo: record.h_mo ?? record.laborHours,
      position: record.position,
      cost_type: record.cost_type ?? record.costType,
      unit_cost_ht_cents: record.unit_cost_ht_cents ?? record.unitCostHtCents,
      loss_coeff_bp: record.loss_coeff_bp ?? record.lossCoeffBp,
      yield_value: record.yield_value ?? record.yieldValue,
      yield_unit: record.yield_unit ?? record.yieldUnit,
      source_metadata: record.source_metadata ?? record.sourceMetadata,
      product_id: record.product_id ?? record.productId,
    };
  },
  z.object({
    title: requiredTextSchema,
    unit: optionalNullableTextSchema.optional(),
    k_fo: nonNegativeNumberSchema.optional(),
  k_fo_manual: z.boolean().optional(),
    k_mo: nonNegativeNumberSchema.optional(),
    labor_role_id: nullableUuidSchema.optional(),
    supply_type_id: nullableUuidSchema.optional(),
    default_quantity: nullableNonNegativeNumberSchema.optional(),
    h_mo: nonNegativeNumberSchema.optional(),
    position: positiveIntegerSchema,
    cost_type: z.enum(["material", "labor", "equipment", "subcontract"]).optional(),
    unit_cost_ht_cents: nonNegativeIntegerSchema.optional(),
    loss_coeff_bp: nonNegativeIntegerSchema.max(100000, "Doit être <= 100000.").optional(),
    yield_value: nullableNonNegativeNumberSchema.optional(),
    yield_unit: optionalNullableTextSchema.optional(),
    source_metadata: z.record(z.string(), z.unknown()).optional(),
    /** The line's article: the database prices the line at its reference price. */
    product_id: nullableUuidSchema.optional(),
  })
);

const estimateAssemblyItemsSchema = z
  .array(estimateAssemblyItemSchema)
  .max(50, "Un ouvrage ne peut pas contenir plus de 50 lignes.")
  .superRefine((items, ctx) => {
    const positions = new Set<number>();

    items.forEach((item, index) => {
      if (!positions.has(item.position)) {
        positions.add(item.position);
        return;
      }

      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Les positions des lignes doivent être uniques.",
        path: [index, "position"],
      });
    });
  });

const estimateAssemblyMemberSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      child_assembly_id:
        record.child_assembly_id ?? record.childAssemblyId,
      quantity: record.quantity,
      position: record.position,
    };
  },
  z.object({
    child_assembly_id: uuidSchema,
    quantity: nonNegativeNumberSchema,
    position: positiveIntegerSchema,
  })
);

const estimateAssemblyMembersSchema = z
  .array(estimateAssemblyMemberSchema)
  .max(20, "Un ouvrage ne peut pas contenir plus de 20 sous-ouvrages.")
  .superRefine((members, ctx) => {
    const childIds = new Set<string>();
    const positions = new Set<number>();

    members.forEach((member, index) => {
      if (childIds.has(member.child_assembly_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Un sous-ouvrage ne peut être ajouté qu'une fois.",
          path: [index, "child_assembly_id"],
        });
      }
      if (positions.has(member.position)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Les positions des sous-ouvrages doivent être uniques.",
          path: [index, "position"],
        });
      }
      childIds.add(member.child_assembly_id);
      positions.add(member.position);
    });
  });


export const createEstimateAssemblySchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      name: record.name,
      description: record.description,
      reference_code: record.reference_code ?? record.referenceCode,
      unit: record.unit,
      items: record.items,
      members: record.members,
    };
  },
  z.object({
    name: assemblyNameSchema,
    description: optionalNullableTextSchema.optional(),
    reference_code: optionalNullableTextSchema.optional(),
    unit: optionalNullableTextSchema.optional(),
    items: estimateAssemblyItemsSchema.optional().default([]),
    members: estimateAssemblyMembersSchema.optional().default([]),
  })
).superRefine((payload, ctx) => {
  if (payload.items.length + payload.members.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Un ouvrage doit contenir au moins une ligne ou un sous-ouvrage.",
      path: ["items"],
    });
  }

  const positions = new Set(payload.items.map((item) => item.position));
  payload.members.forEach((member, index) => {
    if (positions.has(member.position)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Les positions de tous les contenus doivent être uniques.",
        path: ["members", index, "position"],
      });
    }
    positions.add(member.position);
  });
});

export const updateEstimateAssemblySchema = z
  .preprocess(
    (value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        return value;
      }

      const record = value as Record<string, unknown>;
      const payload: Record<string, unknown> = {};

      if (Object.prototype.hasOwnProperty.call(record, "name")) {
        payload.name = record.name;
      }
      if (Object.prototype.hasOwnProperty.call(record, "description")) {
        payload.description = record.description;
      }
      if (Object.prototype.hasOwnProperty.call(record, "reference_code")) {
        payload.reference_code = record.reference_code;
      }
      if (Object.prototype.hasOwnProperty.call(record, "unit")) {
        payload.unit = record.unit;
      }
      if (Object.prototype.hasOwnProperty.call(record, "items")) {
        payload.items = record.items;
      }
      if (Object.prototype.hasOwnProperty.call(record, "members")) {
        payload.members = record.members;
      }

      return payload;
    },
    z.object({
      name: assemblyNameSchema.optional(),
      description: optionalNullableTextSchema.optional(),
      reference_code: optionalNullableTextSchema.optional(),
      unit: optionalNullableTextSchema.optional(),
      items: estimateAssemblyItemsSchema.optional(),
      members: estimateAssemblyMembersSchema.optional(),
    })
  )
  .superRefine(rejectEmptyUpdatePayload);

export const assemblyReviewSchema = z.object({
  validate: z.boolean(),
  entries: z.array(z.object({
    id: z.string().uuid(),
    updated_at: z.string().datetime({ offset: true }),
    checks: z.object({ composition: z.boolean(), prices: z.boolean(), time: z.boolean() }).strict(),
    note: z.string().trim().max(1000).optional(),
    score: z.number().int().min(0).max(10).nullable().optional(),
  }).strict()).min(1).max(100),
}).strict().refine(({ entries, validate }) =>
  new Set(entries.map(entry => entry.id.toLowerCase())).size === entries.length &&
  (validate ? entries.every(entry => Object.values(entry.checks).every(Boolean)) : entries.length === 1),
  "Vérifiez les trois contrôles de chaque ouvrage sélectionné.");

const columnText = z.string().trim().min(1).max(160);
const columnEuros = z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/);
export const assemblyLibraryBrowseSchema = z.object({
  mode: z.enum(["name", "code", "all"]),
  offset: z.number().int().nonnegative().max(10_000_000).optional(),
  name: columnText.optional(),
  code: columnText.optional(),
  unit: columnText.optional(),
  description: columnText.optional(),
  note: columnText.optional(),
  states: z.array(z.enum(["legacy", "draft", "review", "validated"])).min(1).max(4).optional(),
  checks: z.enum(["0", "1", "2", "3"]).optional(),
  score: z.string().regex(/^(?:none|[0-9]|10)$/).optional(),
  min: columnEuros.optional(),
  max: columnEuros.optional(),
  content: z.enum(["articles", "kits", "empty"]).optional(),
  from: z.iso.datetime().optional(),
  until: z.iso.datetime().optional(),
}).strict().refine(f => !f.min || !f.max || Number(f.min) <= Number(f.max), "Intervalle de coûts invalide.")
  .refine(f => !f.from || !f.until || Date.parse(f.from) < Date.parse(f.until), "Intervalle de dates invalide.");

export type AssemblyLibraryBrowse = z.infer<typeof assemblyLibraryBrowseSchema>;

export const listEstimateAssembliesQuerySchema = z.object({
  browse: assemblyLibraryBrowseSchema.optional(),
  scope: z.enum(["library", "draft", "review", "validated", "legacy", "options"]).optional(),
  search: optionalNullableTextSchema.optional(),
  limit: positiveIntegerSchema.max(100, "Doit être <= 100.").optional().default(20),
  order: z.enum(["recent", "oldest"]).optional().default("recent"),
}).refine(q => !q.browse || (q.scope === "library" && q.order === "recent"),
  "Les filtres sont réservés à la bibliothèque d’ouvrages.");

/** Kits lot B: the article lines of an inserted kit taking a supplier tariff, one per line. */
export const kitPriceChoicesSchema = z
  .array(z.object({ assembly_item_id: uuidSchema, supplier_price_id: uuidSchema }).strict())
  .max(200, "Au plus 200 lignes.")
  .refine(
    (choices) => new Set(choices.map((choice) => choice.assembly_item_id.toLowerCase())).size === choices.length,
    "Un seul tarif par ligne."
  );

/** Kits lot B: the kits whose article lines and tariffs the insertion form shows. */
export const assemblyPriceOptionsQuerySchema = z.object({
  version_id: uuidSchema,
  assembly_ids: z.array(uuidSchema).min(1, "Au moins un ouvrage.").max(20, "Au plus 20 ouvrages."),
});

export const insertAssemblyIntoVersionSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      version_id: record.version_id ?? record.versionId,
      after_item_id: record.after_item_id ?? record.afterItemId ?? null,
      price_choices: record.price_choices ?? record.priceChoices ?? [],
    };
  },
  z.object({
    version_id: uuidSchema,
    after_item_id: nullableUuidSchema.optional(),
    // Kits lot B: the article lines taking a supplier tariff instead of their reference price; the database checks
    // each one again (KIT_PRICE_CHOICE_INVALID).
    price_choices: kitPriceChoicesSchema,
  })
);

export const insertTemplateIntoVersionSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }

    const record = value as Record<string, unknown>;
    return {
      version_id: record.version_id ?? record.versionId,
      after_item_id: record.after_item_id ?? record.afterItemId ?? null,
    };
  },
  z.object({
    version_id: uuidSchema,
    after_item_id: nullableUuidSchema.optional(),
  })
);

export {
  importEstimateSectionsClientResultSchema as importEstimateSectionsResultSchema,
  type ImportEstimateSectionsClientResult as ImportEstimateSectionsResult,
} from "@/lib/estimates/section-copy-contracts";
export {
  importLinkedDpgfSourceClientResultSchema as importLinkedDpgfSourceResultSchema,
  type ImportLinkedDpgfSourceClientResult as ImportLinkedDpgfSourceResult,
} from "@/lib/estimates/linked-dpgf-contracts";

export { estimateVersionEventSchema, type EstimateVersionEvent } from "@/lib/estimates/write-response-contracts";


export type CreateEstimateInput = z.infer<typeof createEstimateSchema>;
export type PatchEstimateVersionInput = z.infer<typeof patchEstimateVersionSchema>;
export type PatchEstimateStatusInput = z.infer<typeof patchEstimateStatusSchema>;
export type SendEstimateInput = z.infer<typeof sendEstimateSchema>;
export type CreateEstimateItemInput = z.infer<typeof createEstimateItemSchema>;
export type UpdateEstimateItemInput = z.infer<typeof updateEstimateItemSchema>;
export type BulkUpdateEstimateItemsInput = z.infer<typeof bulkUpdateEstimateItemsSchema>;
export type BulkUpdateEstimateVersionPatchInput = z.infer<typeof bulkUpdateEstimateVersionPatchSchema>;
export type DeleteEstimateItemInput = z.infer<typeof deleteEstimateItemSchema>;
export type ReorderEstimateItemsInput = z.infer<typeof reorderEstimateItemsSchema>;
export type MoveEstimateItemInput = z.infer<typeof moveEstimateItemSchema>;
export type BatchOperationInput = z.infer<typeof batchOperationSchema>;
export type CreateEstimateCategoryInput = z.infer<typeof createEstimateCategorySchema>;
export type CreateLaborRoleInput = z.infer<typeof createLaborRoleSchema>;
export type UpdateLaborRoleInput = z.infer<typeof updateLaborRoleSchema>;
export type CreateMarginTierInput = z.infer<typeof createMarginTierSchema>;
export type UpdateMarginTierInput = z.infer<typeof updateMarginTierSchema>;
export type CreateSuggestionRuleInput = z.infer<typeof createSuggestionRuleSchema>;
export type UpdateSuggestionRuleInput = z.infer<typeof updateSuggestionRuleSchema>;
export type SuggestionRuleFeedbackInput = z.infer<typeof suggestionRuleFeedbackSchema>;
export type CreateEstimateTemplateFromVersionInput = z.infer<typeof createEstimateTemplateFromVersionSchema>;
export type UpdateEstimateTemplateInput = z.infer<typeof updateEstimateTemplateSchema>;
export type ListEstimateTemplatesQueryInput = z.infer<typeof listEstimateTemplatesQuerySchema>;
export type InstantiateEstimateFromTemplateInput = z.infer<typeof instantiateEstimateFromTemplateSchema>;
export type DuplicateEstimateTemplateInput = z.infer<typeof duplicateEstimateTemplateSchema>;
export type DuplicateEstimateSectionInput = z.infer<typeof duplicateEstimateSectionSchema>;
export type ImportEstimateSectionsInput = z.infer<typeof importEstimateSectionsSchema>;
export type ImportLinkedDpgfSourceInput = z.infer<typeof importLinkedDpgfSourceSchema>;
export type VersionZeroDraftStatus = z.infer<typeof versionZeroDraftStatusSchema>;
export type VersionZeroLotStatus = z.infer<typeof versionZeroLotStatusSchema>;
export type VersionZeroLineReviewStatus = z.infer<typeof versionZeroLineReviewStatusSchema>;
export type ListEstimateImportSourcesQueryInput = z.infer<typeof listEstimateImportSourcesQuerySchema>;
export type CreateEstimateAssemblyInput = z.infer<typeof createEstimateAssemblySchema>;
export type UpdateEstimateAssemblyInput = z.infer<typeof updateEstimateAssemblySchema>;
export type ListEstimateAssembliesQueryInput = z.infer<typeof listEstimateAssembliesQuerySchema>;

// ---------------------------------------------------------------------------
// Wizard step schemas (EST-082)
// ---------------------------------------------------------------------------

export const wizardStep1Schema = z.object({
  projectName: requiredTextSchema,
  clientName: optionalNullableTextSchema.optional(),
  reference: optionalNullableTextSchema.optional(),
  title: optionalNullableTextSchema.optional(),
});

export const wizardStep2Schema = z.object({
  dateDevis: dateOnlySchema,
  validiteJours: positiveIntegerSchema,
  marginMode: estimateMarginModeSchema,
  marginBp: basisPointsSchema.optional(),
  taxRateBp: taxRateBpSchema,
  roundingMode: estimateRoundingModeSchema,
  roundingStepCents: positiveIntegerSchema.optional(),
  currency: estimateCurrencySchema.optional(),
});

export const wizardStep3Schema = z.object({
  creationMode: z.enum(["blank", "template"]),
  selectedTemplateId: z.string().uuid(UUID_ERROR_MESSAGE).optional(),
}).superRefine((data, ctx) => {
  if (data.creationMode === "template" && !data.selectedTemplateId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Veuillez sélectionner un template.",
      path: ["selectedTemplateId"],
    });
  }
});
