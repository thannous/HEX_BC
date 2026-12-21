import { PLAN_SELECTION_LIMIT } from "@/lib/takeoff/plan-selection-limit";
import { scaleBook } from "./sheet-zones";
import { z } from "zod";
import { sha256Hex } from "./launch-intent-key";
import type { TakeoffPreparation, TakeoffPreparationSource } from "./preparation";

export const DOSSIER_ITEM_STAGES = {
  technical_rooms: "Locaux techniques et production",
  risers: "Distribution verticale et gaines techniques",
  metering: "Panoplies de comptage par étage",
  floor_distribution: "Distribution des plateaux",
  terminals: "Pose et raccordement des terminaux",
} as const;

const stage = z.enum(["technical_rooms", "risers", "metering", "floor_distribution", "terminals"]);
const uuid = z.string().uuid();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const MAX_DOSSIER_ITEMS = 100;
export const DOSSIER_PROPOSAL_PROMPT_VERSION = "takeoff_dossier_postes_v3";

const selectionSchema = z.strictObject({
  planIds: z.array(uuid).min(1).max(PLAN_SELECTION_LIMIT).refine(ids => new Set(ids).size === ids.length),
  digest: sha256,
});
export type ProposalSelection = z.infer<typeof selectionSchema>;

/** A page can be remeasured on its own. Bind each plan to its approved scope independently of that page selection. */
export function proposalPlanScopeDigest(scope: TakeoffPreparation["scope"], plan: TakeoffPreparationSource) {
  const areas = (scope.plan_areas ?? []).filter(area => area.document_id === plan.document_id)
    .map(a => [a.page, a.id, a.source_sha256, a.label, a.mode, a.outline.map(p => [p.x, p.y])]);
  const view = plan.drawing_view;
  const book = scaleBook(plan);
  return sha256Hex(JSON.stringify([
    scope.instruction?.mode, scope.instruction?.text, scope.buildings ?? [], scope.lots, scope.networks,
    scope.levels, scope.zones, scope.inclusions, scope.exclusions, areas,
    plan.document_id, plan.document_name, plan.plan_scope, view?.kind, view?.manual,
    view?.pages?.map(row => [row.page, row.kind]),
    book?.sha256, book?.sheets.map(sheet => [sheet.page, sheet.width, sheet.height,
      sheet.zones.map(({ include, bounds: b }) => [include, b.x0, b.y0, b.x1, b.y1]),
      ...(sheet.reading ? [sheet.reading] : [])]),
    plan.page_triage?.accepted ? plan.page_triage.pages.map(row => [row.page, row.type, row.proposal]) : null,
  ]));
}

/** Compare the scope seen in the wizard with the server's own reading. Never use browser geometry to cut a PDF. */
export function proposalSelection(scope: TakeoffPreparation["scope"], plans: readonly TakeoffPreparationSource[]): ProposalSelection {
  const ordered = [...plans].sort((a, b) => a.document_id.localeCompare(b.document_id));
  const planIds = ordered.map(plan => plan.document_id);
  const digest = sha256Hex(JSON.stringify(ordered.map(p =>
    [p.document_id, p.plan_set_id, p.source_version, p.pages, proposalPlanScopeDigest(scope, p)])));
  return { planIds, digest };
}

const qualifier = z.string().trim().min(1).max(120).nullable();
const candidate = z.object({
  stage,
  label: z.string().trim().min(1).max(240),
  unit: z.enum(["u", "ml", "m²", "ens", "kg"]).nullable(),
  network: qualifier,
  material: qualifier,
  diameter: qualifier,
  scope: qualifier,
  evidence: z.array(z.object({
    page: z.number().int().positive(),
    indication: z.string().trim().min(1).max(160),
  }).strict()).min(1).max(3),
}).strict();

export const dossierModelResponseSchema = z.object({ items: z.array(candidate).max(MAX_DOSSIER_ITEMS) }).strict();
export type DossierModelItem = z.infer<typeof candidate>;

const plan = z.object({ id: uuid, name: z.string().max(512), sha256, scopeDigest: sha256.optional(), allPages: z.boolean(), pages: z.array(z.number().int().positive()).min(1).max(40) });
const indication = z.object({
  documentId: uuid, name: z.string().max(512), page: z.number().int().positive(), indication: z.string().min(1).max(160),
});

export const dossierProposalSchema = z.object({
  projectId: uuid,
  planSetId: uuid,
  expectedRevision: z.number().int().nonnegative(),
  sourceFingerprint: sha256,
  selection: selectionSchema.optional(),
  plans: z.array(plan).min(1).max(PLAN_SELECTION_LIMIT),
  cctp: z.array(z.string().max(512)).max(20),
  omittedCctp: z.array(z.string().max(512)).max(20),
  items: z.array(candidate.omit({ evidence: true }).extend({
    key: sha256,
    evidence: z.array(indication).min(1).max(3),
  })).min(1).max(MAX_DOSSIER_ITEMS),
});
export type DossierItemProposal = z.infer<typeof dossierProposalSchema>;

export const dossierItemProposalRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("generate"), planSetId: uuid, offerId: uuid.optional(), selection: selectionSchema.optional() }).strict(),
  z.object({ kind: z.literal("accept"), proposal: dossierProposalSchema, signature: sha256,
    intentKey: uuid, retained: z.array(sha256).min(1).max(MAX_DOSSIER_ITEMS) }).strict(),
]);

export type DossierItemProposalRequest = z.infer<typeof dossierItemProposalRequestSchema>;
