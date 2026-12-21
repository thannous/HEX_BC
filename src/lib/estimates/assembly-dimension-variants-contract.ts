import { z } from "zod";

import type { DimensionVariantProposal } from "@/lib/estimates/assembly-dimension-variants";

/**
 * Contract of /api/estimates/assemblies/{assemblyId}/dimension-variants: GET proposes the sizes a kit of the library
 * can be declined in and the article of each line in each size (assembly-dimension-variants.ts); POST creates the
 * kits the estimator kept, each one an independent ouvrage.
 */

const dimensionSchema = z.object({
  key: z.string().describe("Clé de comparaison de la dimension (casse, accents et espaces ignorés)."),
  label: z.string().describe("Dimension telle que l'article l'écrit (« DN25 »)."),
});

const costTypeSchema = z.enum(["material", "labor", "equipment", "subcontract"]);

const modelLineSchema = z.object({
  id: z.string(),
  position: z.number().int(),
  title: z.string(),
  unit: z.string().nullable(),
  cost_type: costTypeSchema,
  default_quantity: z.number().nullable(),
  h_mo: z.number(),
  k_fo: z.number(),
  k_mo: z.number(),
  labor_role_id: z.string().nullable(),
  supply_type_id: z.string().nullable(),
  unit_cost_ht_cents: z.number().int(),
  loss_coeff_bp: z.number().int(),
  yield_value: z.number().nullable(),
  yield_unit: z.string().nullable(),
  source_metadata: z.record(z.string(), z.unknown()),
  product_id: z.string().nullable(),
});

const articleSchema = z.object({
  id: z.string(),
  reference: z.string().nullable(),
  workbook_source_reference: z.string().nullable(),
  designation: z.string(),
  material: z.string().nullable(),
  dimensions: z.string().nullable(),
  unit: z.string().nullable(),
  unit_price_cents: z.number().int(),
  reference_price_validation_id: z.string().nullable(),
  reference_transport_mode: z.string().nullish(),
  labor_hours_per_unit: z.number().nullable(),
  labor_role_id: z.string().nullable(),
  default_k_fo: z.number().nullable(),
  default_k_mo: z.number().nullable(),
  has_reference_price: z.boolean(),
  dimension: z.string().nullable(),
});

export const dimensionVariantProposalSchema = z.object({
  model: z.object({ id: z.string(), name: z.string(), dimension: dimensionSchema.nullable() }),
  unavailable_reason: z.string().nullable()
    .describe("Pourquoi aucune dimension n'est proposée (dimension du modèle non déduite, aucun article équivalent) ; null sinon."),
  dimensions: z.array(dimensionSchema.extend({
    name: z.string().describe("Nom proposé : celui du modèle, sa dimension remplacée par la nouvelle, sinon « nom – dimension »."),
    name_taken: z.boolean().describe("Un ouvrage de l'entreprise porte déjà ce nom : ce kit ne serait pas créé."),
  })),
  lines: z.array(z.object({
    model_item_id: z.string(),
    position: z.number().int(),
    title: z.string(),
    quantity: z.number().nullable(),
    product_id: z.string().nullable(),
    treatment: z.enum(["copied", "declined"])
      .describe("copied : ligne sans article, ou article sans dimension, reprise telle quelle ; declined : article dimensionné, ou ligne libre laissée « à choisir » par une déclinaison précédente, dont l'article se choisit dans chaque kit."),
    cells: z.array(z.object({
      dimension: z.string(),
      status: z.enum(["same", "found", "to_choose", "other_dimension"])
        .describe("same : ligne du modèle ; found : un seul article frère ; to_choose : aucun ou plusieurs, jamais deviné ; other_dimension : l'article du modèle est dans une autre dimension que le kit (réduction, robinet DN15 d'un kit DN20), gardé par défaut et à vérifier, jamais remplacé automatiquement (candidate_ids : ses frères dans les autres dimensions)."),
      product_id: z.string().nullable(),
      candidate_ids: z.array(z.string()),
    })),
  })),
  model_lines: z.array(modelLineSchema),
  articles: z.array(articleSchema),
  members: z.array(z.object({
    child_assembly_id: z.string(),
    name: z.string(),
    quantity: z.number(),
  })).describe("Sous-ouvrages du modèle, repris tels quels dans chaque kit ; le déboursé de la grille ne les compte pas."),
});

// The pure module's type is the source; the schema documents it and must accept it.
const proposalMatchesSchema: DimensionVariantProposal extends z.infer<typeof dimensionVariantProposalSchema> ? true : never = true;
void proposalMatchesSchema;

export const createDimensionVariantsSchema = z.object({
  kits: z.array(z.object({
    dimension: z.string().trim().min(1).max(100)
      .describe("Dimension du kit, l'une de celles que la proposition liste (label) ; une autre, celle du modèle ou deux fois la même : 400."),
    name: z.string().trim().min(1, "Nom de l'ouvrage obligatoire.").max(160, "Nom de l'ouvrage trop long."),
    lines: z.array(z.object({
      model_item_id: z.uuid(),
      product_id: z.uuid().nullable().describe("Article de la ligne ; null : ligne libre « à choisir » (pour une ligne liée du modèle)."),
      quantity: z.number().finite().nonnegative().nullable(),
    }).strict()).max(50),
  }).strict()).min(1, "Choisissez au moins une dimension.").max(30, "Au plus 30 dimensions à la fois."),
}).strict();

export type CreateDimensionVariantsInput = z.infer<typeof createDimensionVariantsSchema>;

export const dimensionVariantsCreationSchema = z.object({
  created: z.array(z.object({
    id: z.string(),
    name: z.string(),
    dimension: z.string(),
    rounded_hours: z.array(z.object({ position: z.number().int(), title: z.string(), message: z.string() }))
      .describe("Lignes dont le temps de pose de l'article est perdu (quantité 0). Des heures arrondies au millième pour une quantité gardent leurs heures par unité (source_metadata.hours_per_unit) et ne sont pas listées."),
  })),
  not_created: z.array(z.object({
    name: z.string(),
    dimension: z.string(),
    reason: z.enum(["name_taken", "invalid", "write_failed"]),
    message: z.string(),
  })),
});

export type DimensionVariantsCreation = z.infer<typeof dimensionVariantsCreationSchema>;
