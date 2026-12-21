import { scaleBook, preparationBookSchema } from "./sheet-zones";
import { z } from "zod";
import { incompatibleCopies } from "./plan-inventory";
import { drawingKindSchema, drawingViewSchema, readingView, isSupportingView } from "./drawing-view";

import { takeoffPageTriageSchema } from "@/lib/takeoff/page-triage";
import { isTakeoffAreaUnit, isTakeoffCountUnit, isTakeoffLengthUnit } from "@/lib/takeoff/units";
import { findPlanRevisionConflicts, hasCyclicPlanRevisionDecisions, planIdentitySchema, planRevisionDecisionSchema } from "@/lib/takeoff/plan-revision-identity";
import { chatGptPreferencesSchema } from "@/lib/ai/chatgpt-model-preferences";
import { calibrationLineSchema } from "@/lib/takeoff/vectors/calibration-check";
import { dimensionSpan } from "@/lib/takeoff/vectors/scale";
import { scopeInstructionSchema } from "@/lib/affaires/scope-instruction";
import { canOutlinePage, incompatiblePlanCopies, measurementPages, scopeConflict } from "./scope-restrictions";
import { areasForPlan, takeoffPlanAreasSchema, type TakeoffPlanArea } from "@/lib/takeoff/plan-areas";

export const TAKEOFF_PREPARATION_OBJECTIVES = {
  measure_all: "Tout mesurer",
  count: "Compter sur les plans",
  measure_length: "Mesurer des longueurs",
  measure_area: "Mesurer des surfaces",
  extract_quantities: "Lire des quantités documentaires",
  compare_dpgf: "Comparer au DPGF",
  prepare_purchase: "Préparer les achats",
  estimate: "Produire une estimation avec hypothèses",
} as const;

export const takeoffSingleObjectiveSchema = z.enum([
  "measure_all", "count", "measure_length", "measure_area", "extract_quantities",
  "compare_dpgf", "prepare_purchase", "estimate",
]);
const specificObjectiveSchema = takeoffSingleObjectiveSchema.exclude(["measure_all", "estimate"]);
export type TakeoffSpecificObjective = z.infer<typeof specificObjectiveSchema>;
export const TAKEOFF_SPECIFIC_OBJECTIVES = specificObjectiveSchema.options;

// Keep the stored shape for a single objective. Combined measurements all use per-item units.
export const takeoffCombinedObjectiveSchema = z.array(specificObjectiveSchema).min(2).max(TAKEOFF_SPECIFIC_OBJECTIVES.length)
  .refine((values) => new Set(values).size === values.length);
export const takeoffObjectiveSchema = z.union([takeoffSingleObjectiveSchema, takeoffCombinedObjectiveSchema]).nullable();
export type TakeoffObjective = z.infer<typeof takeoffObjectiveSchema>;

export const TAKEOFF_OBJECTIVE_DETAILS = {
  measure_all: "Relève les ouvrages sur les plans retenus et choisit l’unité d’après ce que les plans montrent.",
  count: "Dénombre les éléments repérables sur les plans, en unités.",
  measure_length: "Mesure à l’axe les longueurs dessinées à partir de cotes ou d’une échelle vérifiable.",
  measure_area: "Mesure les surfaces des zones indiquées à partir de cotes ou d’une échelle vérifiable.",
  extract_quantities: "Reprend les quantités imprimées sur les plans (nomenclatures, tableaux, étiquettes) et conserve leur unité d’origine.",
  compare_dpgf: "Relève les quantités sur les plans. L’application les compare ensuite à celles de la DPGF : dans le tableau des postes, ou dans la revue d’une analyse rattachée à une version de devis.",
  prepare_purchase: "Prépare des quantités d’achat à partir des besoins relevés, avec les pertes, arrondis et conditionnements confirmés.",
  estimate: "Produit des quantités indicatives et rend explicites les hypothèses à valider.",
} as const satisfies Record<keyof typeof TAKEOFF_PREPARATION_OBJECTIVES, string>;

export const TAKEOFF_PLAN_MEASUREMENT_OBJECTIVES = ["count", "measure_length", "measure_area"] as const;
type PlanMeasurementObjective = typeof TAKEOFF_PLAN_MEASUREMENT_OBJECTIVES[number];
type ObjectiveQualification = "Qualifié" | "Derrière relecture" | "À vérifier un par un";

export const TAKEOFF_OBJECTIVE_QUALIFICATIONS: Readonly<Partial<Record<keyof typeof TAKEOFF_PREPARATION_OBJECTIVES, ObjectiveQualification>>> = {
  // TI-678: the reserve did not validate the counts; the synthetic sheet used explicit legend examples.
  count: "À vérifier un par un",
  // TI-662 and TI-747: gradations are supported; the published reserve verdict still requires review.
  measure_length: "Derrière relecture",
  // TI-678: the surfaces read in the reserve did not all meet the tolerance.
  measure_area: "Derrière relecture",
} satisfies Record<PlanMeasurementObjective, ObjectiveQualification>;

export function getTakeoffObjectives(objective: TakeoffObjective) {
  return Array.isArray(objective) ? objective : objective ? [objective] : [];
}

export function formatTakeoffObjectives(objective: TakeoffObjective) {
  return getTakeoffObjectives(objective).map((value) => TAKEOFF_PREPARATION_OBJECTIVES[value]).join(" · ");
}

