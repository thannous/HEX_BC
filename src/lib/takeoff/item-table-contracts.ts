import { drawingKindSchema } from "./drawing-view";
import { takeoffPaymentChoiceSchema } from "./payment-choice";
import { markCoverageSchema, countMarkScheduleSchema } from "./count-mark-schedule";
import { z } from "zod";
import { itemTableGapSchema, itemTableSectionTitleSchema } from "./item-table-address-contracts";

import { itemDpgfProposalSchema } from "./item-dpgf-proposal";

import { chatGptReasoningEffortSchema } from "@/lib/ai/chatgpt-model-preferences";
import { ITEM_AGGREGATE_STATES, ITEM_ANSWER_OUTCOMES } from "@/lib/takeoff/item-answer-aggregation";
import {
  ITEM_ANSWER_ANOMALIES,
  ITEM_INELIGIBILITIES,
  ITEM_LINE_DECISIONS,
  ITEM_REVIEW_GESTURES,
  ITEM_REVIEW_LIMITS,
  ITEM_SET_ASIDE_REASONS,
  ITEM_VERTICAL_PART_STATUSES,
  type ItemTableLine,
} from "@/lib/takeoff/item-table";
import { ITEM_LIST_ORIGINS } from "@/lib/takeoff/item-comparison";
import { TAKEOFF_UNIT_STATES } from "@/lib/takeoff/launch-request-coverage";
import { QUANTITY_ENTRY_CATEGORIES, quantityEntrySchema, type QuantityEntryCategory } from "@/lib/takeoff/quantity-entry";
import {
  takeoffResponseConfidenceSchema as confidence,
  takeoffResponseCountSchema as count,
  takeoffResponseTimestampSchema as timestamp,
  takeoffResponseUuidSchema as uuid,
} from "@/lib/takeoff/response-contracts";
import { TAKEOFF_ITEM_UNIT_MAX_LENGTH } from "@/lib/takeoff/types";
import { SHARED_BAND_LIMITS, sharedBandExclusionZoneSchema } from "@/lib/takeoff/shared-bands/bands";

/**
 * The contracts of the table of items of an affaire's takeoff (lot 4) cover its read
 * (GET /api/affaires/{projectId}/takeoff/items), the frozen selection of a filter or of the items a member ticked,
 * the review commands and the remeasure of a selection. Every command is versioned, names its targets explicitly
 * (each answer with its revision and its decision's revision) in one scope, and carries an intention key:
 * the same key replays the same answer.
 */

export { ITEM_TABLE_PAGE_SIZES, itemTableGapSchema, itemTableSectionTitleSchema } from "./item-table-address-contracts";
export const ITEM_REVIEW_COMMAND_VERSION = 1 as const;

const quantity = z.number().finite();
const positiveQuantity = z.number().finite().positive();
// What the table reads: a row's unit as the targeted review writes it (the longest stored), a reading's or an entry's
// within it. What a member enters through this table keeps the entries' own bound, the database's.
const unit = z.string().trim().min(1).max(TAKEOFF_ITEM_UNIT_MAX_LENGTH);
const entryUnit = z.string().trim().min(1).max(16);
const page = z.number().int().positive();
const planKey = z.string().min(1).max(200)
  .describe("Identité logique du plan (pièce du dossier, ou copie déposée dans le jeu de plans) : stable d’une copie à l’autre.");

export const itemTableScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("affaire") }).strict(),
  z.object({ kind: z.literal("plan"), planKey }).strict(),
]).describe("affaire : tous les plans où le poste a été demandé ; plan : la réponse du poste sur ce plan.");

export const itemListOriginSchema = z.enum(ITEM_LIST_ORIGINS).describe(
  "Ce dont la dernière révision de la liste est issue : dpgf, gabarit, plans du dossier, ou autre ; nulle sans liste. Présent seulement si la demande porte listOrigin=1.");

export const itemTableFilterSchema = z.object({
  states: z.array(z.enum(ITEM_AGGREGATE_STATES)).max(ITEM_AGGREGATE_STATES.length).optional(),
  families: z.array(z.string().min(1).max(4000)).max(200).optional(),
  sections: z.array(itemTableSectionTitleSchema).max(50).optional(),
  gap: itemTableGapSchema.optional(),
  locations: z.array(z.string().min(1).max(200)).max(200).optional(),
  decisions: z.array(z.enum(ITEM_LINE_DECISIONS)).max(ITEM_LINE_DECISIONS.length).optional(),
}).strict();

