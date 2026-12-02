import { z } from "zod";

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
export const DOSSIER_PROPOSAL_PROMPT_VERSION = "takeoff_dossier_postes_v1";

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

const plan = z.object({ id: uuid, name: z.string().max(512), sha256, allPages: z.boolean(), pages: z.array(z.number().int().positive()).min(1).max(40) });
const indication = z.object({
  documentId: uuid, name: z.string().max(512), page: z.number().int().positive(), indication: z.string().min(1).max(160),
});

export const dossierProposalSchema = z.object({
  projectId: uuid,
  planSetId: uuid,
  expectedRevision: z.number().int().nonnegative(),
  sourceFingerprint: sha256,
  plans: z.array(plan).min(1).max(20),
  cctp: z.array(z.string().max(512)).max(20),
  omittedCctp: z.array(z.string().max(512)).max(20),
  items: z.array(candidate.omit({ evidence: true }).extend({
    key: sha256,
    evidence: z.array(indication).min(1).max(3),
  })).min(1).max(MAX_DOSSIER_ITEMS),
});
export type DossierItemProposal = z.infer<typeof dossierProposalSchema>;

export const dossierItemProposalRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("generate"), planSetId: uuid }).strict(),
  z.object({ kind: z.literal("accept"), proposal: dossierProposalSchema, signature: sha256,
    intentKey: uuid, retained: z.array(sha256).min(1).max(MAX_DOSSIER_ITEMS) }).strict(),
  z.object({ kind: z.literal("template"), expectedRevision: z.number().int().nonnegative(), intentKey: uuid }).strict(),
]);

export type DossierItemProposalRequest = z.infer<typeof dossierItemProposalRequestSchema>;
