import { z } from "zod";

import { AFFAIRE_HUB_PANELS, type AffaireHubPanel } from "@/lib/affaires/hub-panels";
import {
  AFFAIRE_REGISTER_BLOCKING_QUERY_PARAM,
  AFFAIRE_REGISTER_CURSOR_QUERY_PARAM,
  AFFAIRE_REGISTER_FOCUS_QUERY_PARAM,
  AFFAIRE_REGISTER_KIND_QUERY_PARAM,
  AFFAIRE_REGISTER_REVALIDATION_QUERY_PARAM,
  AFFAIRE_REGISTER_SEVERITY_QUERY_PARAM,
  AFFAIRE_REGISTER_STATUS_QUERY_PARAM,
  affaireRegisterEntryKindSchema,
  affaireRegisterEntrySeveritySchema,
  affaireRegisterEntryStatusSchema,
} from "@/lib/affaires/register";
import {
  APPROVAL_DECISION_FILTER_VALUES,
  APPROVAL_DECISION_JOURNAL_AUTHOR_QUERY_PARAM,
  APPROVAL_DECISION_JOURNAL_STATUS_QUERY_PARAM,
} from "@/lib/estimates/approval-decision-journal";
import { successResponseSchemaDefinition } from "@/lib/openapi/registry-helpers";
import type { RouteContract } from "@/lib/openapi/route-contracts";

// GET /api/affaires/{projectId}/hub/{panel}: each panel answers what the affaire page passes to its hub when it reads the
// panel in its first response (src/lib/affaires/hub-panels.ts, AffaireHubPanelData). Nested records keep their own
// contracts (register entries, journal events, readiness flags) and are described here as objects.

const uuid = z.string().uuid();
const record = z.record(z.string(), z.unknown());

const timelineSchema = z.object({
  items: z.array(z.object({
    id: uuid, project_id: uuid, version_number: z.number().int(), status: z.string(), title: z.string().nullable(),
    updated_at: z.string(), created_at: z.string(), total_ht_cents: z.number().int(), total_ttc_cents: z.number().int(),
    currency: z.string(), parent_version_id: uuid.nullable(), variant_label: z.string().nullable(), author_name: z.string().nullable(),
  })),
  pagination: z.object({
    page: z.number().int(), page_size: z.number().int(), total_count: z.number().int(), total_pages: z.number().int(),
    has_prev: z.boolean(), has_next: z.boolean(),
  }),
}).describe("timeline: the versions of « Chiffrage », page by page (timelinePage).");

const marginSchema = z.union([
  z.object({
    global: z.object({
      costCents: z.number(), saleCents: z.number(), marginPercent: z.number(), marginEurCents: z.number(),
      marginMultiplier: z.number(), globalCoefficient: z.number(), discountCents: z.number(),
    }),
    sections: z.array(record),
    versionEvolution: z.array(record),
    versionEvolutionUnavailableV3: z.array(z.number().int()).optional(),
    currentVersionId: uuid,
  }),
  z.object({ versionEvolutionUnavailableV3: z.array(z.number().int()) }),
]).nullable().describe("margin: the margin analysis, the engine 3 notice alone, or null when nothing is calculable.");

const registerSchema = z.object({
  page: z.object({
    items: z.array(record), nextCursor: z.string().nullable(), summary: record, timeline: z.array(record),
    filters: z.object({
      status: affaireRegisterEntryStatusSchema.nullable(), severity: affaireRegisterEntrySeveritySchema.nullable(),
      kind: affaireRegisterEntryKindSchema.nullable(), revalidationRequired: z.boolean(), blockingOnly: z.boolean().optional(),
      cursor: z.string().nullable(), focusEntryId: z.string().nullable(),
    }),
  }),
  scopeOptions: z.object({ lots: z.array(record), lines: z.array(record) }),
}).describe("register: the register's page as the address filters it, with its history and events, and its scope options.");

const journalSchema = z.object({
  events: z.array(record),
  availableAuthors: z.array(z.object({ userId: uuid, actorName: z.string() })),
  filters: z.object({ actorUserId: z.string().nullable(), decision: z.enum(APPROVAL_DECISION_FILTER_VALUES).nullable() }),
}).nullable().describe("journal: the decision journal of the current version, as the address filters it; null without a version.");