const observationSchema = z.object({
  observationId: z.string().min(1),
  role: z.enum(["contribution", "candidate", "alternative"])
    .describe("contribution : comptée dans le total de la réponse ; candidate : un indice ; alternative : une autre lecture, jamais ajoutée."),
  quantity: positiveQuantity,
  unit,
  page: page.nullable(),
  evidence: z.string().nullable(),
  confidence: confidence.nullable(),
  method: z.string().nullable(),
  takeoffItemId: uuid.nullable().describe("La ligne de l’analyse qu’une contribution est : ce que la revue ciblée corrige."),
  vectorItemId: uuid.optional().describe("La géométrie attestée qui étaye cette lecture vectorielle."),
  measurementBasis: z.string().optional(),
  lowConfidence: z.literal(true).optional().describe("Sa confiance est sous le seuil de l’entreprise."),
  row: z.object({ quantity, unit, isVerified: z.boolean(), isExcluded: z.boolean() }).strict().nullable()
    .describe("Cette ligne telle qu’elle est revue : ce qu’une acceptation vérifie et ce que le tableau retient."),
}).strict();

const answerSchema = z.object({
  verifyOutline: z.literal(true).optional().describe("Le relevé concerne un contour à vérifier avant de choisir la quantité."),
  compareWritten: z.literal(true).optional().describe("Contrôle écrit et relevé demandé sur ce poste, pour la version lue du plan accessible."),
  drawingPages: z.array(z.object({ page, kind: z.enum([...drawingKindSchema.options, "reference"]), observed: z.literal(true).optional() }).strict()).optional(),
  answerId: uuid,
  revision: z.string().min(1).max(128).describe("Empreinte de la réponse lue ; une commande nomme la réponse par son identifiant."),
  jobId: z.string().min(1),
  outcome: z.enum(ITEM_ANSWER_OUTCOMES),
  quantity: z.object({ quantity: positiveQuantity, unit }).strict().nullable()
    .describe("Le total d’une réponse mesurée : la somme de ses contributions."),
  reasonCode: z.string().max(64).nullable(),
  reasonText: z.string().max(2000).nullable().describe("Ce que la lecture du plan dit du poste, jamais un message de la base."),
  searchedPages: z.array(page),
  unreadablePages: z.array(page),
  observations: z.array(observationSchema),
  candidate: z.object({ quantity: positiveQuantity, unit }).strict().nullable()
    .describe("Valeur candidate d’une réponse incertaine : jamais une quantité mesurée."),
  uncertainty: z.object({
    partial: z.boolean(),
    planUnavailable: z.literal(true).optional(),
    reasons: z.array(z.object({ code: z.string().max(64), by: z.enum(["model", "worker", "member"]), text: z.string().nullable(),
      page: page.nullable() }).strict()),
  }).strict().optional().describe("Couverture du candidat et motifs de l’incertitude, avec leur page quand elle est connue."),
  anomalies: z.array(z.enum(ITEM_ANSWER_ANOMALIES)),
  readAt: timestamp,
  replacesManualAt: timestamp.optional().describe("Lecture qui a remplacé un comptage à la main du poste sur ce plan : sa date."),
}).strict();

const decisionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("accepted"), revision: count, actorId: uuid, at: timestamp }).strict(),
  z.object({ kind: z.literal("set_aside"), revision: count, reason: z.enum(ITEM_SET_ASIDE_REASONS), note: z.string().nullable(),
    actorId: uuid, at: timestamp }).strict(),
]);

const categories = Object.keys(QUANTITY_ENTRY_CATEGORIES) as [QuantityEntryCategory, ...QuantityEntryCategory[]];
const entrySchema = z.object({
  itemId: uuid,
  scope: z.enum(["affaire", "plan"]),
  planKey: planKey.nullable(),
  revision: count,
  quantity: positiveQuantity,
  unit,
  category: z.enum(categories),
  note: z.string().nullable(),
  included: z.boolean().describe("Une hypothèse ne compte qu’une fois incluse par sa propre décision."),
  actorId: uuid,
  at: timestamp,
  previous: z.object({ quantity: positiveQuantity, unit }).strict().nullable(),
}).strict();

