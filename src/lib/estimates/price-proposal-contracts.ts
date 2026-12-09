import { z } from "zod";

import {
  PRICE_PROPOSAL_CONFIDENCES, PRICE_PROPOSAL_MAX_SELECTIONS, PRICE_PROPOSAL_SCOPES, PRICE_PROPOSAL_SOURCES,
} from "@/lib/estimates/price-proposal-plan";

// Proposer les prix d'un brouillon (TI-808, docs/metier/reprise-des-prix.md#proposer-les-prix-dun-brouillon) :
// contrats partagés par les routes, le client de l'éditeur et l'OpenAPI.

const uuid = z.string().uuid();
const timestamp = z.string().refine((value) => Number.isFinite(Date.parse(value)), "Horodatage invalide.");
const cents = z.number().int().refine(Number.isSafeInteger);
const positiveCents = cents.refine((value) => value >= 0);
const count = z.number().int().nonnegative();
const proposalId = z.string().regex(/^(?:offer|article|estimate-line):[0-9a-f-]{36}$/i);

export const priceProposalPreviewSchema = z.object({
  version: z.object({ id: uuid, updated_at: timestamp, total_ht_cents: cents, currency: z.string() }),
  /** Lignes chiffrables sans aucun prix, toutes cherchées. */
  searched_line_count: count,
  lines: z.array(z.object({
    line_id: uuid, title: z.string(), unit_code: z.string().nullable(), quantity: z.number().nullable(),
    section_path: z.array(z.string()), line_nature: z.string().nullable(),
    /** Brut HT actuel de la ligne (avant remise de version) : la base de l'impact d'une proposition. */
    current_gross_ht_cents: cents,
    proposals: z.array(z.object({
      proposal_id: proposalId,
      source: z.enum(PRICE_PROPOSAL_SOURCES),
      confidence: z.enum(PRICE_PROPOSAL_CONFIDENCES),
      exact: z.boolean(),
      score: z.number().min(0).max(1),
      differences: z.array(z.string()),
      designation: z.string(),
      /** PR FO écrit, en centimes dans l'unité de la ligne ; nul pour une pose seule reprise. */
      supply_cost_cents: positiveCents.nullable(),
      hours_per_unit: z.number().nullable(),
      /** PU de vente que la ligne aura dans ce devis (moteur de la version). */
      pu_ht_cents: positiveCents,
      /** Brut HT de la ligne avec ce prix, quantité comprise, avant remise de version. */
      line_gross_ht_cents: cents,
      scope: z.enum(PRICE_PROPOSAL_SCOPES),
      /** Fourniture seule sur une ligne qui ne se dit pas fourniture seule : aucune pose comptée, à retenir ligne par ligne. */
      explicit_choice_required: z.boolean(),
      price_date: z.string().nullable(),
      is_stale: z.boolean(),
      supplier_name: z.string().nullable(),
      supplier_reference: z.string().nullable(),
      product_reference: z.string().nullable(),
      transport_mode: z.enum(["included", "excluded"]).nullable(),
      origin_estimate: z.object({
        version_id: uuid, project_name: z.string(), version_number: count, status: z.string(),
        /** PU vendu dans le devis d'origine, pour comparaison : il n'est pas imposé. */
        sold_pu_ht_cents: positiveCents.nullable(),
      }).nullable(),
    })),
  })),
  sources: z.object({
    catalogue_searches: count,
    catalogue_failures: count,
    previous_estimates: z.array(z.object({ version_id: uuid, project_name: z.string(), version_number: count, status: z.string() })),
    /** Devis émis illisibles pour une autre raison qu'un refus d'accès : la recherche est partielle. */
    unreadable_previous_estimates: count,
  }),
});

export const priceProposalApplyInputSchema = z.object({
  /** Jeton du brouillon lu par la recherche : une écriture intervenue depuis la rend caduque. */
  target_updated_at: timestamp,
  operation_key: uuid,
  selections: z.array(z.object({
    line_id: uuid,
    proposal_id: proposalId,
    expected_supply_cost_cents: positiveCents.nullable(),
    expected_pu_ht_cents: positiveCents.nullable(),
  }).strict()).min(1).max(PRICE_PROPOSAL_MAX_SELECTIONS)
    .refine((selections) => new Set(selections.map((selection) => selection.line_id.toLowerCase())).size === selections.length,
      "Lignes en double."),
}).strict();

export const priceProposalApplySchema = z.object({
  applied_count: count,
  lines: z.array(z.object({ line_id: uuid, title: z.string(), proposal_id: proposalId, pu_ht_cents: positiveCents.nullable() })),
  version: z.object({ id: uuid, updated_at: timestamp }),
});

export type PriceProposalPreview = z.infer<typeof priceProposalPreviewSchema>;
export type PriceProposalPreviewLine = PriceProposalPreview["lines"][number];
export type PriceProposalView = PriceProposalPreviewLine["proposals"][number];
export type PriceProposalApplyInput = z.infer<typeof priceProposalApplyInputSchema>;
export type PriceProposalApplyResult = z.infer<typeof priceProposalApplySchema>;
