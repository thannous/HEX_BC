import { z } from "zod";

import { AFFAIRE_HUB_PANELS, type AffaireHubPanel } from "@/lib/affaires/hub-panels";
import { successResponseSchemaDefinition } from "@/lib/openapi/registry-helpers";
import type { RouteContract } from "@/lib/openapi/route-contracts";

// GET /api/affaires/{projectId}/hub/{panel}: each panel answers what the affaire page passes to its hub when it reads the
// panel in its first response (src/lib/affaires/hub-panels.ts, AffaireHubPanelData). Nested records keep their own
// contracts and are described here as objects.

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

/** Each panel's answer (`data`), checked against real answers by src/test/affaire-hub-render-cost.integration.test.ts. */
export const AFFAIRE_HUB_PANEL_RESPONSE_SCHEMAS = {
  timeline: timelineSchema, margin: marginSchema,
} satisfies Record<AffaireHubPanel, z.ZodTypeAny>;

const query = (name: string, schema: z.ZodTypeAny, description: string) => ({ name, schema, description });

export const affaireHubContracts: RouteContract[] = [
  {
    id: "read-affaire-hub-panel", method: "get", path: "/api/affaires/{projectId}/hub/{panel}",
    summary: "Lire un panneau de l'affaire à son ouverture", tags: ["Affaires"],
    description: "Lecture privée sans cache d'un panneau que la page de l'affaire ne lit pas avant l'ouverture de sa section. Mêmes lecteurs, mêmes arguments et même contrôle de l'affaire que la page, vérifié une fois par appel avant toute lecture du panneau : 404 pour un membre qu'elle refuse, 400 pour un panneau inconnu. La requête reprend l'adresse de la page. Chaque panneau répond la forme décrite par son schéma (oneOf).",
    pathParameters: [
      { name: "projectId", schema: uuid, description: "Identifiant UUID de l'affaire." },
      { name: "panel", schema: z.enum(AFFAIRE_HUB_PANELS as [AffaireHubPanel, ...AffaireHubPanel[]]), description: "Panneau à lire." },
    ],
    queryParameters: [
      query("timelinePage", z.string().regex(/^[1-9]\d*$/), "Page de la timeline (timeline)."),
    ],
    success: [{ status: "200", description: "Le panneau demandé, avec Cache-Control private/no-store.", schema: successResponseSchemaDefinition(
      "AffaireHubPanelResponse", z.union([timelineSchema, marginSchema])) }],
  },
];