const eligibilitySchema = z.object({ eligible: z.boolean(), reason: z.enum(ITEM_INELIGIBILITIES).nullable() }).strict();

export const itemReviewTargetSchema = z.object({
  itemId: uuid,
  entryRevision: count.describe("Révision de la saisie de la portée (0 sans saisie)."),
  answers: z.array(z.object({ answerId: uuid, answerRevision: z.string().min(1).max(128), decisionRevision: count,
    entryRevision: count.describe("Révision de la saisie du plan qui tient lieu de cette réponse dans la portée de l’affaire (0 sans saisie ou dans la portée d’un plan)."),
    marksRevision: count.optional().describe("Révision des repères comptés de la réponse que la sélection a vue (0 sans repères ; absente, comptée 0) : une acceptance la compare.") })
    .strict()).max(ITEM_REVIEW_LIMITS.answers),
  verticalRevision: count.optional().describe("Dans la portée de l’affaire, révision de la part verticale du poste que la sélection a vue (absente : jamais posée). Une sélection qui ne la porte pas est périmée sur un poste qui en a une. Présente seulement si la demande porte verticalPart=1."),
}).strict();

/** A poste's vertical part as a line gives it (lot 2c): asked for by name (`verticalPart=1`). */
export const itemVerticalPartSchema = z.object({
  id: uuid,
  revision: count,
  active: z.boolean(),
  measure: z.enum(["length", "slabs"]),
  quantity: positiveQuantity,
  unit: entryUnit,
  scope: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("all") }).strict(),
    z.object({ kind: z.literal("shaft"), id: uuid, number: z.number().int().min(1).max(999), label: z.string().nullable() }).strict(),
    z.object({ kind: z.literal("outside") }).strict(),
  ]),
  lines: z.array(z.object({ nature: z.string().min(1).max(8), materialKey: z.string().max(120), diameterKey: z.string().max(40),
    material: z.string().max(60).nullable(), diameter: z.string().max(20).nullable() }).strict()).min(1).max(1200),
  verticals: count,
  leftOut: count,
  registerRevision: count,
  stackRevision: count,
  listRevision: count,
  setBy: uuid,
  setAt: timestamp,
  status: z.enum(ITEM_VERTICAL_PART_STATUSES).describe(
    "counted (ajoutée aux mesures des plans), whole_entry (un total saisi pour toute l’affaire la remplace), set_aside (toutes les réponses écartées), "
    + "unit_changed (pas dans l’unité du poste : elle ne compte pas), unit_conflict (pas de total dans une seule unité), withdrawn (retirée)."),
}).strict();