const finishLineSchema = z.object({
  versionId: uuid,
  submissionReadiness: record.optional(),
  readyToSend: z.object({
    status: z.enum(["ready", "blocked", "warning", "waiting", "unavailable"]),
    blockingFlags: z.array(record), warningFlags: z.array(record),
    checkedAt: z.string().nullable(), stalePriceDays: z.number().nullable(), errorMessage: z.string().nullable(),
  }),
  readyToOrder: z.object({
    status: z.enum(["ready", "warning", "blocked", "prepared", "waiting", "checking", "unavailable"]),
    counts: record.nullable(), errorMessage: z.string().nullable(),
  }),
}).nullable().describe("finish-line: send gating and order readiness of the current version; null without a version.");

/** Each panel's answer (`data`), checked against real answers by src/test/affaire-hub-render-cost.integration.test.ts. */
export const AFFAIRE_HUB_PANEL_RESPONSE_SCHEMAS = {
  timeline: timelineSchema, margin: marginSchema, register: registerSchema, journal: journalSchema, "finish-line": finishLineSchema,
} satisfies Record<AffaireHubPanel, z.ZodTypeAny>;

const query = (name: string, schema: z.ZodTypeAny, description: string) => ({ name, schema, description });

export const affaireHubContracts: RouteContract[] = [
  {
    id: "read-affaire-hub-panel", method: "get", path: "/api/affaires/{projectId}/hub/{panel}",
    summary: "Lire un panneau de l'affaire à son ouverture", tags: ["Affaires"],
    description: "Lecture privée sans cache d'un panneau que la page de l'affaire ne lit pas avant l'ouverture de sa section. Mêmes lecteurs, mêmes arguments et même contrôle de l'affaire que la page : 404 pour un membre qu'elle refuse, 400 pour un panneau inconnu. La requête reprend l'adresse de la page et la version courante qu'elle affiche. Chaque panneau répond la forme décrite par son schéma (oneOf).",
    pathParameters: [
      { name: "projectId", schema: uuid, description: "Identifiant UUID de l'affaire." },
      { name: "panel", schema: z.enum(AFFAIRE_HUB_PANELS as [AffaireHubPanel, ...AffaireHubPanel[]]), description: "Panneau à lire." },
    ],
    queryParameters: [
      query("versionId", uuid, "Version courante affichée par la page (register, journal, finish-line) ; 409 VERSION_CONFLICT quand elle a changé."),
      query("timelinePage", z.string().regex(/^[1-9]\d*$/), "Page de la timeline (timeline)."),
      query(AFFAIRE_REGISTER_STATUS_QUERY_PARAM, affaireRegisterEntryStatusSchema, "Filtre de statut du registre (register)."),
      query(AFFAIRE_REGISTER_SEVERITY_QUERY_PARAM, affaireRegisterEntrySeveritySchema, "Filtre de sévérité du registre (register)."),
      query(AFFAIRE_REGISTER_KIND_QUERY_PARAM, affaireRegisterEntryKindSchema, "Filtre de type du registre (register)."),
      query(AFFAIRE_REGISTER_REVALIDATION_QUERY_PARAM, z.literal("required"), "Points à revalider seulement (register)."),
      query(AFFAIRE_REGISTER_BLOCKING_QUERY_PARAM, z.literal("1"), "Points bloquants seulement (register)."),
      query(AFFAIRE_REGISTER_CURSOR_QUERY_PARAM, z.string(), "Curseur opaque de la page du registre (register)."),
      query(AFFAIRE_REGISTER_FOCUS_QUERY_PARAM, uuid, "Point du registre à inclure dans la page (register)."),
      query(APPROVAL_DECISION_JOURNAL_AUTHOR_QUERY_PARAM, uuid, "Auteur des décisions du journal (journal)."),
      query(APPROVAL_DECISION_JOURNAL_STATUS_QUERY_PARAM, z.enum(APPROVAL_DECISION_FILTER_VALUES), "Décision du journal (journal)."),
    ],
    success: [{ status: "200", description: "Le panneau demandé, avec Cache-Control private/no-store.", schema: successResponseSchemaDefinition(
      "AffaireHubPanelResponse", z.union([timelineSchema, marginSchema, registerSchema, journalSchema, finishLineSchema])) }],
    extraErrors: [{ status: "409", description: "La version courante de l'affaire a changé depuis l'affichage de la page." }],
  },
];