const textSchema = z.string().trim().min(1).max(4000);
const optionalTextSchema = textSchema.nullable();
const listSchema = z.array(textSchema).max(200);

export const takeoffPreparationSourceSchema = z.object({
  document_id: textSchema,
  document_name: textSchema,
  kind: z.enum(["plan", "dpgf", "cctp", "other"]),
  revision: optionalTextSchema,
  // The server resolves this against the actual file identity before confirmation.
  source_version: z.string().trim().max(2000),
  pages: z.array(z.number().int().positive()).max(2000),
  active: z.boolean(),
  confirmed: z.boolean(),
  plan_set_id: optionalTextSchema.default(null),
  file_path: optionalTextSchema.default(null),
  page_count: z.number().int().positive().nullable().default(null),
  // The pages the confirmation counted on these bytes (`sealPreparationSources`), server-written. `page_count` stays the
  // dossier's, which a launch compares with the file's row: a hand measure's last page reads this one after it.
  sealed_page_count: z.number().int().positive().optional(),
  logical_document_id: optionalTextSchema.default(null),
  content_hash: z.string().regex(/^[a-f0-9]{64}$/i).nullable().default(null),
  view_scales: preparationBookSchema.optional(),
  sheet_scales: z.strictObject({
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    pages: z.array(z.strictObject({page:z.int().positive(),denominator:z.number().positive().max(100000),
      basis:z.enum(["cartouche_format","confirmed"])})).max(2000).refine(rows=>new Set(rows.map(r=>r.page)).size===rows.length),
  }).optional(),
  source_updated_at: optionalTextSchema.default(null),
  mime_type: optionalTextSchema.default(null),
  // Decisions page triage proposal (TI-663). Only an acceptance writes pages/active.
  page_triage: takeoffPageTriageSchema.nullable().default(null),
  drawing_view: drawingViewSchema.optional(),
  // Member choices apply to original PDF pages in this preparation. The dossier's metadata stays intact.
  reviewed_page_count: z.int().positive().optional(),
  reviewed_views: z.array(z.strictObject({ page: z.int().positive(), kind: drawingKindSchema.exclude(["autre"]) }))
    .max(2000).refine(rows => new Set(rows.map(row => row.page)).size === rows.length).optional(),
  // The reader's choice is independent of the detected drawing type. Only scope.plan_areas is measured.
  plan_scope: z.enum(["whole", "zone", "reference"]).optional(),
  saved_plan_areas: takeoffPlanAreasSchema.optional(),
  plan_identity: planIdentitySchema.nullable().optional(),
  declared_logical_document_id: optionalTextSchema.optional(),
  inferred_logical_reference: z.boolean().optional(),
  alternate_of: optionalTextSchema.optional(),
  pages_before_deduplication: z.array(z.number().int().positive()).max(2000).optional(),
  selected_in_plan_set: z.boolean().optional(),
  // The title-block index the member settled (kept the retained index or took this one): their choice is the
  // recorded index for these bytes, and the confirmation keeps it.
  revision_reading_settled: z.string().trim().min(1).max(40).optional(),
}).strict();

const scopeSchema = z.object({
  buildings: listSchema.optional(),
  lots: listSchema,
  networks: listSchema,
  levels: listSchema,
  zones: listSchema,
  inclusions: listSchema,
  exclusions: listSchema,
  plan_areas: takeoffPlanAreasSchema.optional(),
  instruction: scopeInstructionSchema.optional(),
  confirmed: z.boolean(),
}).strict();