const lineSchema = z.object({
  itemId: uuid,
  position: count,
  label: z.string(),
  expectedUnit: z.string().nullable(),
  sectionPath: z.array(z.string()),
  family: z.string().nullable(),
  origin: z.enum(["dpgf", "template", "manual", "dossier"]),
  reference: z.object({ quantity, dpgfReference: z.string().nullable() }).strict().nullable(),
  state: z.enum(ITEM_AGGREGATE_STATES).describe(
    "to_measure (aucun plan interrogé), reading (un plan en file ou en lecture), incomplete (un plan terminé sans réponse), "
    + "failed (aucun plan n’a répondu), measured, uncertain, not_found (verdict d’une couverture complète).",
  ),
  coverage: z.object({ expected: count, answered: count, inFlight: count, ended: count }).strict(),
  observed: z.object({ quantity, unit, partial: z.boolean() }).strict().nullable(),
  quantityOptions: z.object({ verifiedQuantity: count.nullable(), unit, alternativeSource: z.enum(["measured", "entered"]),
    alternativeQuantity: quantity.nullable(), alternativeUnit: unit, allowCount: z.boolean(), allowAlternative: z.boolean() }).strict().optional(),
  wholeEntry: z.object({ quantity, unit, included: z.boolean() }).strict().optional(),
  retained: z.object({ quantity, unit, source: z.enum(["measured", "entered", "verified_count", "mixed"]), partial: z.boolean() }).strict().nullable(),
  verticalPart: itemVerticalPartSchema.optional().describe("Dans la portée de l’affaire, la part verticale du poste et ce que la ligne en fait. Présente seulement si la demande porte verticalPart=1."),
  entry: entrySchema.nullable(),
  gap: z.object({ quantity, unit: unit.nullable().optional()
    .describe("Unité de la quantité à retenir. Présente seulement si la demande porte gapUnit=1."),
  percent: quantity.nullable(), requiresReview: z.boolean() }).strict().nullable(),
  reasons: z.array(z.string()),
  planCount: count,
  decision: z.enum(ITEM_LINE_DECISIONS),
  readings: z.array(z.object({
    planKey,
    planName: z.string(),
    location: z.string().nullable(),
    unit: z.enum(TAKEOFF_UNIT_STATES),
    answer: answerSchema.nullable(),
    verifiedMarks: z.object({ revision: count, counted: z.boolean(), unit: unit.nullable(), quantity: quantity.nullable(),
      pages: z.array(z.number().int().positive()), verified: z.boolean().optional() }).strict().optional(),
    quantityDecision: z.object({ source: z.enum(["verified_count", "entered", "measured"]), marksRevision: count,
      entryRevision: count.nullable() }).strict().optional(),
    decision: decisionSchema.nullable(),
    entry: entrySchema.nullable(),
    sent: z.boolean().describe("Le plan de la réponse est envoyé au devis : aucun geste en bloc n’écrit ses lignes."),
    attempt: z.object({ unit: z.enum(["queued", "running", "failed", "canceled"]), reason: z.string().max(500).nullable() }).strict()
      .nullable().describe("Une nouvelle lecture de ce plan, après la réponse courante : en cours, ou terminée sans réponse (avec son motif). "
        + "La réponse courante reste celle affichée et décidée."),
  }).strict()),
  targets: itemReviewTargetSchema,
  remeasurePlans: z.array(planKey),
  eligibility: z.object(Object.fromEntries(ITEM_REVIEW_GESTURES.map((gesture) => [gesture, eligibilitySchema])) as
    Record<(typeof ITEM_REVIEW_GESTURES)[number], typeof eligibilitySchema>).strict(),
}).strict() satisfies z.ZodType<ItemTableLine>;

export const itemProofLabelSchema = z.string().trim().min(1).max(4000);
export const itemProofLookupSchema = z.union([
  z.strictObject({ label: itemProofLabelSchema, section: itemProofLabelSchema.optional() }),
  z.strictObject({ itemId: uuid }),
]);
export type ItemProofLookup = z.infer<typeof itemProofLookupSchema>;
export const itemProofResponseSchema = z.union([
  z.strictObject({ status: z.enum(["missing", "ambiguous"]) }),
  z.strictObject({
    status: z.literal("found"), projectId: uuid, revisionId: uuid, line: lineSchema,
    proofPlanNames: z.record(z.string(), z.string()), proofPlanRevisions: z.record(z.string(), z.string()),
  }),
]);

export const itemTableResponseSchema = z.object({
  projectId: uuid,
  canReview: z.boolean().describe("Le membre peut revoir les postes (opérateur du métré de l’affaire)."),
  list: z.object({ revisionId: uuid, revision: count, itemCount: count }).strict().nullable()
    .describe("La révision enregistrée de la liste des postes ; nulle tant qu’aucune n’est enregistrée."),
  hasDpgfReference: z.boolean().optional().describe("Si demandée : vrai quand un poste au moins de la dernière révision de la liste porte une quantité DPGF, faux quand aucun n’en porte ou que l’affaire n’a pas de liste."),
  listOrigin: itemListOriginSchema.nullable().optional(),
  scope: itemTableScopeSchema,
  filter: itemTableFilterSchema,
  plans: z.array(z.object({ key: planKey, name: z.string(), location: z.object({ key: z.string(), label: z.string() }).strict().nullable() }).strict()),
  facets: z.object({
    states: z.record(z.enum(ITEM_AGGREGATE_STATES), count),
    decisions: z.record(z.enum(ITEM_LINE_DECISIONS), count),
    families: z.array(z.object({ value: z.string(), count }).strict()),
    sections: z.array(z.object({ value: z.string(), count }).strict()).optional()
      .describe("Titres racines et nombre de postes dans la portée, avant les filtres. Présent seulement si la demande porte sectionFacet=1."),
    locations: z.array(z.object({ value: z.string(), label: z.string(), count }).strict()),
    plans: z.array(z.object({ key: planKey, name: z.string(), count }).strict()),
  }).strict(),
  page: z.object({ lines: z.array(lineSchema), total: count, offset: count, limit: count, focusFound: z.boolean() }).strict(),
  names: z.record(z.string(), z.string()).describe("Noms des membres auteurs des décisions et des saisies affichées."),
  gapVersion: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  proofPlanRevisions: z.record(z.string(), z.string()).optional(),
  proofPlanNames: z.record(z.string(), z.string()).optional().describe("Nom du plan de la réponse, indexé par identifiant de réponse."),
  observedAt: timestamp,
}).strict();

export type ItemTableResponse = z.infer<typeof itemTableResponseSchema>;

/** The same table for a model comparison. A poste can contribute at more than one location. Keep a row even if it
 * contributes nothing so the reader can check continuity across changes to the order of pending decisions. */
export const retainedItemPageSchema = z.object({
  projectId: uuid,
  list: itemTableResponseSchema.shape.list,
  offset: count,
  limit: z.number().int().positive().max(2 * ITEM_REVIEW_LIMITS.items),
  rows: z.array(z.union([
    z.object({
      itemId: uuid, label: z.string(), unit, partial: z.boolean(), sections: z.array(z.string()),
      quantities: z.array(z.object({
        quantity,
        location: z.object({ key: z.string(), label: z.string(), building: z.string().nullable(), level: z.string().nullable() }).strict().nullable(),
      }).strict()),
    }).strict(),
    z.object({ itemId: uuid, observed: z.boolean() }).strict(),
  ])).max(2 * ITEM_REVIEW_LIMITS.items),
}).strict();
export type RetainedItemPage = z.infer<typeof retainedItemPageSchema>;

/** One item of the list on its own, outside any filter (a link of the radar, the detail): null when the list does not hold it. */
export const itemTableLineResponseSchema = z.object({
  listRevisionId: uuid.nullable().optional(),
  listOrigin: itemListOriginSchema.nullable().optional(),
  projectId: uuid,
  canReview: z.boolean(),
  line: lineSchema,
  plans: z.array(z.object({ key: planKey, name: z.string(), location: z.object({ key: z.string(), label: z.string() }).strict().nullable() }).strict()),
  names: z.record(z.string(), z.string()),
}).strict();

export type ItemTableLineResponse = z.infer<typeof itemTableLineResponseSchema>;

/** The journal's events of one item: what each review gesture did to it, and who, newest first, by pages. */
export const ITEM_HISTORY_EVENTS = ["accepted", "set_aside", "reinstated", "entered", "entry_included", "row_verified",
  "row_excluded", "row_restored"] as const;
/** The vertical part's journal (lot 2c), merged into a poste's history for a client that asks for it (`verticalPart=1`). */
export const ITEM_VERTICAL_HISTORY_EVENTS = ["vertical_set", "vertical_updated", "vertical_withdrawn"] as const;
export const ITEM_HISTORY_LIMIT = { default: 20, max: 100 } as const;

export const itemHistoryQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(ITEM_HISTORY_LIMIT.max).default(ITEM_HISTORY_LIMIT.default),
  verticalPart: z.literal("1").optional(),
}).strict();

export const itemHistoryResponseSchema = z.object({
  projectId: uuid,
  itemId: uuid,
  events: z.array(z.object({
    id: count,
    source: z.enum(["review", "vertical"]).optional()
      .describe("Journal de l’événement : décisions de revue ou part verticale. Présent seulement si la demande porte verticalPart=1 ; l’identifiant n’est unique que dans son journal."),
    event: z.enum([...ITEM_HISTORY_EVENTS, ...ITEM_VERTICAL_HISTORY_EVENTS]),
    planKey: planKey.nullable(),
    takeoffItemId: uuid.nullable(),
    before: z.record(z.string(), z.unknown()).nullable(),
    after: z.record(z.string(), z.unknown()).nullable(),
    actorId: uuid,
    at: timestamp,
  }).strict()),
  offset: count,
  limit: count,
  hasMore: z.boolean(),
  names: z.record(z.string(), z.string()).describe("Noms des membres auteurs des événements affichés."),
}).strict();

export type ItemHistoryResponse = z.infer<typeof itemHistoryResponseSchema>;
export type ItemHistoryEvent = ItemHistoryResponse["events"][number];
export type ItemTableResponseLine = ItemTableResponse["page"]["lines"][number];