export const takeoffCalibrationReferenceLineSchema = z.strictObject({
  points: calibrationLineSchema,
  source_sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

const uncertaintyPolicySchema = z.enum(["report_missing", "allow_estimates"]);
const takeoffPurchaseConventionsSchema = z.object({
  deductions: z.string().trim().max(4000),
  waste_percent: z.number().min(0).max(100).nullable(),
  rounding: z.string().trim().max(4000),
  packaging: z.string().trim().max(4000),
}).strict();

const conventionsSchema = z.object({
  unit: optionalTextSchema,
  unit_mode: z.literal("per_item").optional(),
  uncertainty_policy: uncertaintyPolicySchema.optional(),
  measurement_basis: z.enum(["unknown", "dimensioned", "calibrated", "documented", "documentary_evidence"]),
  calibration: z.object({
    document_id: optionalTextSchema,
    page: z.number().int().positive().nullable(),
    reference_length: z.number().positive().nullable(),
    reference_unit: z.enum(["m", "cm", "mm"]).nullable(),
    measured_span: z.number().positive().nullable(),
    measured_span_unit: z.enum(["pdf_points", "paper_mm"]).nullable().default(null),
    reference_line: takeoffCalibrationReferenceLineSchema.optional(),
  }).strict().nullable(),
  purchase: takeoffPurchaseConventionsSchema.nullable(),
  confirmed: z.boolean(),
}).strict();

export const takeoffPreparationUnknownSchema = z.object({
  register_sources: z.array(z.object({
    document_id: textSchema, source_version: textSchema, revision: optionalTextSchema, measure: z.boolean(),
  }).strict()).min(1).max(200).optional(),
  id: textSchema,
  question: textSchema,
  impact: z.enum(["blocking", "reservation"]),
  status: z.enum(["open", "answered", "accepted", "excluded"]),
  answer: optionalTextSchema,
  responsible: optionalTextSchema,
  source_document_id: optionalTextSchema,
  page: z.number().int().positive().nullable(),
}).strict();

export const takeoffPreparationAssistanceTraceSchema = z.object({
  provenance: z.object({
    tenant_id: textSchema,
    project_id: textSchema,
    revision: z.number().int().positive().nullable(),
    source_fingerprint: z.string().trim().min(1).max(128),
    preparation_fingerprint: z.string().trim().min(1).max(128),
    generated_at: z.iso.datetime({ offset: true }),
    // « gemini » stays readable in drafts written before it was retired.
    provider: z.enum(["chatgpt", "openai_api", "gemini"]).nullable(),
    model: optionalTextSchema,
    prompt_version: textSchema,
    token_count: z.number().int().nonnegative().nullable(),
    decisions_request_fingerprint: z.string().trim().min(1).max(128).nullable(),
    decisions_model: optionalTextSchema,
  }).strict(),
  accepted_proposal_ids: z.array(textSchema).max(200),
}).strict();

export const takeoffPreparationProcessingSchema = z.object({
  level: z.enum(["A", "B", "C"]).nullable(),
  provider: z.enum(["auto", "chatgpt", "gemini"]),
}).strict();

export const takeoffPreparationSchema = z.object({
  schema_version: z.literal(1),
  provenance: z.object({
    kind: z.literal("dossier"), rule_version: z.literal(1), converted_from_legacy: z.boolean(), plan_set_id: textSchema,
    brief_context: z.object({ buildings: listSchema, lots: listSchema, zones: listSchema }).strict(),
  }).strict().optional(),
  // Absent for historical preparations. The recap pins the choice, never a background refresh.
  measurement_method: z.object({
    kind: z.enum(["automatic", "item_list"]),
    list_revision: z.number().int().nonnegative(),
    proposal_digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }).strict().optional(),
  plan_revision_decisions: z.array(planRevisionDecisionSchema).max(500).optional(),
  objective: takeoffObjectiveSchema,
  objective_confirmed: z.boolean(),
  scope: scopeSchema,
  sources: z.array(takeoffPreparationSourceSchema).max(500),
  conventions: conventionsSchema,
  unknowns: z.array(takeoffPreparationUnknownSchema).max(200),
  destination: z.object({
    kind: z.enum(["analysis_only", "estimate_review"]),
    estimate_version_id: optionalTextSchema,
    reviewer: optionalTextSchema,
    confirmed: z.boolean(),
  }).strict(),
  profile: z.object({
    id: textSchema,
    name: textSchema,
    version: z.number().int().positive(),
  }).strict().nullable(),
  assistance: takeoffPreparationAssistanceTraceSchema.nullable().default(null),
  processing: z.preprocess(
    (value) => value === null ? undefined : value,
    takeoffPreparationProcessingSchema.default({ level: null, provider: "auto" })
  ),
}).strict();

export type TakeoffPreparation = z.infer<typeof takeoffPreparationSchema>;
export type TakeoffPreparationSource = z.infer<typeof takeoffPreparationSourceSchema>;

/** A launch or reread of a subset inherits only contours on the selected sheets. */
export function scopeForSelectedPlans(scope: TakeoffPreparation["scope"], sources: readonly TakeoffPreparationSource[]) {
  if (!scope.plan_areas?.length) return scope;
  const plan_areas = scope.plan_areas.filter((area) => sources.some((source) => source.kind === "plan" && source.active
    && source.document_id === area.document_id && (!source.pages.length || source.pages.includes(area.page))));
  return { ...scope, plan_areas };
}
export type TakeoffPreparationUnknown = z.infer<typeof takeoffPreparationUnknownSchema>;

export type TakeoffPreparationIssue = {
  code: string;
  path: string;
  message: string;
  source_document_id?: string;
  outline_page?: number;
};

export type TakeoffPreparationReadiness = {
  status: "incomplete" | "ready_with_reservations" | "ready";
  can_launch: boolean;
  blockers: TakeoffPreparationIssue[];
  reservations: TakeoffPreparationIssue[];
};

/** The first blocker that also holds the proposal of postes: a scope or source conflict, never the confirmation alone. */
export function takeoffProposalBlocker(blockers: readonly TakeoffPreparationIssue[]) {
  return blockers.find(({ code }) => (code.startsWith("scope_") && code !== "scope_confirmation_required")
    || code === "source_duplicate" || code === "source_revision_conflict");
}

export function createEmptyTakeoffPreparation(input: {
  estimateVersionId?: string | null;
} = {}): TakeoffPreparation {
  return {
    schema_version: 1,
    objective: null,
    objective_confirmed: false,
    processing: { level: null, provider: "auto" },
    scope: {
      buildings: [],
      lots: [], networks: [], levels: [], zones: [], inclusions: [], exclusions: [],
      confirmed: false,
    },
    sources: [],
    conventions: {
      unit: null,
      measurement_basis: "unknown",
      calibration: null,
      purchase: null,
      confirmed: false,
    },
    unknowns: [],
    destination: {
      kind: "analysis_only",
      estimate_version_id: input.estimateVersionId ?? null,
      reviewer: null,
      confirmed: false,
    },
    profile: null,
    assistance: null,
  };
}

export function changeTakeoffObjective(preparation: TakeoffPreparation, objective: TakeoffObjective): TakeoffPreparation {
  const conventions: TakeoffPreparation["conventions"] = objective === "measure_all"
    ? { unit: null, unit_mode: "per_item" as const, measurement_basis: "documentary_evidence" as const, calibration: null, purchase: null, confirmed: false }
    : {
      ...preparation.conventions,
      unit: Array.isArray(objective) ? null : preparation.conventions.unit,
      unit_mode: Array.isArray(objective) ? "per_item" as const : undefined,
      purchase: getTakeoffObjectives(objective).includes("prepare_purchase") ? preparation.conventions.purchase : null,
      confirmed: false,
    };
  if (objective === "estimate") delete conventions.uncertainty_policy;
  return { ...preparation, objective, objective_confirmed: false, conventions };
}

function hasRecordedDecision(unknown: TakeoffPreparationUnknown) {
  return Boolean(unknown.answer?.trim() && unknown.responsible?.trim());
}

/** Shared by the UI, confirmation, launch and replay: AI ranking never alters it. */
/** A title-block index that differs from the retained one and that the member has not settled yet. */
export function getUnresolvedRevisionReading(source: Pick<TakeoffPreparationSource, "kind" | "revision" | "plan_identity" | "revision_reading_settled">) {
  const reading = source.kind === "plan" ? source.plan_identity?.revision : null;
  return reading && source.revision && reading !== source.revision && source.revision_reading_settled !== reading ? reading : null;
}

export function evaluateTakeoffPreparation(
  preparation: TakeoffPreparation,
  { sealed = false, requireExplicitConfirmations = false, dispatchedUnit = false }: { sealed?: boolean; requireExplicitConfirmations?: boolean; dispatchedUnit?: boolean } = {},
): TakeoffPreparationReadiness {
  const blockers: TakeoffPreparationIssue[] = [];
  const reservations: TakeoffPreparationIssue[] = [];
  const block = (code: string, path: string, message: string, sourceId?: string) => {
    blockers.push({ code, path, message, ...(sourceId ? { source_document_id: sourceId } : {}) });
  };
  const deduced = preparation.provenance?.kind === "dossier";
  const implicitDossierConfirmation = deduced && !requireExplicitConfirmations;
  const measureAll = preparation.objective === "measure_all";
  const objectives = getTakeoffObjectives(preparation.objective);
  const needsGeometry = objectives.includes("measure_length") || objectives.includes("measure_area");

  if (!preparation.objective) {
    block("objective_required", "objective", "Choisissez le résultat attendu du métré.");
  } else if (!(implicitDossierConfirmation && measureAll) && !preparation.objective_confirmed) {
    block("objective_confirmation_required", "objective", "Confirmez le résultat attendu.");
  }
  const { scope } = preparation;
  if (scope.instruction?.mode !== "areas"
    && ![scope.buildings ?? [], scope.lots, scope.networks, scope.levels, scope.zones, scope.inclusions].some((values) => values.length > 0)
    && !scope.plan_areas?.some((area) => area.mode === "include")) {
    block("scope_required", "scope", "Précisez les lots, réseaux ou zones à analyser, ou indiquez explicitement tout le dossier.");
  }
  const conflict = scopeConflict(preparation, dispatchedUnit);
  if (conflict) block("scope_instruction_conflict", "scope", conflict);
  if ((!implicitDossierConfirmation || scope.instruction) && !scope.confirmed) {
    block("scope_confirmation_required", "scope", "Confirmez le périmètre et ses exclusions.");
  }

  const activeSources = preparation.sources.filter((source) => source.active);
  const plans = activeSources.filter(source => source.kind === "plan");
  // Historical sealed jobs may contain only a supporting view. New measurements need a measurable page.
  const requiresPlan = objectives.some(value => ["measure_all", "count", "measure_length", "measure_area", "compare_dpgf"].includes(value));
  if (!dispatchedUnit && plans.length && !conflict && (requiresPlan || plans.some(plan => plan.plan_scope === "reference"))
    && (!sealed || plans.some(plan => plan.plan_scope)) && !plans.some(plan => measurementPages(plan).length)) {
    block("scope_reference_only", "sources", "Gardez au moins un plan à mesurer. Les références servent au recoupement.");
  }
  if (!dispatchedUnit && preparation.measurement_method?.kind === "automatic" && !conflict
    && plans.some(plan => measurementPages(plan).length) && !plans.some(plan =>
      measurementPages(plan).some(page => !isSupportingView(readingView(plan, page))
        || scaleBook(plan)?.sheets.some(sheet => sheet.page === page && (sheet.zones.some(zone => zone.include)
          || (!sealed && !plan.content_hash && sheet.reading === "combined")))))) {
    block("scope_mixed_only", "conventions.measurement_basis",
      "Aucune vue à mesurer. Validez le repérage des vues ou retenez un plan d’implantation.");
  }
  for (const plan of plans) {
    if (plan.plan_scope !== "zone" || dispatchedUnit) continue;
    const [page] = measurementPages(plan);
    if (!page) {
      block("scope_plan_view", "sources", "Vérifiez le rôle de « " + plan.document_name + " ». Cette vue ne peut pas être délimitée.", plan.document_id);
    } else if (!scope.plan_areas?.some(area => area.document_id === plan.document_id && area.mode === "include")) {
      blockers.push({ code: "scope_zone_required", path: "scope.plan_areas", source_document_id: plan.document_id, outline_page: page,
        message: "Tracez la zone choisie sur « " + plan.document_name + " » ou choisissez « Plan entier »." });
    }
  }
  for (const area of scope.plan_areas ?? []) {
    const source = preparation.sources.find((entry) => entry.kind === "plan" && entry.document_id === area.document_id);
    // A selected launch may leave a plan out while keeping it in the affair's preparation for the next launch.
    if (source?.selected_in_plan_set && !source.active) continue;
    const lastPage = source?.sealed_page_count ?? source?.page_count;
    if (!source?.active || (source.pages.length > 0 && !source.pages.includes(area.page)) || (lastPage != null && area.page > lastPage)) {
      block("scope_plan_area_source", "scope.plan_areas", `La zone « ${area.label} » se trouve sur une page qui n’est plus retenue.`, area.document_id);
    } else if (source.plan_scope === "whole" || source.plan_scope === "reference") {
      block("scope_plan_area_choice", "scope.plan_areas", "Le contour « " + area.label + " » contredit le périmètre choisi. Vérifiez le plan.", area.document_id);
    } else if (!canOutlinePage(source, area.page)) {
      block("scope_plan_area_view", "scope.plan_areas", `« ${area.label} » est sur une vue de recoupement (${source.document_name}, p. ${area.page}). Vérifiez le rôle ou retirez ce contour.`, area.document_id);
    } else if ((sealed || source.content_hash) && area.source_sha256 !== source.content_hash?.toLowerCase()) {
      block("scope_plan_area_revision", "scope.plan_areas", `Redessinez la zone « ${area.label} » sur la version retenue du plan.`, area.document_id);
    }
  }
  if (activeSources.length === 0) {
    block("sources_required", "sources", "Sélectionnez au moins une pièce de référence.");
  }
  const seenIds = new Set<string>();
  const conflictingCopies = incompatiblePlanCopies(plans, scope.plan_areas);
  const selectedPlanCopies = new Map<string, TakeoffPreparationSource>();
  const logicalSources = new Map<string, TakeoffPreparationSource>();
  for (const source of activeSources) {
    const path = `sources.${source.document_id}`;
    if (seenIds.has(source.document_id)) {
      block("source_duplicate", path, "Une même pièce est sélectionnée plusieurs fois.", source.document_id);
    }
    seenIds.add(source.document_id);
    if (source.kind === "plan" && source.content_hash) {
      const earlierCopy = selectedPlanCopies.get(source.content_hash);
      if (earlierCopy && (deduced || requireExplicitConfirmations) && incompatibleCopies(earlierCopy, source, preparation.conventions.calibration?.document_id)) {
        block("source_revision_conflict", path, `« ${earlierCopy.document_name} » et « ${source.document_name} » ont le même contenu mais des choix de lecture différents. Gardez une seule copie après vérification des vues et des pages.`, source.document_id);
      } else if (earlierCopy && (requireExplicitConfirmations || conflictingCopies.has(source.content_hash))) {
        block("source_duplicate", path, `« ${earlierCopy.document_name} » et « ${source.document_name} » ont le même contenu. Gardez une seule copie et choisissez les pages à lire.`, source.document_id);
      } else {
        selectedPlanCopies.set(source.content_hash, source);
      }
    }
    if (!implicitDossierConfirmation && !source.confirmed) {
      block("source_confirmation_required", path, `Confirmez la source « ${source.document_name} » et sa version.`, source.document_id);
    }
    if (!source.source_version.trim() && deduced && source.document_id.startsWith("upload:")) {
      block("source_unavailable", path, `Le fichier téléversé « ${source.document_name} » est indisponible dans le dossier. Retirez-le des sources actives ou ajoutez-le au jeu de plans et vérifiez les pages retenues.`, source.document_id);
    } else if (!source.source_version.trim() && deduced) {
      block("source_unavailable", path, `La pièce « ${source.document_name} » n’est plus dans le dossier. Retirez-la de la préparation.`, source.document_id);
    } else if (!source.source_version.trim()) {
      block("source_version_required", path, `L'identité du fichier « ${source.document_name} » doit être vérifiée.`, source.document_id);
    }
    const reading = deduced ? getUnresolvedRevisionReading(source) : null;
    if (reading) {
      block("source_revision_mismatch", path, `Le cartouche de « ${source.document_name} » indique l’indice ${reading}, la préparation retient l’indice ${source.revision}. Choisissez l’indice à garder.`, source.document_id);
    }
    if (new Set(source.pages).size !== source.pages.length || source.pages.some((page) => page < 1 || (source.page_count !== null && page > source.page_count))) {
      block("source_pages_invalid", `${path}.pages`, `Vérifiez les pages retenues de « ${source.document_name} ».`, source.document_id);
    }
    if (!deduced && !source.revision) {
      const revisionDecision = preparation.unknowns.find((unknown) => unknown.id === `source_revision:${source.document_id}`);
      if (revisionDecision?.impact !== "reservation" || revisionDecision.status !== "accepted" || !hasRecordedDecision(revisionDecision)) {
        block("source_revision_unknown", `${path}.revision`, `L'indice de « ${source.document_name} » est inconnu : renseignez-le ou acceptez une réserve attribuée.`, source.document_id);
      }
    }
    const logicalKey = source.logical_document_id ?? source.document_name.trim().toLocaleLowerCase("fr");
    const prior = logicalSources.get(logicalKey);
    if (!deduced && prior && (prior.revision !== source.revision || prior.source_version !== source.source_version)) {
      block("source_revision_conflict", path, `Choisissez la version applicable de « ${source.document_name} » ; les révisions ne peuvent pas se cumuler.`, source.document_id);
    } else {
      logicalSources.set(logicalKey, source);
    }
  }
  if (deduced) {
    const plans = activeSources.filter((source) => source.kind === "plan");
    const decisions = preparation.plan_revision_decisions ?? [];
    if (hasCyclicPlanRevisionDecisions(plans, decisions)) {
      block("source_revision_conflict", "sources", "Les choix d’indices se contredisent. Gardez une version de chaque plan.");
    }
    for (const [left, right] of findPlanRevisionConflicts(plans, decisions)) {
      block("source_revision_conflict", `sources.${right.document_id}`, `Choisissez entre « ${left.document_name} » et « ${right.document_name} », ou indiquez qu’il s’agit de deux plans distincts.`, right.document_id);
    }
  }

  const objective = preparation.objective;
  if (requiresPlan && !plans.length) {
    block("plan_required", "sources", "Ajoutez un plan actif pour ce résultat.");
  }
  // The plan is read without the DPGF: the comparison follows the reading, so a missing DPGF only defers it.
  if (objectives.includes("compare_dpgf") && !activeSources.some((source) => source.kind === "dpgf")) {
    reservations.push({ code: "dpgf_missing", path: "sources",
      message: "Aucune DPGF dans la préparation : la lecture démarre et mesure les plans. La comparaison vient ensuite d’une DPGF importée : dans le tableau des postes, une fois sa liste de postes acceptée ; dans la revue d’une analyse, par la version de devis qui la porte." });
  }

  const conventions = preparation.conventions;
  if (measureAll) {
    if (conventions.unit_mode !== "per_item" || conventions.unit || conventions.measurement_basis !== "documentary_evidence" || conventions.purchase || conventions.calibration) {
      block("measure_all_conventions_invalid", "conventions", "Tout mesurer utilise l’unité de chaque ouvrage et les preuves du dossier.");
    }
  } else if (Array.isArray(objective) || (conventions.uncertainty_policy &&
    ["extract_quantities", "compare_dpgf", "prepare_purchase"].includes(String(objective)))) {
    if (conventions.unit_mode !== "per_item" || conventions.unit) {
      block("unit_per_item_required", "conventions.unit", "Plusieurs objectifs utilisent l’unité de chaque ouvrage.");
    }
  } else if (!conventions.unit?.trim()) {
    block("unit_required", "conventions.unit", "Précisez l'unité des quantités attendues.");
  } else {
    if ((objective === "count" && !isTakeoffCountUnit(conventions.unit)) ||
      (objective === "measure_length" && !isTakeoffLengthUnit(conventions.unit)) ||
      (objective === "measure_area" && !isTakeoffAreaUnit(conventions.unit))) {
      block("unit_incompatible", "conventions.unit", "Choisissez une unité compatible avec le comptage, la longueur ou la surface demandée.");
    }
  }
  if (!(implicitDossierConfirmation && measureAll) && !conventions.confirmed) {
    block("conventions_confirmation_required", "conventions", "Confirmez la méthode et les conventions applicables.");
  }
  if (needsGeometry) {
    if (!(conventions.uncertainty_policy && conventions.measurement_basis === "documentary_evidence")
      && !["dimensioned", "calibrated"].includes(conventions.measurement_basis)) {
      block("calibration_required", "conventions.measurement_basis", "Une mesure géométrique nécessite des cotes fiables ou une calibration.");
    } else if (conventions.measurement_basis === "calibrated") {
      const calibration = conventions.calibration;
      if (calibration && !calibration.measured_span_unit) {
        block("calibration_span_unit_required", "conventions.calibration.measured_span_unit", "Précisez l'unité de la portée sur la page PDF d'origine : points PDF ou millimètres à 100 %, jamais des pixels d'écran.");
      }
      if (!calibration || !calibration.document_id || calibration.page === null || !calibration.reference_unit || calibration.reference_length === null || !Number.isFinite(calibration.reference_length) || calibration.reference_length <= 0 || calibration.measured_span === null || !Number.isFinite(calibration.measured_span) || calibration.measured_span <= 0) {
        block("calibration_required", "conventions.calibration", "Renseignez une référence et une distance de calibration strictement positives.");
      } else {
        const calibratedSource = activeSources.find((source) => source.document_id === calibration.document_id && source.kind === "plan");
        if (!calibratedSource || scaleBook(calibratedSource)?.sheets.some(sheet => sheet.page === calibration.page)
          || !canOutlinePage(calibratedSource, calibration.page) || (calibratedSource.pages.length > 0 && !calibratedSource.pages.includes(calibration.page)) || (calibratedSource.page_count !== null && calibration.page > calibratedSource.page_count)) {
          block("calibration_source_invalid", "conventions.calibration", "La calibration doit viser une page retenue d'un plan actif.", calibration.document_id);
        } else if (calibration.reference_line && (((sealed || calibratedSource.content_hash !== null) &&
            calibratedSource.content_hash !== calibration.reference_line.source_sha256) ||
            calibration.measured_span_unit !== "pdf_points" || Math.abs(dimensionSpan(calibration.reference_line.points) - calibration.measured_span) > 1e-6)) {
          block("calibration_source_invalid", "conventions.calibration", "Repointez la première cote sur la révision retenue.", calibration.document_id);
        }
        // A calibration belongs to one page. It cannot silently establish other scales.
        const uncovered = plans.some(source => {
          const pages = measurementPages(source);
          if (!pages.length) return false;
          if (!source.pages.length && !(source.sealed_page_count ?? source.page_count)) return true;
          const book = scaleBook(source);
          const ratios = source.sheet_scales;
          const matches = (sha256: string) => source.content_hash ? sha256 === source.content_hash : !sealed;
          return pages.some(page => {
            if (source.document_id === calibration.document_id && page === calibration.page) return false;
            if (book?.sheets.some(sheet => sheet.page === page)) return !matches(book.sha256);
            return !ratios || !matches(ratios.sha256) || !ratios.pages.some(entry => entry.page === page);
          });
        });
        if (uncovered) {
          block("calibration_coverage_required", "conventions.calibration", "La cote ne couvre qu’une page. Vérifiez les échelles des autres feuilles ou limitez la sélection.");
        }
      }
    }
  }
  if (objectives.includes("prepare_purchase")) {
    const purchase = conventions.purchase;
    if (!purchase || !purchase.deductions.trim() || purchase.waste_percent === null || !Number.isFinite(purchase.waste_percent) || purchase.waste_percent < 0 || !purchase.rounding.trim() || !purchase.packaging.trim()) {
      block("purchase_conventions_required", "conventions.purchase", "Les achats nécessitent les déductions, pertes, arrondis et conditionnements ; zéro perte doit être indiqué explicitement.");
    }
  }

  for (const unknown of preparation.unknowns) {
    if (unknown.id.startsWith("source_revision:")) {
      const source = preparation.sources.find((entry) => entry.document_id === unknown.id.slice("source_revision:".length));
      if (source && (!source.active || source.revision)) continue;
      if (deduced && unknown.status === "open") continue;
    }
    const path = `unknowns.${unknown.id}`;
    if (unknown.status === "open") {
      block("unknown_unresolved", path, unknown.question, unknown.source_document_id ?? undefined);
    } else if (!hasRecordedDecision(unknown)) {
      block("reservation_decision_required", path, `Enregistrez une réponse et un responsable : ${unknown.question}`, unknown.source_document_id ?? undefined);
    } else if (unknown.status === "accepted") {
      if (unknown.impact === "blocking") {
        block("unknown_unresolved", path, `Ce prérequis nécessite une réponse ou une exclusion explicite : ${unknown.question}`, unknown.source_document_id ?? undefined);
      } else {
        reservations.push({ code: "accepted_reservation", path, message: unknown.question, ...(unknown.source_document_id ? { source_document_id: unknown.source_document_id } : {}) });
      }
    }
  }
  const { destination } = preparation;
  const implicitAnalysisOnly = implicitDossierConfirmation && destination.kind === "analysis_only" && !destination.estimate_version_id && !destination.reviewer;
  if (!implicitAnalysisOnly && !destination.confirmed) {
    block("destination_confirmation_required", "destination", "Confirmez la destination du métré et la revue avant toute application.");
  }
  if (preparation.destination.kind === "estimate_review" && !preparation.destination.estimate_version_id) {
    block("destination_version_required", "destination.estimate_version_id", "Choisissez la version de devis qui recevra les propositions après revue.");
  }
  return {
    status: blockers.length > 0 ? "incomplete" : reservations.length > 0 ? "ready_with_reservations" : "ready",
    can_launch: blockers.length === 0,
    blockers,
    reservations,
  };
}

export class TakeoffPreparationNotReadyError extends Error {
  readonly readiness: TakeoffPreparationReadiness;

  constructor(readiness: TakeoffPreparationReadiness) {
    super(readiness.blockers[0]?.message ?? "La préparation du métré est incomplète.");
    this.name = "TakeoffPreparationNotReadyError";
    this.readiness = readiness;
  }
}

/**
 * What a member's confirmation read of the CCTP the reading receives (M653-02), in the shapes of a launch manifest's
 * coverage, which copies them as they are: a CCTP the reading rule attaches nothing of (`references_omitted`: no
 * readable text, or no passage of prescription; the piece stays retained), and a CCTP attached less a part
 * (`references_withheld`: how many passages were withheld, how many pages were not read whole; never their text).
 */
const coveredPiece = { id: z.string().min(1).max(4000), name: z.string().min(1).max(4000) };
export const takeoffPreparationReferenceCoverageSchema = z.object({
  references_omitted: z.array(z.object({
    ...coveredPiece, reason: z.enum(["no_text", "no_prescription"]),
  }).strict()),
  references_withheld: z.array(z.object({
    ...coveredPiece, passages: z.number().int().nonnegative(), unread_pages: z.number().int().positive().optional(),
  }).strict()),
}).strict();
export type TakeoffPreparationReferenceCoverage = z.infer<typeof takeoffPreparationReferenceCoverageSchema>;

export type TakeoffPreparationSnapshot = {
  /** A hand analysis derives this copy from an already confirmed dossier, just like a dispatched reading. */
  hand_plan_id?: string;
  plan_reading_choices?: import("./plan-reading-choices").PlanReadingChoices;
  schema_version: 1;
  preparation_revision: number;
  confirmed_by: string;
  confirmed_at: string;
  preparation: TakeoffPreparation;
  readiness: TakeoffPreparationReadiness;
  execution_selection?: TakeoffExecutionSelection;
  /** Contours on the same copy outside a page-only reading, needed by the copy-wide hand trace total. */
  review_plan_areas?: TakeoffPlanArea[];
  /** Recorded by a member's confirmation only when it has something to say; absent from a snapshot sealed before. */
  reference_coverage?: TakeoffPreparationReferenceCoverage;
};

export const takeoffExecutionSelectionSchema = chatGptPreferencesSchema.extend({
  source: z.enum(["chatgpt_plan", "personal_api_key"]).optional(),
  profileId: textSchema,
  hostId: textSchema,
  /** The authorization of the connection a launch request's mandate was given under (launch-request.ts). */
  authorizationId: textSchema.optional(),
}).strict();

export type TakeoffExecutionSelection = z.infer<typeof takeoffExecutionSelectionSchema>;

export function publicTakeoffPreparationSnapshot(snapshot: unknown) {
  if (!snapshot || typeof snapshot !== "object" || !("execution_selection" in snapshot)) return snapshot;
  const publicSnapshot: Record<string, unknown> = { ...snapshot };
  delete publicSnapshot.execution_selection;
  return publicSnapshot;
}

/** Sources must already be reconciled with authorized server-side file identities. */
export function createTakeoffPreparationSnapshot(input: {
  preparation: TakeoffPreparation;
  confirmedBy: string;
  confirmedAt: string;
  revision: number;
  executionSelection?: TakeoffExecutionSelection;
  reviewPlanAreas?: readonly TakeoffPlanArea[];
  dispatchedUnit?: boolean;
  /** What the confirmation read of the CCTP; kept by every snapshot derived from the confirmed one. */
  referenceCoverage?: TakeoffPreparationReferenceCoverage;
}): TakeoffPreparationSnapshot {
  const preparation = takeoffPreparationSchema.parse(input.preparation);
  const readiness = evaluateTakeoffPreparation(preparation, { sealed: true, dispatchedUnit: input.dispatchedUnit });
  if (!readiness.can_launch) throw new TakeoffPreparationNotReadyError(readiness);
  if (!input.confirmedBy.trim() || !Number.isFinite(Date.parse(input.confirmedAt)) || !Number.isInteger(input.revision) || input.revision < 1) {
    throw new Error("L'auteur, la date et la révision de confirmation sont requis.");
  }
  const referenceCoverage = input.referenceCoverage && takeoffPreparationReferenceCoverageSchema.parse(input.referenceCoverage);
  const reviewAreas = takeoffPlanAreasSchema.parse(input.reviewPlanAreas ?? []);
  const review_plan_areas = preparation.sources.flatMap((source) => source.kind === "plan" && source.active && source.confirmed
    ? areasForPlan(reviewAreas, source.document_id, source.content_hash).filter((area) =>
      source.pages.length > 0 && !source.pages.includes(area.page)
        && area.page <= (source.sealed_page_count ?? source.page_count ?? Infinity)) : []);
  return {
    schema_version: 1,
    preparation_revision: input.revision,
    confirmed_by: input.confirmedBy,
    confirmed_at: input.confirmedAt,
    preparation,
    readiness,
    ...(input.executionSelection ? { execution_selection: takeoffExecutionSelectionSchema.parse(input.executionSelection) } : {}),
    ...(review_plan_areas.length > 0 && { review_plan_areas }),
    ...(referenceCoverage && (referenceCoverage.references_omitted.length || referenceCoverage.references_withheld.length)
      ? { reference_coverage: referenceCoverage } : {}),
  };
}

// Profiles deliberately omit file identities, destinations and project decisions.
export const takeoffPreparationProfileSchema = z.object({
  schema_version: z.literal(1),
  id: textSchema,
  name: textSchema,
  version: z.number().int().positive(),
  objective: takeoffObjectiveSchema,
  scope: scopeSchema.omit({ levels: true, zones: true, plan_areas: true, instruction: true, confirmed: true }),
  conventions: conventionsSchema.omit({ calibration: true, confirmed: true }),
}).strict();
export type TakeoffPreparationProfile = z.infer<typeof takeoffPreparationProfileSchema>;

export function createTakeoffPreparationProfile(input: {
  preparation: TakeoffPreparation;
  id: string;
  name: string;
  version: number;
}): TakeoffPreparationProfile {
  const { scope, conventions } = input.preparation;
  return takeoffPreparationProfileSchema.parse({
    schema_version: 1,
    id: input.id,
    name: input.name,
    version: input.version,
    objective: input.preparation.objective,
    scope: { lots: scope.lots, networks: scope.networks, inclusions: scope.inclusions, exclusions: scope.exclusions },
    conventions: { unit: conventions.unit, unit_mode: conventions.unit_mode, uncertainty_policy: conventions.uncertainty_policy, measurement_basis: conventions.measurement_basis, purchase: conventions.purchase },
  });
}

export function applyTakeoffPreparationProfile(
  preparation: TakeoffPreparation,
  savedProfile: TakeoffPreparationProfile
): TakeoffPreparation {
  const profile = takeoffPreparationProfileSchema.parse(savedProfile);
  const result = takeoffPreparationSchema.parse(preparation);
  result.profile = { id: profile.id, name: profile.name, version: profile.version };
  result.objective = profile.objective;
  result.objective_confirmed = false;
  result.scope = { ...result.scope, ...profile.scope, confirmed: false };
  result.conventions = {
    ...profile.conventions,
    ...(profile.objective === "measure_all" && !profile.conventions.unit_mode ? { unit_mode: "per_item" as const } : {}),
    calibration: null,
    confirmed: false,
  };
  return result;
}