export const itemSelectionRequestSchema = z.object({
  entry_plans: z.literal(true).optional(),
  vertical_part: z.literal(true).optional().describe("Joindre à chaque cible la révision de la part verticale du poste (verticalRevision)."),
  command_version: z.literal(ITEM_REVIEW_COMMAND_VERSION),
  scope: itemTableScopeSchema,
  selection: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("filter"), filter: itemTableFilterSchema }).strict(),
    z.object({ kind: z.literal("items"), item_ids: z.array(uuid).min(1).max(ITEM_REVIEW_LIMITS.items) }).strict(),
  ]),
}).strict();

const entryFacts = entrySchema.pick({ quantity: true, unit: true, category: true, at: true, revision: true, note: true }).extend({ author: z.string() });

export const itemSelectionResponseSchema = z.object({
  count,
  items: z.array(z.object({
    itemId: uuid,
    label: z.string(),
    target: itemReviewTargetSchema,
    entryPlans: z.array(z.object({ key: planKey, name: z.string(), answerId: uuid.nullable(), eligible: z.boolean(), reason: z.string().optional(), entry: entryFacts.nullable() })).optional(),
    wholeEntry: entryFacts.nullable().optional(),
    eligible: z.array(z.enum(ITEM_REVIEW_GESTURES)).describe("Gestes qui s’appliquent à ce poste, décidés de nouveau à la commande."),
  }).strict()),
  eligible: z.object(Object.fromEntries(ITEM_REVIEW_GESTURES.map((gesture) => [gesture, count])) as
    Record<(typeof ITEM_REVIEW_GESTURES)[number], typeof count>).strict(),
  missing: z.array(uuid).describe("Postes demandés qui ne sont plus dans la portée."),
}).strict();

export type ItemSelectionResponse = z.infer<typeof itemSelectionResponseSchema>;

const quantityChoiceSchema = z.object({ source: z.enum(["verified_count", "measured", "entered"]),
  verified_quantity: z.number().int().positive().nullable(), alternative_quantity: quantity.nullable() }).strict();
const commandBase = {
  command_version: z.literal(ITEM_REVIEW_COMMAND_VERSION),
  intent_key: uuid.describe("Clé d’intention : la même clé rend la même réponse, une autre commande sous la même clé est un conflit."),
  scope: itemTableScopeSchema,
  targets: z.array(itemReviewTargetSchema).min(1).max(ITEM_REVIEW_LIMITS.items),
};

/**
 * What an entry computed from the tracés of a plan saw of them (« Tracer puis choisir »; any entry made from them may send
 * it): the copy, every page of it that has tracés with its revision (a tracé added or removed, a hand scale set or cleared
 * moves it) and the fingerprint of the vector readings its scale was chosen among, the shared bands' zones the net was read under (they live
 * in the member's browser only), and each poste's net as announced: its tracés of the measure less what those zones leave
 * out. The server derives the net again from the tracés, the scales it reads now and those zones; the database compares
 * the pages and their readings' fingerprints under the affaire's lock, in the entry's transaction: anything changed, nothing is written.
 */
export const itemTracesSeenSchema = z.object({
  plan_content_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  pages: z.array(z.object({ page: z.number().int().min(1).max(100_000), revision: z.number().int().min(1).max(1_000_000),
    readings_sha256: z.string().regex(/^[0-9a-f]{64}$/).optional()
      .describe("L’empreinte des lectures vectorielles candidates à l’échelle de la page, telle que la page l’a donnée.") }).strict())
    .max(1000),
  bands: z.array(z.object({ page: z.number().int().min(1).max(100_000),
    zones: z.array(sharedBandExclusionZoneSchema).min(1).max(SHARED_BAND_LIMITS.bands) }).strict()).max(1000).optional(),
  totals: z.array(z.object({ item_id: uuid, measure: z.enum(["length", "surface"]), total: z.number().finite().nonnegative()
    .describe("Le net annoncé, en mètres ou en m² : ses tracés moins les bandes communes.") }).strict())
    .min(1).max(ITEM_REVIEW_LIMITS.items),
}).strict();
export type ItemTracesSeen = z.infer<typeof itemTracesSeenSchema>;

/** The note of « Autre », in code points without the blanks at its ends. */
export const ITEM_SET_ASIDE_NOTE = { min: 3, max: 500 } as const;

export const itemReviewCommandSchema = z.discriminatedUnion("gesture", [
  z.object({ ...commandBase, gesture: z.literal("accept_measured"), quantity_choice: quantityChoiceSchema.optional() }).strict(),
  z.object({ ...commandBase, gesture: z.literal("set_aside"), reason: z.enum(ITEM_SET_ASIDE_REASONS),
    note: z.string().max(2000).optional() }).strict(),
  z.object({ ...commandBase, gesture: z.literal("reinstate") }).strict(),
  z.object({ ...commandBase, gesture: z.literal("enter_quantity"),
    values: z.array(z.object({ item_id: uuid, quantity: positiveQuantity, unit: entryUnit }).strict()).min(1).max(ITEM_REVIEW_LIMITS.items)
      .describe("Une valeur et une unité par poste, saisies séparément : jamais un nombre recopié sur tous."),
    entry: quantityEntrySchema.describe("Catégorie choisie une fois pour la sélection, et sa note."),
    dpgf_proposal: itemDpgfProposalSchema.optional(),
    traces_seen: itemTracesSeenSchema.optional()
      .describe("Facultatif, sur un plan : les tracés vus pour calculer la valeur ; changés depuis, rien n’est écrit.") }).strict(),
  z.object({ ...commandBase, gesture: z.literal("include_entry"), targets: z.array(itemReviewTargetSchema).length(1) }).strict(),
]);

export type ItemReviewCommand = z.infer<typeof itemReviewCommandSchema>;

export const itemReviewResultSchema = z.object({
  outcome: z.enum(["applied", "replayed"]),
  applied: z.array(z.object({ itemId: uuid, label: z.string(), answers: count }).strict()),
  skipped: z.array(z.object({ itemId: uuid, label: z.string(), reason: z.enum(ITEM_INELIGIBILITIES) }).strict()),
}).strict();

export type ItemReviewResult = z.infer<typeof itemReviewResultSchema>;

/** A refusal that names the lines of the selection that changed since it was frozen: nothing was applied. */
export const itemReviewStaleDetailsSchema = z.object({
  stale: z.array(z.object({ itemId: uuid, label: z.string().nullable() }).strict()),
}).strict();

/**
 * What the member saw of a selection to measure again: the list revision of the table and each item's readings as its
 * line showed them (its target, frozen with the selection). The preview and the confirmation compare them with the
 * readings stored now: a reading replaced since is named, and nothing is admitted on it.
 */
export const itemRemeasureSeenSchema = z.object({
  list_revision_id: uuid.nullable(),
  targets: z.array(itemReviewTargetSchema).min(1).max(ITEM_REVIEW_LIMITS.items),
}).strict();

export type ItemRemeasureSeen = z.infer<typeof itemRemeasureSeenSchema>;

const detailScope = z.object({ fileId: uuid, contentSha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  generation: z.string().nullable(), page: page.max(100000).nullable(), proposeMarks: z.literal(true).optional() }).strict();
export type ItemMeasureScope = z.infer<typeof detailScope>;

export const itemRemeasurePreviewRequestSchema = z.object({
  command_version: z.literal(ITEM_REVIEW_COMMAND_VERSION),
  scope: itemTableScopeSchema,
  item_ids: z.array(uuid).min(1).max(ITEM_REVIEW_LIMITS.items),
  seen: itemRemeasureSeenSchema,
  detail: detailScope.optional(),
  from_finds: z.literal(true).optional(),
  payment_choice: takeoffPaymentChoiceSchema.optional(),
}).strict();

export const itemRemeasurePreviewSchema = z.object({
  items: z.array(z.object({ itemId: uuid, label: z.string() }).strict()),
  plans: z.array(z.object({ key: planKey, name: z.string() }).strict()),
  detail: z.object({ hostProof: z.string().regex(/^[0-9a-f]{64}$/).nullable(), revision: z.string().nullable(), pages: z.array(page), pageCount: count.nullable(),
    markSchedule: countMarkScheduleSchema.optional(), previousPages: z.array(page), effect: z.enum(["first", "replace", "compare"]) }).strict().optional(),
  models: z.array(z.object({ id: z.string(), name: z.string(), reasoningEfforts: z.array(chatGptReasoningEffortSchema) }).strict()).optional(),
  payer: z.object({ memberId: uuid, name: z.string().nullable() }).strict()
    .describe("Le membre qui confirme : la demande utilise la source de paiement qu’il confirme."),
  payment: z.object({
    source: z.enum(["chatgpt_plan", "personal_api_key"]),
    maxCostCents: z.number().int().positive().optional(),
  }).strict().optional(),
  subscription: z.discriminatedUnion("state", [
    z.object({ state: z.literal("ready"), model: z.string(), reasoningEffort: chatGptReasoningEffortSchema.nullable() }).strict(),
    z.object({ state: z.literal("unavailable"), reason: z.string() }).strict(),
  ]),
  reading: z.discriminatedUnion("state", [
    z.object({ state: z.literal("ready"), summary: z.string(), calls: count, budgetTokens: count }).strict(),
    z.object({ state: z.literal("refused"), reason: z.string() }).strict(),
  ]).describe("Ce que la demande lira et réservera (appels payants, budget en jetons), calculé comme son admission le calcule ; "
    + "ou le motif qui l’en empêche. Avec une clé API personnelle, `budgetTokens` est une estimation qui ne borne rien : "
    + "la seule borne de la demande est son plafond en dollars (`payment.maxCostCents`)."),
  running: z.boolean().describe("Une demande de l’affaire est en cours : la confirmation garde la sélection prête."),
  previewDigest: z.string().regex(/^[0-9a-f]{64}$/),
  skipped: z.array(z.object({ itemId: uuid, label: z.string(), reason: z.enum(ITEM_INELIGIBILITIES) }).strict())
    .describe("Postes de la sélection que la demande ne remesurera pas (en lecture, sans plan), avec leur motif."),
}).strict();

export type ItemRemeasurePreview = z.infer<typeof itemRemeasurePreviewSchema>;

export const itemRemeasureCommandSchema = z.object({
  command_version: z.literal(ITEM_REVIEW_COMMAND_VERSION),
  intent_key: uuid,
  scope: itemTableScopeSchema,
  item_ids: z.array(uuid).min(1).max(ITEM_REVIEW_LIMITS.items),
  plan_keys: z.array(planKey).min(1).max(200),
  detail: detailScope.optional(),
  from_finds: z.literal(true).optional(),
  payment_choice: takeoffPaymentChoiceSchema.optional(),
  mark_schedule: countMarkScheduleSchema.optional(),
  host_proof: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  setting: z.object({ model: z.string().trim().min(1).max(200).optional(), reasoning_effort: chatGptReasoningEffortSchema.nullable() }).strict().nullable()
    .describe("Réglage ponctuel confirmé depuis le plan. Le tableau utilise le réglage de Mon profil."),
  preview_digest: z.string().regex(/^[0-9a-f]{64}$/)
    .describe("Empreinte de l’aperçu confirmé : payeur et réglage, plans, postes et leurs lectures, appels et budget."),
  seen: itemRemeasureSeenSchema.describe("Ce que le membre a vu de la sélection : la révision de la liste et les lectures de chaque poste."),
}).strict();

export type ItemRemeasureCommand = z.infer<typeof itemRemeasureCommandSchema>;

export const itemRemeasureResultSchema = z.object({
  outcome: z.enum(["admitted", "replayed", "already_running"]),
  requestId: uuid.nullable(),
  receipt: z.object({ intentKey: uuid, jobId: uuid, state: z.enum(TAKEOFF_UNIT_STATES) }).strict().optional(),
}).strict();

export type ItemRemeasureResult = z.infer<typeof itemRemeasureResultSchema>;

const measureReading = z.object({
  coverage: markCoverageSchema.optional(),
  outcome: z.enum(ITEM_ANSWER_OUTCOMES), quantity: quantity.nullable(), unit: unit.nullable(),
  answerId: uuid, jobId: uuid, listRevisionId: uuid, planFileId: uuid, generation: z.string().nullable(),
  pages: z.array(page), unreadablePages: z.array(page), reasons: z.array(z.string()),
  observations: z.array(z.object({ id: uuid, page, evidence: z.string() }).strict()), comparisonOnly: z.boolean(),
}).strict();
export const itemMeasureReadingsSchema = z.object({
  jobId: uuid, requestId: uuid, state: z.enum(TAKEOFF_UNIT_STATES), reason: z.string().nullable(),
  previous: measureReading.nullable(), latest: measureReading.nullable(),
}).strict().nullable();
export type ItemMeasureReadings = z.infer<typeof itemMeasureReadingsSchema>;
